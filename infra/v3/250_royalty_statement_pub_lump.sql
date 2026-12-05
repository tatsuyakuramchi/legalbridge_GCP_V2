-- =====================================================================
-- 250_royalty_statement_pub_lump.sql（Cloud SQL Studio でも psql でも流せる）
--
--   出版の利用許諾料計算書（royalty_statement_pub）に「一括（定額）」の説明を足す。
--   出版（紙・電子）で計算方式が「定額」の条件（244 の「一括」）と、出版の台帳で実績にした一括の回（248）は、
--   部数・売上・料率によらず回の金額をそのまま払う。これまでの紙は、計算方法の欄に
--   「電子：配信価格（税抜）× ダウンロード数 × 料率…」と出ていた（ARC-ROY-2026-1072）。
--   一括の行があるときだけ、
--       本文の内訳：（一括払いの回別／販売月・書店別）
--       計算方法：一括：契約で定めた一括の許諾料（定額）をそのまま計上…
--       数量・報告売上・料率の欄：—・—・一括（報告売上の ¥ は一括だけの行・合計では付けない）
--   を足す（pubHasLump・pubHasRated。documents/royalty-patch.ts）。一括の無い紙の見た目は変わらない。
--
--   いまの版に印 <!-- pub_lump_text --> が無く、差し込む位置の文字がそれぞれ 1 か所だけあるときに、新しい版を足して使う版にする。
--   改行は LF・CRLF のどちらの版でも探せる。何度流しても同じ結果。発行済みの文書は中身を凍らせてあるので、過去の PDF は変わらない。
--   戻すときは、ひとつ前の版へ current_version_id を向け直す。
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

WITH cur AS (
  SELECT d.id AS template_id, v.html_source, v.variables,
         CASE WHEN position(chr(13) || chr(10) in v.html_source) > 0 THEN chr(13) || chr(10) ELSE chr(10) END AS nl,
         '作品ごとの内訳（'::text AS lead_anchor,
         '<tr><th>計算方法</th><td>'::text AS calc_anchor
    FROM v3.document_templates d
    JOIN v3.document_template_versions v ON v.id = d.current_version_id
   WHERE d.template_key = 'royalty_statement_pub'
     AND position('<!-- pub_lump_text -->' in v.html_source) = 0
),
patched AS (
  SELECT c.*,
         -- 報告売上の欄は、一括だけの行・合計では「—」（¥ を付けない）。料率の行は今までどおり ¥ を付ける。
         replace(replace(replace(replace(replace(c.html_source,
           '¥{{salesStr}}', '{{#unless salesNoYen}}¥{{/unless}}{{salesStr}}'),
           '¥{{subtotalSalesStr}}', '{{#unless subtotalSalesNoYen}}¥{{/unless}}{{subtotalSalesStr}}'),
           '¥{{pubTotalSalesStr}}', '{{#unless pubTotalSalesNoYen}}¥{{/unless}}{{pubTotalSalesStr}}'),
           c.lead_anchor, c.lead_anchor || '{{#if pubHasLump}}一括払いの回別{{#if pubHasRated}}／{{/if}}{{/if}}'),
           c.calc_anchor, c.calc_anchor || '{{#if pubHasLump}}一括：契約で定めた一括の許諾料（定額）をそのまま計上（部数・売上・料率によらない）。{{#if pubHasRated}}<br>{{/if}}{{/if}}')
         AS body
    FROM cur c
   -- 差し込む位置がそれぞれ 1 か所だけあるときに限る（想定と違う版には足さない）。
   WHERE (length(c.html_source) - length(replace(c.html_source, c.lead_anchor, ''))) = length(c.lead_anchor)
     AND (length(c.html_source) - length(replace(c.html_source, c.calc_anchor, ''))) = length(c.calc_anchor)
)
INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
SELECT p.template_id,
       (SELECT max(x.version_no) + 1 FROM v3.document_template_versions x WHERE x.template_id = p.template_id),
       -- 印は 1 行目（版の印のコメント）の次に置く。
       regexp_replace(p.body, '^([^\n]*\n)', '\1<!-- pub_lump_text -->' || p.nl),
       p.variables,
       '一括（定額）の説明：一括の行があるときだけ、本文の内訳と計算方法に一括を足す',
       'infra/v3/250'
  FROM patched p;

UPDATE v3.document_templates d
   SET current_version_id = (SELECT max(x.id) FROM v3.document_template_versions x
                              WHERE x.template_id = d.id AND position('<!-- pub_lump_text -->' in x.html_source) > 0)
 WHERE d.template_key = 'royalty_statement_pub'
   AND EXISTS (SELECT 1 FROM v3.document_template_versions x
                WHERE x.template_id = d.id AND position('<!-- pub_lump_text -->' in x.html_source) > 0)
   AND position('<!-- pub_lump_text -->' in (SELECT v.html_source FROM v3.document_template_versions v WHERE v.id = d.current_version_id)) = 0;

COMMIT;

-- 確認。一括の説明 が true なら完了。false なら、いまの版の形が想定と違う（差し込む位置が見つからない）。ひな形が無い DB では 0 行。
SELECT t.template_key AS キー, v.version_no AS 版番号,
       (position('<!-- pub_lump_text -->' in v.html_source) > 0) AS 印,
       (position('pubHasLump' in v.html_source) > 0) AS 一括の説明,
       (position('{{pubAdvanceStr}}' in v.html_source) > 0) AS 前払いの行
  FROM v3.document_templates t
  JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'royalty_statement_pub';
