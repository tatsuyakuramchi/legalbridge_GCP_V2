-- =====================================================================
-- 228_order_mail_candidates.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   メールの CC から拾った、発注台帳への「提出の候補」（docs/v3-outsourcing-orders.md §8.2）。
--     ・件名・本文に台帳の発注番号（版の枝番 -v2 などを含む）があり、社外から、添付かリンクのあるメール
--     ・人が確かめて「提出として記録」すると、台帳の経過に submission（via = mail）を書く。自動で提出・受領にはしない
--     ・見送ったものも残す（state = dismissed）。同じメールから二度は作らない（mail_message_id で一意）
--
--   何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/228_order_mail_candidates.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate でも当たる）
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;
SET LOCAL search_path = v3, public;

CREATE TABLE IF NOT EXISTS v3.order_mail_candidates (
  id                 bigserial PRIMARY KEY,
  order_id           bigint NOT NULL REFERENCES v3.orders(id),
  mail_message_id    text NOT NULL UNIQUE,
  thread_id          text,
  from_email         text,
  from_name          text,
  subject            text NOT NULL DEFAULT '',
  -- 本文の頭（確かめる人が読む分だけ）
  excerpt            text NOT NULL DEFAULT '',
  received_at        timestamptz,
  -- 添付の一覧（[{filename, mimeType}]）と本文のリンク（["https://..."]）
  attachments        jsonb NOT NULL DEFAULT '[]'::jsonb,
  links              jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- 件名・本文に品目名が 1 つだけ出てきたときの当て推量（記録するときに人が選び直せる）
  guess_condition_id bigint REFERENCES v3.conditions(id),
  -- pending 確かめ待ち／accepted 提出として記録した／dismissed 見送った
  state              text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'accepted', 'dismissed')),
  event_id           bigint REFERENCES v3.order_events(id),
  decided_by         text,
  decided_at         timestamptz,
  decided_note       text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (state <> 'accepted' OR event_id IS NOT NULL)
);
COMMENT ON TABLE v3.order_mail_candidates IS
  'メールの CC から拾った発注台帳への提出の候補（228）。人が確かめて経過の提出にする。docs/v3-outsourcing-orders.md §8.2';
CREATE INDEX IF NOT EXISTS order_mail_candidates_order_idx ON v3.order_mail_candidates (order_id, state, created_at DESC);

COMMIT;
