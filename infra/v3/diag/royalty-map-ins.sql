-- =====================================================================
-- 許諾料の計算書（ボードゲーム）で OUT 先に作者の条件（IN）が載らない理由を見る
-- （ops sql 用）
--
--   何度流しても読むだけ。書き込みは1つも無い。
--
--   計算書のマップは、OUT 先ごとに次をすべて満たす IN 条件だけを載せる：
--     ・利用区分が OUT と同じ（再許諾／自社製造・他社販売／自社製造・自社販売）
--     ・状態が有効（active）
--     ・その作品そのものに付いている（原作に付いた条件は見ない）
--     ・許諾先指定が空か、その OUT 先を指している
--   ここではその作品・原作・派生の条件を全部並べ、外れた理由を「マップ」の列に出す。
--
--   ★ 使い方（w は作品名の一部。作品が複数当たればそれぞれ出る）
--     docker compose run --rm ops sql /v3/diag/royalty-map-ins.sql w=キャットと塔
-- =====================================================================

\pset pager off

\if :{?w}
\else
\echo '作品名を w=… で渡してください（例: w=キャットと塔）'
\quit
\endif

-- ---------------------------------------------------------------------
-- 1. 当たった作品
-- ---------------------------------------------------------------------
SELECT id AS work_id, title
  FROM v3.works
 WHERE title ILIKE '%' || :'w' || '%'
 ORDER BY id;

-- ---------------------------------------------------------------------
-- 2. その作品・原作（親）・派生（子）に付いた許諾の条件と OUT 条件
-- ---------------------------------------------------------------------
WITH w AS (
  SELECT id FROM v3.works WHERE title ILIKE '%' || :'w' || '%'
),
lin AS (
  SELECT w.id AS base, w.id AS wid, 'この作品' AS rel FROM w
  UNION ALL SELECT w.id, l.parent_work_id, '原作（親）'
    FROM v3.work_lineage l JOIN w ON l.child_work_id = w.id
  UNION ALL SELECT w.id, l.child_work_id, '派生（子）'
    FROM v3.work_lineage l JOIN w ON l.parent_work_id = w.id
)
SELECT lin.base                                   AS 調べた作品,
       lin.rel                                    AS 関係,
       wk.id                                      AS work_id,
       wk.title                                   AS 作品名,
       c.id,
       c.condition_no                             AS 条件番号,
       c.direction                                AS 向き,
       c.kind,
       COALESCE(c.usage_type, '（空）')           AS 利用区分,
       c.status                                   AS 状態,
       c.pricing_model,
       round(c.rate_ppm / 10000.0, 2)             AS 料率,
       c.unit_amount                              AS 単価,
       p.name                                     AS 相手,
       tp.name                                    AS 許諾先指定,
       c.series_id,
       CASE
         WHEN c.direction = 'in' AND c.kind <> 'license'                              THEN '× 許諾の条件ではない'
         WHEN c.direction = 'in' AND COALESCE(c.usage_type, '') NOT IN ('in_house', 'oem', 'sublicense')
                                                                                     THEN '× 利用区分がボードゲームの3つ以外'
         WHEN c.status <> 'active'                                                    THEN '× 有効ではない（' || c.status || '）'
         WHEN lin.rel <> 'この作品'                                                   THEN '× この作品に付いていない'
         WHEN c.direction = 'out' AND c.usage_type IS NULL                            THEN '× 利用区分が空（警告に出る）'
         WHEN c.direction = 'out' AND c.usage_type NOT IN ('oem', 'sublicense')       THEN '× OUT の利用区分が対象外'
         WHEN c.direction = 'in' AND c.target_party_id IS NOT NULL                    THEN '○ ' || COALESCE(tp.name, '?') || ' の OUT にだけ載る'
         ELSE '○ 載る'
       END                                        AS マップ
  FROM lin
  JOIN v3.works wk     ON wk.id = lin.wid
  JOIN v3.conditions c ON c.work_id = lin.wid
  LEFT JOIN v3.parties p  ON p.id  = c.counterparty_id
  LEFT JOIN v3.parties tp ON tp.id = c.target_party_id
 WHERE c.kind = 'license' OR c.direction = 'out'
 ORDER BY lin.base, lin.rel, c.direction, c.usage_type NULLS FIRST, c.id;
