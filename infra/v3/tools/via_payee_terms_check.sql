-- Diagnostic (read only): terms documents (issued or draft) addressed to a person whose share is
-- "paid via the licensor" (condition_shares.via_counterparty, 221) on a condition the document carries.
-- That person's share goes on the licensor's statement and terms, so no terms document is made for them
-- (docs/royalty-shares.md §3.1.1). Void drafts on the document screen; for an issued one, decide whether
-- to keep it as a record or replace it (revision addressed to the licensor).
--
-- Run: Get-Content infra\v3\tools\via_payee_terms_check.sql -Raw | docker compose -f infra\local\docker-compose.yml exec -T db psql -U postgres -d legalbridge -f -

SET search_path = v3, public;

SELECT d.id, d.document_no, d.status, t.template_key, pp.name AS addressee,
       string_agg(DISTINCT c.condition_no, ', ') AS via_conditions
  FROM documents d
  JOIN document_template_versions tv ON tv.id = d.template_version_id
  JOIN document_templates t ON t.id = tv.template_id
  JOIN parties pp ON d.manual_inputs->>'_payeePartyId' ~ '^[0-9]+$' AND pp.id = (d.manual_inputs->>'_payeePartyId')::bigint
  JOIN document_conditions dc ON dc.document_id = d.id
  JOIN conditions c ON c.id = dc.condition_id
  JOIN condition_shares s ON s.party_id = pp.id
   AND s.condition_id = (SELECT max(cs.condition_id) FROM condition_shares cs JOIN conditions x ON x.id = cs.condition_id
                          WHERE COALESCE(x.series_id, x.id) = COALESCE(c.series_id, c.id))
 WHERE d.status IN ('issued', 'draft')
   AND t.template_key LIKE ANY (ARRAY['pub_license_terms%', 'individual_license_terms%'])
   AND COALESCE(c.distribution, 'direct') <> 'representative'
   AND COALESCE((to_jsonb(s) ->> 'via_counterparty')::boolean, false)
 GROUP BY d.id, d.document_no, d.status, t.template_key, pp.name
 ORDER BY d.status, d.id;
