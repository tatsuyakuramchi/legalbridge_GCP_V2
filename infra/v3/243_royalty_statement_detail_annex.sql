-- =====================================================================
-- 243_royalty_statement_detail_annex.sql（Cloud SQL Studio でも psql でも流せる）
--
--   利用許諾料計算書（royalty_statement・royalty_statement_pub）に、別紙「詳細書類」の枠を足す。
--   文書の欄「詳細書類」を「付ける」にしたときだけ出る（既定は付けない。documents/statement-detail.ts）。
--   中身は計算書の実績が指す許諾先（OUT 条件）ごとに 1 行（発売前の報告があれば版ごと。infra/v3/242）：
--     現地の出版社・ブランド名／販売対象地域／初回製造予定数／現地での販売価格／発売予定日／
--     現地出版社との印税率および算定条件
--   初回製造予定数・販売価格・発売予定日は、計算書を作るときに文書の「詳細書類の明細」で入れる（空は「未報告」）。
--
--   いまの版の本文の </body> の前に別紙を差し込んだ版を足し、それを使う版にする（項目の宣言はいまの版のまま）。
--   印 <!-- statement_detail_annex --> がもうある版には足さない。何度流しても同じ結果。
--   発行済みの文書は中身を凍らせてあるので、過去の PDF は変わらない。
--   戻すときは、ひとつ前の版へ current_version_id を向け直す。
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

WITH cur AS (
  SELECT d.id AS template_id, d.template_key, v.html_source, v.variables
    FROM v3.document_templates d
    JOIN v3.document_template_versions v ON v.id = d.current_version_id
   WHERE d.template_key IN ('royalty_statement', 'royalty_statement_pub')
     AND position('<!-- statement_detail_annex -->' in v.html_source) = 0
),
annex AS (
  SELECT cur.*,
         '<!-- statement_detail_annex -->' || chr(10)
      || '{{#if hasDetailAnnex}}' || chr(10)
      || '<section class="detail-annex" style="page-break-before: always; break-before: page;">' || chr(10)
      || '  <h2 style="font-size: 13pt; margin: 0 0 4px;">'
      || CASE WHEN cur.template_key = 'royalty_statement_pub' THEN '別紙2　詳細書類' ELSE '別紙　詳細書類' END || '</h2>' || chr(10)
      || '  <p style="font-size: 9pt; margin: 0 0 6px;">利用許諾料計算書 {{DOC_NO}}　{{VENDOR_NAME}} {{#if VENDOR_SUFFIX}}{{VENDOR_SUFFIX}}{{else}}様{{/if}}'
      || '　許諾先（現地の出版社）との条件および発売前の報告による</p>' || chr(10)
      || '  <table style="width: 100%; border-collapse: collapse; font-size: 8.5pt; table-layout: fixed;">' || chr(10)
      || '    <thead><tr>'
      || '<th style="border: 1px solid #888; padding: 3px 4px; background: #f2f2f2; width: 22%;">現地の出版社・ブランド名</th>'
      || '<th style="border: 1px solid #888; padding: 3px 4px; background: #f2f2f2; width: 12%;">販売対象地域</th>'
      || '<th style="border: 1px solid #888; padding: 3px 4px; background: #f2f2f2; width: 11%;">初回製造予定数</th>'
      || '<th style="border: 1px solid #888; padding: 3px 4px; background: #f2f2f2; width: 12%;">現地での販売価格</th>'
      || '<th style="border: 1px solid #888; padding: 3px 4px; background: #f2f2f2; width: 11%;">発売予定日</th>'
      || '<th style="border: 1px solid #888; padding: 3px 4px; background: #f2f2f2;">現地出版社との印税率および算定条件</th>'
      || '</tr></thead>' || chr(10)
      || '    <tbody>{{#each detailAnnex}}<tr>'
      || '<td style="border: 1px solid #888; padding: 3px 4px; vertical-align: top;">{{publisher}}'
      || '{{#if workTitle}}<div style="font-size: 7.5pt; color: #555;">{{workTitle}}{{#if editionLabel}}（{{editionLabel}}）{{/if}}　{{conditionNo}}</div>{{/if}}</td>'
      || '<td style="border: 1px solid #888; padding: 3px 4px; vertical-align: top;">{{territory}}</td>'
      || '<td style="border: 1px solid #888; padding: 3px 4px; vertical-align: top; text-align: right;">{{firstPrintQty}}</td>'
      || '<td style="border: 1px solid #888; padding: 3px 4px; vertical-align: top; text-align: right;">{{retailPrice}}</td>'
      || '<td style="border: 1px solid #888; padding: 3px 4px; vertical-align: top; text-align: center;">{{releaseOn}}</td>'
      || '<td style="border: 1px solid #888; padding: 3px 4px; vertical-align: top;">{{royaltyTerms}}'
      || '{{#if note}}<div style="font-size: 7.5pt; color: #555;">{{note}}</div>{{/if}}</td>'
      || '</tr>{{/each}}</tbody>' || chr(10)
      || '  </table>' || chr(10)
      || '  <p style="font-size: 8pt; margin: 4px 0 0;">※ 初回製造予定数・販売価格・発売予定日は、許諾先からの発売前の報告による予定の値です。「未報告」は報告を受けていない項目です。</p>' || chr(10)
      || '</section>' || chr(10)
      || '{{/if}}' || chr(10) AS section
    FROM cur
),
made AS (
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  SELECT a.template_id,
         (SELECT COALESCE(max(x.version_no), 0) + 1 FROM v3.document_template_versions x WHERE x.template_id = a.template_id),
         CASE WHEN position('</body>' in a.html_source) > 0
              THEN regexp_replace(a.html_source, '</body>', a.section || '</body>')
              ELSE a.html_source || chr(10) || a.section END,
         a.variables,
         '詳細書類（別紙。現地の出版社・販売地域・初回製造予定数・販売価格・発売予定日・印税率）。欄「詳細書類」で付ける',
         'infra/v3/243'
    FROM annex a
  RETURNING id, template_id
)
UPDATE v3.document_templates d SET current_version_id = m.id FROM made m WHERE d.id = m.template_id;

COMMIT;

-- 確認。どちらも 別紙あり が true なら完了。
SELECT t.template_key AS キー, v.version_no AS 版番号,
       (position('<!-- statement_detail_annex -->' in v.html_source) > 0) AS 別紙あり
  FROM v3.document_templates t
  JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key IN ('royalty_statement', 'royalty_statement_pub')
 ORDER BY 1;
