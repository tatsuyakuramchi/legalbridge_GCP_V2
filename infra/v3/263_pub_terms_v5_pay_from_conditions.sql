-- =====================================================================
-- 263_pub_terms_v5_pay_from_conditions.sql（Cloud SQL Studio でも psql でも流せる）
--
--   出版の個別条件書V5（pub_license_terms_v5・pub_license_terms_v5_annex）の 05 支払時期の
--   「紙媒体出版」「電子書籍配信」の行を、条件明細の支払条件から書くようにする。
--     これまで：文が固定（電子は年 4 回・翌四半期の末日、紙は刷ごと・翌月末日）。
--               条件明細が年 1 回（7月1日〜翌年6月30日・10月末日払い）でも紙面は年 4 回で出ていた。
--     これから：紙は {{v5PrintPayText}}、電子は {{v5DigitalPayText}}（アプリが条件明細の支払条件から作る。
--               documents/pub-terms.ts）。値が無いとき（条件明細の支払条件が読めない・古いアプリ）は、これまでの固定の文。
--   印 <!-- pub_v5_pay_terms --> が無く、置き換える文がそれぞれ 1 か所だけある版にだけ、新しい版を足して使う版にする。
--   一括払いの行（245・246）など、いまの版のほかの中身はそのまま引き継ぐ（本文を丸ごと入れ替えない）。
--   何度流しても同じ結果。決定済みの文書は中身を凍らせてあるので、過去の PDF は変わらない。
--   戻すときは、ひとつ前の版へ current_version_id を向け直す。
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

WITH cur AS (
  SELECT d.id AS template_id, d.template_key, v.html_source, v.variables,
         CASE WHEN position(chr(13) || chr(10) in v.html_source) > 0 THEN chr(13) || chr(10) ELSE chr(10) END AS nl,
         '{{#if hasPrintMedia}}刷ごとに、当該刷の刊行日（増刷は発行日）を含む月の翌月末日までに支払う。{{else}}'::text AS old_print,
         '{{#if hasDigitalMedia}}毎年1月1日〜3月31日、4月1日〜6月30日、7月1日〜9月30日及び10月1日〜12月31日を集計期間とし、乙は、各集計期間について再許諾先（配信事業者）から受領した報告に基づき、当該集計期間の翌四半期の末日までに支払う。{{else}}'::text AS old_digital
    FROM v3.document_templates d
    JOIN v3.document_template_versions v ON v.id = d.current_version_id
   WHERE d.template_key IN ('pub_license_terms_v5', 'pub_license_terms_v5_annex')
     AND position('<!-- pub_v5_pay_terms -->' in v.html_source) = 0
),
patched AS (
  SELECT c.*,
         replace(replace(c.html_source,
           c.old_print,
           '{{#if hasPrintMedia}}{{#if v5PrintPayText}}{{v5PrintPayText}}{{else}}刷ごとに、当該刷の刊行日（増刷は発行日）を含む月の翌月末日までに支払う。{{/if}}{{else}}'),
           c.old_digital,
           '{{#if hasDigitalMedia}}{{#if v5DigitalPayText}}{{v5DigitalPayText}}{{else}}毎年1月1日〜3月31日、4月1日〜6月30日、7月1日〜9月30日及び10月1日〜12月31日を集計期間とし、乙は、各集計期間について再許諾先（配信事業者）から受領した報告に基づき、当該集計期間の翌四半期の末日までに支払う。{{/if}}{{else}}')
         AS body
    FROM cur c
   -- 置き換える文がそれぞれ 1 か所だけあるときに限る（想定と違う版には足さない）。
   WHERE (length(c.html_source) - length(replace(c.html_source, c.old_print, ''))) = length(c.old_print)
     AND (length(c.html_source) - length(replace(c.html_source, c.old_digital, ''))) = length(c.old_digital)
)
INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
SELECT p.template_id,
       (SELECT max(x.version_no) + 1 FROM v3.document_template_versions x WHERE x.template_id = p.template_id),
       -- 印は 1 行目（版の印のコメント）の次に置く。
       regexp_replace(p.body, '^([^\n]*\n)', '\1<!-- pub_v5_pay_terms -->' || p.nl),
       p.variables,
       '05 支払時期：紙・電子の行を条件明細の支払条件から書く（電子の年 1 回・年 2 回・年 4 回）',
       'infra/v3/263'
  FROM patched p;

UPDATE v3.document_templates d
   SET current_version_id = (SELECT max(x.id) FROM v3.document_template_versions x
                              WHERE x.template_id = d.id AND position('<!-- pub_v5_pay_terms -->' in x.html_source) > 0)
 WHERE d.template_key IN ('pub_license_terms_v5', 'pub_license_terms_v5_annex')
   AND EXISTS (SELECT 1 FROM v3.document_template_versions x
                WHERE x.template_id = d.id AND position('<!-- pub_v5_pay_terms -->' in x.html_source) > 0)
   AND position('<!-- pub_v5_pay_terms -->' in (SELECT v.html_source FROM v3.document_template_versions v WHERE v.id = d.current_version_id)) = 0;

COMMIT;

-- 確認。2 本とも 条件明細から が true なら完了。false のひな形は、いまの版の形が想定と違う（置き換える文が見つからない）。
SELECT t.template_key AS キー, v.version_no AS 版番号,
       (position('<!-- pub_v5_pay_terms -->' in v.html_source) > 0) AS 印,
       (position('{{v5PrintPayText}}' in v.html_source) > 0 AND position('{{v5DigitalPayText}}' in v.html_source) > 0) AS 条件明細から,
       (position('{{lumpPayText}}' in v.html_source) > 0) AS 一括払いの行
  FROM v3.document_templates t
  JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key IN ('pub_license_terms_v5', 'pub_license_terms_v5_annex')
 ORDER BY 1;
