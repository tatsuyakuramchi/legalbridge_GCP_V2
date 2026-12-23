-- =====================================================================
-- 契約の番号が、いまの決まりと違うものを一覧にする（ops sql / Cloud SQL Studio 用）
--
--   何度流しても読むだけ。書き込みは1つも無い。
--
--   いまの決まり
--     基本契約 … ARC-SVC／ARC-LIC／ARC-HYB／ARC-SAL／ARC-OTH -年-連番（事業で頭が決まる）
--     単体契約 … ARC-ISA／ARC-ILT／ARC-IHB／ARC-ISL／ARC-IOT -年-連番
--     個別契約・覚書 … 親の番号-Snn　　解除合意 … 親の番号-Tnn
--   作成ツール（GAS）から取り込んだ契約（ARC-GLT- など。source_system あり）は、紙に出ている番号なので対象にしない。
--
--   ★ 使い方
--     全部：        docker compose run --rm ops sql /v3/diag/agreement-number-check.sql
--     絞る：        … /v3/diag/agreement-number-check.sql q=トーネード   （取引先名・件名・番号の一部）
--   ★ 直すとき
--     1 件ずつ diag/renumber-agreement.sql（前の番号は旧番号として残り、検索に当たる）。
-- =====================================================================
\pset pager off
\if :{?q}
\else
\set q ''
\endif
SET search_path = v3, public;

\echo '--- 1. 個別契約・覚書・解除合意：親の番号から始まっていないもの（直す案つき）'
WITH kids AS (
  SELECT a.id, a.agreement_no, a.kind, a.title, a.parent_id, pa.agreement_no AS parent_no, p.name AS party,
         a.agreement_no ~ ('^' || regexp_replace(pa.agreement_no, '([^A-Za-z0-9])', '\\\1', 'g') || '-[ST][0-9]{2,}$') AS ok
    FROM agreements a
    JOIN agreements pa ON pa.id = a.parent_id
    JOIN parties p ON p.id = a.counterparty_id
   WHERE a.kind IN ('supplement', 'termination') AND a.agreement_no IS NOT NULL AND pa.agreement_no IS NOT NULL
     AND (to_jsonb(a)->>'source_system') IS NULL
), plan AS (
  SELECT k.*,
         -- 決まりに合っている兄弟の最大の連番の続きから、id の順に振る。
         COALESCE((SELECT max(substring(s.agreement_no from '[0-9]+$')::int) FROM kids s
                    WHERE s.parent_id = k.parent_id AND s.kind = k.kind AND s.ok), 0)
           + row_number() OVER (PARTITION BY k.parent_id, k.kind, k.ok ORDER BY k.id) AS n
    FROM kids k
)
SELECT id, agreement_no AS いまの番号, parent_no || '-' || CASE kind WHEN 'supplement' THEN 'S' ELSE 'T' END || lpad(n::text, 2, '0') AS 直す案,
       kind AS 種類, left(title, 34) AS 件名, party AS 取引先
  FROM plan
 WHERE NOT ok
   AND (:'q' = '' OR party ILIKE '%' || :'q' || '%' OR title ILIKE '%' || :'q' || '%' OR agreement_no ILIKE '%' || :'q' || '%' OR parent_no ILIKE '%' || :'q' || '%')
 ORDER BY parent_no, id;

\echo '--- 2. 基本契約・単体契約：頭が、種類と事業の決まりと違うもの（番号は連番から取るので、直す案は出さない）'
SELECT a.id, a.agreement_no AS いまの番号, a.kind AS 種類, COALESCE(a.domain, '（未設定）') AS 事業,
       CASE a.kind WHEN 'master' THEN CASE COALESCE(a.domain, 'service') WHEN 'license' THEN 'ARC-LIC' WHEN 'hybrid' THEN 'ARC-HYB' WHEN 'sale' THEN 'ARC-SAL' WHEN 'other' THEN 'ARC-OTH' ELSE 'ARC-SVC' END
                   ELSE CASE COALESCE(a.domain, 'service') WHEN 'license' THEN 'ARC-ILT' WHEN 'hybrid' THEN 'ARC-IHB' WHEN 'sale' THEN 'ARC-ISL' WHEN 'other' THEN 'ARC-IOT' ELSE 'ARC-ISA' END
       END || '-年-連番' AS 決まりの形,
       left(a.title, 34) AS 件名, p.name AS 取引先
  FROM agreements a JOIN parties p ON p.id = a.counterparty_id
 WHERE a.kind IN ('master', 'standalone') AND a.agreement_no IS NOT NULL AND (to_jsonb(a)->>'source_system') IS NULL
   AND a.agreement_no !~ ('^' ||
       CASE a.kind WHEN 'master' THEN CASE COALESCE(a.domain, 'service') WHEN 'license' THEN 'ARC-LIC' WHEN 'hybrid' THEN 'ARC-HYB' WHEN 'sale' THEN 'ARC-SAL' WHEN 'other' THEN 'ARC-OTH' ELSE 'ARC-SVC' END
                   ELSE CASE COALESCE(a.domain, 'service') WHEN 'license' THEN 'ARC-ILT' WHEN 'hybrid' THEN 'ARC-IHB' WHEN 'sale' THEN 'ARC-ISL' WHEN 'other' THEN 'ARC-IOT' ELSE 'ARC-ISA' END
       END || '-[0-9]{4}-[0-9]{4}$')
   AND (:'q' = '' OR p.name ILIKE '%' || :'q' || '%' OR a.title ILIKE '%' || :'q' || '%' OR a.agreement_no ILIKE '%' || :'q' || '%')
 ORDER BY a.agreement_no;

\echo '--- 3. 件数（頭ごと。全体の様子を見る）'
SELECT a.kind AS 種類, regexp_replace(a.agreement_no, '[0-9]+', 'n', 'g') AS 番号の形, count(*) AS 件数
  FROM agreements a WHERE a.agreement_no IS NOT NULL AND a.kind IN ('master', 'standalone', 'supplement', 'termination')
 GROUP BY 1, 2 ORDER BY 1, 3 DESC;
