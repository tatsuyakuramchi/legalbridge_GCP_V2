-- =====================================================================
-- 「変更・終了の書面を作る」（契約の画面）が、ある作品・取引先でうまく出ないとき、
-- 契約と条件明細がどう登録されているかを見る（ops sql / Cloud SQL Studio 用）
--
--   何度流しても読むだけ。書き込みは1つも無い。
--
--   ★ 使い方（作品名か取引先名の一部を渡す）
--     docker compose run --rm ops sql /v3/diag/license-desk-check.sql q=トーネード
--     Cloud SQL Studio では、\ で始まる行を消し、:'q' を '名前の一部' に置き換えて流す。
--
--   ★ 読む順番
--     1 … 当たった契約。「ボタン」が「出る」以外なら、その契約にはボタンが出ない。
--     2 … 当たった条件明細。「書面作成に出るか」が「出る」以外なら、ダイアログの表に出ない。
--     3 … 契約ごとに、ダイアログに出る条件の本数（0 本の契約は、開いても表が空）。
-- =====================================================================
\pset pager off
\if :{?q}
\else
\set q '作品名か取引先名の一部'
\endif
SET search_path = v3, public;

\echo '--- 1. 契約（取引先名・件名・番号・作品名のどれかに当たるもの）'
SELECT a.id, a.agreement_no AS 番号, a.kind AS 種類, COALESCE(a.domain, '（未設定）') AS 事業, a.status AS 状態,
       left(a.title, 30) AS 件名, p.name AS 取引先, pa.agreement_no AS 親契約,
       a.expires_on AS 満了日, a.auto_renewal AS 自動更新,
       CASE WHEN a.kind NOT IN ('master', 'standalone', 'supplement') THEN '出ない：種類が ' || a.kind
            WHEN a.status = 'terminated' THEN '出ない：解除済み'
            WHEN a.domain IS NOT NULL AND a.domain <> 'license' THEN '出ない：事業が ' || a.domain
            ELSE '出る' END AS ボタン
  FROM agreements a
  JOIN parties p ON p.id = a.counterparty_id
  LEFT JOIN agreements pa ON pa.id = a.parent_id
 WHERE p.name ILIKE '%' || :'q' || '%' OR a.title ILIKE '%' || :'q' || '%' OR a.agreement_no ILIKE '%' || :'q' || '%'
    OR EXISTS (SELECT 1 FROM conditions c JOIN works w ON w.id = c.work_id
                WHERE c.agreement_id = a.id AND w.title ILIKE '%' || :'q' || '%')
 ORDER BY COALESCE(a.parent_id, a.id), a.id;

\echo '--- 2. 条件明細（作品名・条件名・取引先名のどれかに当たるもの）'
SELECT c.id, c.condition_no AS 条件番号, left(c.name, 30) AS 条件名, w.title AS 作品, c.kind AS 種類, c.status AS 状態,
       COALESCE(c.usage_type, '（空）') AS 取引モデル, round(c.rate_ppm / 10000.0, 2) AS 料率, c.term_start AS 開始, c.term_end AS 終了,
       COALESCE(a.agreement_no, '（契約なし）') AS 契約, a.kind AS 契約の種類, p.name AS 取引先,
       CASE WHEN c.kind <> 'license' THEN '出ない：種類が ' || c.kind || '（ライセンスの条件ではない）'
            WHEN c.status NOT IN ('active', 'scheduled') THEN '出ない：状態が ' || c.status
            WHEN c.agreement_id IS NULL THEN '出ない：どの契約にも付いていない'
            WHEN c.usage_type IS NULL THEN '出る（取引モデルが空。相手先の追加には使えない）'
            ELSE '出る' END AS 書面作成に出るか
  FROM conditions c
  LEFT JOIN works w ON w.id = c.work_id
  LEFT JOIN agreements a ON a.id = c.agreement_id
  LEFT JOIN parties p ON p.id = c.counterparty_id
 WHERE w.title ILIKE '%' || :'q' || '%' OR c.name ILIKE '%' || :'q' || '%' OR p.name ILIKE '%' || :'q' || '%'
 ORDER BY w.title NULLS LAST, c.id;

\echo '--- 3. 契約ごとに、ダイアログに出る条件の本数（その契約と、下の個別契約の条件）'
SELECT a.id, a.agreement_no AS 番号, a.kind AS 種類, left(a.title, 30) AS 件名,
       (SELECT count(*) FROM conditions c LEFT JOIN agreements ca ON ca.id = c.agreement_id
         WHERE c.kind = 'license' AND c.status IN ('active', 'scheduled')
           AND (c.agreement_id = a.id OR (ca.parent_id = a.id AND ca.kind IN ('supplement', 'standalone')))) AS 出る条件,
       (SELECT count(*) FROM conditions c LEFT JOIN agreements ca ON ca.id = c.agreement_id
         WHERE c.kind = 'license' AND c.status IN ('active', 'scheduled') AND c.usage_type IN ('sublicense', 'oem')
           AND (c.agreement_id = a.id OR (ca.parent_id = a.id AND ca.kind IN ('supplement', 'standalone')))) AS うち再許諾・OEM
  FROM agreements a
  JOIN parties p ON p.id = a.counterparty_id
 WHERE p.name ILIKE '%' || :'q' || '%' OR a.title ILIKE '%' || :'q' || '%' OR a.agreement_no ILIKE '%' || :'q' || '%'
    OR EXISTS (SELECT 1 FROM conditions c JOIN works w ON w.id = c.work_id
                WHERE c.agreement_id = a.id AND w.title ILIKE '%' || :'q' || '%')
 ORDER BY COALESCE(a.parent_id, a.id), a.id;
