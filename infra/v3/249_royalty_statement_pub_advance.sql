-- =====================================================================
-- 249_royalty_statement_pub_advance.sql（Cloud SQL Studio でも psql でも流せる）
--
--   出版の利用許諾料計算書（royalty_statement_pub）に「前払いの差し引き」の行を足す。
--   一括を前払いにする出版の条件（244 の lump_advance）は、報告の計算書で前払い（前払保証）を差し引く。
--   これまでの紙は作品の表の許諾料をそのまま「対価の額」に出していたので、前払いを引く前の額で消費税・お支払額が
--   食い違っていた（計算書と支払は差し引いた額）。前払いを差し引くときだけ、
--       許諾料（税抜）｜¥90,000
--       前払い（一括許諾料）の差し引き｜▲¥50,000
--       10%対象　対価の額（税抜）｜¥40,000
--   の形にする（pubHasAdvance・pubAdvanceStr・pubNetFeeStr。documents/royalty-patch.ts）。差し引きの無い紙の見た目は変わらない。
--
--   いまの版に印 <!-- pub_advance_cut --> が無く、差し込む位置の文字が 1 か所だけあるときに、新しい版を足して使う版にする。
--   改行は LF・CRLF のどちらの版でも探せる。何度流しても同じ結果。発行済みの文書は中身を凍らせてあるので、過去の PDF は変わらない。
--   戻すときは、ひとつ前の版へ current_version_id を向け直す。
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

WITH cur AS (
  SELECT d.id AS template_id, v.html_source, v.variables,
         CASE WHEN position(chr(13) || chr(10) in v.html_source) > 0 THEN chr(13) || chr(10) ELSE chr(10) END AS nl,
         '<tr><th>10%対象　対価の額（税抜）</th><td class="r">¥{{pubTotalFeeStr}}</td></tr>'::text AS anchor
    FROM v3.document_templates d
    JOIN v3.document_template_versions v ON v.id = d.current_version_id
   WHERE d.template_key = 'royalty_statement_pub'
     AND position('<!-- pub_advance_cut -->' in v.html_source) = 0
),
patched AS (
  SELECT c.*,
         replace(c.html_source, c.anchor,
           '{{#if pubHasAdvance}}<tr><th>許諾料（税抜）</th><td class="r">¥{{pubTotalFeeStr}}</td></tr>' || c.nl
           || '  <tr><th>前払い（一括許諾料）の差し引き</th><td class="r">▲¥{{pubAdvanceStr}}</td></tr>{{/if}}' || c.nl
           || '  <tr><th>10%対象　対価の額（税抜）</th><td class="r">¥{{#if pubHasAdvance}}{{pubNetFeeStr}}{{else}}{{pubTotalFeeStr}}{{/if}}</td></tr>')
         AS body
    FROM cur c
   -- 差し込む位置が 1 か所だけあるときに限る（想定と違う版には足さない）。
   WHERE (length(c.html_source) - length(replace(c.html_source, c.anchor, ''))) = length(c.anchor)
)
INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
SELECT p.template_id,
       (SELECT max(x.version_no) + 1 FROM v3.document_template_versions x WHERE x.template_id = p.template_id),
       -- 印は 1 行目（版の印のコメント）の次に置く。
       regexp_replace(p.body, '^([^\n]*\n)', '\1<!-- pub_advance_cut -->' || p.nl),
       p.variables,
       '前払いの差し引き（244 の lump_advance）：前払いを差し引くときだけ、許諾料・差し引き・対価の額の 3 行',
       'infra/v3/249'
  FROM patched p;

UPDATE v3.document_templates d
   SET current_version_id = (SELECT max(x.id) FROM v3.document_template_versions x
                              WHERE x.template_id = d.id AND position('<!-- pub_advance_cut -->' in x.html_source) > 0)
 WHERE d.template_key = 'royalty_statement_pub'
   AND EXISTS (SELECT 1 FROM v3.document_template_versions x
                WHERE x.template_id = d.id AND position('<!-- pub_advance_cut -->' in x.html_source) > 0)
   AND position('<!-- pub_advance_cut -->' in (SELECT v.html_source FROM v3.document_template_versions v WHERE v.id = d.current_version_id)) = 0;

COMMIT;

-- 確認。前払いの行 が true なら完了。false なら、いまの版の形が想定と違う（差し込む位置が見つからない）。ひな形が無い DB では 0 行。
SELECT t.template_key AS キー, v.version_no AS 版番号,
       (position('<!-- pub_advance_cut -->' in v.html_source) > 0) AS 印,
       (position('{{pubAdvanceStr}}' in v.html_source) > 0) AS 前払いの行
  FROM v3.document_templates t
  JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key = 'royalty_statement_pub';
