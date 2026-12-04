-- =====================================================================
-- 245_pub_terms_lump_fee.sql（Cloud SQL Studio でも psql でも流せる）
--
--   出版等利用許諾条件書（V3・V3 別紙版・V5・V5 別紙版）に「一括払い」の行を足す（244 の一括払い）。
--     第４条（04）許諾料 の表の最後に   一括払い｜{{lumpFeeText}}
--     第５条（05）支払時期 の消費税の行の前に 一括払い｜{{lumpPayText}}
--   どちらも、一括払いの条件があるとき（hasLumpFee）だけ出る。無い文書の見た目は変わらない。
--   文は documents/pub-lump.ts（使っている払い方の分だけ書く）。作品ごとの額は一覧の欄、回ごとの額と時期は備考。
--
--   いまの版に印 <!-- pub_lump_fee --> が無く、差し込む位置の文字があるときだけ、新しい版を足して使う版にする。
--   改行は LF・CRLF のどちらの版でも探せる（本番は CRLF。最初の形は LF だけを探していて 0 件だった → 246 で流し直す）。
--   何度流しても同じ結果。発行済みの文書は中身を凍らせてあるので、過去の PDF は変わらない。
--   戻すときは、ひとつ前の版へ current_version_id を向け直す。
--   作品ごとに番号を振る形（pub_license_terms_multi）には足さない（一括払いの条件があると作成画面で注意が出る）。
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;

WITH cur AS (
  SELECT d.id AS template_id, d.template_key, v.html_source, v.variables,
         d.template_key IN ('pub_license_terms_v5', 'pub_license_terms_v5_annex') AS v5,
         -- 本番のひな形は改行が CRLF（Windows の形）。いまの版の改行に合わせて探し、足す行も同じ改行にする。
         CASE WHEN position(chr(13) || chr(10) in v.html_source) > 0 THEN chr(13) || chr(10) ELSE chr(10) END AS nl
    FROM v3.document_templates d
    JOIN v3.document_template_versions v ON v.id = d.current_version_id
   WHERE d.template_key IN ('pub_license_terms_v3', 'pub_license_terms_v3_annex', 'pub_license_terms_v5', 'pub_license_terms_v5_annex')
     AND position('<!-- pub_lump_fee -->' in v.html_source) = 0
),
anchors AS (
  SELECT cur.*,
         CASE WHEN v5 THEN '</table>' || nl || nl || '<h2><span class="no">05</span>'
              ELSE '{{/if}}{{/if}}{{/unless}}' || nl || '</table>' END AS art4,
         CASE WHEN v5 THEN '  <tr><td class="k">消費税・源泉</td>' ELSE '  <tr><th>消費税</th>' END AS art5
    FROM cur
),
patched AS (
  SELECT a.*,
         replace(replace(a.html_source,
           a.art4,
           CASE WHEN a.v5
                THEN '  {{#if hasLumpFee}}<tr><td class="k">一括払い</td><td>{{lumpFeeText}}</td></tr>{{/if}}' || nl || a.art4
                ELSE '{{/if}}{{/if}}{{/unless}}' || nl
                     || '  {{#if hasLumpFee}}<tr><th>一括払い</th><td>{{lumpFeeText}}</td></tr>{{/if}}' || nl || '</table>' END),
           a.art5,
           CASE WHEN a.v5
                THEN '  {{#if hasLumpFee}}<tr><td class="k">一括払い</td><td>{{lumpPayText}}</td></tr>{{/if}}' || nl || a.art5
                ELSE '  {{#if hasLumpFee}}<tr><th>一括払い</th><td>{{lumpPayText}}</td></tr>{{/if}}' || nl || a.art5 END)
         AS body
    FROM anchors a
   -- 差し込む位置がそれぞれ 1 か所だけあるときに限る（想定と違う版には足さない）。
   WHERE (length(a.html_source) - length(replace(a.html_source, a.art4, ''))) = length(a.art4)
     AND (length(a.html_source) - length(replace(a.html_source, a.art5, ''))) = length(a.art5)
)
INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
SELECT p.template_id,
       (SELECT max(x.version_no) + 1 FROM v3.document_template_versions x WHERE x.template_id = p.template_id),
       -- 印は 1 行目（版の印のコメント）の次に置く。
       regexp_replace(p.body, '^([^\n]*\n)', '\1<!-- pub_lump_fee -->' || p.nl),
       p.variables,
       '一括払い（244）：第４条・第５条に「一括払い」の行（一括払いの条件があるときだけ）',
       'infra/v3/245'
  FROM patched p;

UPDATE v3.document_templates d
   SET current_version_id = (SELECT max(x.id) FROM v3.document_template_versions x
                              WHERE x.template_id = d.id AND position('<!-- pub_lump_fee -->' in x.html_source) > 0)
 WHERE d.template_key IN ('pub_license_terms_v3', 'pub_license_terms_v3_annex', 'pub_license_terms_v5', 'pub_license_terms_v5_annex')
   AND EXISTS (SELECT 1 FROM v3.document_template_versions x
                WHERE x.template_id = d.id AND position('<!-- pub_lump_fee -->' in x.html_source) > 0)
   AND position('<!-- pub_lump_fee -->' in (SELECT v.html_source FROM v3.document_template_versions v WHERE v.id = d.current_version_id)) = 0;

COMMIT;

-- 確認。4 本とも 一括払いの行 が true なら完了。false のひな形は、いまの版の形が想定と違う（差し込む位置が見つからない）。
SELECT t.template_key AS キー, v.version_no AS 版番号,
       (position('<!-- pub_lump_fee -->' in v.html_source) > 0) AS 印,
       (position('{{lumpFeeText}}' in v.html_source) > 0 AND position('{{lumpPayText}}' in v.html_source) > 0) AS 一括払いの行
  FROM v3.document_templates t
  JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key IN ('pub_license_terms_v3', 'pub_license_terms_v3_annex', 'pub_license_terms_v5', 'pub_license_terms_v5_annex')
 ORDER BY 1;
