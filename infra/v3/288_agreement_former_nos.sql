-- =====================================================================
-- 288_agreement_former_nos.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   契約の番号を付け直しても、前の番号で探せるようにする（2026-12-23）。
--     ・v3.agreements.former_nos … 番号を付け直す前の番号（古い順）。検索・台帳の取り込みの突き合わせに当たる
--   番号の付け直しは diag/renumber-agreement.sql（前の番号をここへ移してから、番号を替える）。
--   アプリはこの列が無くても動く（旧番号が出ない・当たらないだけ）。
--
--   足すだけ。何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/288_agreement_former_nos.sql
--   Cloud SQL Studio では、先頭が \ の 2 行を消して貼る。
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;
ALTER TABLE v3.agreements ADD COLUMN IF NOT EXISTS former_nos text[] NOT NULL DEFAULT '{}';
COMMENT ON COLUMN v3.agreements.former_nos IS '番号を付け直す前の番号（古い順）。検索と、外の台帳の番号の突き合わせに当たる。288';
CREATE INDEX IF NOT EXISTS agreements_former_nos_idx ON v3.agreements USING gin (former_nos) WHERE former_nos <> '{}';
COMMIT;

SELECT '288: 契約に旧番号の列（former_nos）を足しました' AS 結果;
