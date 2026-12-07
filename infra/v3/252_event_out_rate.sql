-- =====================================================================
-- 252_event_out_rate.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   実績（報告）に「再許諾先との料率」を持たせる。許諾料の計算書（ボードゲーム）で入れる。
--     ・v3.condition_events.out_rate_ppm … 再許諾の受領額を「MSRP × 料率 × 個数」で出したときの料率
--       （再許諾先＝OUT 条件の料率。百万分率の整数）。そのとき単価（unit_amount）は MSRP、個数（quantity）は
--       販売個数、受領額（gross_amount）は MSRP × 料率 ×（個数 − 非加算）を四捨五入した額。
--       作者への許諾料は 受領額 × 作者（IN）の料率。空なら今までどおり（受領額か 基準価格 × 個数）。
--
--   足すだけ。何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/252_event_out_rate.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate・ops upgrade でも当たる）
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS out_rate_ppm integer;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.condition_events'::regclass AND conname = 'condition_events_out_rate_ppm_chk') THEN
    ALTER TABLE v3.condition_events ADD CONSTRAINT condition_events_out_rate_ppm_chk
      CHECK (out_rate_ppm IS NULL OR out_rate_ppm BETWEEN 1 AND 1000000);
  END IF;
END $$;
COMMENT ON COLUMN v3.condition_events.out_rate_ppm IS
  '再許諾の受領額を MSRP × 料率 × 個数 で出したときの、再許諾先（OUT 条件）との料率（百万分率）。単価＝MSRP。252';

COMMIT;
