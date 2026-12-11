-- =====================================================================
-- 269_document_roles.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   文書の役割（何のための文書か）。docs/document-roles.md
--     v3.document_roles … 文書 1 通に N 役割（終了・不更新・期間変更・清算・条件変更・地位承継・確認・その他）。
--                          「合意解約及び清算に関する覚書」は termination と settlement の 2 行。
--   種別（覚書・念書・通知書…）は文書の形で番号の頭を決める。役割はその中身。
--   清算は params.settlement.mode で 3 つに分ける：final 最終清算／interim 中間清算（契約は続く）／arrears 未払金の清算。
--
--   反映（解除・不更新・期間変更・清算を台帳に当てる）は既存の口を呼ぶ。反映したら applied_at・applied_ref が入る。
--   反映済みの役割はアプリが直させない。
--
--   足すだけ。既存の表は変えない。何度流しても同じ結果。アプリはこの表が無くても動く（役割を付けるときだけ断る）。
--   ローカルは docker compose run --rm ops sql /v3/269_document_roles.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate・ops upgrade でも当たる）
--   戻すときは 269_document_roles_rollback.sql。
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

CREATE TABLE IF NOT EXISTS v3.document_roles (
  document_id   bigint NOT NULL REFERENCES v3.documents(id) ON DELETE CASCADE,
  role          text   NOT NULL CHECK (role IN ('termination', 'non_renewal', 'term_change', 'settlement',
                                                'amendment', 'succession', 'confirmation', 'other')),
  -- 終了日・決めた日・変更日・清算の基準日など（役割ごとの呼び名は documents/roles.ts）。
  effective_on  date,
  -- termination: {scope, conditionIds} / term_change: {newEnd}
  -- settlement: {settlement: {mode, throughOn, amount, currency, direction, dueOn, items, merge, offset}, conditionIds}
  params        jsonb  NOT NULL DEFAULT '{}'::jsonb,
  note          text,
  applied_at    timestamptz,
  applied_by    text,
  applied_ref   jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    text,
  PRIMARY KEY (document_id, role),
  CHECK (role <> 'settlement' OR COALESCE(params->'settlement'->>'mode', '') IN ('final', 'interim', 'arrears'))
);
CREATE INDEX IF NOT EXISTS document_roles_role_idx ON v3.document_roles (role);
CREATE INDEX IF NOT EXISTS document_roles_pending_idx ON v3.document_roles (role) WHERE applied_at IS NULL;
COMMENT ON TABLE v3.document_roles IS
  '文書の役割（終了・不更新・期間変更・清算…）。1 通に N 行。applied_at が入ったものは台帳に反映済み。269';

GRANT SELECT, INSERT, UPDATE, DELETE ON v3.document_roles TO legalbridge_v3_runtime;

COMMIT;

-- 確かめ：表がある
SELECT to_regclass('v3.document_roles') AS document_roles;
