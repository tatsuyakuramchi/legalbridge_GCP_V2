-- =====================================================================
-- 241_condition_publisher_sublicense.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   出版の条件（作者との条件・IN）に「版元からさらに再許諾している」印と、その再許諾先（手入力）を持たせる。
--     ・v3.conditions.publisher_sublicense … 版元（対象の許諾先）が、さらに第三者へ再許諾している（チェック）
--     ・v3.conditions.publisher_sublicensee … その再許諾先の名前（手入力。取引先には結び付けない）
--   出版の OUT 条件（版元への許諾）は持たない運用にした（infra/v3/diag/void-pub-out.sql）。版元は作者の条件の
--   「版元」（target_party_id）で持ち、版元の先の再許諾はこの印で持つ。翻訳版・グッズ等の二次著作物は別の条件明細のまま。
--   条件書の作品の行の備考に「版元から再許諾：◯◯」と出る。
--
--   足すだけ。何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/241_condition_publisher_sublicense.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate・ops upgrade でも当たる）
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS publisher_sublicense boolean NOT NULL DEFAULT false;
ALTER TABLE v3.conditions ADD COLUMN IF NOT EXISTS publisher_sublicensee text;
COMMENT ON COLUMN v3.conditions.publisher_sublicense IS
  '版元（対象の許諾先）が、さらに第三者へ再許諾している。出版（紙・電子）の作者の条件だけ。241';
COMMENT ON COLUMN v3.conditions.publisher_sublicensee IS
  '版元からの再許諾先の名前（手入力。取引先には結び付けない）。241';

COMMIT;
