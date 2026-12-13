-- 273_matter_origin_request.sql を戻す（274 を流していたら戻せない。274 は戻せない）。
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = v3, public;
UPDATE v3.tasks SET task_type = NULL WHERE task_type = 'request';
DROP INDEX IF EXISTS v3.matters_origin_request_uidx;
ALTER TABLE v3.matters DROP COLUMN IF EXISTS origin_request_id;
COMMIT;
