-- 276_matter_trading.sql を戻す（CHECK を 275 の形に。期間終了で完了した案件は根拠を空にする。状態はそのまま）。
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = v3, public;
UPDATE v3.matters SET settlement = NULL WHERE settlement = 'ended';
ALTER TABLE v3.matters DROP CONSTRAINT IF EXISTS matters_settlement_chk;
ALTER TABLE v3.matters ADD CONSTRAINT matters_settlement_chk
  CHECK (settlement IS NULL OR settlement IN ('paid', 'continuing'));
COMMIT;
