import assert from "node:assert/strict";
import test from "node:test";
import { hashJson } from "@dropin/crypto";
import {
  actionSchema, checkoutInput, claims, commandSchema, economics, receiptInput, transition,
  type Action, type Actor, type Unit,
} from "../../services/api/src/domain/tree-engine/engine.js";

const at = "2026-01-01T00:00:00.000Z";
const end = "2027-01-01T00:00:00.000Z";
const unitId = "40f0bb2c-bf7c-489e-a0be-4ce8c205ca54";
const reservationId = "aa280129-e000-429c-bdea-9139cc569edd";
const operator: Actor = { role: "admin", id: "operator" };
const guardian: Actor = { role: "community", id: "guardian" };
const verifier: Actor = { role: "verifier", id: "review" };
const checkout: Actor = { role: "checkout", id: "checkout" };
const stripe: Actor = { role: "stripe", id: "stripe" };
const budget = { nursery: 10, planting: 15, care: 20, replacement: 5, monitoring: 10, operations: 30, risk: 5, obligations: 5 };
const registration = {
  type: "register", nurseryId: "nursery", guardianId: guardian.id, country: "KE", species: "acacia",
  landConsent: hashJson("land"), careAgreement: hashJson("care"), gpsHash: hashJson("plot"),
  nurseryAllocation: hashJson("stock"), budget, monitorUntil: end,
} as const;
const fund = {
  type: "fund", source: "operatorCapital", clearedUsdCents: 100, bankEntry: hashJson("capital"), escrowRoot: hashJson("escrow"),
} as const;
const reserve = {
  type: "reserve", mode: "gift", channel: "telegram", receiptHash: hashJson("receipt"),
  reservationId, expiresAt: Date.parse(at) / 1000 + 3600,
} as const;
const session = { type: "session", reservationId, sessionId: "cs_one" } as const;
const paid = {
  type: "paid", unitId, reservationId, paymentId: "pi_one", sessionId: session.sessionId, eventId: "evt_paid",
} as const;
const order = {
  type: "order", grossUsdCents: 100, workOrder: hashJson("order"), paymentSettlement: hashJson("payment"),
} as const;
const plant = { type: "plant", evidenceRoot: hashJson("field") } as const;
const verify = { type: "verify", evidenceRoot: plant.evidenceRoot } as const;
const carbon = {
  type: "right", kind: "carbon", holderId: "issuer", titleRoot: hashJson("title"), legalOpinion: hashJson("legal"),
  issuanceRoot: hashJson("issuance"), registry: "REGISTRY", serial: "REG-0001",
} as const;
const service = {
  type: "right", kind: "nonCarbon", holderId: "provider", product: "services",
  titleRoot: hashJson("service"), legalOpinion: hashJson("service-opinion"),
} as const;
const sale = {
  type: "settle", source: "externalBuyer", buyerId: "buyer", bankEntry: hashJson("buyer-bank"),
  invoice: hashJson("invoice"), settledUsdCents: 300, titleRoot: carbon.titleRoot, kind: "carbon", settledAt: at,
} as const;
const close = {
  type: "close", survivalReview: hashJson("survival"), finalReconciliation: hashJson("final"),
  openObligations: 0, observedAt: end,
} as const;

function apply(prior: Unit | undefined, action: Action, actor: Actor = operator, time = at) {
  return transition(unitId, prior, actionSchema.parse(action), actor, time);
}
function lifecycle() {
  const registered = apply(undefined, registration);
  const ready = apply(registered, fund);
  const reserved = apply(ready, reserve, checkout);
  const opened = apply(reserved, session, checkout);
  const captured = apply(opened, paid, stripe);
  const ordered = apply(captured, order);
  const planted = apply(ordered, plant, guardian);
  const verified = apply(planted, verify, verifier);
  return { registered, ready, reserved, opened, captured, ordered, planted, verified };
}
function costed(unit: Unit) {
  for (const category of ["nursery", "planting", "care", "monitoring", "operations"] as const) {
    unit = apply(unit, { type: "expense", bankEntry: hashJson(category), category, usdCents: budget[category] });
  }
  return unit;
}

test("strict commands exclude fabricated authority, unissued carbon, forecasts, participant-funded payouts and token revenue", () => {
  for (const input of [
    reserve, session, paid, { type: "hold", paymentId: paid.paymentId, eventId: "evt_refund" },
    { ...registration, landConsent: "" }, { ...registration, budget: { ...budget, risk: 0 } },
    { ...fund, source: "participants" }, { ...fund, clearedUsdCents: 1.1 }, { ...order, grossUsdCents: 101 },
    { ...carbon, issuanceRoot: undefined }, { ...carbon, serial: "reg-0001" }, { ...carbon, legalOpinion: undefined },
    { ...service, product: "carbon" }, { ...service, registry: "NEW" }, { ...service, legalOpinion: "" },
    { ...sale, source: "forecast" }, { ...sale, source: "mint" }, { ...sale, source: "participant" },
    { ...sale, settledUsdCents: -10 }, { ...close, openObligations: 1 }, { ...close, actor: "verifier" },
    { type: "payout", usdCents: 100 }, { type: "lottery" },
  ]) assert.equal(commandSchema.safeParse(input).success, false);
  const intent = { receiptKey: unitId, channel: "merchant", mode: "brand" };
  assert.deepEqual(checkoutInput.parse(intent), intent);
  assert.ok(receiptInput.safeParse({ receiptKey: unitId }).success);
  assert.ok(!receiptInput.safeParse({ receiptKey: "not-a-receipt" }).success);
  for (const extra of [{ amount: 1 }, { reward: true }, { mode: "lottery" }, { ownsTree: true }, { paid: true }]) {
    assert.ok(!checkoutInput.safeParse({ ...intent, ...extra }).success);
  }
});

test("registration and orders require chronological authority, dedicated full reserves and paid confirmation", () => {
  const { registered, ready, captured } = lifecycle();
  assert.throws(() => apply(undefined, registration, guardian), /registration_denied/);
  assert.throws(() => apply(undefined, registration, { ...operator, id: guardian.id }), /registration_denied/);
  assert.throws(() => apply(undefined, registration, operator, end), /registration_denied/);
  assert.throws(() => apply(registered, registration), /registration_denied/);
  assert.throws(() => apply(registered, { ...fund, clearedUsdCents: 99 }), /reserve_required/);
  assert.throws(() => apply(registered, fund, guardian), /reserve_required/);
  assert.throws(() => apply(ready, fund), /reserve_required/);
  assert.throws(() => apply(registered, reserve, checkout), /unit_unavailable/);
  assert.throws(() => apply(ready, order), /order_unfunded/);
  assert.throws(() => apply(captured, order, operator, end), /order_unfunded/);
  assert.throws(() => apply(captured, order, guardian), /order_unfunded/);
  assert.throws(() => apply(captured, order, operator, "2025-12-31T23:59:59.000Z"), /invalid_stream/);
  assert.throws(() => transition(reservationId, captured, order, operator, at), /invalid_stream/);
  assert.deepEqual(economics(captured), {
    investedCents: 200, realizedCents: 0, expenseCents: 0, remainingCents: 100, netCents: -100, aboveTarget: null,
  });
});

test("only the bound session can consume the reservation, expired receipts cannot pay a replacement order", () => {
  const { ready, reserved, opened, captured } = lifecycle();
  assert.throws(() => apply(ready, { ...reserve, expiresAt: Date.parse(at) / 1000 }, checkout), /unit_unavailable/);
  assert.throws(() => apply(reserved, reserve, checkout), /unit_unavailable/);
  assert.throws(() => apply(reserved, { ...session, reservationId: unitId }, checkout), /invalid_session/);
  assert.throws(() => apply(opened, session, checkout), /invalid_session/);
  assert.throws(() => apply(opened, paid), /unmatched_notice/);
  assert.throws(() => apply(captured, paid, stripe), /unmatched_notice/);
  for (const mismatch of [{ unitId: reservationId }, { sessionId: "cs_other" }, { reservationId: unitId }]) {
    assert.throws(() => apply(opened, { ...paid, ...mismatch }, stripe), /unmatched_notice/);
  }
  const expired = apply(opened, {
    type: "expired", eventId: "evt_expired", unitId, sessionId: session.sessionId, reservationId,
  }, stripe);
  const next = apply(expired, { ...reserve, receiptHash: hashJson("another"), reservationId: unitId }, checkout);
  assert.equal(next.sessionId, undefined);
  assert.throws(() => apply(next, paid, stripe), /unmatched_notice/);
  assert.equal(opened.stage, "reserved");
  assert.equal(opened.paymentId, undefined);
});

test("the recorded guardian reports planting, a distinct human verifies the identical evidence", () => {
  const { captured, ordered, planted, verified } = lifecycle();
  assert.throws(() => apply(captured, plant, guardian), /guardian_required/);
  assert.throws(() => apply(ordered, plant, operator), /guardian_required/);
  assert.throws(() => apply(ordered, plant, guardian, end), /guardian_required/);
  for (const actor of [operator, { ...verifier, id: guardian.id }, { ...verifier, id: operator.id }]) {
    assert.throws(() => apply(planted, verify, actor), /independent_verification_required/);
  }
  assert.throws(() => apply(planted, { ...verify, evidenceRoot: hashJson("other") }, verifier), /independent_verification_required/);
  assert.throws(() => apply(verified, verify, verifier), /independent_verification_required/);
  assert.equal(verified.verifiedBy, verifier.id);
  assert.equal(planted.stage, "planted");
  assert.throws(() => apply(planted, service, verifier), /title_denied/);
});

test("replay claims share namespaces across cash purposes and protect stock, location, evidence and registry serial", () => {
  const sameCash = {
    type: "expense", category: "care", usdCents: 5, bankEntry: fund.bankEntry,
  } as const;
  for (const action of [sameCash, { ...sale, bankEntry: fund.bankEntry }, { ...order, paymentSettlement: fund.bankEntry }] as const) {
    assert.ok(claims(action).includes("bank/" + fund.bankEntry));
  }
  assert.ok(claims(fund).includes("bank/" + fund.bankEntry));
  assert.deepEqual(claims(registration), ["location/" + registration.gpsHash, "stock/" + registration.nurseryAllocation]);
  assert.deepEqual(claims(plant), ["evidence/" + plant.evidenceRoot]);
  const duplicate = { ...carbon, titleRoot: hashJson("other-title"), issuanceRoot: hashJson("other-issuance") };
  assert.deepEqual(claims(carbon).filter(key => claims(duplicate).includes(key)), ["serial/REGISTRY/REG-0001"]);
  assert.ok(claims(paid).includes("payment/" + paid.paymentId));
  assert.ok(claims(sale).includes("invoice/" + sale.invoice));
});

test("carbon and non-carbon proceeds require separate title and a settled external buyer payment", () => {
  const { verified } = lifecycle();
  assert.throws(() => apply(verified, sale), /unsettled/);
  assert.throws(() => apply(verified, carbon, operator), /title_denied/);
  const titled = apply(apply(verified, carbon, verifier), service, verifier);
  assert.throws(() => apply(titled, carbon, verifier), /title_denied/);
  assert.equal(economics(titled).realizedCents, 0);
  for (const changed of [
    { titleRoot: service.titleRoot }, { buyerId: carbon.holderId }, { settledAt: end }, { settledAt: "2025-01-01T00:00:00.000Z" },
  ]) assert.throws(() => apply(titled, { ...sale, ...changed }), /unsettled/);
  const sold = apply(titled, sale);
  assert.deepEqual(sold.revenue, { carbon: 300, nonCarbon: 0 });
  const resale = { ...sale, buyerId: "other-buyer", invoice: hashJson("second-sale"), bankEntry: hashJson("second-bank") };
  assert.deepEqual(claims(sale).filter(key => claims(resale).includes(key)), ["carbon-sale/" + carbon.titleRoot]);
  assert.throws(() => apply(sold, resale), /unsettled/);
  const mixed = apply(sold, {
    ...sale, kind: "nonCarbon", titleRoot: service.titleRoot, bankEntry: hashJson("bank2"),
    invoice: hashJson("invoice2"), settledUsdCents: 1,
  });
  assert.deepEqual(mixed.revenue, { carbon: 300, nonCarbon: 1 });
  assert.equal(economics(mixed).aboveTarget, null);
  assert.equal(economics(apply(costed(mixed), close, verifier, end)).aboveTarget, true);
});

test("closing requires cost records and a survival review after monitoring, even with positive proceeds", () => {
  const { verified } = lifecycle();
  const sold = apply(apply(verified, carbon, verifier), sale);
  const fullyCosted = costed(sold);
  assert.throws(() => apply(sold, close, verifier, end), /lifecycle_incomplete/);
  assert.throws(() => apply(fullyCosted, close, verifier), /lifecycle_incomplete/);
  assert.throws(() => apply(fullyCosted, { ...close, observedAt: at }, verifier, end), /lifecycle_incomplete/);
  assert.throws(() => apply(fullyCosted, close, operator, end), /lifecycle_incomplete/);
  assert.throws(() => apply(fullyCosted, {
    type: "expense", category: "care", usdCents: 1, bankEntry: hashJson("overrun"),
  }), /expense_out_of_budget/);
  const closed = apply(fullyCosted, close, verifier, end);
  assert.equal(closed.stage, "closed");
  // Paying a budgeted cost draws down its provision. It must not be deducted twice.
  assert.deepEqual(economics(closed), {
    investedCents: 200, realizedCents: 300, expenseCents: 85, remainingCents: 15, netCents: 200, aboveTarget: false,
  });
  assert.throws(() => apply(closed, sale, operator, end), /unsettled/);
  assert.throws(() => apply(closed, close, verifier, end), /lifecycle_incomplete/);
  assert.equal(economics(apply(costed(verified), close, verifier, end)).aboveTarget, false);
});

test("a dispute or adverse authority freezes even a closed REU and removes its economics from eligibility", () => {
  const { verified } = lifecycle();
  const closed = apply(costed(apply(apply(verified, carbon, verifier), sale)), close, verifier, end);
  const hold = { type: "hold", eventId: "evt_dispute", paymentId: paid.paymentId } as const;
  assert.throws(() => apply(closed, hold, operator, end), /payment_mismatch/);
  assert.throws(() => apply(closed, { ...hold, paymentId: "pi_other" }, stripe, end), /payment_mismatch/);
  for (const held of [
    apply(closed, hold, stripe, end),
    apply(closed, { type: "freeze", caseRoot: hashJson("challenge") }, verifier, end),
  ]) {
    assert.equal(held.stage, "held");
    assert.equal(economics(held).aboveTarget, null);
    assert.equal(economics(held).realizedCents, 0);
    assert.throws(() => apply(held, close, verifier, end), /lifecycle_incomplete/);
  }
});

test("an in-flight capture after a freeze is reconciled once without releasing the held unit", () => {
  const { opened } = lifecycle();
  const held = apply(opened, { type: "freeze", caseRoot: hashJson("investigation") });
  const captured = apply(held, paid, stripe);
  assert.equal(captured.paymentId, paid.paymentId);
  assert.equal(captured.stage, "held");
  assert.equal(economics(captured).realizedCents, 0);
  assert.equal(economics(captured).investedCents, 200);
  assert.throws(() => apply(captured, { ...paid, eventId: "evt_duplicate" }, stripe), /unmatched_notice/);
  assert.throws(() => apply(captured, order), /order_unfunded/);
  assert.throws(() => apply(captured, reserve, checkout), /unit_unavailable/);
});
