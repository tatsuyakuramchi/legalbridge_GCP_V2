-- 273_matter_origin_request.sql を戻す（274 を流していたら戻せない。274 は戻せない）。
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = v3, public;
UPDATE v3.tasks SET task_type = NULL WHERE task_type = 'request';
-- 期限一覧が origin_request_id を見ているので、tasks.request_id を見る形に戻してから列を落とす。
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
  LEFT JOIN v3.intake_requests r ON r.id = t.request_id
 WHERE t.due_at IS NOT NULL AND t.status <> 'done';
DROP INDEX IF EXISTS v3.matters_origin_request_uidx;
ALTER TABLE v3.matters DROP COLUMN IF EXISTS origin_request_id;
COMMIT;
