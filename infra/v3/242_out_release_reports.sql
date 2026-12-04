-- =====================================================================
-- 242_out_release_reports.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   許諾先（OUT 条件）からの「発売前の報告」。翻訳版などを現地の出版社に再許諾したとき、相手方が発売前に
--   知らせてくる内容（V5 基本契約 第10条2項「発売予定日、予定部数・数量および販売地域の概要を甲に通知する」）。
--     brand_name        … 現地の出版社のブランド名（レーベル）。出版社そのものは OUT 条件の相手先
--     territory         … 販売対象地域（空なら OUT 条件の地域）
--     first_print_qty   … 初回製造予定数
--     retail_price      … 現地での販売価格（price_currency の単位。小数 2 桁まで）
--     price_currency    … 販売価格の通貨（USD・EUR・KRW・CNY・TWD など。空なら OUT 条件の通貨）
--     release_on        … 発売予定日
--     edition_label     … 版の名前（初版・新装版など。1 つの OUT 条件に版ごとの報告が並ぶ）
--     reported_on       … 報告を受けた日
--   利用許諾料計算書の「詳細書類」（別紙。文書の欄でオン・オフ）が、印税率・算定条件（OUT 条件）と合わせて出す。
--
--   足すだけ。何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/242_out_release_reports.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate・ops upgrade でも当たる）
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

CREATE TABLE IF NOT EXISTS v3.out_release_reports (
  id               bigserial PRIMARY KEY,
  condition_id     bigint NOT NULL REFERENCES v3.conditions(id),
  edition_label    text,
  brand_name       text,
  territory        text,
  first_print_qty  bigint CHECK (first_print_qty IS NULL OR first_print_qty >= 0),
  retail_price     numeric(14, 2) CHECK (retail_price IS NULL OR retail_price >= 0),
  price_currency   text,
  release_on       date,
  reported_on      date,
  note             text,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'void')),
  created_by       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS out_release_reports_condition_idx ON v3.out_release_reports (condition_id) WHERE status = 'active';
COMMENT ON TABLE v3.out_release_reports IS
  '許諾先（OUT 条件）からの発売前の報告（ブランド名・販売対象地域・初回製造予定数・現地の販売価格と通貨・発売予定日）。利用許諾料計算書の詳細書類に出る。242';
GRANT SELECT, INSERT, UPDATE, DELETE ON v3.out_release_reports TO legalbridge_v3_runtime;
GRANT USAGE, SELECT ON SEQUENCE v3.out_release_reports_id_seq TO legalbridge_v3_runtime;

COMMIT;

-- 確かめ：表がある
SELECT to_regclass('v3.out_release_reports') AS out_release_reports;
