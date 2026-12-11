-- 270_condition_settlements.sql を戻す。清算済みの線は消える（調整の実績・清算金の支払は残る）。
\set ON_ERROR_STOP on
BEGIN;
DROP TABLE IF EXISTS v3.condition_settlements;
COMMIT;
