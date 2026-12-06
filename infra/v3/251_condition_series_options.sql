-- =====================================================================
-- 251_condition_series_options.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   条件の系列（改訂しても同じ。COALESCE(series_id, id)）ごとに持つ選択。
--     ・revenue_initial_offset … レベニューシェア（業務委託の料率の行）で、初回の算定からイニシャル（固定額）を
--       差し引くか。既定は差し引く（2026-12-01 の決定）。過去の発注書で「固定額＋業績連動」を別々に払う約束の条件は
--       false にする（初回から算定した報酬の全額を払う。発注書の支払期日の文言も変わる）
--
--   足すだけ。何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/251_condition_series_options.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate・ops upgrade でも当たる）
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

CREATE TABLE IF NOT EXISTS v3.condition_series_options (
  series_id              bigint PRIMARY KEY,
  revenue_initial_offset boolean NOT NULL DEFAULT true,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  updated_by             text
);
COMMENT ON TABLE v3.condition_series_options IS
  '条件の系列ごとの選択（レベニューシェアで初回の算定からイニシャルを差し引くか など）。251';

COMMIT;
