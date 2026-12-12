-- =====================================================================
-- 272_tasks_in_matters.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   案件台帳の片付け（docs/v3-matter-task-unification.md §5.3・段 4）。
--   271 で、案件に属さない作業（デイリータスク）はすべて軽微な案件に入った。アプリも受け付けた
--   時点で軽微な案件を立ててから作業を作る。なので作業は必ず案件の中にある：
--     v3.tasks.matter_id を NOT NULL にする
--     v3.tasks_owner_chk（案件か依頼のどちらか）を外す。NOT NULL で足りる
--     tasks_daily_idx（matter_id IS NULL の部分索引）を、依頼から起こした作業の索引に替える
--
--   271 のあと、古いアプリが案件の無い作業を作っていたら止まる。そのときは 271 をもう一度流す
--   （冪等。残った作業に軽微な案件を立てる）。
--   何度流しても同じ結果。catchup_schema.sql にも入っている。戻すときは 272_tasks_in_matters_rollback.sql。
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;
SET LOCAL search_path = v3, public;

DO $m272$
DECLARE n bigint;
BEGIN
  SELECT count(*) INTO n FROM v3.tasks WHERE matter_id IS NULL;
  IF n > 0 THEN
    RAISE EXCEPTION '案件に入っていない作業が % 件あります。先に 271_matter_ledger.sql をもう一度流してください', n;
  END IF;
END $m272$;

ALTER TABLE v3.tasks ALTER COLUMN matter_id SET NOT NULL;
ALTER TABLE v3.tasks DROP CONSTRAINT IF EXISTS tasks_owner_chk;
DROP INDEX IF EXISTS v3.tasks_daily_idx;
CREATE INDEX IF NOT EXISTS tasks_request_status_idx ON v3.tasks (status, due_at) WHERE request_id IS NOT NULL;

COMMIT;
