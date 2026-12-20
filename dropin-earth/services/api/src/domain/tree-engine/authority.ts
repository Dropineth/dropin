// The caller owns the transaction, its isolation level and its tenant binding.
// A missing migration or an unavailable authority must abort the transaction.
export type Query = <T extends Record<string, unknown>>(sql: string, params: unknown[]) => Promise<T[]>;
export type PlantingBinding = Readonly<{ contributorId: string; orderedAt: string; gpsHash: string }>;

const identifier = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,239}$/;
const digest = /^[a-f0-9]{64}$/;

// Select the latest facts *before* testing eligibility. An expired replacement,
// funding challenge or new project generation must never revive an older grant.
// Project funding is an eligibility check only. Per-unit cash is reserved separately.
const eligibleProject = `
  SELECT p.id, funded.transitioned_at AS funded_at,
         r.valid_until AS project_until,
         (f.fact_record #>> '{candidate,validUntil}')::timestamptz AS funding_until,
         least(p.target_tree_count, (r.fact_record #>> '{intervention,targetTreeCount}')::bigint) AS capacity,
         (r.fact_record #>> '{intervention,startsAt}')::timestamptz AS starts_at,
         (r.fact_record #>> '{intervention,endsAt}')::timestamptz AS ends_at
    FROM projects.projects p
    JOIN organizations.organizations org ON org.id = p.organization_id
    CROSS JOIN LATERAL projects.current_authority(p.id) a
    CROSS JOIN LATERAL (
      SELECT registration_root, registered_at, valid_until, fact_record
        FROM projects.project_lifecycle_registration_facts
       WHERE organization_id = p.organization_id AND project_id = p.id
       ORDER BY generation DESC LIMIT 1
    ) r
    JOIN projects.project_lifecycle_transition_facts funded
      ON funded.registration_root = r.registration_root
     AND funded.organization_id = p.organization_id AND funded.project_id = p.id
     AND funded.to_stage = 'FUNDED' AND funded.source_kind = 'funding'
    CROSS JOIN LATERAL (
      SELECT id, projection_root, published_at, fact_record, publisher_id, publisher_snapshot
        FROM funding.accountability_publication_facts
       WHERE organization_id = p.organization_id AND project_id = p.id
       ORDER BY (fact_record->>'projectSequence')::bigint DESC LIMIT 1
    ) f
   WHERE p.organization_id = $1 AND p.id = $2
     AND p.organization_id = current_setting('app.organization_id', true)
     AND org.verification_status = 'verified' AND org.accreditation_status = 'approved'
     AND p.project_type IN ('reforestation', 'ecosystem_restoration') AND p.target_tree_count > 0
     AND a.status IN ('active', 'monitored') AND a.governance_approval_id IS NOT NULL
     AND a.updated_at <= statement_timestamp()
     AND projects.project_lifecycle_current_stage(p.organization_id, p.id)
         IN ('FUNDED', 'VERIFIED', 'LONG_TERM_OBSERVATION')
     AND r.registered_at <= statement_timestamp() AND r.valid_until > statement_timestamp()
     AND r.fact_record #>> '{intervention,interventionType}' = p.project_type
     AND (r.fact_record #>> '{intervention,targetTreeCount}')::bigint > 0
     AND funded.transitioned_at <= statement_timestamp()
     AND f.published_at <= funded.transitioned_at
     AND funded.fact_record #> '{source,projectionRoots}' = jsonb_build_array(f.projection_root)
     AND funded.fact_record #> '{source,allocatedCents}' = f.fact_record #> '{candidate,totals,allocatedCents}'
     AND (f.fact_record #>> '{candidate,totals,allocatedCents}')::bigint > 0
     AND (f.fact_record #>> '{candidate,totals,challengedCents}')::bigint = 0
     AND funding.accountability_actor_is_current(f.publisher_snapshot, f.publisher_id, $1,
          'funding:accountability_publish', ARRAY['owner','admin']::text[])
     AND statement_timestamp() BETWEEN (f.fact_record #>> '{candidate,validFrom}')::timestamptz
                                   AND (f.fact_record #>> '{candidate,validUntil}')::timestamptz
     AND NOT EXISTS (
       SELECT 1 FROM funding.accountability_control_facts WHERE publication_id = f.id
     )`;

async function allowed(query: Query, sql: string, params: unknown[]) {
  const rows = await query<{ allowed: boolean }>(sql, params);
  return rows.length === 1 && rows[0]?.allowed === true;
}

export async function checkProject(query: Query, orgId: string, projectId: string): Promise<boolean> {
  if (!identifier.test(orgId) || !identifier.test(projectId)) return false;
  return allowed(query, `SELECT EXISTS (${eligibleProject}) AS allowed`, [orgId, projectId]);
}

// Call before admitting a new commitment in the same serializable transaction
// as the append. A funded intervention may cover only part of the project.
// Keep one hour of both authorities for reconciliation after monitoring ends.
export async function checkHorizon(
  query: Query, orgId: string, projectId: string, monitorUntil: string, registering: boolean, guardianId: string,
): Promise<boolean> {
  if (!identifier.test(orgId) || !identifier.test(projectId) || !identifier.test(guardianId)
    || !Number.isFinite(Date.parse(monitorUntil))
    || new Date(monitorUntil).toISOString() !== monitorUntil) return false;
  return allowed(query, `WITH eligible AS (${eligibleProject})
    SELECT EXISTS (
      SELECT 1 FROM eligible
       WHERE current_setting('tree.project_id', true) = $2
         AND $3::timestamptz > statement_timestamp() AND $3::timestamptz > starts_at
         AND $3::timestamptz + interval '1 hour' <= project_until
         AND $3::timestamptz + interval '1 hour' <= funding_until
         -- Resolve the same durable binding required by the command route.
         -- A verifier-only member cannot submit a planting report.
         AND EXISTS (
           SELECT 1 FROM unnest(ARRAY['owner','admin','researcher','community']) AS permitted(role)
           CROSS JOIN LATERAL identity.resolve_authorization_binding($5, permitted.role, $1) guardian
           WHERE guardian.participant_type = 'human' AND guardian.participant_verification_status = 'verified'
             AND permitted.role = ANY(guardian.participant_roles)
             AND guardian.bound_organization_id = $1 AND guardian.organization_verification_status = 'verified'
             AND guardian.membership_id <> '' AND guardian.membership_role = permitted.role
             AND guardian.membership_status = 'active' AND guardian.organization_accreditation_status = 'approved'
             AND guardian.latest_accreditation_id <> '' AND guardian.latest_accreditation_status = 'approved'
         )
         AND (SELECT count(*) FROM tree.events
               WHERE organization_id = $1 AND project_id = $2 AND revision = 1)
             + CASE WHEN $4::boolean THEN 1 ELSE 0 END <= capacity
    ) AS allowed`, [orgId, projectId, monitorUntil, registering, guardianId]);
}

// Use only for new commitments. Monitoring and reconciliation must
// continue after the planting window ends.
export async function checkPlantingWindow(query: Query, orgId: string, projectId: string): Promise<boolean> {
  if (!identifier.test(orgId) || !identifier.test(projectId)) return false;
  return allowed(query, `WITH eligible AS (${eligibleProject})
    SELECT EXISTS (SELECT 1 FROM eligible WHERE starts_at <= statement_timestamp()
      AND (ends_at IS NULL OR ends_at > statement_timestamp() + interval '1 hour')) AS allowed`, [orgId, projectId]);
}

// A registration hash identifies a record. Only the terminal, human-verified
// decision authorizes reliance. Any later event (including a challenge) makes
// the decision stale until CanopyProof completes its own review again.
export async function checkEvidence(
  query: Query, orgId: string, projectId: string, evidenceRoot: string, binding: PlantingBinding,
): Promise<boolean> {
  if (!identifier.test(orgId) || !identifier.test(projectId) || !digest.test(evidenceRoot)
    || !binding || !identifier.test(binding.contributorId) || !digest.test(binding.gpsHash)
    || !Number.isFinite(Date.parse(binding.orderedAt))
    || new Date(binding.orderedAt).toISOString() !== binding.orderedAt) return false;

  return allowed(query, `
    WITH eligible AS (${eligibleProject})
    SELECT EXISTS (
      SELECT 1
        FROM eligible p
        JOIN evidence.evidence_objects e ON e.project_id = p.id AND e.organization_id = $1
        CROSS JOIN LATERAL verification.evidence_final_verification_seed_at(
          e.id, (SELECT max(sequence_no) FROM audit.domain_events WHERE stream_id = e.id)
        ) AS terminal(fact)
        JOIN verification.evidence_final_decisions d
          ON d.evidence_id = e.id AND d.evidence_root = e.evidence_root
         AND d.id = terminal.fact->>'currentDecisionId'
         AND d.decision_root = terminal.fact->>'currentDecisionRoot'
        JOIN verification.evidence_validation_runs v
          ON v.evidence_id = e.id AND v.id = d.validation_run_id AND v.validation_root = d.validation_root
        JOIN verification.evidence_human_reviews h
          ON h.evidence_id = e.id AND h.id = d.human_review_id AND h.review_root = d.human_review_root
       WHERE e.evidence_root = $3 AND e.evidence_type = 'tree_planting'
         AND e.contributor_id = $4 AND e.gps_hash = $5
         AND p.funded_at <= $6::timestamptz AND e.observed_at >= $6::timestamptz
         AND e.observed_at >= p.starts_at AND (p.ends_at IS NULL OR e.observed_at < p.ends_at)
         AND e.created_at <= v.executed_at AND v.executed_at <= h.reviewed_at
         AND h.reviewed_at <= d.decided_at AND d.decided_at <= statement_timestamp()
         AND e.verification_status = 'validated' AND v.outcome = 'pass'
         AND terminal.fact->>'state' = 'verified' AND d.decision = 'verify' AND h.decision = 'approve'
         AND d.verifier_id <> h.reviewer_id AND e.contributor_id NOT IN (h.reviewer_id, d.verifier_id)
         AND evidence.actor_has_registration_role(e.contributor_id, $1, e.contributor_role)
         AND verification.actor_snapshot_is_valid(
           h.reviewer_snapshot, h.reviewer_id, $1, 'human', ARRAY['verifier','researcher']::text[])
         AND verification.actor_snapshot_is_valid(
           d.verifier_snapshot, d.verifier_id, $1, 'human', ARRAY['verifier']::text[])
         AND d.verifier_snapshot->>'accreditationStatus' = 'approved'
         -- Human field review can rely on externally held originals. Once the
         -- device or upload path is used, its separate custody stream is binding.
         AND (
           (e.device_fingerprint_hash IS NULL AND e.offline_sync_id IS NULL AND NOT EXISTS (
             SELECT 1 FROM evidence.media_upload_intent_facts WHERE evidence_id = e.id
           ))
           OR EXISTS (
             SELECT 1 FROM evidence.media_object_facts m
             CROSS JOIN LATERAL evidence.effective_media_object_projection(
               m.id, date_trunc('milliseconds', statement_timestamp())
             ) media
             WHERE m.evidence_id = e.id AND m.content_hash = e.media_hash
               AND m.organization_id = e.organization_id AND m.project_id = e.project_id
               AND m.stored_at <= h.reviewed_at AND m.retain_until > statement_timestamp()
               AND media.state = 'available' AND cardinality(media.issue_codes) = 0
               AND NOT EXISTS (
                 SELECT 1 FROM evidence.media_review_task_facts task
                 LEFT JOIN evidence.media_review_decision_facts decision ON decision.task_id = task.id
                 WHERE task.object_id = m.id AND decision.decision IS DISTINCT FROM 'accept_for_processing'
               )
           )
         )
    ) AS allowed`, [orgId, projectId, evidenceRoot, binding.contributorId, binding.gpsHash, binding.orderedAt]);
}
