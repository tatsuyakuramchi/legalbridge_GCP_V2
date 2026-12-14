-- 277_late_interest_kind.sql を戻す（遅延損害金の条件明細が残っていると戻せない。先に無効化・削除すること）。
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = v3, public;
ALTER TABLE v3.conditions DROP CONSTRAINT IF EXISTS conditions_kind_check;
ALTER TABLE v3.conditions ADD CONSTRAINT conditions_kind_check
  CHECK (kind IN ('license', 'product', 'service', 'expense', 'fee'));
COMMIT;
