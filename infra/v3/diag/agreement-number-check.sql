-- =====================================================================
-- 契約の番号が、いまの決まりと違うものを一覧にする（ops sql / Cloud SQL Studio 用）
--
--   何度流しても読むだけ。書き込みは1つも無い。
--
--   契約の番号は ARC-種類-年-連番（個別条件書は ARC-ILT、出版は ARC-PUBT、発注は ARC-PO など。文書の番号と同じ）。
--   契約の画面から手で足した覚書だけ「親の番号-Snn」。ARC- で始まらないもの（LIC-LO-…・ATT-…・CT-…）が古い形。
--
--   ★ 使い方
--     全部：        docker compose run --rm ops sql /v3/diag/agreement-number-check.sql
--     絞る：        … /v3/diag/agreement-number-check.sql q=トーネード   （取引先名・件名・番号の一部）
--   ★ 直すとき
--     まとめて diag/renumber-legacy-agreements.sql、番号を決めて 1 件ずつなら diag/renumber-agreement.sql
--     （どちらも、前の番号は旧番号として残り、検索に当たる）。
-- =====================================================================
\pset pager off
\if :{?q}
\else
\set q ''
\endif
SET search_path = v3, public;

\echo '--- 1. ARC- で始まらない番号（古い形。付け直しは diag/renumber-legacy-agreements.sql）'
SELECT a.id, a.agreement_no AS いまの番号, a.kind AS 種類, COALESCE(a.domain, '（未設定）') AS 事業, a.direction AS 向き, a.status AS 状態,
       COALESCE(to_jsonb(a)->>'source_system', '') AS 取り込み元, pa.agreement_no AS 親契約, left(a.title, 34) AS 件名, p.name AS 取引先
  FROM agreements a JOIN parties p ON p.id = a.counterparty_id LEFT JOIN agreements pa ON pa.id = a.parent_id
 WHERE a.agreement_no IS NOT NULL AND a.agreement_no !~ '^ARC-' AND a.kind IN ('master', 'standalone', 'supplement', 'termination')
   AND (:'q' = '' OR p.name ILIKE '%' || :'q' || '%' OR a.title ILIKE '%' || :'q' || '%' OR a.agreement_no ILIKE '%' || :'q' || '%')
 ORDER BY a.agreement_no;

\echo '--- 2. 付け直した番号（旧番号つき）'
SELECT a.id, a.agreement_no AS いまの番号, to_jsonb(a)->>'former_nos' AS 旧番号, left(a.title, 34) AS 件名, p.name AS 取引先
  FROM agreements a JOIN parties p ON p.id = a.counterparty_id
 WHERE COALESCE(to_jsonb(a)->>'former_nos', '[]') <> '[]'
   AND (:'q' = '' OR p.name ILIKE '%' || :'q' || '%' OR a.title ILIKE '%' || :'q' || '%' OR a.agreement_no ILIKE '%' || :'q' || '%' OR to_jsonb(a)->>'former_nos' ILIKE '%' || :'q' || '%')
 ORDER BY a.agreement_no;

\echo '--- 3. 件数（頭ごと。全体の様子を見る）'
SELECT a.kind AS 種類, regexp_replace(a.agreement_no, '[0-9]+', 'n', 'g') AS 番号の形, count(*) AS 件数
  FROM agreements a WHERE a.agreement_no IS NOT NULL AND a.kind IN ('master', 'standalone', 'supplement', 'termination')
 GROUP BY 1, 2 ORDER BY 1, 3 DESC;
