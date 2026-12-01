-- =====================================================================
-- 235_event_pay_due_on.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   実績（報告）に「支払期日」を持たせる。実績マップ（docs/royalty-map.md）で入れる。
--     ・v3.condition_events.pay_due_on … 作者へ払う期日（事業部の依頼の「デザイナーに振込期日」）。
--       計算書の支払予定日（PAYMENT_DATE）は 明細の行の支払日 → 実績に立つ支払の期日 → この支払期日 → 締めの支払日
--       → 発生日からの既定 の順で決まる。空なら今までどおり。
--
--   足すだけ。何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/235_event_pay_due_on.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate・ops upgrade でも当たる）
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

ALTER TABLE v3.condition_events ADD COLUMN IF NOT EXISTS pay_due_on date;
COMMENT ON COLUMN v3.condition_events.pay_due_on IS
  '支払期日（作者へ払う期日。実績マップで入れる）。計算書の支払予定日の既定になる（締めの支払日より先）。235';

COMMIT;
