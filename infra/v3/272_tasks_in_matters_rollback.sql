-- 272_tasks_in_matters.sql を戻す。作業の matter_id を空にできる形に戻す（271 を戻す前に流す）。
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = v3, public;
ALTER TABLE v3.tasks ALTER COLUMN matter_id DROP NOT NULL;
DO $r272$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.tasks'::regclass AND conname = 'tasks_owner_chk') THEN
    ALTER TABLE v3.tasks ADD CONSTRAINT tasks_owner_chk CHECK (matter_id IS NOT NULL OR request_id IS NOT NULL);
  END IF;
END $r272$;
DROP INDEX IF EXISTS v3.tasks_request_status_idx;
CREATE INDEX IF NOT EXISTS tasks_daily_idx ON v3.tasks (status, due_at) WHERE matter_id IS NULL;
COMMIT;
