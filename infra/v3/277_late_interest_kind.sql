-- =====================================================================
-- 277_late_interest_kind.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   条件明細の種類に 遅延損害金（late_interest）を足す。
--     支払が期日に遅れた分の遅延損害金を、検収書（支払通知）の行として足して清算する。
--     決定すると、行が遅延損害金の条件明細になり、実績と支払が立つ（経費と同じ流れ）。
--     消費税はかけず（tax_category = exempt）、源泉徴収もしない。
--     経費（立替金）と会計の科目が違うので、種類を分ける。
--   アプリの配備の前に流してよい（CHECK を広げるだけ）。何度流しても同じ結果。catchup_schema.sql にも入っている。
--   戻すときは 277_late_interest_kind_rollback.sql。
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;
SET LOCAL search_path = v3, public;

ALTER TABLE v3.conditions DROP CONSTRAINT IF EXISTS conditions_kind_check;
ALTER TABLE v3.conditions ADD CONSTRAINT conditions_kind_check
  CHECK (kind IN ('license', 'product', 'service', 'expense', 'fee', 'late_interest'));

COMMIT;
