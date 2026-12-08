-- =====================================================================
-- 254 第12条の見出し「法令の遵守と就業環境」→「法令の遵守と受注者への配慮」
--
--   「就業環境」は雇用（指揮命令）を思わせ、偽装請負と読まれかねないので見出しを替える。条文は変えない。
--   対象：業務委託約款（スポット契約用）第2版（terms_spot_2026_r2）・業務委託基本契約書 r2（service_master）。
--   本文の正は infra/v3/templates/ の 2 本（225・253 も同じ見出しに作り直し済み）。225・253 を流した後の
--   環境でも直るよう、ここではいまの版の本文の見出しだけを置き換えて新しい版を作る。
--
--   何度流しても同じ（見出しが旧いままの版にだけ新しい版を作る。無ければ何もしない）。
--   決定済みの文書の紙（保存済みの PDF）は変わらない。
--   実行: Cloud SQL Studio にそのまま貼る／ローカルは
--         docker compose run --rm ops sql /v3/254_article12_heading.sql
-- =====================================================================

BEGIN;

WITH cur AS (
  SELECT d.id AS template_id, d.template_key, v.html_source, v.variables
    FROM v3.document_templates d
    JOIN v3.document_template_versions v ON v.id = d.current_version_id
   WHERE d.template_key IN ('terms_spot_2026_r2', 'service_master')
     AND position('第12条（法令の遵守と就業環境）' in v.html_source) > 0
),
made AS (
  INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
  SELECT c.template_id,
         (SELECT COALESCE(max(x.version_no), 0) + 1 FROM v3.document_template_versions x WHERE x.template_id = c.template_id),
         replace(c.html_source, '第12条（法令の遵守と就業環境）', '第12条（法令の遵守と受注者への配慮）'),
         c.variables,
         '254: 第12条の見出しを「法令の遵守と受注者への配慮」に（条文は変えない）',
         'sql:254'
    FROM cur c
  RETURNING id, template_id
)
UPDATE v3.document_templates d SET current_version_id = m.id FROM made m WHERE d.id = m.template_id;

COMMIT;

-- 確認（旧い見出しが残っていなければ false）
SELECT d.template_key AS キー, v.version_no AS 版,
       position('就業環境' in v.html_source) > 0 AS 旧い見出しが残る,
       position('第12条（法令の遵守と受注者への配慮）' in v.html_source) > 0 AS 新しい見出し
  FROM v3.document_templates d
  JOIN v3.document_template_versions v ON v.id = d.current_version_id
 WHERE d.template_key IN ('terms_spot_2026_r2', 'service_master');
