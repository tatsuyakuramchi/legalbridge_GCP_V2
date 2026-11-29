-- =====================================================================
-- 221_share_via_counterparty.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   取り分の行ごとに「許諾者経由で払う」を持たせる（condition_shares.via_counterparty）。
--
--   当社から各人へ直接払う（distribution = direct）取り分のうち、この印の付いた行は、その人に
--   計算書・支払を出さず、条件の相手先（許諾者）の計算書・支払に乗せる。許諾者が受け取って、
--   その人に分配する。
--     例：許諾者 DucQrews（15%）・著者 高沢（15%）・編集 ハーベストバレー（1%）で、ハーベストバレーの分だけ
--         DucQrews から払う → ハーベストバレーの行に印。DucQrews の計算書は 15% + 1%、高沢には当社から 15%。
--   許諾者から分配（distribution = representative）の条件は、もともと全員が許諾者経由なので印は使わない。
--
--   足すだけ（既定 false で、いまの取り分の動きは変わらない）。何度流しても同じ結果。
--   ローカルは docker compose run --rm ops sql /v3/221_share_via_counterparty.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate でも当たる）
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

ALTER TABLE v3.condition_shares ADD COLUMN IF NOT EXISTS via_counterparty boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN v3.condition_shares.via_counterparty IS
  '許諾者経由で払う取り分。当社からこの人に計算書・支払を出さず、条件の相手先（許諾者）の分に乗せる。direct の条件だけで意味を持つ。221';

COMMIT;
