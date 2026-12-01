-- =====================================================================
-- 230_order_supersedes.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   既存の発注書から発注台帳を起こして、新しい書式で出し直す（是正。ARC-PO-2026-0091 など）。
--     ・v3.orders.supersedes_document_id … 差し替え元の発注書（文書）。第 1 版の紙に
--       「本発注書は、◯年◯月◯日付け発注書（発注番号 ◯◯）の内容を改めて明示し、これに代わるものです。」と書く
--     ・同じ発注書から台帳を二重に起こさない（無効でない台帳で 1 つ）
--   あわせて、発注の種類（v3.orders.kind）を持つ：standard 通常／director 外部ディレクターへの発注
--     （紙の題を「発注書（外部ディレクター業務）」にし、外部ディレクターの業務の範囲と固定の文言を明細の下に書く）
--
--   何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/230_order_supersedes.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate でも当たる）
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;
SET LOCAL search_path = v3, public;

ALTER TABLE v3.orders ADD COLUMN IF NOT EXISTS supersedes_document_id bigint REFERENCES v3.documents(id);
COMMENT ON COLUMN v3.orders.supersedes_document_id IS
  '差し替え元の発注書（既存の発注書から起こした台帳。第 1 版に「改めて明示し、これに代わる」旨を書く）。230';
ALTER TABLE v3.orders ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'standard';
ALTER TABLE v3.orders DROP CONSTRAINT IF EXISTS orders_kind_chk;
ALTER TABLE v3.orders ADD CONSTRAINT orders_kind_chk CHECK (kind IN ('standard', 'director'));
COMMENT ON COLUMN v3.orders.kind IS '発注の種類：standard 通常／director 外部ディレクターへの発注（紙の題と業務の範囲の節が変わる）。230';

CREATE UNIQUE INDEX IF NOT EXISTS orders_supersedes_uq
  ON v3.orders (supersedes_document_id) WHERE supersedes_document_id IS NOT NULL AND state <> 'void';

COMMIT;
