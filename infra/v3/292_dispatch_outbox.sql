-- =====================================================================
-- 外部送信のoutbox。外部副作用と監査DB記録の間で二重送信しないための永続claim。
--
-- 何度流しても同じ結果。catchup_schema.sql から実行する。
-- 送信内容そのもの・添付バイナリは保存しない。照合に必要な宛先・件名・
-- 本文ハッシュ・添付メタデータのみを request_summary に残す。
-- =====================================================================

CREATE TABLE IF NOT EXISTS v3.dispatch_outbox (
  id                  bigserial PRIMARY KEY,
  idempotency_key     text NOT NULL UNIQUE,
  request_fingerprint text NOT NULL,
  channel             text NOT NULL
                      CHECK (channel IN ('slack', 'gmail', 'cloudsign', 'backlog')),
  target_type         text NOT NULL,
  target_id           bigint NOT NULL,
  actor               text NOT NULL,
  recipient           text NOT NULL,
  subject              text,
  request_summary     jsonb NOT NULL DEFAULT '{}'::jsonb,
  status              text NOT NULL DEFAULT 'sending'
                      CHECK (status IN ('sending', 'sent', 'draft', 'unknown', 'retryable')),
  attempt_count       integer NOT NULL DEFAULT 1 CHECK (attempt_count > 0),
  claimed_at          timestamptz NOT NULL DEFAULT now(),
  completed_at        timestamptz,
  external_id         text,
  thread_ref          text,
  last_error          text,
  resolved_at         timestamptz,
  resolved_by         text,
  resolution          text CHECK (resolution IN ('sent', 'draft', 'not_sent')),
  resolution_reason   text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'retryable' OR resolution = 'not_sent'),
  CHECK (status NOT IN ('sent', 'draft') OR external_id IS NOT NULL)
);

COMMENT ON TABLE v3.dispatch_outbox IS
  '外部送信の冪等claimと結果照合。sending/unknownは自動再送禁止。retryableは人が未送信を確認した後だけ。';
COMMENT ON COLUMN v3.dispatch_outbox.request_fingerprint IS
  '宛先・本文・件名・参加者・添付の内容ハッシュ。送信本文や添付バイナリ自体は保存しない。';
COMMENT ON COLUMN v3.dispatch_outbox.request_summary IS
  '外部側照合に必要な最小メタデータ。宛先・件名・本文ハッシュ・添付名/型/サイズのみ。';
COMMENT ON COLUMN v3.dispatch_outbox.status IS
  'sendingは送信権確保済み。unknownは受理有無不明。いずれも自動再送しない。retryableは未送信を人が確認した状態。';

CREATE INDEX IF NOT EXISTS dispatch_outbox_unresolved_idx
  ON v3.dispatch_outbox (created_at, id)
  WHERE status IN ('sending', 'unknown');
CREATE INDEX IF NOT EXISTS dispatch_outbox_target_idx
  ON v3.dispatch_outbox (target_type, target_id, created_at DESC);
CREATE INDEX IF NOT EXISTS dispatch_outbox_external_idx
  ON v3.dispatch_outbox (channel, external_id)
  WHERE external_id IS NOT NULL;
