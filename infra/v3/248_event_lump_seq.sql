-- =====================================================================
-- 248_event_lump_seq.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   出版の台帳（作品 › 出版の台帳。docs/royalty-ledger.md §12）で、一括払い（244）の回を
--   「実績にする」ときの印。
--     v3.condition_events.lump_seq … 一括の何回目の実績か（pub_lump_installments.seq）。空はふつうの実績（報告）。
--   一括の回の実績は、料率を掛けず・前払い（AG）も差し引かず、回の金額をそのまま計算書に載せる
--   （royalty/statement-service.ts）。同じ条件の系列で、同じ回の生きた実績は 1 件だけ（台帳が止める）。
--
--   足すだけ。何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/248_event_lump_seq.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate・ops upgrade でも当たる）
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS lump_seq integer;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'condition_events_lump_seq_ck') THEN
    ALTER TABLE v3.condition_events ADD CONSTRAINT condition_events_lump_seq_ck
      CHECK (lump_seq IS NULL OR lump_seq >= 1);
  END IF;
END $$;
COMMENT ON COLUMN v3.condition_events.lump_seq IS
  '出版の一括払い（244）の何回目の実績か。空はふつうの実績（報告）。料率・前払いの差し引きを掛けず回の金額をそのまま払う。248';
CREATE INDEX IF NOT EXISTS condition_events_lump_idx
  ON v3.condition_events (condition_id, lump_seq) WHERE lump_seq IS NOT NULL;

COMMIT;

-- 確かめ：列がある
SELECT count(*) AS lump_seq_column
  FROM information_schema.columns
 WHERE table_schema = 'v3' AND table_name = 'condition_events' AND column_name = 'lump_seq';
