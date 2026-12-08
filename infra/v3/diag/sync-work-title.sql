-- =====================================================================
-- 作品名を直したあとに古いまま残った条件名（作品名｜取引モデル）を、今の作品名に揃える（お試しが既定）
--
--   作品名を変えても条件名は変わらなかった（2026-12 まで。以後は作品名を変えると揃う。docs/navigation.md §14）。
--   例：CL-2026-00470「ＴＲＰＧルールブック　ケダモノオペラ｜紙出版」→ 作品名は「ケダモノオペラ」。
--   条件書の一覧は、条件名が「作品名｜…」で始まらないと条件名を対象出版物名に出すので、古い名前が紙に出ていた。
--
--   対象：作品に繋がった条件で、名前が規則どおり（…｜取引モデル。取引モデルは 紙出版・電子出版・再許諾（紙）・
--         再許諾（電子）・翻訳版再許諾（…）・自社製造・自社販売・自社製造・他社販売・再許諾、うしろに（相手）が付いてもよい）
--         なのに、先頭の作品名の部分が今の作品名と違うもの。状態は問わない（支払済み・改訂前の版も揃える）。
--   すること：
--     1. 条件名の先頭（最初の ｜ の前）を今の作品名にする。版は立てない（名前は金額に関わらない）。監査 condition.rename。
--     2. 下書きの条件書の一覧（manual_inputs.pub_titles）で、その作品の条件に繋がった行の
--        原著作物名が古い作品名なら今の作品名に、対象出版物名が直す前の条件名なら空に。監査 document.title_sync。
--   しないこと：決定済みの文書（紙はそのまま。直すなら訂正版。訂正版の一覧の原著作物名は今の作品名で出る）。
--               人が付けた名前（規則の形でない名前）。
--
--   ★ 使い方（ファイルは書き換えない）
--     本番（Cloud Shell の psql。リポジトリの最上位で）：
--       お試し： psql -f infra/v3/diag/sync-work-title.sql
--       書き込む：psql -v write=1 -f infra/v3/diag/sync-work-title.sql
--     ローカル（infra\local）：docker compose run --rm ops sql /v3/diag/sync-work-title.sql [write=1]
--     絞るとき：no=条件番号（その条件の作品だけ。例 no=CL-2026-00470）、work=作品名の一部。どちらも任意。
--     何度流しても同じ（2 回目以降は 0 件）。
-- =====================================================================

\pset pager off
\if :{?no}
\else
  \set no ''
\endif
\if :{?work}
\else
  \set work ''
\endif
\if :{?write}
\else
  \set write 0
\endif
SELECT set_config('fix.no', :'no', false) AS 条件番号, set_config('fix.work', :'work', false) AS 作品,
       set_config('fix.write', :'write', false) AS 書き込む;

DO $fix$
DECLARE
  dry     boolean := current_setting('fix.write') NOT IN ('1', 'true', 'yes');
  v_no    text := btrim(current_setting('fix.no'));
  v_work  text := btrim(current_setting('fix.work'));
  n_cond  int := 0;
  n_doc   int := 0;
  r       record;
  d       record;
  v_rows  jsonb;
  plan    text := '';
  dplan   text := '';
BEGIN
  DROP TABLE IF EXISTS pg_temp.swt;
  CREATE TEMP TABLE swt ON COMMIT DROP AS
    SELECT c.id, c.condition_no, c.name, c.status, c.work_id, btrim(w.title) AS title,
           split_part(c.name, '｜', 1) AS old_title,
           btrim(w.title) || substr(c.name, length(split_part(c.name, '｜', 1)) + 1) AS new_name
      FROM v3.conditions c
      JOIN v3.works w ON w.id = c.work_id
     WHERE position('｜' IN c.name) > 0
       AND split_part(c.name, '｜', 1) <> btrim(w.title)
       AND btrim(w.title) <> ''
       -- 規則どおりの名前（最後の ｜ のうしろが取引モデル。うしろに（相手）が付いてもよい）。
       AND regexp_replace(c.name, '^.*｜', '') ~ '^(翻訳版)?(紙出版|電子出版|再許諾（紙）|再許諾（電子）|自社製造・自社販売|自社製造・他社販売|再許諾)(（.*）)?$'
       AND (v_no = '' OR c.work_id = (SELECT x.work_id FROM v3.conditions x WHERE x.condition_no = v_no LIMIT 1))
       AND (v_work = '' OR w.title ILIKE '%' || v_work || '%' OR split_part(c.name, '｜', 1) ILIKE '%' || v_work || '%');

  IF v_no <> '' AND NOT EXISTS (SELECT 1 FROM v3.conditions WHERE condition_no = v_no) THEN
    RAISE EXCEPTION '条件番号 % が見つかりません', v_no;
  END IF;

  -- 1. 条件名。
  FOR r IN SELECT * FROM swt ORDER BY title, condition_no NULLS LAST, id
  LOOP
    UPDATE v3.conditions SET name = r.new_name, updated_at = now() WHERE id = r.id;
    INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
    VALUES ('sql:sync-work-title', 'condition.rename', 'condition', r.id,
            jsonb_build_object('from', r.name, 'to', r.new_name, 'via', 'sql_fix', 'workId', r.work_id,
                               'reason', '作品名を直したあとに古いまま残った条件名を、今の作品名に揃える'));
    n_cond := n_cond + 1;
    plan := plan || format(E'\n■ %s（%s）\n    %s\n  → %s', COALESCE(r.condition_no, '#' || r.id::text), r.status, r.name, r.new_name);
  END LOOP;

  -- 2. 下書きの条件書の一覧の行。
  FOR d IN
    SELECT doc.id, doc.document_no, doc.manual_inputs -> 'pub_titles' AS rows
      FROM v3.documents doc
     WHERE doc.status = 'draft' AND jsonb_typeof(doc.manual_inputs -> 'pub_titles') = 'array'
       AND EXISTS (SELECT 1 FROM v3.document_conditions dc JOIN swt s ON s.work_id = (SELECT c.work_id FROM v3.conditions c WHERE c.id = dc.condition_id)
                    WHERE dc.document_id = doc.id)
     ORDER BY doc.id
  LOOP
    SELECT jsonb_agg(
             CASE WHEN m.work_id IS NULL THEN e.row
                  ELSE e.row
                       || CASE WHEN btrim(COALESCE(e.row ->> 'title', '')) IN (SELECT s.old_title FROM swt s WHERE s.work_id = m.work_id)
                               THEN jsonb_build_object('title', m.title) ELSE '{}'::jsonb END
                       || CASE WHEN btrim(COALESCE(e.row ->> 'item_name', '')) IN (SELECT s.old_title FROM swt s WHERE s.work_id = m.work_id)
                               THEN jsonb_build_object('item_name', m.title) ELSE '{}'::jsonb END
                       || CASE WHEN btrim(COALESCE(e.row ->> 'edition', '')) IN (SELECT s.name FROM swt s WHERE s.work_id = m.work_id)
                               THEN jsonb_build_object('edition', '') ELSE '{}'::jsonb END
             END ORDER BY e.ord)
      INTO v_rows
      FROM jsonb_array_elements(d.rows) WITH ORDINALITY AS e(row, ord)
      LEFT JOIN LATERAL (
        -- 行が繋がっている条件（紙・電子・翻訳版・condition_ids）のうち、名前を揃える作品のもの。
        SELECT s.work_id, s.title FROM swt s JOIN v3.conditions c ON c.work_id = s.work_id
         WHERE c.id::text IN (e.row ->> 'print_condition_id', e.row ->> 'digital_condition_id',
                              e.row ->> 'trans_print_condition_id', e.row ->> 'trans_digital_condition_id')
            OR (jsonb_typeof(e.row -> 'condition_ids') = 'array'
                AND c.id::text IN (SELECT jsonb_array_elements_text(e.row -> 'condition_ids')))
         LIMIT 1
      ) m ON true;
    IF v_rows IS NOT NULL AND v_rows <> d.rows THEN
      UPDATE v3.documents SET manual_inputs = jsonb_set(manual_inputs, '{pub_titles}', v_rows) WHERE id = d.id;
      INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
      VALUES ('sql:sync-work-title', 'document.title_sync', 'document', d.id,
              jsonb_build_object('via', 'sql_fix', 'reason', '作品名を直したあとに古いまま残った一覧の作品名を揃える'));
      n_doc := n_doc + 1;
      dplan := dplan || format(E'\n□ 下書き #%s %s', d.id, COALESCE(d.document_no, ''));
    END IF;
  END LOOP;

  plan := format('1. 条件名を今の作品名に揃える：%s 本%s', n_cond, CASE WHEN plan = '' THEN E'\n  （直すものはありません）' ELSE plan END)
       || format(E'\n\n2. 下書きの条件書の一覧の行を揃える：%s 件%s', n_doc, CASE WHEN dplan = '' THEN E'\n  （直すものはありません）' ELSE dplan END);
  IF dry THEN
    RAISE EXCEPTION USING MESSAGE = E'お試し：書き込みは取り消しました（write=1 を付けると書き込みます）。\n' || plan;
  END IF;
  RAISE NOTICE E'書き込みました。\n%', plan;
END
$fix$;
