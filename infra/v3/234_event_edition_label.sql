-- =====================================================================
-- 234_event_edition_label.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   実績（報告）に「版名」を持たせる。実績マップ（docs/royalty-map.md）で入れる。
--     ・v3.condition_events.edition_label … 言語でなく IP・仕様で分かれる版の名前（OEM で受託している「FF版」など）。
--       利用許諾計算書の製品名に出る（作品名 ＋ 版名。言語版なら「英語版（北米）」）。空なら出さない。
--
--   足すだけ。何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/234_event_edition_label.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate・ops upgrade でも当たる）
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS edition_label text;
COMMENT ON COLUMN v3.condition_events.edition_label IS
  '版名（言語でなく IP・仕様で分かれる版。OEM の「FF版」など）。計算書の製品名に出る。234';

COMMIT;
