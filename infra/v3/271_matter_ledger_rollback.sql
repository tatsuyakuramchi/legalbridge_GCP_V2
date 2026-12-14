-- 271_matter_ledger.sql を戻す（272 を流していたら、先に 272_tasks_in_matters_rollback.sql）。移行で起こした軽微な案件を消し、デイリータスクを案件の無い作業に戻す。
-- 271 のあとに受け付けた軽微な案件（from_task_id が空）は通常の案件として残る（scale 列が消えるため）。
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = v3, public;
UPDATE v3.intake_requests r SET matter_id = NULL, updated_at = now()
  FROM v3.matters m WHERE m.id = r.matter_id AND m.from_task_id IS NOT NULL AND r.handling = 'direct';
UPDATE v3.tasks t SET matter_id = NULL, updated_at = now()
  FROM v3.matters m WHERE m.id = t.matter_id AND m.from_task_id = t.id;
DELETE FROM v3.matter_communications c USING v3.matters m WHERE m.id = c.matter_id AND m.from_task_id IS NOT NULL;
DELETE FROM v3.matter_links l USING v3.matters m WHERE m.id = l.matter_id AND m.from_task_id IS NOT NULL;
DELETE FROM v3.matters WHERE from_task_id IS NOT NULL;
UPDATE v3.matters SET status = 'open' WHERE status = 'todo';
ALTER TABLE v3.matters DROP CONSTRAINT IF EXISTS matters_status_chk;
ALTER TABLE v3.matters ADD CONSTRAINT matters_status_chk
  CHECK (status IN ('open', 'waiting', 'blocked', 'done', 'canceled'));
ALTER TABLE v3.matters DROP CONSTRAINT IF EXISTS matters_scale_chk;
ALTER TABLE v3.matters DROP CONSTRAINT IF EXISTS matters_purpose_chk;
DROP INDEX IF EXISTS v3.matters_scale_status_idx;
ALTER TABLE v3.matters DROP COLUMN IF EXISTS from_task_id;
ALTER TABLE v3.matters DROP COLUMN IF EXISTS done_by;
ALTER TABLE v3.matters DROP COLUMN IF EXISTS done_at;
ALTER TABLE v3.matters DROP COLUMN IF EXISTS purpose;
ALTER TABLE v3.matters DROP COLUMN IF EXISTS scale;
COMMIT;
