-- =====================================================================
-- 270_condition_settlements.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   清算済みの線（中間清算・最終清算）。docs/document-roles.md
--     v3.condition_settlements … 条件 1 本に「この日までは清算済み」を何本でも。条件の線は
--                                 取り消していない行の最も新しい through_on（改訂の全版をまとめて見る）。
--   文書の役割「清算」（中間・最終）を台帳に反映すると入る。線より前の回は支払文書処理で
--   「清算済み」に畳み、線より前の日付の実績を入れると警告する（止めない）。
--
--   足すだけ。既存の表は変えない。何度流しても同じ結果。アプリはこの表が無くても動く
--   （中間・最終清算を反映するときだけ断る）。
--   ローカルは docker compose run --rm ops sql /v3/270_condition_settlements.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate・ops upgrade でも当たる）
--   戻すときは 270_condition_settlements_rollback.sql。
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

CREATE TABLE IF NOT EXISTS v3.condition_settlements (
  id                   bigserial PRIMARY KEY,
  condition_id         bigint NOT NULL REFERENCES v3.conditions(id),
  -- この日までの分を清算した（中間清算の基準日・最終清算の清算日）。
  through_on           date   NOT NULL,
  mode                 text   NOT NULL CHECK (mode IN ('interim', 'final')),
  document_id          bigint REFERENCES v3.documents(id),
  document_no          text,
  -- 覚書の清算金と台帳の差を埋めた調整の実績（差が無ければ空）。
  adjustment_event_id  bigint REFERENCES v3.condition_events(id),
  -- 清算金の支払（清算金が 0 なら空）。
  payment_id           bigint REFERENCES v3.payments(id),
  -- この条件の清算金（最小通貨単位。複数の条件なら按分した額）。
  amount               bigint NOT NULL DEFAULT 0,
  note                 text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           text NOT NULL,
  canceled_at          timestamptz,
  canceled_by          text,
  cancel_reason        text
);
CREATE INDEX IF NOT EXISTS condition_settlements_condition_idx
  ON v3.condition_settlements (condition_id, through_on DESC) WHERE canceled_at IS NULL;
CREATE INDEX IF NOT EXISTS condition_settlements_document_idx ON v3.condition_settlements (document_id);
COMMENT ON TABLE v3.condition_settlements IS
  '清算済みの線（中間清算・最終清算）。条件の線は取り消していない行の最も新しい through_on。270';

GRANT SELECT, INSERT, UPDATE ON v3.condition_settlements TO legalbridge_v3_runtime;
GRANT USAGE, SELECT ON SEQUENCE v3.condition_settlements_id_seq TO legalbridge_v3_runtime;

COMMIT;

-- 確かめ：表がある
SELECT to_regclass('v3.condition_settlements') AS condition_settlements;
