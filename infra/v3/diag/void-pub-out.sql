-- =====================================================================
-- 出版の OUT 条件（版元への出版の許諾・出版の再許諾）をまとめて無効にする（お試しが既定）
--
--   出版の条件はシンプルにする（2026-12）：版元は作者の条件（IN）の「版元」で持ち、版元への OUT 条件は持たない。
--   翻訳版（海外の出版社への再許諾）とグッズ等の二次著作物の条件は別の条件明細のまま残す（このファイルでは触らない）。
--
--   対象：取得でない（OUT）利用許諾の条件で、有効・予定・下書きのもの。利用形態が再許諾（sublicense）で、
--         次のどれかに当たるもの：媒体の範囲が紙・電子／刊行物が根拠にしている／名前に「出版の許諾」「出版の再許諾」。
--         ボードゲームの作品の条件・翻訳版の再許諾（種類が翻訳版、利用形態が出版の再許諾）は対象外。
--   すること：
--     1. 版元を写す：無効にする OUT の相手（版元）を、同じ作品の作者の出版（紙・電子）の条件の「版元」（対象の許諾先）に入れる。
--        版元が一律（空）の条件だけ。媒体が同じ（紙 → 紙出版、電子 → 電子出版）OUT の相手を使う（1 社に決まるときだけ。
--        2 社以上、またはその媒体の OUT が無ければ写さずに知らせる＝一律のまま）。規則どおりの条件名（…｜紙出版）なら（版元）を付ける。
--        同じ作品・同じ作者・同じ利用区分で、その版元向けの別の条件がもうあれば写さない（同じ条件の版どうしは見ない）。copy=0 で写さない。
--     2. 条件を無効にする（画面の「削除（無効化）」と同じ。行は残り、条件明細の画面から取り消せる）。
--     どちらも監査記録を残す。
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
--     copy=0 で版元を写さない（無効にするだけ）。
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
\if :{?copy}
\else
  \set copy 1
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
       set_config('fix.force', :'force', false) AS 入金があっても, set_config('fix.copy', :'copy', false) AS 版元を写す, set_config('fix.write', :'write', false) AS 書き込む;

DO $fix$
DECLARE
  dry     boolean := current_setting('fix.write') NOT IN ('1', 'true', 'yes');
  v_force boolean := current_setting('fix.force') IN ('1', 'true', 'yes');
  v_copy  boolean := current_setting('fix.copy') NOT IN ('0', 'false', 'no');
  v_work  text := btrim(current_setting('fix.work'));
  v_party text := btrim(current_setting('fix.party'));
  n_void  int := 0;
  n_stop  int := 0;
  n_copy  int := 0;
  n_skip  int := 0;
  r       record;
  ic      record;
  v_tid   bigint;
  v_tname text;
  v_cnt   int;
  v_dup   text;
  v_label text;
  v_name  text;
  plan    text := '';
  cplan   text := '';
BEGIN
  -- 対象の OUT 条件（媒体：範囲の媒体 → 刊行物の媒体 → 名前の「紙」「電子」。決まらなければ空）。
  DROP TABLE IF EXISTS pg_temp.vpo_out;
  CREATE TEMP TABLE vpo_out ON COMMIT DROP AS
    SELECT c.id, c.condition_no, c.name, c.status, c.work_id, c.counterparty_id AS party_id,
           w.title AS work_title, p.name AS party_name,
           COALESCE(
             (SELECT CASE WHEN count(DISTINCT s.code) = 1 THEN min(s.code) END FROM v3.condition_scopes s
               WHERE s.condition_id = c.id AND s.scope_type = 'media' AND s.code IN ('print', 'digital')),
             (SELECT CASE WHEN count(DISTINCT COALESCE(e.media, 'print')) = 1 THEN min(COALESCE(e.media, 'print')) END
                FROM v3.work_editions e WHERE e.out_condition_id = c.id AND e.status = 'active'),
             CASE WHEN c.name ~ '電子' AND c.name !~ '紙' THEN 'digital' WHEN c.name ~ '紙' AND c.name !~ '電子' THEN 'print' END
           ) AS media,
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
       AND (v_party = '' OR p.name LIKE '%' || v_party || '%');

  -- 1. 版元を写す（作者の出版の条件で、版元が一律のもの）。止める OUT（入金の割り当てあり）の相手も版元としては使う。
  IF v_copy THEN
    FOR ic IN
      SELECT c.id, c.condition_no, c.name, c.usage_type, c.work_id, c.counterparty_id, c.work_part_id, w.title AS work_title,
             COALESCE(c.series_id, c.id) AS series,
             CASE c.usage_type WHEN 'pub_print' THEN 'print' ELSE 'digital' END AS media
        FROM v3.conditions c JOIN v3.works w ON w.id = c.work_id
       WHERE c.direction = 'in' AND c.kind = 'license' AND c.usage_type IN ('pub_print', 'pub_digital')
         AND c.status IN ('active', 'scheduled') AND c.target_party_id IS NULL
         AND c.work_id IN (SELECT work_id FROM vpo_out WHERE work_id IS NOT NULL)
       ORDER BY w.title, c.usage_type, c.condition_no NULLS LAST, c.id
    LOOP
      -- 同じ媒体の OUT の相手（媒体の決まらない OUT も含む。前に流して無効にした OUT も数える＝流し直しても同じ結果）。
      -- その媒体の OUT が無ければ写さない（一律のまま。一律はどの版元の分にも効く）。
      SELECT count(DISTINCT o.party_id), min(o.party_id) INTO v_cnt, v_tid
        FROM (SELECT work_id, party_id, media FROM vpo_out
              UNION ALL
              SELECT x.work_id, x.counterparty_id,
                     CASE WHEN x.name ~ '電子' AND x.name !~ '紙' THEN 'digital' WHEN x.name ~ '紙' AND x.name !~ '電子' THEN 'print' END
                FROM v3.conditions x
               WHERE x.status = 'void' AND x.id IN (SELECT a.target_id FROM v3.audit_events a
                                                     WHERE a.actor = 'sql:void-pub-out' AND a.action = 'condition.void')) o
       WHERE o.work_id = ic.work_id AND (o.media = ic.media OR o.media IS NULL);
      IF v_cnt = 0 THEN
        cplan := cplan || format(E'\n□ %s　%s\n    写しません：%s の OUT 条件が無いので一律のまま（どの版元の分にも効きます。版元を決めるなら「まとめて直す」で）',
                                 COALESCE(ic.condition_no, '#' || ic.id::text), left(ic.name, 60), CASE ic.media WHEN 'print' THEN '紙' ELSE '電子' END);
        n_skip := n_skip + 1; CONTINUE;
      END IF;
      IF v_cnt <> 1 THEN
        cplan := cplan || format(E'\n□ %s　%s\n    写しません：OUT の相手が %s 社あり、版元が 1 社に決まりません（画面の「まとめて直す」で選んでください）',
                                 COALESCE(ic.condition_no, '#' || ic.id::text), left(ic.name, 60), v_cnt);
        n_skip := n_skip + 1; CONTINUE;
      END IF;
      SELECT name INTO v_tname FROM v3.parties WHERE id = v_tid;
      IF v_tid = ic.counterparty_id THEN
        cplan := cplan || format(E'\n□ %s　%s\n    写しません：版元（%s）が作者と同じです', COALESCE(ic.condition_no, '#' || ic.id::text), left(ic.name, 60), v_tname);
        n_skip := n_skip + 1; CONTINUE;
      END IF;
      SELECT string_agg(COALESCE(x.condition_no, '#' || x.id::text), '・') INTO v_dup
        FROM v3.conditions x
       WHERE COALESCE(x.series_id, x.id) <> ic.series AND x.work_id = ic.work_id AND x.counterparty_id = ic.counterparty_id
         AND x.direction = 'in' AND x.kind = 'license' AND x.usage_type = ic.usage_type
         AND x.work_part_id IS NOT DISTINCT FROM ic.work_part_id AND x.target_party_id = v_tid
         AND x.status IN ('active', 'scheduled', 'draft');
      IF v_dup IS NOT NULL THEN
        cplan := cplan || format(E'\n□ %s　%s\n    写しません：同じ作者で %s 向けの条件がもうあります（%s）',
                                 COALESCE(ic.condition_no, '#' || ic.id::text), left(ic.name, 60), v_tname, v_dup);
        n_skip := n_skip + 1; CONTINUE;
      END IF;
      v_label := CASE ic.usage_type WHEN 'pub_print' THEN '紙出版' ELSE '電子出版' END;
      v_name := CASE WHEN right(ic.name, length(v_label)) = v_label THEN ic.name || '（' || v_tname || '）' ELSE ic.name END;
      UPDATE v3.conditions SET target_party_id = v_tid, name = v_name, updated_at = now() WHERE id = ic.id;
      INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
      VALUES ('sql:void-pub-out', 'condition.update', 'condition', ic.id,
              jsonb_build_object('mode', 'sql_fix', 'patch', jsonb_build_object('targetPartyId', v_tid, 'name', v_name),
                                 'from', jsonb_build_object('targetPartyId', NULL, 'name', ic.name),
                                 'reason', '出版の OUT 条件の相手を、作者の条件の版元に写す'));
      n_copy := n_copy + 1;
      cplan := cplan || format(E'\n□ %s　%s\n    版元：一律 → %s', COALESCE(ic.condition_no, '#' || ic.id::text), left(ic.name, 60), v_tname)
                     || CASE WHEN v_name <> ic.name THEN '（条件名に版元を付けます）' ELSE '（条件名は変えません）' END;
    END LOOP;
  END IF;

  -- 2. OUT 条件を無効にする。
  FOR r IN SELECT * FROM vpo_out ORDER BY work_title NULLS LAST, condition_no NULLS LAST, id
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

  plan := CASE WHEN v_copy
            THEN format(E'1. 作者の出版の条件に版元を写す：%s 本・写さない %s 本%s\n\n', n_copy, n_skip,
                        CASE WHEN cplan = '' THEN E'\n  （版元が一律の条件はありません）' ELSE cplan END)
            ELSE E'1. 版元を写す：しません（copy=0）\n\n' END
       || format('2. 出版の OUT 条件：無効にする %s 本・止めた %s 本%s', n_void, n_stop, CASE WHEN plan = '' THEN E'\n  （直すものはありません）' ELSE plan END);
  IF dry THEN
    RAISE EXCEPTION USING MESSAGE = E'お試し：書き込みは取り消しました（write=1 を付けると書き込みます）。\n' || plan;
  END IF;
  RAISE WARNING E'書き込みました。\n%', plan;
END
$fix$;
