import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { hashJson } from "@dropin/crypto";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import {
  buildCanopyProofFundingAccountabilityCandidate, buildCanopyProofFundingAccountabilityControl,
  buildCanopyProofFundingAccountabilityPublication, buildCanopyProofFundingAccountabilityReview,
  canopyProofFundingAccountabilityScopes,
} from "../../services/api/src/domain/canopyproof/funding-accountability-authority.js";
import { PrismaCanopyProofFundingAccountabilityRepository } from "../../services/api/src/domain/canopyproof/funding-accountability-postgres.js";
import {
  buildCanopyProofProjectLifecycleActorAuthorityRoot, buildCanopyProofProjectLifecycleFundingSource,
  buildCanopyProofProjectLifecycleRegistration, buildCanopyProofProjectLifecycleReview,
  buildCanopyProofProjectLifecycleTransition, type CanopyProofProjectLifecycleActorSnapshot,
  type CanopyProofProjectLifecycleRecord,
} from "../../services/api/src/domain/canopyproof/project-lifecycle-authority.js";
import {
  PrismaCanopyProofProjectLifecycleRepository, type CanopyProofProjectLifecycleAuthorityResolver,
} from "../../services/api/src/domain/canopyproof/project-lifecycle-postgres.js";
import { PrismaCanopyProofTrustRegistryService } from "../../services/api/src/domain/canopyproof/trust-registry.js";
import { checkEvidence, checkHorizon, checkProject, type PlantingBinding, type Query } from "../../services/api/src/domain/tree-engine/authority.js";
import { genesis, type Actor, type Command } from "../../services/api/src/domain/tree-engine/engine.js";
import { TreeLedger, prismaAtomic } from "../../services/api/src/domain/tree-engine/ledger.js";
import {
  requiredReviews, reviewMessage, trustedReviewers, type Request,
} from "../../services/api/src/domain/tree-engine/review.js";

// All fixture identities and records stay inside one disposable in-memory PostgreSQL instance.
const org = "test_forest";
const project = "test_planting";
const scopes = Object.values(canopyProofFundingAccountabilityScopes).sort();
const epoch = Date.now() - 86_400_000;
const at = (minute: number) => new Date(epoch + minute * 60_000).toISOString();
const hash = (label: string) => hashJson({ fixture: label });
const now = () => new Date().toISOString();

function prismaFor(db: PGlite, asService = false) {
  return {
    $transaction: <T>(execute: (client: Prisma.TransactionClient) => Promise<T>) =>
      db.transaction(async (tx) => {
        if (asService) await tx.query("SET LOCAL ROLE tree_reader_writer");
        return execute({
          $queryRaw: async (q: Prisma.Sql) => (await tx.query(q.text, q.values)).rows,
          $queryRawUnsafe: async (sql: string, ...values: unknown[]) => (await tx.query(sql, values)).rows,
          $executeRaw: async (q: Prisma.Sql) => (await tx.query(q.text, q.values)).affectedRows ?? 0,
        } as unknown as Prisma.TransactionClient);
      }),
  } as unknown as PrismaClient;
}

const identities = [
  ["keeper", "owner", org], ["first", "verifier", org], ["second", "verifier", org],
  ["advisory", "agent", org], ["preparer", "researcher", org], ["publisher", "admin", org],
  ["auditor", "researcher", "external_review"], ["governor", "verifier", "external_governance"],
] as const;

async function prepareAuthorities(db: PGlite) {
  await db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.actor_id', 'keeper', true)");
    for (const [id, role, organization] of identities) {
      await tx.query(`INSERT INTO identity.participants
        (id, participant_type, display_name, organization_id, roles, verification_status, subject_hash)
        VALUES ($1, $2, $1, $3, ARRAY[$4]::text[], 'verified', $5)`,
      [id, role === "agent" ? "agent" : "human", organization, role, hash(id)]);
    }
    for (const organization of new Set(identities.map((entry) => entry[2]))) {
      await tx.query(`INSERT INTO organizations.organizations
        (id, name, organization_type, legal_name, jurisdiction, verification_status, accreditation_status, profile_hash)
        VALUES ($1, $1, 'auditor', $1, 'GLOBAL', 'verified', 'approved', $2)`, [organization, hash(organization)]);
    }
    for (const [id, role, organization] of identities) {
      if (role === "agent") continue;
      await tx.query(`INSERT INTO organizations.memberships
        (id, organization_id, actor_id, role, status, conflict_disclosure, granted_by, granted_at, updated_at, audit_event_root)
        VALUES ($1, $2, $3, $4, 'active', 'Independent fixture participant.', 'keeper', $5, $5, $6)`,
      ["member_" + id, organization, id, role, at(0), hash("member_" + id)]);
    }
    await tx.query(`INSERT INTO organizations.accreditations
      (id, organization_id, status, scope, decided_by, decided_at, rationale, evidence_hash, audit_event_root)
      VALUES ('accredit', $1, 'approved', $2, 'keeper', $3, 'Fixture authority only.', $4, $5)`,
    [org, scopes, at(1), hash("document"), hash("accredit")]);
    await tx.query(`INSERT INTO governance.policies
      (id, title, applies_to, required_approvals, allowed_reviewer_roles, human_authority_required,
       conflict_disclosure_required, claim_boundary_enforced, policy_hash, created_at)
      VALUES ('policy', 'Independent review', ARRAY['project'], 1, ARRAY['admin'], true, true, true, $1, $2)`,
    [hash("policy"), at(2)]);
    await tx.query(`INSERT INTO governance.approvals
      (id, subject_type, subject_id, policy_id, approver_id, approver_role, decision, rationale, conflict_disclosure,
       approval_hash, decided_at) VALUES ('approval', 'project', $1, 'policy', 'publisher', 'admin', 'approve',
       'Approved after independent review.', 'Independent from project creator.', $2, $3)`,
    [project, hash("approval"), at(5)]);
  });
}

function human(id: string, role: "owner" | "researcher" | "admin" | "verifier", organizationId = org) {
  return {
    id, role, organizationId, participantType: "human" as const, verificationStatus: "verified" as const,
    organizationVerificationStatus: "verified" as const, participantRoot: hash(id), organizationRoot: hash(organizationId),
    membershipId: "member_" + id, membershipRoot: hash("member_" + id), membershipStatus: "active" as const,
  };
}

function funder(id: string, role: "researcher" | "admin" | "verifier") {
  const actor = { ...human(id, role), accreditationId: "accredit", accreditationScope: scopes,
    accreditationRoot: hash("accredit"), accreditationStatus: "approved" as const };
  return { ...actor, authorityRoot: hashJson({ kind: "canopyproof-verification-actor-authority-v1", ...actor }) };
}

function lifecycleActor(id: string, role: "owner" | "researcher" | "verifier", organization: string, scope?: string) {
  const actor = { ...human(id, role, organization), accreditationScope: scope ? [scope] : [],
    ...(scope ? {
      authoritySource: "canonical_accreditation" as const, accreditationId: "accredit_" + id,
      accreditationStatus: "approved" as const, accreditationDecisionRoot: hash("decision_" + id),
      accreditationProjectionRoot: hash("projection_" + id), accreditationValidFrom: at(0), accreditationValidUntil: at(3000),
    } : { authoritySource: "subject_membership" as const }),
  };
  return { ...actor, authorityRoot: buildCanopyProofProjectLifecycleActorAuthorityRoot(actor) };
}

async function activateFunding(client: PrismaClient, projectAuthorityRoot: string) {
  const repository = new PrismaCanopyProofFundingAccountabilityRepository(client);
  const reviewer = funder("first", "verifier");
  const publisher = funder("publisher", "admin");
  const candidate = buildCanopyProofFundingAccountabilityCandidate({
    projectId: project, organizationId: org, projectAuthorityRoot, sourcePublicId: "fixture_grant", sourceType: "grant",
    sourceJurisdictionCode: "TEST", sourceRestriction: "project_restricted", sourceDocumentRoot: hash("doc"),
    fundingSourceAuthorityRoot: hash("source"), allocationId: "fixture_allocation", purposeCode: "restoration",
    commitmentCents: 100, allocatedCents: 100, allocatedAt: at(8),
    milestones: [{ milestoneId: "field", amountCents: 100, dueAt: at(9), status: "planned", evidenceRoots: [], proofRecordRoots: [] }],
    reportingPeriodStart: at(7), reportingPeriodEnd: at(10), policyId: "policy", policyRoot: hash("policy"),
    preparedAt: at(11), validFrom: at(12), validUntil: at(2960),
  }, funder("preparer", "researcher"));
  const review = buildCanopyProofFundingAccountabilityReview({
    candidate, decision: "approved", reviewedAt: at(13), rationale: "Independent review of the grant for a test site.",
  }, reviewer);
  const publication = buildCanopyProofFundingAccountabilityPublication({ candidate, review, publishedAt: at(14) }, publisher);
  await repository.commitReview(review, "fixture-grant-review", async () => ({ candidate, reviewer }));
  await repository.commitPublication(publication, "fixture-grant-publish", async () => ({ candidate, reviewer, publisher }));
  return { repository, publication };
}

async function activateLifecycle(client: PrismaClient, projectAuthorityRoot: string, projectionRoot: string) {
  const repository = new PrismaCanopyProofProjectLifecycleRepository(client);
  const proposer = lifecycleActor("keeper", "owner", org);
  const reviewer = lifecycleActor("auditor", "researcher", "external_review", "projects:lifecycle_review");
  const governor = lifecycleActor("governor", "verifier", "external_governance", "projects:lifecycle_govern");
  const resolver = (actor: CanopyProofProjectLifecycleActorSnapshot): CanopyProofProjectLifecycleAuthorityResolver =>
    async (q) => ({ actor, projectAuthorityRoot, projectStatus: "active", policyRoot: hash("policy"),
      sourceAuthorityRoot: q.sourceAuthorityRoot, restorationAuthorityRoot: null });
  const registration = buildCanopyProofProjectLifecycleRegistration({
    organizationId: org, projectId: project, projectAuthorityRoot, projectStatus: "active",
    baseline: { baselineId: "baseline", observedAt: at(9), evidenceRoots: [hash("baseline")],
      satelliteRoots: [], metricRoots: [], limitations: ["Fixture baseline for testing only."] },
    intervention: { interventionId: "intervention", interventionType: "reforestation", startsAt: at(19),
      targetAreaSquareMeters: 200, targetTreeCount: 1, methodologyRoot: hash("method"), evidenceRoots: [] },
    monitoringPlan: { monitoringPlanId: "plan", startsAt: at(18), endsAt: at(3000), cadenceDays: 1,
      indicatorCodes: ["survival"], evidenceRequirementCodes: ["field_observation"],
      responsibleOrganizationId: org, escalationPolicyRoot: hash("escalation") },
    policyId: "policy", policyVersion: "v1", policyRoot: hash("policy"), validFrom: at(14),
    registeredAt: at(15), validUntil: at(3000),
  }, proposer);
  const history: CanopyProofProjectLifecycleRecord[] = [{ kind: "registration", registration }];
  const review = buildCanopyProofProjectLifecycleReview({
    registrationId: registration.id, registrationRoot: registration.registrationRoot, decision: "approve",
    reasonCode: "independent_review_passed", rationale: "External reviewer checked this test registration.", reviewedAt: at(16),
  }, reviewer, history);
  history.push({ kind: "review", review });
  const transition = buildCanopyProofProjectLifecycleTransition({
    fromStage: "PROPOSED", toStage: "FUNDED", transitionedAt: at(17), reasonCode: "funding_confirmed",
    rationale: "Approved grant bound to the current publication.",
    source: buildCanopyProofProjectLifecycleFundingSource({
      projectionRoots: [projectionRoot], currentRoots: [projectAuthorityRoot], allocatedCents: 100, resolvedAt: at(17),
    }),
  }, governor, history);
  await repository.commitRegistration(registration, "fixture-registration", resolver(proposer));
  await repository.commitReview(review, "fixture-registration-review", resolver(reviewer));
  await repository.commitTransition(transition, "fixture-transition", resolver(governor));
}

// The ledger uses its default authority readers and a role subject to RLS.
// No real checkout or external funds are involved.
async function orderUnit(db: PGlite) {
  await db.exec(`
    CREATE ROLE tree_reader_writer NOLOGIN NOBYPASSRLS;
    GRANT USAGE ON SCHEMA tree, projects, organizations, funding, verification, evidence, audit, identity TO tree_reader_writer;
    GRANT SELECT ON ALL TABLES IN SCHEMA projects, organizations, funding, verification, evidence, audit, identity TO tree_reader_writer;
    GRANT SELECT, INSERT ON tree.events, tree.holds, tree.cycles TO tree_reader_writer;
    GRANT INSERT ON tree.claims TO tree_reader_writer;
  `);
  const client = prismaFor(db, true);
  const scope = { organizationId: org, projectId: project };
  const keypairs = {
    legal: generateKeyPairSync("ed25519"), field: generateKeyPairSync("ed25519"),
    finance: generateKeyPairSync("ed25519"), registry: generateKeyPairSync("ed25519"),
  };
  const reviewers = trustedReviewers.parse(Object.fromEntries(Object.entries(keypairs).map(([purpose, pair]) =>
    [purpose, { id: "fixture_" + purpose, publicKey: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64") }])));
  const ledger = new TreeLedger(prismaAtomic(client), scope, reviewers, 2);
  const unitId = randomUUID();
  const receiptKey = randomUUID();
  const manager: Actor = { id: "publisher", role: "admin" };
  const guardian: Actor = { id: "keeper", role: "owner" };
  const verifier: Actor = { id: "second", role: "verifier" };
  const gpsHash = hash("site");

  async function execute(actor: Actor, action: Command) {
    const previousRoot = action.type === "register" ? genesis : (await ledger.audit(actor.id, unitId)).head;
    const input: Request = { action, unitId, previousRoot, requestId: randomUUID(), validUntil: at(1500), signatures: [] };
    input.signatures = requiredReviews(action).map(purpose => ({
      purpose, signature: sign(null, reviewMessage(scope, actor, input, purpose), keypairs[purpose].privateKey).toString("base64"),
    }));
    return ledger.execute(actor, input);
  }

  const registration = {
    type: "register", guardianId: guardian.id, gpsHash, nurseryId: "nursery", nurseryAllocation: hash("stock"),
    landConsent: hash("consent"), careAgreement: hash("care"), species: "acacia", country: "KE", monitorUntil: at(2800),
    budget: { nursery: 10, planting: 20, care: 10, monitoring: 10, replacement: 10, operations: 20, risk: 10, obligations: 10 },
  } as const;
  await assert.rejects(execute(manager, { ...registration, monitorUntil: at(2901) }), /authority_horizon/);
  // Unknown identity, agent, verifier-only human, and researcher from a different organization.
  for (const guardianId of ["absent", "advisory", "first", "auditor"]) {
    await assert.rejects(execute(manager, { ...registration, guardianId }), /authority_horizon/);
  }
  await execute(manager, registration);
  assert.equal((await ledger.availability()).availableUnits, 0);
  await execute(manager, {
    type: "fund", source: "restrictedGrant", clearedUsdCents: 100, bankEntry: hash("capital"), escrowRoot: hash("escrow"),
  });
  assert.equal((await ledger.availability()).availableUnits, 1);
  const setMembership = (status: "active" | "suspended") => db.transaction(async tx => {
    await tx.query("SELECT set_config('app.actor_id', 'publisher', true)");
    await tx.query("UPDATE organizations.memberships SET status = $1 WHERE actor_id = $2", [status, guardian.id]);
  });
  await setMembership("suspended");
  assert.equal((await ledger.availability()).availableUnits, 0);
  await assert.rejects(ledger.reserve({ receiptKey, mode: "gift", channel: "web" }), /no_available_unit/);
  await setMembership("active");
  const { reservationId } = await ledger.reserve({ receiptKey, mode: "gift", channel: "web" });
  await ledger.bindSession(unitId, reservationId, "cs_fixture");
  await ledger.notice({
    type: "paid", unitId, reservationId, sessionId: "cs_fixture", paymentId: "pi_fixture", eventId: "evt_fixture",
  });
  assert.equal((await ledger.receipt(receiptKey)).stage, "paid");
  await execute(manager, {
    type: "order", grossUsdCents: 100, workOrder: hash("order"), paymentSettlement: hash("settlement"),
  });
  const order = await ledger.receipt(receiptKey);
  assert.equal(order.stage, "ordered");
  const binding = { contributorId: guardian.id, gpsHash, orderedAt: order.updatedAt };
  return { ledger, unitId, receiptKey, binding, execute, guardian, verifier };
}

async function reviewObservation(
  registry: PrismaCanopyProofTrustRegistryService, query: Query, binding: PlantingBinding, id: string, device: boolean,
  beforeFinalReview?: (root: string) => Promise<void>,
) {
  const { evidence } = await registry.registerEvidence({
    id, projectId: project, evidenceType: "tree_planting", media_hash: hash("photo-" + id), gps_hash: binding.gpsHash,
    ...(device ? { device_fingerprint_hash: hash("device") } : {}),
    location: { latitude: 1, longitude: 1, regionId: "zone", accuracyMeters: 8 }, timestamp: now(), createdAt: now(), confidence_score: 90,
  }, "keeper", "owner", "fixture-observation-" + id);
  const accepted = () => checkEvidence(query, org, project, evidence.evidenceRoot, binding);
  assert.equal(await accepted(), false);
  const validation = await registry.runEvidenceValidation(evidence.id, {
    rulesetId: "canopyproof-evidence-validation-core", rulesetVersion: "1.0.0", executedAt: now(),
  }, "advisory", "agent", "fixture-validation-" + id);
  const roots = [evidence.audit_history[0].eventRoot, validation.auditEvent.eventRoot].sort();
  const analysis = await registry.recordEvidenceAiAnalysis(evidence.id, {
    validationRunId: validation.id, modelProvider: "Test", modelName: "Test", modelVersion: "1.0.0",
    modelArtifactHash: hash("model"), promptHash: hash("prompt"), datasetSnapshotRoots: [hash("data")],
    sourceEventRoots: roots, executionEnvironment: "isolated-test", findings: [], confidenceScore: 88, analyzedAt: now(),
  }, "advisory", "fixture-ai-analysis-" + id);
  assert.equal(await accepted(), false);
  const review = await registry.recordEvidenceHumanReview(evidence.id, {
    validationRunId: validation.id, aiAnalysisIds: [analysis.id], decision: "approve", findingDispositions: [],
    rationale: "Human reviewed the field observation independently.", limitations: [], reviewedAt: now(),
  }, "first", "verifier", "fixture-review-" + id);
  assert.equal(await accepted(), false);
  await beforeFinalReview?.(evidence.evidenceRoot);
  const decision = await registry.recordEvidenceFinalDecision(evidence.id, {
    decision: "verify", rationale: "Independent verifier reviewed the exact registration and prior review.",
    limitations: [], sourceEventRoots: [...roots, analysis.auditEvent.eventRoot, review.auditEvent.eventRoot].sort(), decidedAt: now(),
  }, "second", "fixture-verify-" + id);
  return { evidence, decision, accepted };
}

test("REU requires current project, funding, site, guardian, observation and independent human verification", async () => {
  const db = new PGlite({ extensions: { pgcrypto } });
  try {
    for (const migration of [
      "canopyproof-os", "organization-accreditation-authority", "funding-accountability-authority",
      "project-lifecycle-authority", "evidence-device-attestation-adapters", "evidence-media-adapters", "tree-engine",
    ]) {
      await db.exec(await readFile(`services/api/prisma/${migration}.sql`, "utf8"));
    }
    const client = prismaFor(db);
    const registry = new PrismaCanopyProofTrustRegistryService(client);
    const query: Query = async <T extends Record<string, unknown>>(sql: string, params: unknown[]) =>
      (await db.query<T>(sql, params)).rows;
    await db.query("SELECT set_config('app.organization_id', $1, false)", [org]);
    assert.equal(await checkProject(query, org, project), false);
    await prepareAuthorities(db);
    await registry.registerProject({
      id: project, organizationId: org, title: "Test planting project", projectType: "reforestation",
      regionId: "zone", targetTreeCount: 2, location: { latitude: 1, longitude: 1, areaHectares: 1 },
      governancePolicyId: "policy", createdAt: at(3),
    }, "keeper", "owner", "fixture-project");
    await registry.updateProjectStatus(project, {
      status: "under_review", rationale: "Review test project for eligibility.", updatedAt: at(4),
    }, "first", "verifier", "fixture-project-review");
    const active = await registry.updateProjectStatus(project, {
      status: "active", rationale: "Test project has independent approval.", governanceApprovalId: "approval", updatedAt: at(6),
    }, "first", "verifier", "fixture-project-approved");
    assert.equal(await checkProject(query, org, project), false);
    const { repository, publication } = await activateFunding(client, active.projectRoot);
    await activateLifecycle(client, active.projectRoot, publication.publicProjection.projectionRoot);
    assert.equal(await checkProject(query, org, project), true);
    await db.query("SELECT set_config('app.organization_id', 'different', false)");
    assert.equal(await checkProject(query, org, project), false);
    await db.query("SELECT set_config('app.organization_id', $1, false)", [org]);

    await db.query("SELECT set_config('tree.project_id', $1, false)", [project]);
    // Grant ends at minute 2960, project at 3000. Exactly 60 minutes for closing is valid.
    assert.equal(await checkHorizon(query, org, project, at(2900), true, "keeper"), true);
    assert.equal(await checkHorizon(query, org, project, at(2901), true, "keeper"), false);
    assert.equal(await checkHorizon(query, org, project, at(3000), true, "keeper"), false);
    assert.equal(await checkHorizon(query, org, project, "invalid", true, "keeper"), false);
    const { ledger, unitId, receiptKey, binding, execute, guardian, verifier } = await orderUnit(db);
    // The wider project and pilot have room for two units, but only one is approved.
    assert.equal(await checkHorizon(query, org, project, at(2800), false, "keeper"), true);
    assert.equal(await checkHorizon(query, org, project, at(2800), true, "keeper"), false);
    const deviceObservation = await reviewObservation(registry, query, binding, "device_observation", true);
    assert.equal(await deviceObservation.accepted(), false, "missing device evidence custody");
    const { evidence, decision, accepted } = await reviewObservation(registry, query, binding, "observation", false,
      async (evidenceRoot) => {
        await execute(guardian, { type: "plant", evidenceRoot });
        await assert.rejects(execute(verifier, { type: "verify", evidenceRoot }), /authority_unavailable/);
        assert.equal((await ledger.receipt(receiptKey)).stage, "planted");
      });
    assert.equal(await accepted(), true);
    await execute(verifier, { type: "verify", evidenceRoot: evidence.evidenceRoot });
    assert.equal((await ledger.receipt(receiptKey)).stage, "verified");
    const verified = await ledger.audit(verifier.id, unitId);
    assert.deepEqual(verified.events.map(event => event.payload.action.type),
      ["register", "fund", "reserve", "session", "paid", "order", "plant", "verify"]);
    assert.equal(verified.economics.realizedCents, 0);
    await db.transaction(async (tx) => {
      await tx.query("SELECT set_config('app.actor_id', 'keeper', true)");
      const inTransaction: Query = async <T extends Record<string, unknown>>(sql: string, params: unknown[]) =>
        (await tx.query<T>(sql, params)).rows;
      await tx.query("SAVEPOINT before_suspension");
      await tx.query("UPDATE organizations.memberships SET status = 'suspended' WHERE actor_id = 'second'");
      assert.equal(await checkEvidence(inTransaction, org, project, evidence.evidenceRoot, binding), false);
      await tx.query("ROLLBACK TO SAVEPOINT before_suspension");
    });
    assert.equal(await accepted(), true);
    assert.equal(await checkEvidence(query, org, project, hash("unregistered"), binding), false);
    for (const changed of [{ contributorId: "first" }, { gpsHash: hash("wrong") }, { orderedAt: now() }]) {
      assert.equal(await checkEvidence(query, org, project, evidence.evidenceRoot, { ...binding, ...changed }), false);
    }
    await registry.openEvidenceChallenge(evidence.id, {
      reason: "satellite_contradiction", severity: "high", rationale: "Later satellite evidence requires re-review of the exact planting observation.",
      supportingArtifactHashes: [hash("contradiction")], evidenceEventRoots: [evidence.audit_history[0].eventRoot, decision.auditEvent.eventRoot].sort(),
      challengedAt: now(),
    }, "auditor", "researcher", "external_review", "fixture-challenge");
    assert.equal(await accepted(), false);
    assert.equal((await ledger.receipt(receiptKey)).stage, "held");
    const held = await ledger.audit(verifier.id, unitId);
    assert.equal(held.effectiveStage, "held");
    assert.equal(held.head, verified.head, "a new CanopyProof challenge changes reliance without rewriting the ledger");
    assert.equal((await ledger.cycle()).stages.held, 1);
    const governor = funder("second", "verifier");
    const control = buildCanopyProofFundingAccountabilityControl({
      publication, action: "challenge", reasonCode: "legal_hold", rationale: "Pending legal review suspends reliance on the published grant.", controlledAt: now(),
    }, governor, [publication.auditEvent]);
    await repository.commitControl(control, "fixture-control", async () => ({ governor }));
    assert.equal(await checkProject(query, org, project), false);
  } finally {
    await db.close();
  }
});
