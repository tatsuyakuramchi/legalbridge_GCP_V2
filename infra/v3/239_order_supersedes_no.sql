-- =====================================================================
-- 239_order_supersedes_no.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   発注台帳が「もとの発注書」を文書番号だけで引用できるようにする（2026-12-02）。
--     ・v3.orders.supersedes_document_no … 引用する発注書の番号（文字）。システムに文書が無くても（紙だけ・取り込み前でも）書ける
--     ・v3.orders.supersedes_issued_on   … その発注書の日付。第 1 版の紙に「◯年◯月◯日付け発注書（発注番号 ◯◯）に代わる」と出す
--   230 の supersedes_document_id（文書の id）はそのまま。番号がシステムの文書に当たれば id も入れる。
--   過去の発注を台帳に整理して取り込むとき、文書の中身は読まず、条件明細から明細を組み、文書は番号だけ引用する。
--
--   足すだけ。何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/239_order_supersedes_no.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate・ops upgrade でも当たる）
--   Cloud SQL Studio では、先頭が \ の 2 行を消して貼る。
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

ALTER TABLE v3.orders ADD COLUMN IF NOT EXISTS supersedes_document_no text;
ALTER TABLE v3.orders ADD COLUMN IF NOT EXISTS supersedes_issued_on date;
COMMENT ON COLUMN v3.orders.supersedes_document_no IS
  'もとの発注書の番号（文字だけの引用。文書が無くても書ける）。第 1 版の紙の「これに代わる」旨に出す。239';
COMMENT ON COLUMN v3.orders.supersedes_issued_on IS 'もとの発注書の日付（引用の文に出す）。239';

COMMIT;
