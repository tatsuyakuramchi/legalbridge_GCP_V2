-- =====================================================================
-- トーネードスプラッシュの契約・条件を、いまの決まりに合わせて整える（2026-12-23）
--
--   すること（空の欄を埋めるだけ。入っている値は替えない）
--     1 ミニ拡張の 3 条件（CL-2026-00112／00113／00114）：取引モデルを、条件名のとおりに入れる
--         自社製造・自社販売 → in_house　再許諾 → sublicense　自社製造・他社販売 → oem
--       終了日が空なら、本体と同じ 2029-05-12 にする（料率は本体の IN 契約を踏襲していて、いまの値のまま）
--     2 本体・ミニ拡張の個別契約（…-W-2026-0001／0002。番号を付け直したあとでも旧番号で当たる）：
--       満了日が空なら、本体の条件と同じ 2029-05-12 にする
--     3 Meanbook（タイ語版。CL-2026-00443。OUT）：取引モデルが空なら oem（当社の OEM 版の卸先。ほかの 7 社と同じ）
--   しないこと：料率・開始日・実績・支払・番号（番号は diag/renumber-agreement.sql）。
--
--   ★ 使い方（既定はお試しで、何も書き込まない）
--     お試し： docker compose run --rm ops sql /v3/diag/fix-tornado-splash.sql
--     書き込む：docker compose run --rm ops sql /v3/diag/fix-tornado-splash.sql write=1
--   何度流しても同じ（2 回目以降は 0 件）。
-- =====================================================================
\set ON_ERROR_STOP on
\pset pager off
\if :{?write}
\else
\set write 0
\endif
SET search_path = v3, public;

BEGIN;
CREATE TEMP TABLE fixed (what text, target_type text, target_id bigint, no text, field text, was text, now_ text) ON COMMIT DROP;

WITH want(condition_no, usage, dir) AS (VALUES
  ('CL-2026-00112', 'in_house', 'in'), ('CL-2026-00113', 'sublicense', 'in'), ('CL-2026-00114', 'oem', 'in'), ('CL-2026-00443', 'oem', 'out')
), u AS (
  UPDATE conditions c SET usage_type = w.usage, updated_at = now()
    FROM want w
   WHERE c.condition_no = w.condition_no AND c.direction = w.dir AND c.usage_type IS NULL AND c.status IN ('active', 'scheduled')
  RETURNING c.id, c.condition_no, w.usage
)
INSERT INTO fixed SELECT '取引モデルを入れる', 'condition', id, condition_no, 'usage_type', NULL, usage FROM u;

WITH u AS (
  UPDATE conditions c SET term_end = DATE '2029-05-12', updated_at = now()
   WHERE c.condition_no IN ('CL-2026-00112', 'CL-2026-00113', 'CL-2026-00114') AND c.term_end IS NULL AND c.status IN ('active', 'scheduled')
  RETURNING c.id, c.condition_no
)
INSERT INTO fixed SELECT '終了日を本体と同じに', 'condition', id, condition_no, 'term_end', NULL, '2029-05-12' FROM u;

WITH u AS (
  UPDATE agreements a SET expires_on = DATE '2029-05-12', updated_at = now()
   WHERE (a.agreement_no IN ('LIC-LO-2026-0001-W-2026-0001', 'LIC-LO-2026-0001-W-2026-0002')
          OR to_jsonb(a)->'former_nos' ?| ARRAY['LIC-LO-2026-0001-W-2026-0001', 'LIC-LO-2026-0001-W-2026-0002'])
     AND a.kind = 'supplement' AND a.expires_on IS NULL AND a.terminated_on IS NULL
  RETURNING a.id, a.agreement_no
)
INSERT INTO fixed SELECT '満了日を本体と同じに', 'agreement', id, agreement_no, 'expires_on', NULL, '2029-05-12' FROM u;

INSERT INTO audit_events (actor, action, target_type, target_id, detail)
SELECT 'sql:fix-tornado-splash', target_type || '.field', target_type, target_id,
       jsonb_build_object('mode', 'sql_fix', 'field', field, 'from', was, 'to', now_, 'reason', 'トーネードスプラッシュ：' || what)
  FROM fixed;

SELECT what AS すること, no AS 番号, field AS 欄, COALESCE(was, '（空）') AS 前, now_ AS 後 FROM fixed ORDER BY target_type DESC, no, field;
SELECT count(*) AS 直した件数 FROM fixed;

\if :write
COMMIT;
\echo '書き込みました。'
\else
ROLLBACK;
\echo 'お試しです。何も書き込んでいません。書き込むには write=1 を足してください。'
\endif
