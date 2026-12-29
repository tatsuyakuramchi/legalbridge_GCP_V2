-- =====================================================================
-- 支払の起点（イベント式・時限式）の食い違いを数える（ops sql / Cloud SQL Studio 用）
--
--   何度流しても読むだけ。書き込みは1つも無い。
--
--   起点に関わる欄が 3 つあり、食い違っても止まらない（docs/v4-conditions-and-triggers.md §3）。
--     条件      statement_timing  … periodic（時限式）/ event（イベント式）。空なら利用形態から推す
--     条件      settlement_mode   … once / fixed_count / term_bound / open（回数の決まり方）
--     予定の回  trigger_kind      … on_execution / on_delivery / on_inspection（出来事）/ periodic（暦）
--
--   決めたこと（2026-12-29）：条件は 1 つのまま、起点は「回ごと」に持つ。回の trigger_kind を正にする。
--     回が periodic            → 時限式（暦の締めで立つ）
--     回が on_*                → イベント式（出来事の記録で立つ）
--     回を先に持たない open    → イベント式（製造・入金のたびに立つ）
--
--   ここは、いまの条件がその決まりにどう当たるかを数える。直すものを決めるための材料。
--     1. 組み合わせごとの件数（種類 × 回数の型 × 旧い出し方 × 回の起点）
--     2. 食い違いの種類ごとの件数
--     3. 食い違いのある条件の一覧（先頭 200 件）
--
--   ★ 使い方
--     docker compose run --rm ops sql /v3/diag/trigger-consistency.sql
-- =====================================================================
SET search_path = v3, public;

-- 条件ごとに、回の起点をまとめる。有効・予定・下書きの条件だけ。
CREATE TEMP VIEW trigger_check AS
WITH s AS (
  SELECT condition_id,
         count(*)                                              AS rounds,
         count(*) FILTER (WHERE trigger_kind = 'periodic')     AS periodic_rounds,
         count(*) FILTER (WHERE trigger_kind <> 'periodic')    AS event_rounds,
         count(*) FILTER (WHERE pay_on IS NULL)                AS rounds_without_pay_on,
         string_agg(DISTINCT trigger_kind, '+' ORDER BY trigger_kind) AS trigger_kinds
    FROM condition_schedules GROUP BY condition_id
)
SELECT c.id, c.condition_no, c.name, c.kind, c.direction, c.status,
       to_jsonb(c) ->> 'usage_type'      AS usage_type,
       c.settlement_mode, c.statement_timing,
       COALESCE(s.rounds, 0)             AS rounds,
       COALESCE(s.periodic_rounds, 0)    AS periodic_rounds,
       COALESCE(s.event_rounds, 0)       AS event_rounds,
       COALESCE(s.rounds_without_pay_on, 0) AS rounds_without_pay_on,
       COALESCE(s.trigger_kinds, '（回なし）') AS trigger_kinds,
       -- いまの読み方（server/royalty/ledger-service.ts の timingOf と同じ 3 段）
       CASE WHEN c.settlement_mode = 'open' THEN 'イベント式'
            WHEN c.settlement_mode IN ('once', 'fixed_count', 'term_bound') THEN '時限式'
            WHEN c.statement_timing = 'event' THEN 'イベント式'
            WHEN c.statement_timing = 'periodic' THEN '時限式'
            WHEN to_jsonb(c) ->> 'usage_type' IN ('pub_print', 'oem') THEN 'イベント式（推した）'
            ELSE '時限式（推した）' END  AS いまの読み方,
       -- 新しい決まり（回ごとの起点）
       CASE WHEN COALESCE(s.periodic_rounds, 0) > 0 AND COALESCE(s.event_rounds, 0) > 0 THEN '両方（回ごと）'
            WHEN COALESCE(s.periodic_rounds, 0) > 0 THEN '時限式'
            WHEN COALESCE(s.event_rounds, 0) > 0 THEN 'イベント式'
            WHEN c.settlement_mode = 'open' THEN 'イベント式'
            ELSE '決まらない（回なし）' END AS 新しい決まり
  FROM conditions c LEFT JOIN s ON s.condition_id = c.id
 WHERE c.status IN ('active', 'scheduled', 'draft');

\echo
\echo '== 1. 組み合わせごとの件数 =='
SELECT kind AS 種類, COALESCE(settlement_mode, '（空）') AS 回数の型, COALESCE(statement_timing, '（空）') AS 旧い出し方,
       trigger_kinds AS 回の起点, いまの読み方, 新しい決まり, count(*) AS 件数
  FROM trigger_check GROUP BY 1, 2, 3, 4, 5, 6 ORDER BY 件数 DESC;

-- 食い違いの種類。1 つの条件が複数に当たることがある。
CREATE TEMP VIEW trigger_problems AS
SELECT id, 'A 回は出来事なのに、条件は時限式と読まれている' AS 食い違い, 1 AS ord
  FROM trigger_check WHERE event_rounds > 0 AND periodic_rounds = 0 AND いまの読み方 LIKE '時限式%'
UNION ALL
SELECT id, 'B 1 つの条件に、出来事の回と暦の回が両方ある（回ごとの起点の対象）', 2
  FROM trigger_check WHERE event_rounds > 0 AND periodic_rounds > 0
UNION ALL
SELECT id, 'C 回数の型が空（利用形態などから推している）', 3
  FROM trigger_check WHERE settlement_mode IS NULL
UNION ALL
SELECT id, 'D 旧い出し方と回数の型が食い違う', 4
  FROM trigger_check WHERE (statement_timing = 'event' AND settlement_mode IN ('once', 'fixed_count', 'term_bound'))
                        OR (statement_timing = 'periodic' AND settlement_mode = 'open')
UNION ALL
SELECT id, 'E 期間で決まる型なのに、暦の回が 1 つも無い', 5
  FROM trigger_check WHERE settlement_mode = 'term_bound' AND periodic_rounds = 0
UNION ALL
SELECT id, 'F 回数無制限なのに、暦の回がある', 6
  FROM trigger_check WHERE settlement_mode = 'open' AND periodic_rounds > 0
UNION ALL
SELECT id, 'G 回も無く、回数無制限でもない（起点が決まらない）', 7
  FROM trigger_check WHERE rounds = 0 AND settlement_mode IS DISTINCT FROM 'open'
UNION ALL
SELECT id, 'H 支払期日の入っていない回がある', 8
  FROM trigger_check WHERE rounds_without_pay_on > 0;

\echo
\echo '== 2. 食い違いの種類ごとの件数 =='
SELECT p.食い違い, count(*) AS 条件の数,
       count(*) FILTER (WHERE t.kind = 'license') AS うち許諾,
       count(*) FILTER (WHERE t.kind IN ('service', 'expense')) AS うち業務委託・経費
  FROM trigger_problems p JOIN trigger_check t USING (id)
 GROUP BY p.食い違い, p.ord ORDER BY p.ord;

\echo
\echo '== 3. 食い違いのある条件（先頭 200 件。A・C・H だけの条件は数が多いので出さない）=='
SELECT t.condition_no AS 条件番号, left(t.name, 30) AS 条件名, t.kind AS 種類,
       COALESCE(t.settlement_mode, '（空）') AS 回数の型, COALESCE(t.statement_timing, '（空）') AS 旧い出し方,
       t.trigger_kinds AS 回の起点, t.rounds AS 回の数, t.いまの読み方, t.新しい決まり,
       string_agg(left(p.食い違い, 1), '' ORDER BY p.ord) AS 食い違い
  FROM trigger_problems p JOIN trigger_check t USING (id)
 GROUP BY t.id, t.condition_no, t.name, t.kind, t.settlement_mode, t.statement_timing, t.trigger_kinds, t.rounds, t.いまの読み方, t.新しい決まり
HAVING bool_or(p.ord NOT IN (1, 3, 8))
 ORDER BY min(p.ord), t.condition_no LIMIT 200;
