-- =====================================================================
-- 224_statement_fee_credit.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   計算書に「制作報酬の充当」（statements.fee_credit）を持たせる。
--
--   初版の利用許諾料を兼ねる制作報酬（A-077。許諾料の扱い in_lieu）の発注では、発注書で払った
--   制作報酬（仮計算額）を、初版の計算書 1 回だけ利用許諾料から差し引き、上回った差額だけを
--   利用許諾料として払う（docs/v3-outsourcing-orders.md）。差し引いた額をここに残す。
--   前払保証（ag_offset）とは別の列にする。AG は実績の deductions で累積の消化を数えるが、
--   制作報酬の充当は初版の 1 回だけで、持ち越さない。
--
--   足すだけ（既定 0 で、いまの計算書は変わらない）。何度流しても同じ結果。
--   ローカルは docker compose run --rm ops sql /v3/224_statement_fee_credit.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate でも当たる）
--   アプリ（計算書の確定）はこの列に書くので、アプリより先に流す。
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

ALTER TABLE v3.statements ADD COLUMN IF NOT EXISTS fee_credit bigint NOT NULL DEFAULT 0;
COMMENT ON COLUMN v3.statements.fee_credit IS
  '制作報酬の充当（最小通貨単位）。初版の利用許諾料を兼ねる制作報酬の発注で、初版の計算書 1 回だけ差し引いた額。ag_offset とは別。224';

COMMIT;
