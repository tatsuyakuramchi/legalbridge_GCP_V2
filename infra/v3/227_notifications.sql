-- =====================================================================
-- 227_notifications.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   アプリの中の通知（画面の上の鈴）。発注台帳のアラート（jobs/order-alert.ts）が書く。
--     ・v3.notifications       … 通知 1 件。宛先は 人（recipient_email）か、法務の全員（audience = 'legal'）
--     ・v3.notification_reads  … 誰が読んだか（法務の全員宛ての通知も、人ごとに既読を持つ）
--   同じ知らせを二度書かない（idempotency_key で一意）。通知は消さない（既読にするだけ）。
--   メールは自動では送らない。通知に下書き（mail）を付け、法務が通知から「送信」を押して送る（mail_sent_at・mail_sent_by）。
--
--   何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/227_notifications.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate でも当たる）
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;
SET LOCAL search_path = v3, public;

CREATE TABLE IF NOT EXISTS v3.notifications (
  id               bigserial PRIMARY KEY,
  -- user：recipient_email の人だけ／legal：法務（legal・admin）の全員
  audience         text NOT NULL CHECK (audience IN ('user', 'legal')),
  recipient_email  text,
  kind             text NOT NULL,
  title            text NOT NULL,
  body             text NOT NULL DEFAULT '',
  -- 画面の行き先（{"view": "orders", "id": 12} など）
  link             jsonb,
  idempotency_key  text NOT NULL UNIQUE,
  -- 送るメールの下書き（{"to": [...], "cc": [...], "subject", "body", "orderId"}）。送るのは人（通知の「送信」）
  mail             jsonb,
  mail_sent_at     timestamptz,
  mail_sent_by     text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (audience <> 'user' OR recipient_email IS NOT NULL)
);
COMMENT ON TABLE v3.notifications IS 'アプリの中の通知（画面の鈴）。発注台帳のアラートなどが書く（227）。';
-- 先に 227 を当てた環境にも下書きの列を足す。
ALTER TABLE v3.notifications ADD COLUMN IF NOT EXISTS mail jsonb;
ALTER TABLE v3.notifications ADD COLUMN IF NOT EXISTS mail_sent_at timestamptz;
ALTER TABLE v3.notifications ADD COLUMN IF NOT EXISTS mail_sent_by text;
CREATE INDEX IF NOT EXISTS notifications_recipient_idx ON v3.notifications (lower(recipient_email), created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_audience_idx ON v3.notifications (audience, created_at DESC);

CREATE TABLE IF NOT EXISTS v3.notification_reads (
  notification_id  bigint NOT NULL REFERENCES v3.notifications(id),
  reader_email     text NOT NULL,
  read_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (notification_id, reader_email)
);
COMMENT ON TABLE v3.notification_reads IS '通知を誰が読んだか（227）。';

COMMIT;
