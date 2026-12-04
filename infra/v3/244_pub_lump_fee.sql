-- =====================================================================
-- 244_pub_lump_fee.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   出版（紙・電子）の作者の条件に「一括払い」を持たせる。紙・電子の条件ごとに、許諾料の払い方を選ぶ。
--     v3.conditions.pub_fee_mode
--       royalty        … ロイヤリティだけ（これまでどおり。空も同じ）
--       lump           … 一括だけ（計算方式は定額。flat_amount＝一括の合計）
--       lump_advance   … 一括＋ロイヤリティ。一括はロイヤリティの前払い（ag_amount＝一括の合計。計算書で差し引く）
--       lump_separate  … 一括＋ロイヤリティ。別建て（一括とロイヤリティの両方を払う）
--     v3.pub_lump_installments … 一括の回（1 回でも複数回でも）
--       amount   … 金額（条件の通貨の最小単位。円ならそのまま円）
--       pay_rule … after_release＝刊行日（電子は配信開始予定日）を含む月の翌月末日／on_date＝pay_on の期日
--   出版等利用許諾条件書の一覧・第４条・第５条に出る（documents/pub-lump.ts）。
--
--   足すだけ。何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/244_pub_lump_fee.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate・ops upgrade でも当たる）
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS pub_fee_mode text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conditions_pub_fee_mode_ck') THEN
    ALTER TABLE v3.conditions ADD CONSTRAINT conditions_pub_fee_mode_ck
      CHECK (pub_fee_mode IS NULL OR pub_fee_mode IN ('royalty', 'lump', 'lump_advance', 'lump_separate'));
  END IF;
END $$;
COMMENT ON COLUMN v3.conditions.pub_fee_mode IS
  '出版の許諾料の払い方。royalty／lump（一括）／lump_advance（一括＋ロイヤリティ。一括は前払い）／lump_separate（一括＋ロイヤリティ。別建て）。空は royalty。244';

CREATE TABLE IF NOT EXISTS v3.pub_lump_installments (
  id           bigserial PRIMARY KEY,
  condition_id bigint NOT NULL REFERENCES v3.conditions(id),
  seq          integer NOT NULL CHECK (seq >= 1),
  amount       bigint NOT NULL CHECK (amount > 0),
  pay_rule     text NOT NULL CHECK (pay_rule IN ('after_release', 'on_date')),
  pay_on       date,
  created_by   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (pay_rule <> 'on_date' OR pay_on IS NOT NULL),
  UNIQUE (condition_id, seq)
);
COMMENT ON TABLE v3.pub_lump_installments IS
  '出版の条件の一括払いの回（金額・支払時期）。after_release＝刊行日（電子は配信開始予定日）を含む月の翌月末日／on_date＝pay_on。244';
GRANT SELECT, INSERT, UPDATE, DELETE ON v3.pub_lump_installments TO legalbridge_v3_runtime;
GRANT USAGE, SELECT ON SEQUENCE v3.pub_lump_installments_id_seq TO legalbridge_v3_runtime;

COMMIT;

-- 確かめ：列と表がある
SELECT (SELECT count(*) FROM information_schema.columns
          WHERE table_schema = 'v3' AND table_name = 'conditions' AND column_name = 'pub_fee_mode') = 1 AS 払い方の列,
       to_regclass('v3.pub_lump_installments') AS 一括の回の表;
