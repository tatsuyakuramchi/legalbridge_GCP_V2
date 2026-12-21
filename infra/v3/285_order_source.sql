-- =====================================================================
-- 285_order_source.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   外の道具（GAS の発注書ツール）が発行した発注を、発注台帳に取り込めるようにする（2026-12-21）。
--   docs/v3-po-ledger.md。
--     ・v3.orders.source_system    … どこから来たか（gas_po_ledger）。空はアプリで作った台帳
--     ・v3.orders.source_url       … 発行した発注書（PDF）のリンク
--     ・v3.orders.source_revision  … 取り込んだ版（GAS の台帳の「版」）。版が上がったときだけ明細を入れ直す
--     ・v3.orders.source_state     … 取り込んだときの GAS の状態（発行済・業務完了・取消）
--     ・v3.order_lines.source_key  … GAS の明細の「鍵」（品目を版をまたいで追う）
--   外から来た台帳は、アプリからは発行しない（紙は GAS が出している）。
--
--   足すだけ。何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/285_order_source.sql
--   （catchup_schema.sql から読むので、デプロイの migrate・ops upgrade でも当たる）
--   Cloud SQL Studio では、先頭が \ の 2 行を消して貼る。
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

ALTER TABLE v3.orders ADD COLUMN IF NOT EXISTS source_system text;
ALTER TABLE v3.orders ADD COLUMN IF NOT EXISTS source_url text;
ALTER TABLE v3.orders ADD COLUMN IF NOT EXISTS source_revision integer;
ALTER TABLE v3.orders ADD COLUMN IF NOT EXISTS source_state text;
ALTER TABLE v3.order_lines ADD COLUMN IF NOT EXISTS source_key text;
COMMENT ON COLUMN v3.orders.source_system IS '外の道具から取り込んだ台帳の出どころ（gas_po_ledger）。空はアプリで作った台帳。285';
COMMENT ON COLUMN v3.orders.source_url IS '外で発行した発注書（PDF）のリンク。285';
COMMENT ON COLUMN v3.orders.source_revision IS '取り込んだ版（外の台帳の版）。285';
COMMENT ON COLUMN v3.orders.source_state IS '取り込んだときの外の台帳の状態。285';
COMMENT ON COLUMN v3.order_lines.source_key IS '外の台帳の明細の鍵（品目を版をまたいで追う）。285';

COMMIT;
