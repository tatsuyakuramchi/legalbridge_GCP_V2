-- 275_matter_settlement.sql を戻す（台帳から完了にした根拠が消える。案件の状態はそのまま）。
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = v3, public;
DROP INDEX IF EXISTS v3.matters_continuing_idx;
ALTER TABLE v3.matters DROP CONSTRAINT IF EXISTS matters_settlement_chk;
ALTER TABLE v3.matters DROP COLUMN IF EXISTS settlement;
COMMIT;
