-- =====================================================================
-- 247_periodic_line_settings.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   定期払い（月次）の画面（取引管理 › 定期払い）で、条件ごとに持つ「紙に出す品目名の型」と「行の並び」。
--     ・series_id … 条件の系列（改訂しても同じ。COALESCE(series_id, id)）。版が変わっても設定は引き継がれる
--     ・item_template … 検収書・役務提供完了通知書の「品目・成果物」に出す名前の型。{品目名}・{年}・{月}・{期間} が使える
--                       例：{品目名}（{年}年{月}月ご依頼分）。空なら条件明細の名前のまま
--     ・sort_order … 同じ相手先の 1 通の中での行の並び（小さいほど上）。相手の請求書の並びに合わせる
--
--   足すだけ。何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/247_periodic_line_settings.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate・ops upgrade でも当たる）
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

CREATE TABLE IF NOT EXISTS v3.periodic_line_settings (
  series_id     bigint PRIMARY KEY,
  item_template text,
  sort_order    integer,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    text
);
COMMENT ON TABLE v3.periodic_line_settings IS
  '定期払い（月次）：条件の系列ごとの、紙に出す品目名の型と行の並び。247';

COMMIT;
