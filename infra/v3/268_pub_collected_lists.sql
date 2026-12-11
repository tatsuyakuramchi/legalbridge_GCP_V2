-- =====================================================================
-- 268_pub_collected_lists.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   出版・収録作品リスト方式（267 のひな形 pub_collected_terms_v5 / pub_collected_license）の別紙「収録作品リスト」の版。
--     v3.pub_collected_list_versions … 文書 1 通に N 版。Rev.0 は文書を決定したときの別紙（締結による合意）。
--                                       Rev.1 以降は文書の「収録作品リスト」画面で作る改訂リスト。
--   最終の合意は、合意済み（Rev.0、または受領日のある版）のうち doc_date が最も新しいもの、同じ日付なら rev が大きいもの
--   （条件書版 第02条／独立版 第4条）。受領日の無い版は未合意（送信待ち・受領待ち）。
--
--   足すだけ。既存の表は変えない。何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/268_pub_collected_lists.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate・ops upgrade でも当たる）
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

CREATE TABLE IF NOT EXISTS v3.pub_collected_list_versions (
  id            bigserial PRIMARY KEY,
  document_id   bigint NOT NULL REFERENCES v3.documents(id),
  rev           integer NOT NULL CHECK (rev >= 0),
  doc_date      date NOT NULL,
  items         jsonb NOT NULL DEFAULT '[]'::jsonb,
  note          text,
  initial       boolean NOT NULL DEFAULT false,
  sent_by       text CHECK (sent_by IS NULL OR sent_by IN ('licensor', 'licensee')),
  received_at   date,
  method        text,
  created_by    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS pub_collected_list_versions_rev_uq ON v3.pub_collected_list_versions (document_id, rev);
COMMENT ON TABLE v3.pub_collected_list_versions IS
  '収録作品リスト方式の契約（pub_collected_terms_v5 / pub_collected_license）の別紙の版。Rev.0 は決定時、以後は改訂リスト。受領日が無い版は未合意。268';

GRANT SELECT, INSERT, UPDATE, DELETE ON v3.pub_collected_list_versions TO legalbridge_v3_runtime;
GRANT USAGE, SELECT ON SEQUENCE v3.pub_collected_list_versions_id_seq TO legalbridge_v3_runtime;

COMMIT;

-- 確かめ：表がある
SELECT to_regclass('v3.pub_collected_list_versions') AS pub_collected_list_versions;
