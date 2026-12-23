-- =====================================================================
-- 289_order_intl.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   発注台帳から、海外向け（英文）の発注書を出せるようにする（2026-12-23）。docs/v3-outsourcing-orders.md の「海外向け（英文）の発注書を台帳から出す」。
--     ・v3.orders.intl … 海外向けの台帳。紙は英文の発注書（ひな形 intl_purchase_order の r7。290 で登録）で出る。
--       台帳の欄・未定の事項・経過・補充と変更の判定は国内と同じ。
--   これまで海外向けの発注書は、一括作成か文書作成の画面からしか作れず、台帳（未定の事項・版の管理）に載らなかった。
--
--   足すだけ。何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/289_order_intl.sql
--   （catchup_schema.sql から読むので、デプロイの migrate・ops upgrade でも当たる）
--   Cloud SQL Studio では、先頭が \ の 2 行を消して貼る。
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

ALTER TABLE v3.orders ADD COLUMN IF NOT EXISTS intl boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN v3.orders.intl IS '海外向けの台帳（紙は英文の発注書 intl_purchase_order で出す）。289';

COMMIT;
