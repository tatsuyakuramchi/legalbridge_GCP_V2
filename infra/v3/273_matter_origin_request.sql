-- =====================================================================
-- 273_matter_origin_request.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   案件台帳 段 5（docs/v3-matter-task-unification.md §11.3）。軽微な案件の仕組みを
--   依頼・作業の列から案件の列に移す。この 273 は足すだけ（古い列はそのまま。274 で落とす）。
--     v3.matters.origin_request_id … この案件を起こした依頼（軽微な案件は必ず持つ）。
--                                     tasks.request_id の代わり
--     v3.tasks.task_type = 'request' … 依頼から起こした作業（案件の状態と揃える作業）の印
--     v3.matters.purpose            … 軽微な案件の種別。tasks.purpose の代わり（空なら写す）
--   依頼に繋いだ条件・文書・回（intake_request_links）は依頼の原票として残す。案件は
--   origin_request_id を通して読む。
--
--   何度流しても同じ結果。catchup_schema.sql にも入っている。戻すときは 273_matter_origin_request_rollback.sql。
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;
SET LOCAL search_path = v3, public;

ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS origin_request_id bigint REFERENCES v3.intake_requests(id);
CREATE UNIQUE INDEX IF NOT EXISTS matters_origin_request_uidx
  ON v3.matters (origin_request_id) WHERE origin_request_id IS NOT NULL;
COMMENT ON COLUMN v3.matters.origin_request_id IS
  'この案件を起こした依頼（受付箱の原票）。軽微な案件は必ず持つ。依頼に繋いだ条件・文書はこの依頼から読む。273';

-- 274 の前（tasks.request_id がある間）だけ写す。
DO $m273$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'v3' AND table_name = 'tasks' AND column_name = 'request_id') THEN
    -- 依頼から起こした作業の印。
    EXECUTE $q$UPDATE v3.tasks SET task_type = 'request'
                WHERE request_id IS NOT NULL AND task_type IS DISTINCT FROM 'request'$q$;
    -- 案件を起こした依頼：その案件にある依頼の作業が 1 つの依頼だけを指すとき。
    EXECUTE $q$
      UPDATE v3.matters m SET origin_request_id = x.request_id
        FROM (SELECT t.matter_id, min(t.request_id) AS request_id
                FROM v3.tasks t
               WHERE t.request_id IS NOT NULL
               GROUP BY t.matter_id
              HAVING count(DISTINCT t.request_id) = 1) x
       WHERE x.matter_id = m.id AND m.origin_request_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM v3.matters o WHERE o.origin_request_id = x.request_id)$q$;
    -- 種別：案件に無ければ依頼の作業から。
    EXECUTE $q$
      UPDATE v3.matters m SET purpose = t.purpose
        FROM v3.tasks t
       WHERE t.matter_id = m.id AND t.request_id = m.origin_request_id
         AND m.purpose IS NULL AND t.purpose IS NOT NULL$q$;
  END IF;
END $m273$;

COMMIT;

\echo '--- 軽微な案件で、起こした依頼が分からないもの（0 であること） ---'
SELECT count(*) AS 件数 FROM v3.matters
 WHERE scale = 'light' AND origin_request_id IS NULL AND status <> 'canceled';
