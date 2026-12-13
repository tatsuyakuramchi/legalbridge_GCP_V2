-- =====================================================================
-- 276_matter_trading.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   案件の段階（受付・準備中・締結待ち・取引中・完了・中止）と支払の札（docs/v3-matter-task-unification.md §13）。
--     継続の支払がある案件は「完了・継続」にせず「取引中」のまま置き、契約期間が終わって
--     完了にする。v3.matters.settlement に ended（期間終了）を足す。
--     これまで台帳の点検が「完了・継続」にした案件（done_by = system:matter-settlement）は、
--     作業中に戻す（段階は取引中になる）。人が完了にした案件は触らない。
--   段階・札は保存しない（アプリが導く。matters/phase.ts・matters/money-watch.ts）。
--   アプリの配備の前に流してよい（continuing は CHECK に残す）。何度流しても同じ結果。catchup_schema.sql にも入っている。
--   戻すときは 276_matter_trading_rollback.sql。
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;
SET LOCAL search_path = v3, public;

ALTER TABLE v3.matters DROP CONSTRAINT IF EXISTS matters_settlement_chk;
ALTER TABLE v3.matters ADD CONSTRAINT matters_settlement_chk
  CHECK (settlement IS NULL OR settlement IN ('paid', 'ended', 'continuing'));
COMMENT ON COLUMN v3.matters.settlement IS
  '台帳から決まって完了した根拠（paid 支払完了 / ended 契約期間終了）。人が完了にした案件は空。'
  'continuing は 275 の頃の「完了・継続」の名残（276 で取引中に戻した）。275・276';

-- 「完了・継続」にしていた案件を取引中（作業中）に戻す。
WITH back AS (
  UPDATE v3.matters SET status = 'open', settlement = NULL, closed_at = NULL, done_at = NULL, done_by = NULL,
         updated_at = now()
   WHERE status = 'done' AND settlement = 'continuing' AND done_by = 'system:matter-settlement'
  RETURNING id
)
INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
SELECT 'system:matter-settlement', 'matter.unsettle', 'matter', back.id,
       jsonb_build_object('reason', '276 継続は取引中に置く')
  FROM back;

COMMIT;

\echo '--- 案件の決着（ended を含む CHECK が 1、完了・継続のまま残った自動完了が 0 であること） ---'
SELECT (SELECT count(*) FROM pg_constraint
         WHERE conrelid = 'v3.matters'::regclass AND conname = 'matters_settlement_chk'
           AND pg_get_constraintdef(oid) LIKE '%ended%') AS check_ended,
       (SELECT count(*) FROM v3.matters
         WHERE status = 'done' AND settlement = 'continuing' AND done_by = 'system:matter-settlement') AS 残り;
