-- =====================================================================
-- 275_matter_settlement.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   案件の完了を台帳から導く（docs/v3-matter-task-unification.md §12）。
--     v3.matters.settlement … 台帳から決まって完了した根拠。paid＝支払完了 / continuing＝継続
--                             （回が続く支払が残っていて、契約は締結済み）。人が完了にした案件は空
--   完了にするのはアプリ（matters/settlement-service.ts。日次の点検と、支払を済みにしたとき）。
--   列を足すだけなので、アプリの配備の前に流してよい。何度流しても同じ結果。catchup_schema.sql にも入っている。
--   戻すときは 275_matter_settlement_rollback.sql。
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;
SET LOCAL search_path = v3, public;

ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS settlement text;
DO $m275$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.matters'::regclass AND conname = 'matters_settlement_chk') THEN
    ALTER TABLE v3.matters ADD CONSTRAINT matters_settlement_chk
      CHECK (settlement IS NULL OR settlement IN ('paid', 'continuing'));
  END IF;
END $m275$;
COMMENT ON COLUMN v3.matters.settlement IS
  '台帳から決まって完了した根拠（paid 支払完了 / continuing 継続）。人が完了にした案件は空。275';
CREATE INDEX IF NOT EXISTS matters_continuing_idx ON v3.matters (id) WHERE settlement = 'continuing';

COMMIT;

\echo '--- 案件の決着（列 1・CHECK 1 で 2 であること） ---'
SELECT (SELECT count(*) FROM information_schema.columns
         WHERE table_schema = 'v3' AND table_name = 'matters' AND column_name = 'settlement')
     + (SELECT count(*) FROM pg_constraint
         WHERE conrelid = 'v3.matters'::regclass AND conname = 'matters_settlement_chk') AS 列とCHECK;
