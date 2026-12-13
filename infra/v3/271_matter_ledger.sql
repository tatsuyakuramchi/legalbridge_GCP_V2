-- =====================================================================
-- 271_matter_ledger.sql（ops sql / Cloud Shell の psql / Cloud SQL Studio 用）
--
--   案件台帳（docs/v3-matter-task-unification.md）。案件とデイリータスクを案件台帳の 1 行にまとめる。
--     v3.matters.scale        … light（軽微）／ full（通常）。軽微と通常の切り替えは列を書き換えるだけ
--     v3.matters.purpose      … 軽微な案件の種別（inspection / royalty / template / other）
--     v3.matters.done_at・done_by … 完了の日時と人
--     v3.matters.from_task_id … 移行で起こした軽微な案件の印（戻すとき用）
--     v3.matters.status に todo（未着手）を足す。open は「作業中」と読む
--
--   デイリータスク（tasks の matter_id が空で request_id がある行）ごとに軽微な案件を 1 行起こし、
--   作業の matter_id と依頼の matter_id をその案件にする。デイリータスクの仕組み（依頼の種別・
--   依頼に繋いだ条件と文書・依頼者への DM）はそのまま動く。案件番号は空のまま（画面は依頼番号を出す。
--   これから受け付けた軽微な案件には MTR- を振る）。
--
--   何度流しても同じ結果。ローカルは docker compose run --rm ops sql /v3/271_matter_ledger.sql
--   （catchup_schema.sql にも入っているので、デプロイの migrate・ops upgrade でも当たる）
--   戻すときは 271_matter_ledger_rollback.sql。
-- =====================================================================

\set ON_ERROR_STOP on
\pset pager off

BEGIN;
SET LOCAL search_path = v3, public;

ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS scale text NOT NULL DEFAULT 'full';
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS purpose text;
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS done_at timestamptz;
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS done_by text;
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS from_task_id bigint;

DO $m271$
DECLARE con text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.matters'::regclass AND conname = 'matters_scale_chk') THEN
    ALTER TABLE v3.matters ADD CONSTRAINT matters_scale_chk CHECK (scale IN ('light', 'full'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.matters'::regclass AND conname = 'matters_purpose_chk') THEN
    ALTER TABLE v3.matters ADD CONSTRAINT matters_purpose_chk
      CHECK (purpose IS NULL OR purpose IN ('inspection', 'royalty', 'template', 'other'));
  END IF;
  -- 状態に todo（未着手）を足す。todo を通さない状態の CHECK（表を作ったときの名前の無いもの・
  -- 戻したあとのもの）を外して付け直す。
  FOR con IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'v3.matters'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%status%' AND pg_get_constraintdef(oid) LIKE '%waiting%'
       AND pg_get_constraintdef(oid) NOT LIKE '%todo%'
  LOOP
    EXECUTE format('ALTER TABLE v3.matters DROP CONSTRAINT %I', con);
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'v3.matters'::regclass AND conname = 'matters_status_chk') THEN
    ALTER TABLE v3.matters ADD CONSTRAINT matters_status_chk
      CHECK (status IN ('todo', 'open', 'waiting', 'blocked', 'done', 'canceled'));
  END IF;
END $m271$;

COMMENT ON COLUMN v3.matters.scale IS '案件の大きさ。light＝軽微（旧デイリータスク）／full＝通常。切り替えても行と番号は変わらない。271';
COMMENT ON COLUMN v3.matters.purpose IS '軽微な案件の種別（inspection 検収書／royalty 計算書／template 定型文書／other）。271';
COMMENT ON COLUMN v3.matters.from_task_id IS '271 の移行でデイリータスクから起こした案件の印（元の作業）。戻すときに使う';
CREATE INDEX IF NOT EXISTS matters_scale_status_idx ON v3.matters (scale, status, due_on);

-- 274（段 5）で tasks.request_id・purpose・intake_requests.handling を落としたあとは、移すものが無い
-- （軽微な案件は 273 の origin_request_id で持つ）。列があるときだけ流す。
DO $m271t$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'v3' AND table_name = 'tasks' AND column_name = 'request_id') THEN
    -- デイリータスクごとに軽微な案件を 1 行起こす。
    INSERT INTO v3.matters (title, kind, status, scale, purpose, owner_staff_id, counterparty_id,
                            requester_email, requester_slack_id, due_on, remarks, created_by, created_at,
                            updated_at, done_at, done_by, closed_at, from_task_id, title_manual)
    SELECT t.title,
           CASE t.purpose WHEN 'inspection' THEN 'outsourcing' WHEN 'royalty' THEN 'work'
                ELSE COALESCE(NULLIF(r.kind, ''), 'single') END,
           CASE t.status WHEN 'todo' THEN 'todo' WHEN 'doing' THEN 'open' WHEN 'blocked' THEN 'waiting' ELSE 'done' END,
           'light', t.purpose, t.assignee_staff_id, r.counterparty_id,
           r.requester_email, r.requester_slack_id,
           CASE WHEN t.due_at IS NULL THEN NULL ELSE (t.due_at AT TIME ZONE 'Asia/Tokyo')::date END,
           CONCAT('受付箱から受付（', COALESCE(r.request_no, '#' || r.id), '）。271 の移行でデイリータスクから起こした'),
           COALESCE(t.created_by, 'migration:271'), t.created_at, now(), t.done_at, t.done_by, t.done_at, t.id, true
      FROM v3.tasks t
      JOIN v3.intake_requests r ON r.id = t.request_id
     WHERE t.matter_id IS NULL AND t.request_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM v3.matters m WHERE m.from_task_id = t.id);

    UPDATE v3.tasks t SET matter_id = m.id, updated_at = now()
      FROM v3.matters m
     WHERE m.from_task_id = t.id AND t.matter_id IS NULL;

    UPDATE v3.intake_requests r SET matter_id = t.matter_id, updated_at = now()
      FROM v3.tasks t
     WHERE t.request_id = r.id AND r.handling = 'direct' AND r.matter_id IS NULL AND t.matter_id IS NOT NULL;
  END IF;
END $m271t$;

COMMIT;
