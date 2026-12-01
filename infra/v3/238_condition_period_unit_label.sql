-- =====================================================================
-- 238_condition_period_unit_label.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   定期払いの単位を自由な言葉で持てるようにする（2026-12-01）。
--     ・v3.conditions.period_unit_label … 単位の呼び名（週・四半期・1開催・1シーズン など）。
--       237 の period_unit（month／half_year／day／range）は回の立て方と計算の仕方、こちらは紙に出す呼び名。
--       入れてあれば、検収書・役務提供完了通知書・発注書の根拠に「1週あたり ¥50,000（期間）」と出す
--       （apps/legalbridge-v3/src/server/documents/calc-basis.ts・po-sheet.ts）。空なら今までどおり。
--
--   足すだけ。何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/238_condition_period_unit_label.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate・ops upgrade でも当たる）
--   Cloud SQL Studio では、先頭が \ の 2 行を消して貼る。
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS period_unit_label text;
COMMENT ON COLUMN v3.conditions.period_unit_label IS
  '定期払いの単位の呼び名（週・四半期・1開催 など。自由な言葉）。紙の根拠の行に出す。238';

COMMIT;
