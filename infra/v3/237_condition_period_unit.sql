-- =====================================================================
-- 237_condition_period_unit.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   定期払いの単位を条件に持たせる（2026-12-01）。
--     ・v3.conditions.period_unit … month（何か月ごと。空も同じ）／half_year（半期）／
--       day（日額。回の額は 日額 × 暦の日数）／range（任意の区間。区間ごとに 1 回）
--       検収書・役務提供完了通知書の根拠の行（「日額 ¥30,000 × 20日」「◯〜◯ の分」）がこれを読む
--       （apps/legalbridge-v3/src/server/documents/calc-basis.ts）。回ごとの区間は予定明細・実績の
--       役務提供期間（service_from・service_to）が持っている。空なら今までどおり。
--
--   足すだけ。何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/237_condition_period_unit.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate・ops upgrade でも当たる）
--   Cloud SQL Studio では、先頭が \ の 2 行を消して貼る。
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS period_unit text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'v3.conditions'::regclass AND conname = 'conditions_period_unit_chk') THEN
    ALTER TABLE v3.conditions ADD CONSTRAINT conditions_period_unit_chk
      CHECK (period_unit IS NULL OR period_unit IN ('month', 'half_year', 'day', 'range'));
  END IF;
END $$;
COMMENT ON COLUMN v3.conditions.period_unit IS
  '定期払いの単位。month=何か月ごと（空も同じ）／half_year=半期／day=日額 × 暦の日数／range=任意の区間。237';

COMMIT;
