-- =====================================================================
-- 222_edition_media_cid.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   刊行物に媒体（紙／電子）を持たせ、電子書籍の配信コード（CID。書店ごとに違う）を刊行物に結ぶ。
--     ・v3.work_editions.media        … print（紙）／digital（電子）。空は紙（これまでの刊行物は ISBN の紙）
--     ・v3.ebook_work_codes.edition_id … CID がどの刊行物（版元・許諾先との条件）の分か
--     ・v3.ebook_work_codes.store      … CID の書店（Kindle・BOOK☆WALKER など）
--   電子の刊行物は ISBN が無くてよい（CID で当てる）。docs/work-editions.md。
--
--   足すだけ。何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/222_edition_media_cid.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate・ops upgrade でも当たる）
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

ALTER TABLE v3.work_editions ADD COLUMN IF NOT EXISTS media text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'work_editions_media_ck') THEN
    ALTER TABLE v3.work_editions ADD CONSTRAINT work_editions_media_ck CHECK (media IS NULL OR media IN ('print', 'digital'));
  END IF;
END $$;
COMMENT ON COLUMN v3.work_editions.media IS '媒体。print=紙／digital=電子。空は紙（ISBN の本）。222';

ALTER TABLE v3.ebook_work_codes ADD COLUMN IF NOT EXISTS edition_id bigint REFERENCES v3.work_editions(id);
ALTER TABLE v3.ebook_work_codes ADD COLUMN IF NOT EXISTS store text;
CREATE INDEX IF NOT EXISTS ebook_work_codes_edition_idx ON v3.ebook_work_codes (edition_id) WHERE edition_id IS NOT NULL;
COMMENT ON COLUMN v3.ebook_work_codes.edition_id IS 'CID がどの刊行物（電子）の分か。空は作品だけ分かっている。222';
COMMENT ON COLUMN v3.ebook_work_codes.store IS 'CID の書店（配信コードは書店ごとに違う）。222';

COMMIT;
