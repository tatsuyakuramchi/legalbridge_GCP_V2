-- =====================================================================
-- 226_order_ledger.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   業務委託の発注台帳（docs/v3-outsourcing-orders.md §4）。
--     発注を 1 通の文書ではなく台帳で持ち、欄の値・未定事項・経過・発行した版を積み上げる。
--     どの段階でも、その時点の台帳から発注書を出せる（暫定版・発注書・補充・変更）。
--
--   ・v3.orders        … 台帳（発注番号は台帳を作った時点で採番する）
--   ・v3.order_fields  … 欄の値と状態（発注全体の欄は condition_id が NULL、明細の行の欄は条件）
--   ・v3.order_events  … 経過（提出・確定・延長・変更の求め・校了・みなし受領など）。消さずに void
--   ・v3.order_lines   … 台帳の明細の行（条件）と並び順
--   ・v3.documents に台帳・版の番号・版の種別・発行時の台帳の写しを足す
--
--   いずれも行を消さない（取引記録の保存。003_grants で DELETE を外す）。ただし未発行の台帳の
--   明細の行（order_lines）は外せるようにする（発行前の組み立て）。
--
--   何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/226_order_ledger.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate でも当たる）
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;
SET LOCAL search_path = v3, public;

CREATE TABLE IF NOT EXISTS v3.orders (
  id                  bigserial PRIMARY KEY,
  order_no            text NOT NULL UNIQUE,
  title               text NOT NULL,
  matter_id           bigint REFERENCES v3.matters(id),
  counterparty_id     bigint REFERENCES v3.parties(id),
  agreement_id        bigint REFERENCES v3.agreements(id),
  -- evolving 仕様を固めながら進める／fixed 仕様が決まっている（未定の欄は出さない）
  style               text NOT NULL DEFAULT 'evolving' CHECK (style IN ('evolving', 'fixed')),
  -- drafting 未発行／active 発行済み・進行中／closed 支払まで済み／void 無効
  state               text NOT NULL DEFAULT 'drafting' CHECK (state IN ('drafting', 'active', 'closed', 'void')),
  contact_email       text,
  -- 発注者の担当者（社員）。紙の発注者欄の担当（STAFF_*）と、仕様の確定・校了の通知をする人。
  contact_staff_id    bigint REFERENCES v3.staff(id),
  director_party_id   bigint REFERENCES v3.parties(id),
  director_rule       text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          text,
  updated_at          timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE v3.orders ADD COLUMN IF NOT EXISTS contact_staff_id bigint REFERENCES v3.staff(id);
COMMENT ON TABLE v3.orders IS
  '業務委託の発注台帳（226）。台帳が正本で、発注書はその時点の写し。docs/v3-outsourcing-orders.md §4.1';
CREATE INDEX IF NOT EXISTS orders_matter_idx ON v3.orders (matter_id);
CREATE INDEX IF NOT EXISTS orders_counterparty_idx ON v3.orders (counterparty_id);

CREATE TABLE IF NOT EXISTS v3.order_lines (
  order_id      bigint NOT NULL REFERENCES v3.orders(id),
  condition_id  bigint NOT NULL REFERENCES v3.conditions(id),
  line_no       integer NOT NULL,
  added_at      timestamptz NOT NULL DEFAULT now(),
  added_by      text,
  PRIMARY KEY (order_id, condition_id)
);
COMMENT ON TABLE v3.order_lines IS '台帳の明細の行（条件）と並び順（226）。';

CREATE TABLE IF NOT EXISTS v3.order_fields (
  id              bigserial PRIMARY KEY,
  order_id        bigint NOT NULL REFERENCES v3.orders(id),
  -- 明細の行の欄なら条件。発注全体の欄なら NULL。
  condition_id    bigint REFERENCES v3.conditions(id),
  field_key       text NOT NULL,
  -- set 値あり／open 未定（理由と予定日が必須）／blank 任意で空
  state           text NOT NULL CHECK (state IN ('set', 'open', 'blank')),
  value           jsonb,
  source          text NOT NULL DEFAULT 'manual' CHECK (source IN ('auto', 'suggested', 'manual', 'computed')),
  reason          text,
  due_on          date,
  extended_count  integer NOT NULL DEFAULT 0,
  extension_log   jsonb NOT NULL DEFAULT '[]'::jsonb,
  confirm_basis   jsonb,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      text,
  CHECK (state <> 'open' OR (reason IS NOT NULL AND btrim(reason) <> '' AND due_on IS NOT NULL))
);
COMMENT ON TABLE v3.order_fields IS
  '台帳の欄の値と状態（226）。未定（open）は理由と予定日が必須（取適法 4 条の当初の明示）。';
CREATE UNIQUE INDEX IF NOT EXISTS order_fields_uq
  ON v3.order_fields (order_id, COALESCE(condition_id, 0), field_key);

CREATE TABLE IF NOT EXISTS v3.order_events (
  id               bigserial PRIMARY KEY,
  order_id         bigint NOT NULL REFERENCES v3.orders(id),
  condition_id     bigint REFERENCES v3.conditions(id),
  event_type       text NOT NULL CHECK (event_type IN (
                     'submission', 'confirm', 'extend', 'change_request', 'consult_request',
                     'final_notice', 'deemed_receipt', 'issue', 'note')),
  occurred_on      date NOT NULL,
  actor_email      text,
  via              text NOT NULL DEFAULT 'legal' CHECK (via IN ('biz_page', 'legal', 'mail', 'job')),
  mail_message_id  text,
  detail           jsonb NOT NULL DEFAULT '{}'::jsonb,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'void')),
  created_at       timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE v3.order_events IS '台帳の経過（226）。誤記録は void にする（消さない）。';
CREATE INDEX IF NOT EXISTS order_events_order_idx ON v3.order_events (order_id, occurred_on);

ALTER TABLE v3.documents ADD COLUMN IF NOT EXISTS order_id bigint REFERENCES v3.orders(id);
ALTER TABLE v3.documents ADD COLUMN IF NOT EXISTS revision_no integer;
ALTER TABLE v3.documents ADD COLUMN IF NOT EXISTS revision_kind text;
ALTER TABLE v3.documents ADD COLUMN IF NOT EXISTS order_snapshot jsonb;
ALTER TABLE v3.documents DROP CONSTRAINT IF EXISTS documents_revision_kind_chk;
ALTER TABLE v3.documents ADD CONSTRAINT documents_revision_kind_chk
  CHECK (revision_kind IS NULL OR revision_kind IN ('initial', 'supplement', 'change'));
CREATE UNIQUE INDEX IF NOT EXISTS documents_order_revision_uq
  ON v3.documents (order_id, revision_no) WHERE order_id IS NOT NULL AND status <> 'void';
COMMENT ON COLUMN v3.documents.order_snapshot IS
  '発行した時点の台帳の写し（order_fields の全行と明細の行）。次の発行で補充・変更を判定する相手（226）。';

COMMIT;
