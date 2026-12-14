-- =====================================================================
-- 269_document_roles_rollback.sql
--
--   269 を戻す。付けた役割は消える（文書・番号・ファイルはそのまま）。
--   反映済みの役割があっても、台帳に当てた結果（解除合意・支払など）はそのまま残る。
-- =====================================================================

\set ON_ERROR_STOP on

BEGIN;
SET LOCAL search_path = v3, public;

DROP TABLE IF EXISTS v3.document_roles;

COMMIT;
