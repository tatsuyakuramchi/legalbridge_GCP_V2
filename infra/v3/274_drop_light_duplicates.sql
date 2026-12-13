-- =====================================================================
-- 274_drop_light_duplicates.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   案件台帳 段 5（docs/v3-matter-task-unification.md §11.3）。273 で軽微な案件の
--   「依頼・種別・扱い」を案件の列から読むようにしたので、二重に持っていた古い列を落とす：
--     v3.tasks.request_id          → matters.origin_request_id ＋ tasks.task_type = 'request'
--     v3.tasks.purpose             → matters.purpose
--     v3.intake_requests.handling  → 案件の scale（軽微＝direct / 通常＝matter）から導く
--   一緒に落とすもの：tasks_request_uidx・tasks_purpose_chk・intake_requests_handling_chk・
--   intake_requests_direct_idx。受付済の CHECK は「受付済なら案件がある」だけにする
--   （intake_requests_accepted_matter_chk。これが 274 を流した印。004_amend はこれを見て
--   古い列を作り直さない）。
--
--   流す順：273 → 段 5 のアプリを出す → 274。古いアプリは落とす列を読むので、274 は
--   アプリを出してから。戻せない（落とした列は 273 の列から作り直せるが、戻す SQL は置かない）。
--   何度流しても同じ結果。catchup_schema.sql・deploy-migrations.txt には入れていない
--   （デプロイの migrate はアプリの配備より前に走るため）。段 5 のアプリが動いてから手で流す：
--     本番：Cloud SQL Studio または psql で このファイル
--     ローカル：docker compose run --rm ops sql /v3/274_drop_light_duplicates.sql
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;
SET LOCAL search_path = v3, public;

-- 273 が当たっていること（軽微な案件は必ず元の依頼を持つ）。
DO $m274$
DECLARE n bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'v3' AND table_name = 'matters' AND column_name = 'origin_request_id') THEN
    RAISE EXCEPTION '先に 273_matter_origin_request.sql を流してください';
  END IF;
  SELECT count(*) INTO n FROM v3.matters WHERE scale = 'light' AND origin_request_id IS NULL;
  IF n > 0 THEN
    RAISE EXCEPTION '元の依頼の無い軽微な案件が % 件あります。先に 273_matter_origin_request.sql をもう一度流してください', n;
  END IF;
  SELECT count(*) INTO n FROM v3.intake_requests WHERE state = 'accepted' AND matter_id IS NULL;
  IF n > 0 THEN
    RAISE EXCEPTION '案件の無い受付済の依頼が % 件あります（271 で軽微な案件に入っているはず）', n;
  END IF;
END $m274$;

-- 期限一覧の作業の行：依頼番号は案件の元の依頼から（tasks.request_id を見ない形にしてから列を落とす）。
CREATE OR REPLACE VIEW v3.v_deadlines AS
SELECT 'matter'::text AS source, m.id AS ref_id, m.matter_no AS ref_no,
       m.title, m.due_on AS due_on, m.status
  FROM v3.matters m
 WHERE m.due_on IS NOT NULL AND m.status NOT IN ('done', 'canceled')
UNION ALL
SELECT 'agreement', a.id, a.agreement_no, a.title,
       CASE WHEN a.auto_renewal AND a.renewal_notice_months IS NOT NULL
            THEN a.expires_on - (a.renewal_notice_months || ' months')::interval
            ELSE a.expires_on END::date,
       a.status
  FROM v3.agreements a
 WHERE a.expires_on IS NOT NULL AND a.status = 'executed'
UNION ALL
SELECT 'payment', p.id, p.payment_no,
       COALESCE(pt.name, '') || ' への支払', p.due_on, p.status
  FROM v3.payments p
  LEFT JOIN v3.parties pt ON pt.id = p.party_id
 WHERE p.due_on IS NOT NULL AND p.status IN ('planned', 'approved')
UNION ALL
SELECT 'schedule', s.id, c.condition_no, c.name, COALESCE(s.pay_on, s.due_on), c.status
  FROM v3.condition_schedules s
  JOIN v3.conditions c ON c.id = s.condition_id
 WHERE COALESCE(s.pay_on, s.due_on) IS NOT NULL AND c.status = 'active'
UNION ALL
SELECT 'task', t.id, COALESCE(m.matter_no, r.request_no), t.title,
       (t.due_at AT TIME ZONE 'Asia/Tokyo')::date, t.status
  FROM v3.tasks t
  LEFT JOIN v3.matters m ON m.id = t.matter_id
  LEFT JOIN v3.intake_requests r ON r.id = m.origin_request_id
 WHERE t.due_at IS NOT NULL AND t.status <> 'done';

-- 受付済なら案件がある（軽微でも通常でも）。handling を見る古い CHECK を替える。
ALTER TABLE v3.intake_requests DROP CONSTRAINT IF EXISTS intake_requests_accepted_chk;
DO $m274c$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.intake_requests'::regclass AND conname = 'intake_requests_accepted_matter_chk') THEN
    ALTER TABLE v3.intake_requests ADD CONSTRAINT intake_requests_accepted_matter_chk
      CHECK (state <> 'accepted' OR matter_id IS NOT NULL);
  END IF;
END $m274c$;

ALTER TABLE v3.intake_requests DROP CONSTRAINT IF EXISTS intake_requests_handling_chk;
DROP INDEX IF EXISTS v3.intake_requests_direct_idx;
ALTER TABLE v3.intake_requests DROP COLUMN IF EXISTS handling;

ALTER TABLE v3.tasks DROP CONSTRAINT IF EXISTS tasks_owner_chk;
ALTER TABLE v3.tasks DROP CONSTRAINT IF EXISTS tasks_purpose_chk;
DROP INDEX IF EXISTS v3.tasks_request_uidx;
ALTER TABLE v3.tasks DROP COLUMN IF EXISTS request_id;
ALTER TABLE v3.tasks DROP COLUMN IF EXISTS purpose;

-- request_id の部分索引だった tasks_request_status_idx（272 の印）は列と一緒に消えるので、依頼の作業の印で
-- 張り直す。消えている間に 004_amend が流れて matter_id を空にできる形に戻していたら、それも直す。
CREATE INDEX IF NOT EXISTS tasks_request_status_idx ON v3.tasks (status, due_at) WHERE task_type = 'request';
ALTER TABLE v3.tasks ALTER COLUMN matter_id SET NOT NULL;
DROP INDEX IF EXISTS v3.tasks_daily_idx;

COMMIT;

\echo '--- 段 5 の古い列（0 であること）・受付済の CHECK（1 であること） ---'
SELECT (SELECT count(*) FROM information_schema.columns
         WHERE table_schema = 'v3' AND ((table_name = 'tasks' AND column_name IN ('request_id', 'purpose'))
                                     OR (table_name = 'intake_requests' AND column_name = 'handling'))) AS 古い列,
       (SELECT count(*) FROM pg_constraint
         WHERE conrelid = 'v3.intake_requests'::regclass AND conname = 'intake_requests_accepted_matter_chk') AS 受付済のCHECK;
