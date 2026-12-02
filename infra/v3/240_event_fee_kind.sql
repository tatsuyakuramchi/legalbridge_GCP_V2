-- =====================================================================
-- 240_event_fee_kind.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   実績（報告）に「名目」を持たせる。許諾料の計算書（docs/royalty-map.md）で入れる。
--     ・v3.condition_events.fee_kind … royalty（ロイヤリティ。期間・製造ごとの報告）／advance（アドバンス。初回などの前払い）。
--       空はこれまでの実績（名目なし）。
--       時限式の条件でも、初回のアドバンスのように期間に結ばない許諾料がある。アドバンスは締め（期間）に結ばず、
--       後のロイヤリティから差し引かない（保証金として別建てで払う）。
--       計算書の但し書きに出る（ロイヤリティ（2026年7〜9月分）／初回アドバンス）。
--
--   足すだけ。何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/240_event_fee_kind.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate・ops upgrade でも当たる）
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS fee_kind text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'condition_events_fee_kind_ck') THEN
    ALTER TABLE v3.condition_events ADD CONSTRAINT condition_events_fee_kind_ck
      CHECK (fee_kind IS NULL OR fee_kind IN ('royalty', 'advance'));
  END IF;
END $$;
COMMENT ON COLUMN v3.condition_events.fee_kind IS
  '名目。royalty=ロイヤリティ（期間・製造ごとの報告）／advance=アドバンス（初回などの前払い。期間に結ばない）。空は名目なし。240';

COMMIT;
