-- =====================================================================
-- 発注台帳まわりの一体型 SQL（Cloud SQL Studio 用）：224・226・227・228 ＋ 003 の権限の付け直し
--
--   このファイルは自動生成。直さないこと。直すのは元のファイルのほうで、そのあと
--     node infra/v3/tools/make-ledger-bundle-sql.mjs
--   で作り直す。
--
--   中身（この順に当てる。どれも何度流しても同じ結果）：
--     224 計算書の充当（statements.fee_credit）
--     226 発注台帳（orders・order_lines・order_fields・order_events、documents に版の列）
--     227 アプリの通知（notifications・notification_reads、メールの下書きの列）
--     228 メールから拾った提出の候補（order_mail_candidates。226 の表を使う）
--     230 既存の発注書から起こした台帳の差し替え元（orders.supersedes_document_id）
--     003 アプリのロール legalbridge_v3_runtime の権限の付け直し（新しい表に書込、台帳から削除を外す）
--         ※ 003 は本来 -v confirm_v3_grants=GRANT_V3_RUNTIME を求める。このファイルを貼って流すことがその確認にあたる。
--
--   前提：225（約款第2版）・223（発注書 r7）はこのファイルに入れていない（ひな形の中身なので別に流す）。
--   使い方：Cloud SQL Studio のエディタに全部貼って実行する。最後に確認の表が 1 つ出る。
--   psql が使えるなら、元のファイルを番号順に流し、003 は確認の変数を付けて流してもよい。
-- =====================================================================

-- ===================================================================== 224_statement_fee_credit.sql
-- =====================================================================
-- 224_statement_fee_credit.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   計算書に「制作報酬の充当」（statements.fee_credit）を持たせる。
--
--   初版の利用許諾料を兼ねる制作報酬（A-077。許諾料の扱い in_lieu）の発注では、発注書で払った
--   制作報酬（仮計算額）を、初版の計算書 1 回だけ利用許諾料から差し引き、上回った差額だけを
--   利用許諾料として払う（docs/v3-outsourcing-orders.md）。差し引いた額をここに残す。
--   前払保証（ag_offset）とは別の列にする。AG は実績の deductions で累積の消化を数えるが、
--   制作報酬の充当は初版の 1 回だけで、持ち越さない。
--
--   足すだけ（既定 0 で、いまの計算書は変わらない）。何度流しても同じ結果。
--   ローカルは docker compose run --rm ops sql /v3/224_statement_fee_credit.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate でも当たる）
--   アプリ（計算書の確定）はこの列に書くので、アプリより先に流す。
-- =====================================================================


BEGIN;

ALTER TABLE v3.statements ADD COLUMN IF NOT EXISTS fee_credit bigint NOT NULL DEFAULT 0;
COMMENT ON COLUMN v3.statements.fee_credit IS
  '制作報酬の充当（最小通貨単位）。初版の利用許諾料を兼ねる制作報酬の発注で、初版の計算書 1 回だけ差し引いた額。ag_offset とは別。224';

COMMIT;

-- ===================================================================== 226_order_ledger.sql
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

-- ===================================================================== 227_notifications.sql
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

-- ===================================================================== 228_order_mail_candidates.sql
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

-- ===================================================================== 230_order_supersedes.sql
-- =====================================================================
-- 230_order_supersedes.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   既存の発注書から発注台帳を起こして、新しい書式で出し直す（是正。ARC-PO-2026-0091 など）。
--     ・v3.orders.supersedes_document_id … 差し替え元の発注書（文書）。第 1 版の紙に
--       「本発注書は、◯年◯月◯日付け発注書（発注番号 ◯◯）の内容を改めて明示し、これに代わるものです。」と書く
--     ・同じ発注書から台帳を二重に起こさない（無効でない台帳で 1 つ）
--   あわせて、発注の種類（v3.orders.kind）を持つ：standard 通常／director 外部ディレクターへの発注
--     （紙の題を「発注書（外部ディレクター業務）」にし、外部ディレクターの業務の範囲と固定の文言を明細の下に書く）
--
--   何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/230_order_supersedes.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate でも当たる）
-- =====================================================================


BEGIN;
SET LOCAL search_path = v3, public;

ALTER TABLE v3.orders ADD COLUMN IF NOT EXISTS supersedes_document_id bigint REFERENCES v3.documents(id);
COMMENT ON COLUMN v3.orders.supersedes_document_id IS
  '差し替え元の発注書（既存の発注書から起こした台帳。第 1 版に「改めて明示し、これに代わる」旨を書く）。230';
ALTER TABLE v3.orders ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'standard';
ALTER TABLE v3.orders DROP CONSTRAINT IF EXISTS orders_kind_chk;
ALTER TABLE v3.orders ADD CONSTRAINT orders_kind_chk CHECK (kind IN ('standard', 'director'));
COMMENT ON COLUMN v3.orders.kind IS '発注の種類：standard 通常／director 外部ディレクターへの発注（紙の題と業務の範囲の節が変わる）。230';

CREATE UNIQUE INDEX IF NOT EXISTS orders_supersedes_uq
  ON v3.orders (supersedes_document_id) WHERE supersedes_document_id IS NOT NULL AND state <> 'void';

COMMIT;

-- ===================================================================== 003_grants.sql（権限を付け直す本体）
BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'legalbridge_v3_runtime') THEN
    RAISE EXCEPTION
      'role legalbridge_v3_runtime does not exist. Create it first with CREATE ROLE ... LOGIN PASSWORD.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'v3') THEN
    RAISE EXCEPTION 'schema v3 does not exist. Apply infra/v3/001_schema.sql first.';
  END IF;
END
$guard$;

-- ---------------------------------------------------------------------
-- 接続とスキーマ
-- ---------------------------------------------------------------------
DO $connect$ BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO legalbridge_v3_runtime', current_database());
END $connect$;
GRANT USAGE ON SCHEMA v3 TO legalbridge_v3_runtime;
-- public には USAGE すら与えない。誤って旧表を読み書きする経路を作らない。
REVOKE ALL ON SCHEMA public FROM legalbridge_v3_runtime;

-- ---------------------------------------------------------------------
-- 付与は「読み取りは全部、書込は実テーブルだけ」の順で行う。
-- ALL TABLES はビューも含むため、書込をまとめて付けるとビューにも付いてしまう。
-- ---------------------------------------------------------------------

-- 1. 読み取りは表もビューも一律。
GRANT SELECT ON ALL TABLES IN SCHEMA v3 TO legalbridge_v3_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA v3 TO legalbridge_v3_runtime;

-- 2. 書込は実テーブルだけに個別付与する（ビューは除く）。
DO $write$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'v3' LOOP
    EXECUTE format('GRANT INSERT, UPDATE, DELETE ON v3.%I TO legalbridge_v3_runtime', r.tablename);
  END LOOP;
END
$write$;

-- 3. ここから絞る。順序が大事で、これらは付与のあとに来る必要がある。

-- 監査は追記専用。書き換えも削除もさせない。
REVOKE UPDATE, DELETE, TRUNCATE ON v3.audit_events FROM legalbridge_v3_runtime;

-- 口座情報。支払通知書・請求書は振込先が無いと書類として成立しないので、
-- 読み取りを開ける（2026-09-08 の判断）。
--
-- 書き込みも開ける（2026-09-09 の判断）。移行してきた 2498 件のうち 460 件が
-- 口座番号か名義を欠いていて、そのままでは振り込めない（うち 383 件は名義だけ）。
-- V1 の元データがその形なので、直す先が要る。V1 側で直して移し直す道は、
-- V1 を止める前提と噛み合わない。
--
-- 漏れたときの被害が他の項目と桁違いなので、開ける範囲は最小にしてある。
--   - INSERT と UPDATE だけ。DELETE は与えない（行ごと消す操作は要らない。
--     使わない口座は各欄を空にする）
--   - 触れる経路は取引先の画面1つだけ。requireRole("admin","legal") の下に置く
--   - 変更は audit_events に残す（誰がいつどの取引先の口座を直したか）
-- AUTH_MODE=disabled のあいだは入れた人が全員 admin になる。IAP へ移すまでは、
-- 「アプリに入れる人＝口座を見て直せる人」であることを承知して運用する。
-- 閉じ直すときは REVOKE INSERT, UPDATE ON v3.party_bank_accounts。
REVOKE ALL ON v3.party_bank_accounts FROM legalbridge_v3_runtime;
GRANT SELECT, INSERT, UPDATE ON v3.party_bank_accounts TO legalbridge_v3_runtime;

-- 一括作成の束。結果を書き戻すので UPDATE は要る。消さない。
REVOKE DELETE, TRUNCATE ON v3.document_batches FROM legalbridge_v3_runtime;

-- やり取りの記録は証憑。追記だけで、書き換えも削除もさせない。
REVOKE UPDATE, DELETE, TRUNCATE ON v3.matter_communications FROM legalbridge_v3_runtime;

-- 定型文は消さない。使わなくなったものは is_active=false で一覧から外す
-- （貼った文面の出どころを後から辿れるようにしておく）。
REVOKE DELETE, TRUNCATE ON v3.text_snippets FROM legalbridge_v3_runtime;

-- 依頼の受付箱は消さない。対象外にしたものも受付箱に戻せるように残す（A-052）。
REVOKE DELETE, TRUNCATE ON v3.intake_requests FROM legalbridge_v3_runtime;

-- 稟議は消さない（取り下げは cancelled）。議案・役員・資料の記録も消さない（A-053〜055）。
-- 繋ぎ（ringi_links）と、丸ごと差し替える役職・株主構成は消せるままにする。
REVOKE DELETE, TRUNCATE ON v3.ringi FROM legalbridge_v3_runtime;
REVOKE DELETE, TRUNCATE ON v3.ringi_related_party FROM legalbridge_v3_runtime;
REVOKE DELETE, TRUNCATE ON v3.officers FROM legalbridge_v3_runtime;
REVOKE DELETE, TRUNCATE ON v3.requester_uploads FROM legalbridge_v3_runtime;

-- 発注台帳は消さない（取引記録の保存。経過は void、台帳は state=void）。
-- 未発行の台帳の明細の行（order_lines）は組み立て中に外せるので消せるままにする（226）。
DO $orders$
BEGIN
  IF to_regclass('v3.orders') IS NOT NULL THEN
    REVOKE DELETE, TRUNCATE ON v3.orders, v3.order_fields, v3.order_events FROM legalbridge_v3_runtime;
  END IF;
  -- メールから拾った提出の候補も消さない（見送りは state = dismissed。228）。
  IF to_regclass('v3.order_mail_candidates') IS NOT NULL THEN
    REVOKE DELETE, TRUNCATE ON v3.order_mail_candidates FROM legalbridge_v3_runtime;
  END IF;
END
$orders$;

-- archive スキーマ（202 で 190 の控えの表を移す置き場。手で作った退避の表もここに置く）には何も与えない。
-- アプリは archive を使わない。退避の表を作ったときに付いた権限が残っていても、ここで外す。
DO $archive$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'archive') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA archive FROM legalbridge_v3_runtime;
    REVOKE ALL ON ALL SEQUENCES IN SCHEMA archive FROM legalbridge_v3_runtime;
    REVOKE ALL ON SCHEMA archive FROM legalbridge_v3_runtime;
  END IF;
END
$archive$;

-- テンプレート本文は読み取りのみ。改訂は管理者の運用でやる（互換境界）。
REVOKE INSERT, UPDATE, DELETE ON v3.document_templates FROM legalbridge_v3_runtime;
REVOKE INSERT, UPDATE, DELETE ON v3.document_template_versions FROM legalbridge_v3_runtime;

-- TRUNCATE はどの表にも与えない。
DO $revoke$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'v3' LOOP
    EXECUTE format('REVOKE TRUNCATE ON v3.%I FROM legalbridge_v3_runtime', r.tablename);
  END LOOP;
END
$revoke$;

-- ビューは読むだけ。派生値の置き場であって書込先ではない。
--   002_views.sql を流し直すとビューが作り直されるので、既定権限が
--   付いてしまう経路がある。ここで必ず剥がす（003 を再実行すれば直る）。
DO $revoke_views$
DECLARE r record;
BEGIN
  FOR r IN SELECT viewname FROM pg_views WHERE schemaname = 'v3' LOOP
    EXECUTE format(
      'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON v3.%I FROM legalbridge_v3_runtime',
      r.viewname);
  END LOOP;
END
$revoke_views$;

-- 今後 001 に表を足したときのための既定。
--   SELECT だけにする。PostgreSQL の ON TABLES はビューにも効くため、
--   書込を既定に入れると 002 を流し直したビューに書込権限が付く。
--   表を足したときは 003 を流し直すこと（明示的な操作にする）。
ALTER DEFAULT PRIVILEGES IN SCHEMA v3
  GRANT SELECT ON TABLES TO legalbridge_v3_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA v3
  GRANT USAGE, SELECT ON SEQUENCES TO legalbridge_v3_runtime;

COMMIT;

-- =====================================================================
-- 確認（1 本の表に全部出る）。「結果」がすべて OK なら揃っている
-- =====================================================================
SELECT * FROM (
  SELECT 1 AS n, '224 statements.fee_credit' AS 項目,
         CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'v3'
                            AND table_name = 'statements' AND column_name = 'fee_credit') THEN 'OK' ELSE '無い' END AS 結果
  UNION ALL
  SELECT 2, '226 documents の版の列（order_id・revision_no・revision_kind・order_snapshot）',
         CASE WHEN (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'v3' AND table_name = 'documents'
                     AND column_name IN ('order_id', 'revision_no', 'revision_kind', 'order_snapshot')) = 4 THEN 'OK' ELSE '足りない' END
  UNION ALL
  SELECT 3, '227 notifications のメールの下書きの列（mail・mail_sent_at・mail_sent_by）',
         CASE WHEN (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'v3' AND table_name = 'notifications'
                     AND column_name IN ('mail', 'mail_sent_at', 'mail_sent_by')) = 3 THEN 'OK' ELSE '足りない' END
  UNION ALL
  SELECT 3 + row_number() OVER (ORDER BY t.name), '表 ' || t.name || '（書込' || CASE WHEN t.del THEN '・削除' ELSE '、削除なし' END || '）',
         CASE WHEN to_regclass('v3.' || t.name) IS NULL THEN '表が無い'
              WHEN NOT has_table_privilege('legalbridge_v3_runtime', 'v3.' || t.name, 'INSERT') THEN '書込の権限が無い（003 が当たっていない）'
              WHEN has_table_privilege('legalbridge_v3_runtime', 'v3.' || t.name, 'DELETE') <> t.del
                THEN CASE WHEN t.del THEN '削除の権限が無い' ELSE '削除の権限が付いている（003 が当たっていない）' END
              ELSE 'OK' END
    FROM (VALUES ('orders', false), ('order_lines', true), ('order_fields', false), ('order_events', false),
                 ('notifications', true), ('notification_reads', true), ('order_mail_candidates', false)) AS t(name, del)
  UNION ALL
  SELECT 10.5, '230 orders.supersedes_document_id・kind（差し替え元・外部ディレクター）',
         CASE WHEN (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'v3'
                     AND table_name = 'orders' AND column_name IN ('supersedes_document_id', 'kind')) = 2 THEN 'OK' ELSE '足りない' END
  UNION ALL
  SELECT 11, '225 約款第2版の部品（terms_spot_2026_r2）',
         CASE WHEN EXISTS (SELECT 1 FROM v3.document_templates WHERE template_key = 'terms_spot_2026_r2' AND current_version_id IS NOT NULL)
              THEN 'OK' ELSE '無い（225 を流す）' END
  UNION ALL
  SELECT 12, '223 発注書 r7（発注全体の事項・連絡の方法まで）',
         CASE WHEN EXISTS (SELECT 1 FROM v3.document_templates t JOIN v3.document_template_versions v ON v.id = t.current_version_id
                            WHERE t.template_key = 'purchase_order' AND strpos(v.html_source, 'data-layout="po-v3-2026-12r7"') > 0
                              AND strpos(v.html_source, 'po7.overall') > 0 AND strpos(v.html_source, 'po7.mail_rule') > 0)
              THEN 'OK' ELSE '古い（223 を流し直す）' END
  UNION ALL
  SELECT 20, '想定外の権限（v3 以外・TRUNCATE・ひな形の書込・監査の書換）',
         CASE WHEN EXISTS (SELECT 1 FROM information_schema.role_table_grants
                            WHERE grantee = 'legalbridge_v3_runtime'
                              AND (table_schema <> 'v3' OR privilege_type = 'TRUNCATE'
                                   OR (table_name IN ('document_templates', 'document_template_versions') AND privilege_type <> 'SELECT')
                                   OR (table_name = 'audit_events' AND privilege_type IN ('UPDATE', 'DELETE'))))
              THEN '有る（003 の確認の表で中身を見る）' ELSE 'OK（無い）' END
) AS checks
ORDER BY n;
