-- =====================================================================
-- 出版の OUT 条件（版元への出版の許諾・出版の再許諾）をまとめて無効にする（お試しが既定）
--
--   出版の条件はシンプルにする（2026-12）：版元は作者の条件（IN）の「版元」で持ち、版元への OUT 条件は持たない。
--   翻訳版（海外の出版社への再許諾）とグッズ等の二次著作物の条件は別の条件明細のまま残す（このファイルでは触らない）。
--
--   対象：取得でない（OUT）利用許諾の条件で、有効・予定・下書きのもの。利用形態が再許諾（sublicense）で、
--         次のどれかに当たるもの：媒体の範囲が紙・電子／刊行物が根拠にしている／名前に「出版の許諾」「出版の再許諾」。
--         ボードゲームの作品の条件・翻訳版の再許諾（種類が翻訳版、利用形態が出版の再許諾）は対象外。
--   すること：条件を無効にする（画面の「削除（無効化）」と同じ。行は残り、条件明細の画面から取り消せる）。監査記録を残す。
--   止めるもの：その条件に入金（支払）の割り当てがあるとき（入金と作者への支払の画面が辿れなくなる）。
--               確かめてから無効にするなら force=1。
--   しないこと：実績（作者の報告が OUT を指していても、そのまま残る）・刊行物・計算書・決定済みの文書。
--
--   ★ 使い方（ファイルは書き換えない）
--     本番（Cloud Shell の psql。リポジトリの最上位で）：
--       お試し： psql -f infra/v3/diag/void-pub-out.sql
--       書き込む：psql -v write=1 -f infra/v3/diag/void-pub-out.sql
--     ローカル（infra\local）：docker compose run --rm ops sql /v3/diag/void-pub-out.sql [write=1]
--     絞るとき：work=作品の題名の一部、party=版元の名前の一部（どちらも任意）。force=1 で入金の割り当てがあっても無効にする。
--     何度流しても同じ（2 回目以降は 0 件）。
-- =====================================================================

\pset pager off
\if :{?work}
\else
  \set work ''
\endif
\if :{?party}
\else
  \set party ''
\endif
\if :{?force}
\else
  \set force 0
\endif
\if :{?write}
\else
  \set write 0
\endif
SELECT set_config('fix.work', :'work', false) AS 作品, set_config('fix.party', :'party', false) AS 版元,
       set_config('fix.force', :'force', false) AS 入金があっても, set_config('fix.write', :'write', false) AS 書き込む;

DO $fix$
DECLARE
  dry     boolean := current_setting('fix.write') NOT IN ('1', 'true', 'yes');
  v_force boolean := current_setting('fix.force') IN ('1', 'true', 'yes');
  v_work  text := btrim(current_setting('fix.work'));
  v_party text := btrim(current_setting('fix.party'));
  n_void  int := 0;
  n_stop  int := 0;
  r       record;
  plan    text := '';
BEGIN
  FOR r IN
    SELECT c.id, c.condition_no, c.name, c.status, w.title AS work_title, p.name AS party_name,
           (SELECT count(*) FROM v3.payment_allocations al JOIN v3.payments y ON y.id = al.payment_id
             WHERE al.condition_id = c.id AND y.status <> 'canceled') AS n_paid,
           (SELECT count(*) FROM v3.condition_events e WHERE e.out_condition_id = c.id AND e.status = 'active') AS n_reports,
           (SELECT count(*) FROM v3.condition_events e WHERE e.condition_id = c.id AND e.status = 'active') AS n_events,
           (SELECT count(*) FROM v3.document_conditions dc JOIN v3.documents d ON d.id = dc.document_id
             WHERE dc.condition_id = c.id AND d.status IN ('issued', 'superseded')) AS n_docs
      FROM v3.conditions c
      LEFT JOIN v3.works w ON w.id = c.work_id
      LEFT JOIN v3.parties p ON p.id = c.counterparty_id
     WHERE c.direction = 'out' AND c.kind = 'license' AND c.status IN ('active', 'scheduled', 'draft')
       AND c.usage_type = 'sublicense'
       AND COALESCE(c.sublicense_kind, '') <> 'translation'
       AND COALESCE(w.business_line, '') <> 'ボードゲーム'
       AND (EXISTS (SELECT 1 FROM v3.condition_scopes s WHERE s.condition_id = c.id AND s.scope_type = 'media' AND s.code IN ('print', 'digital'))
            OR EXISTS (SELECT 1 FROM v3.work_editions e WHERE e.out_condition_id = c.id AND e.status = 'active')
            OR c.name ~ '出版の(許諾|再許諾)')
       AND (v_work = '' OR w.title LIKE '%' || v_work || '%')
       AND (v_party = '' OR p.name LIKE '%' || v_party || '%')
     ORDER BY w.title NULLS LAST, c.condition_no NULLS LAST, c.id
  LOOP
    plan := plan || format(E'\n■ %s　%s（%s）', COALESCE(r.condition_no, '#' || r.id::text), left(r.name, 60), COALESCE(r.party_name, '—'));
    IF r.n_paid > 0 AND NOT v_force THEN
      plan := plan || format(E'\n    止めました：入金の割り当てが %s 件あります（入金と作者への支払の画面が辿る）。確かめてから force=1 を付けてください', r.n_paid);
      n_stop := n_stop + 1; CONTINUE;
    END IF;
    UPDATE v3.conditions
       SET status = 'void', notes = concat_ws(E'\n', NULLIF(notes, ''), '無効化：出版の OUT 条件を持たない運用に切り替え（版元は作者の条件の「版元」で持つ）'),
           updated_at = now()
     WHERE id = r.id;
    INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
    VALUES ('sql:void-pub-out', 'condition.void', 'condition', r.id,
            jsonb_build_object('mode', 'sql_fix', 'reason', '出版の OUT 条件を持たない運用に切り替え', 'conditionNo', r.condition_no, 'was', r.status));
    n_void := n_void + 1;
    plan := plan || E'\n    無効にする'
      || CASE WHEN r.n_reports > 0 THEN format('（作者の報告 %s 件がこの条件を指しています。報告はそのまま）', r.n_reports) ELSE '' END
      || CASE WHEN r.n_events > 0 THEN format('（この条件の実績 %s 件はそのまま）', r.n_events) ELSE '' END
      || CASE WHEN r.n_docs > 0 THEN format('（決定した文書 %s 件に載っています。文書は変わりません）', r.n_docs) ELSE '' END
      || CASE WHEN r.n_paid > 0 THEN format('（入金の割り当て %s 件はそのまま）', r.n_paid) ELSE '' END;
  END LOOP;

  plan := format('出版の OUT 条件：無効にする %s 本・止めた %s 本%s', n_void, n_stop, CASE WHEN plan = '' THEN E'\n  （直すものはありません）' ELSE plan END);
  IF dry THEN
    RAISE EXCEPTION USING MESSAGE = E'お試し：書き込みは取り消しました（write=1 を付けると書き込みます）。\n' || plan;
  END IF;
  RAISE WARNING E'書き込みました。\n%', plan;
END
$fix$;
