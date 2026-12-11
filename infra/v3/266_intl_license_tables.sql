-- =====================================================================
-- 266_intl_license_tables.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   海外翻訳出版のライセンス契約（265 のひな形 intl_license_master / intl_license_addendum / intl_license_invoice）の台帳。
--     v3.intl_license_terms … 基本契約 1 本の取引条件（言語・地域・通貨・印税率・最低保証部数・期間・源泉税率・振込先・オプション）。
--                             ライセンス契約書を決定したときに入る（agreements の行は変えず、横に持つ）。作品追加覚書・請求書の既定になる。
--     v3.intl_license_works … 作品追加覚書で追加した作品 1 つ＝1 行。紙版・電子版の OUT の条件（conditions）を指し、
--                             販売定価・印税率・最低保証部数・初刷定額を持つ。請求書（別紙 A-1）の品目の種になる。
--   金額は通貨の主単位（KRW 1,750,000 なら 1750000、USD 12.50 なら 12.50）。条件の金額（最小通貨単位）とは別に、紙の値をそのまま残す。
--
--   足すだけ。既存の表は変えない。何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/266_intl_license_tables.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate・ops upgrade でも当たる）
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

CREATE TABLE IF NOT EXISTS v3.intl_license_terms (
  id                 bigserial PRIMARY KEY,
  agreement_id       bigint NOT NULL REFERENCES v3.agreements(id),
  document_id        bigint REFERENCES v3.documents(id),
  language_en        text,
  language_ja        text,
  territory_en       text,
  territory_ja       text,
  country_en         text,
  country_ja         text,
  currency           char(3) NOT NULL,
  exclusive          boolean NOT NULL DEFAULT true,
  includes_digital   boolean NOT NULL DEFAULT true,
  print_rate_pct     numeric(7,4),
  digital_rate_pct   numeric(7,4),
  mg_copies          integer,
  term_years         integer,
  renew_years        integer,
  notice_months      integer,
  publish_years      integer,
  first_fee_days     integer,
  report_cycle       text CHECK (report_cycle IS NULL OR report_cycle IN ('half', 'quarter')),
  pay_days           integer,
  withholding_pct    numeric(7,4),
  pay_currency       char(3) NOT NULL DEFAULT 'JPY' CHECK (pay_currency IN ('JPY', 'USD', 'EUR')),
  dispute            text CHECK (dispute IS NULL OR dispute IN ('cross', 'jcaa', 'court')),
  bank_en            text,
  bank_ja            text,
  options            jsonb NOT NULL DEFAULT '{}'::jsonb,
  executed_on        date,
  created_by         text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS intl_license_terms_agreement_uq ON v3.intl_license_terms (agreement_id);
-- 支払通貨にユーロを足した（先に JPY・USD だけで作った環境も、ここで制約を作り直す）。
ALTER TABLE v3.intl_license_terms DROP CONSTRAINT IF EXISTS intl_license_terms_pay_currency_check;
ALTER TABLE v3.intl_license_terms ADD CONSTRAINT intl_license_terms_pay_currency_check
  CHECK (pay_currency IN ('JPY', 'USD', 'EUR'));
COMMENT ON TABLE v3.intl_license_terms IS
  '海外翻訳出版のライセンス契約（intl_license_master）の取引条件。基本契約 1 本に 1 行。作品追加覚書・請求書の既定。266';

CREATE TABLE IF NOT EXISTS v3.intl_license_works (
  id                    bigserial PRIMARY KEY,
  addendum_document_id  bigint NOT NULL REFERENCES v3.documents(id),
  line_no               integer NOT NULL,
  master_agreement_id   bigint REFERENCES v3.agreements(id),
  agreement_id          bigint REFERENCES v3.agreements(id),
  work_id               bigint REFERENCES v3.works(id),
  title                 text NOT NULL,
  authors               text,
  copyright_notice      text,
  language_en           text,
  language_ja           text,
  currency              char(3) NOT NULL,
  print_condition_id    bigint REFERENCES v3.conditions(id),
  digital_condition_id  bigint REFERENCES v3.conditions(id),
  print_price           numeric(14,2),
  digital_price         numeric(14,2),
  print_rate_pct        numeric(7,4),
  digital_rate_pct      numeric(7,4),
  mg_copies             integer,
  first_print_fee       numeric(16,2),
  addition_date         date,
  term_end              date,
  status                text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'void')),
  created_by            text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS intl_license_works_line_uq ON v3.intl_license_works (addendum_document_id, line_no);
CREATE INDEX IF NOT EXISTS intl_license_works_master_idx ON v3.intl_license_works (master_agreement_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS intl_license_works_work_idx ON v3.intl_license_works (work_id) WHERE status = 'active';
COMMENT ON TABLE v3.intl_license_works IS
  '作品追加覚書（intl_license_addendum）で追加した作品。紙版・電子版の OUT 条件と初刷定額。請求書の品目の種。266';

GRANT SELECT, INSERT, UPDATE, DELETE ON v3.intl_license_terms, v3.intl_license_works TO legalbridge_v3_runtime;
GRANT USAGE, SELECT ON SEQUENCE v3.intl_license_terms_id_seq, v3.intl_license_works_id_seq TO legalbridge_v3_runtime;

COMMIT;

-- 確かめ：表がある
SELECT to_regclass('v3.intl_license_terms') AS intl_license_terms, to_regclass('v3.intl_license_works') AS intl_license_works;
