import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { hashJson } from "@dropin/crypto";
import { PGlite } from "@electric-sql/pglite";
import type { Query } from "../../services/api/src/domain/tree-engine/authority.js";
import { genesis, type Actor, type Command, type Scope } from "../../services/api/src/domain/tree-engine/engine.js";
import { replay, TreeLedger, type Atomic } from "../../services/api/src/domain/tree-engine/ledger.js";
import {
  requiredReviews, reviewMessage, trustedReviewers, type Request,
} from "../../services/api/src/domain/tree-engine/review.js";

const scope = { organizationId: "fixture-org", projectId: "fixture-project" };
const otherScope = { organizationId: "another-org", projectId: "another-project" };
const operator: Actor = { id: "operator", role: "admin" };
const guardian: Actor = { id: "guardian", role: "community" };
const reviewer: Actor = { id: "reviewer", role: "verifier" };
const digest = (value: string) => hashJson({ fixture: value });
const start = Date.parse("2026-01-01T00:00:00.000Z");
const monitorUntil = "2027-01-01T00:00:00.000Z";
const allocation = {
  nursery: 10, planting: 10, care: 10, replacement: 10, monitoring: 10, operations: 30, risk: 10, obligations: 10,
};

function register(suffix: string) {
  return {
    type: "register", nurseryId: "nursery", guardianId: guardian.id, country: "KE", species: "acacia",
    landConsent: digest("land"), careAgreement: digest("care"), gpsHash: digest("gps-" + suffix),
    nurseryAllocation: digest("stock-" + suffix), budget: allocation, monitorUntil,
  } as const;
}
function fund(suffix: string) {
  return {
    type: "fund", source: "operatorCapital", clearedUsdCents: 100,
    bankEntry: digest("cash-" + suffix), escrowRoot: digest("escrow-" + suffix),
  } as const;
}

// Exercise real PostgreSQL transactions under a restricted role. Only the clock and
// upstream project/evidence decisions are controlled by this fixture. The actual
// upstream sources have a separate tree-engine-authority integration suite.
test("REU events, global commitments and six-hour reviews survive new ledger instances", async () => {
  const db = new PGlite();
  try {
    const sql = await readFile("services/api/prisma/tree-engine.sql", "utf8");
    await db.exec(sql);
    await db.exec(sql);
    await db.exec(`
      CREATE SCHEMA projects;
      CREATE TABLE projects.projects (organization_id text, id text, target_tree_count int);
      INSERT INTO projects.projects VALUES ('fixture-org','fixture-project',2),('another-org','another-project',1);
      CREATE ROLE tree_test_runtime;
      GRANT USAGE ON SCHEMA projects,tree TO tree_test_runtime;
      GRANT SELECT ON projects.projects TO tree_test_runtime;
      GRANT SELECT,INSERT ON tree.events,tree.holds,tree.cycles TO tree_test_runtime;
      GRANT INSERT ON tree.claims TO tree_test_runtime;
    `);

    let now = start;
    const clock = () => new Date(now).toISOString();
    const atomic: Atomic = operation => db.transaction(async tx => {
      await tx.exec("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE; SET LOCAL ROLE tree_test_runtime");
      const query: Query = async <T extends Record<string, unknown>>(statement: string, params: unknown[]) => {
        const { rows } = await tx.query<T>(statement, params);
        if (statement.includes("AS now_ms")) {
          assert.ok(rows[0]?.now_ms);
          Object.assign(rows[0], { now_ms: String(now) });
        }
        return rows;
      };
      return operation(query);
    });

    const keys = {
      legal: generateKeyPairSync("ed25519"), field: generateKeyPairSync("ed25519"),
      finance: generateKeyPairSync("ed25519"), registry: generateKeyPairSync("ed25519"),
    };
    const reviewers = trustedReviewers.parse(Object.fromEntries(Object.entries(keys).map(([purpose, key]) => [
      purpose, { id: "attestor-" + purpose, publicKey: key.publicKey.export({ type: "spki", format: "der" }).toString("base64") },
    ])));
    function signed(unitId: string, previousRoot: string, action: Command, actor = operator, tenant: Scope = scope) {
      const request: Request = {
        unitId, requestId: randomUUID(), previousRoot, action,
        validUntil: new Date(now + 3_600_000).toISOString(), signatures: [],
      };
      request.signatures = requiredReviews(action).map(purpose => ({
        purpose, signature: sign(null, reviewMessage(tenant, actor, request, purpose), keys[purpose].privateKey).toString("base64"),
      }));
      return request;
    }

    let projectCurrent = true;
    let evidenceCurrent = true;
    const open = (tenant: Scope = scope, limit = 3) => new TreeLedger(atomic, tenant, reviewers, limit, {
      project: async () => projectCurrent,
      evidence: async (_query, org, project, root, binding) => {
        assert.equal(org, scope.organizationId);
        assert.equal(project, scope.projectId);
        assert.equal(root, digest("planting"));
        assert.deepEqual(binding, { contributorId: guardian.id, gpsHash: register("one").gpsHash, orderedAt: new Date(start + 3_600_000).toISOString() });
        return projectCurrent && evidenceCurrent;
      },
    });
    const ledger = open();
    const first = randomUUID();
    const second = randomUUID();
    const initial = signed(first, genesis, register("one"));
    assert.throws(() => open(scope, 101), /invalid_pilot_limit/);
    assert.deepEqual(await ledger.availability(), { checkoutEnabled: true, availableUnits: 0 });
    assert.equal((await ledger.cycle()).closedEconomics, null);
    await assert.rejects(ledger.execute(operator, { ...initial, signatures: [] }), /missing_reviews/);
    await assert.rejects(ledger.execute(operator, { ...initial, action: register("changed") }), /invalid_review/);
    await assert.rejects(ledger.execute({ ...operator, id: "someone-else" }, initial), /invalid_review/);
    await assert.rejects(open(otherScope).execute(operator, initial), /invalid_review/);
    projectCurrent = false;
    await assert.rejects(ledger.execute(operator, initial), /authority_unavailable/);
    projectCurrent = true;
    const registered = await ledger.execute(operator, initial);
    assert.deepEqual(await open().execute(operator, initial), { head: registered.head, unitId: first, replayed: true });
    await assert.rejects(ledger.execute(operator, { ...initial, action: register("different") }), /conflicting_retry/);
    await assert.rejects(ledger.execute(operator, signed(first, genesis, fund("one"))), /stale_head/);
    await assert.rejects(open(otherScope).audit(operator.id, first), /unit_missing/);

    // A hidden global stock collision must roll back both the event and the
    // location claim inserted before it. The same location can then be registered.
    const duplicate = { ...register("two"), nurseryAllocation: register("one").nurseryAllocation };
    await assert.rejects(open(otherScope).execute(operator, signed(second, genesis, duplicate, operator, otherScope)), /claims_pkey/);
    await assert.rejects(open(otherScope).audit(operator.id, second), /unit_missing/);
    await assert.rejects(open(scope, 1).execute(operator, signed(second, genesis, register("two"))), /capacity_reached/);
    const registered2 = await ledger.execute(operator, signed(second, genesis, register("two")));
    await assert.rejects(ledger.execute(operator, signed(randomUUID(), genesis, register("three"))), /capacity_reached/);
    await ledger.execute(operator, signed(first, registered.head, fund("one")));
    await assert.rejects(ledger.execute(operator, signed(second, registered2.head, {
      ...fund("two"), bankEntry: fund("one").bankEntry,
    })), /claims_pkey/);
    assert.equal((await ledger.audit(operator.id, second)).head, registered2.head);

    const lost = { receiptKey: randomUUID(), mode: "gift", channel: "web" } as const;
    const unbound = await ledger.reserve(lost);
    const lostHead = (await ledger.audit(operator.id, first)).head;
    const release = { type: "releaseUnbound", outcome: "noSessionOrPayment",
      reservationId: unbound.reservationId, reconciliation: digest("no-session"), reconciledAt: clock() } as const;
    await assert.rejects(ledger.execute(operator, signed(first, lostHead, release)), /reconciliation_required/);
    now += 3_600_000;
    assert.equal((await ledger.availability()).availableUnits, 0);
    const reconciled = signed(first, lostHead, { ...release, reconciledAt: clock() });
    await assert.rejects(ledger.execute(operator, { ...reconciled, signatures: [] }), /missing_reviews/);
    await ledger.execute(operator, reconciled);
    assert.equal((await ledger.receipt(lost.receiptKey)).stage, "expired");

    const expired = { receiptKey: randomUUID(), mode: "individual", channel: "web" } as const;
    const old = await ledger.reserve(expired);
    assert.deepEqual(await open().reserve(expired), old);
    await assert.rejects(ledger.reserve({ ...expired, mode: "brand" }), /reservation_unavailable/);
    // Session creation succeeded remotely but the initial response was lost.
    // Only the signed provider notice is available to recover the binding.
    await ledger.notice({ type: "expired", unitId: first, reservationId: old.reservationId, sessionId: "cs_old", eventId: "evt_expired" });
    const expiredReceipt = await ledger.receipt(expired.receiptKey);
    assert.equal(expiredReceipt.stage, "expired");

    const gift = { receiptKey: randomUUID(), mode: "gift", channel: "telegram" } as const;
    const current = await ledger.reserve(gift);
    assert.equal(current.unitId, first);
    await ledger.bindSession(first, current.reservationId, "cs_one");
    await open().bindSession(first, current.reservationId, "cs_one");
    const paid = {
      type: "paid", unitId: first, reservationId: current.reservationId, sessionId: "cs_one", eventId: "evt_paid", paymentId: "pi_one",
    } as const;
    const refund = { type: "hold", eventId: "evt_refund", paymentId: paid.paymentId } as const;
    const earlyRefund = { ...refund, eventId: "evt_early", paymentId: "pi_two" };
    await ledger.notice(earlyRefund);
    await open().notice(earlyRefund);
    await assert.rejects(ledger.notice({ ...earlyRefund, paymentId: "pi_conflict" }), /conflicting_notice/);
    await assert.rejects(ledger.notice({ ...paid, reservationId: old.reservationId }), /unmatched_notice/);
    await ledger.notice(paid);
    const captured = await ledger.audit(operator.id, first);
    await open().notice(paid);
    assert.deepEqual(await ledger.audit(operator.id, first), captured);
    assert.equal(captured.economics.realizedCents, 0);
    assert.equal(captured.economics.investedCents, 200);
    await assert.rejects(ledger.notice({ ...paid, paymentId: "pi_other" }), /conflicting_notice/);
    assert.deepEqual(await ledger.receipt(expired.receiptKey), expiredReceipt);
    assert.equal((await ledger.receipt(gift.receiptKey)).stage, "paid");
    assert.equal((await ledger.receipt(lost.receiptKey)).stage, "expired");
    assert.ok(!JSON.stringify(captured).includes(gift.receiptKey));

    await ledger.execute(operator, signed(second, registered2.head, fund("two")));
    const another = await ledger.reserve({ receiptKey: randomUUID(), mode: "brand", channel: "merchant" });
    assert.equal(another.unitId, second);
    // The same recovery must support a captured payment with an earlier refund.
    await assert.rejects(ledger.notice({
      ...paid, unitId: second, reservationId: another.reservationId, sessionId: "cs_two", eventId: "evt_again",
    }), /claims_pkey/);
    assert.equal((await ledger.audit(operator.id, second)).effectiveStage, "reserved");

    await ledger.notice({ ...paid, unitId: second, reservationId: another.reservationId, sessionId: "cs_two",
      eventId: "evt_second", paymentId: earlyRefund.paymentId });
    assert.equal((await ledger.audit(operator.id, second)).effectiveStage, "held");
    await ledger.notice(earlyRefund);
    let head = captured.head;
    async function append(action: Command, actor = operator) {
      head = (await ledger.execute(actor, signed(first, head, action, actor))).head;
    }
    await append({ type: "order", grossUsdCents: 100, workOrder: digest("order"), paymentSettlement: digest("settled") });
    await append({ type: "plant", evidenceRoot: digest("planting") }, guardian);
    const verify = { type: "verify", evidenceRoot: digest("planting") } as const;
    evidenceCurrent = false;
    await assert.rejects(append(verify, reviewer), /authority_unavailable/);
    evidenceCurrent = true;
    await append(verify, reviewer);
    const right = {
      type: "right", kind: "carbon", titleRoot: digest("title"), holderId: "institution", legalOpinion: digest("opinion"),
      registry: "REGISTRY", serial: "FIXTURE-001", issuanceRoot: digest("issuance"),
    } as const;
    const { registry, ...nonCarbonKeys } = reviewers;
    assert.ok(registry);
    const noRegistry = new TreeLedger(atomic, scope, trustedReviewers.parse(nonCarbonKeys), 3, {
      project: async () => true, evidence: async () => true,
    });
    await assert.rejects(noRegistry.execute(reviewer, signed(first, head, right, reviewer)), /invalid_review/);
    await append(right, reviewer);
    await append({
      type: "settle", kind: "carbon", titleRoot: right.titleRoot, source: "externalBuyer", buyerId: "external",
      settledUsdCents: 301, bankEntry: digest("sale"), invoice: digest("invoice"), settledAt: clock(),
    });
    for (const category of ["nursery", "planting", "care", "monitoring", "operations"] as const) {
      await append({ type: "expense", category, usdCents: allocation[category], bankEntry: digest("expense-" + category) });
    }
    now = Date.parse(monitorUntil);
    await append({
      type: "close", observedAt: clock(), survivalReview: digest("survival"), finalReconciliation: digest("final"), openObligations: 0,
    }, reviewer);
    const audit = await open().audit(operator.id, first);
    assert.equal(audit.effectiveStage, "closed");
    assert.equal(audit.economics.netCents, 201);
    assert.equal(audit.economics.aboveTarget, true);
    assert.equal(replay(scope, first, audit.events).head, head);
    assert.throws(() => replay(scope, first, audit.events.slice(1)), /broken_audit_chain/);
    assert.throws(() => replay(otherScope, first, audit.events), /broken_audit_chain/);
    const altered = structuredClone(audit.events);
    altered[0]!.payload.actor.id = "changed";
    assert.throws(() => replay(scope, first, altered), /broken_audit_chain/);
    for (const table of ["events", "claims", "holds", "cycles"]) {
      await assert.rejects(db.exec("DELETE FROM tree." + table), /TREE_APPEND_ONLY/);
    }

    // A positive margin alone cannot fund a second unit. The surplus after
    // preserving the full original capital in this fixture is only one cent.
    await db.exec("UPDATE projects.projects SET target_tree_count=3 WHERE id='fixture-project'");
    const third = randomUUID();
    const recipient = await ledger.execute(operator, signed(third, genesis, {
      ...register("successor"), monitorUntil: "2028-01-01T00:00:00.000Z",
    }));
    const reuse = { ...fund("new"), source: "regeneration", sourceUnitId: first, sourceHead: head } as const;
    await assert.rejects(ledger.execute(operator, signed(third, recipient.head, reuse)), /insufficient_surplus/);
    await assert.rejects(ledger.execute(operator, signed(third, recipient.head, {
      ...reuse, sourceHead: genesis,
    })), /regeneration_source_unavailable/);
    assert.equal((await ledger.audit(operator.id, third)).head, recipient.head);

    const report = await ledger.cycle(true);
    assert.equal(report.closedEconomics?.aboveTarget, 1);
    assert.ok(!JSON.stringify(report).includes(first));
    evidenceCurrent = false;
    assert.equal((await ledger.audit(operator.id, first)).economics.realizedCents, 0);
    assert.equal((await ledger.receipt(gift.receiptKey)).stage, "held");
    assert.equal((await ledger.cycle()).closedEconomics, null);
    assert.deepEqual(await open().cycle(true), report);
    evidenceCurrent = true;
    projectCurrent = false;
    assert.deepEqual(await ledger.availability(), { checkoutEnabled: false, availableUnits: 0 });
    await ledger.notice(refund);
    await open().notice(refund);
    projectCurrent = true;
    const held = await ledger.audit(operator.id, first);
    assert.equal(held.effectiveStage, "held");
    assert.equal(held.events.length, audit.events.length + 1);
    assert.equal(held.economics.realizedCents, 0);
    now += 6 * 3_600_000;
    const next = await ledger.cycle(true);
    assert.equal(next.windowStart, clock());
    assert.equal(next.closedEconomics, null);
    assert.equal(next.stages.held, 2);
    assert.deepEqual((await db.query("SELECT count(*)::int AS n FROM tree.cycles")).rows, [{ n: 2 }]);
  } finally {
    await db.close();
  }
});
