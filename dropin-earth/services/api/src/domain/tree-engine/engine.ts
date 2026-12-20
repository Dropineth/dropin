import { hashJson } from "@dropin/crypto";
import { z } from "zod";

export const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,239}$/);
const root = z.string().regex(/^[a-f0-9]{64}$/);
const amount = z.number().int().positive().max(100_000_000);
const timestamp = z.iso.datetime({ precision: 3 });
const mode = z.enum(["individual", "gift", "brand"]);
const channel = z.enum(["web", "merchant", "telegram", "agent"]);
export const receiptInput = z.strictObject({ receiptKey: z.uuidv4().lowercase() });
export const checkoutInput = receiptInput.extend({ mode, channel });
export const scopeSchema = z.strictObject({ organizationId: identifier, projectId: identifier });
export type Scope = z.infer<typeof scopeSchema>;
export const budgetSchema = z.strictObject({
  nursery: amount, planting: amount, care: amount, replacement: amount, monitoring: amount,
  // Includes acquisition, processor fees, taxes, legal, land use and allocated overhead.
  operations: amount, risk: amount, obligations: amount,
});
const registration = z.strictObject({
  type: z.literal("register"), gpsHash: root, nurseryId: identifier, nurseryAllocation: root,
  landConsent: root, guardianId: identifier, careAgreement: root, species: identifier,
  country: z.string().regex(/^[A-Z]{2}$/), budget: budgetSchema, monitorUntil: timestamp,
});
const categories = z.enum(["carbon", "nonCarbon"]);
const commonRight = { type: z.literal("right"), titleRoot: root, holderId: identifier, legalOpinion: root };
const operator = [
  registration,
  z.strictObject({ type: z.literal("fund"), source: z.enum(["operatorCapital", "restrictedGrant"]),
    clearedUsdCents: amount, bankEntry: root, escrowRoot: root }),
  z.strictObject({ type: z.literal("fund"), source: z.literal("regeneration"), sourceUnitId: z.uuidv4().lowercase(),
    sourceHead: root, clearedUsdCents: amount, bankEntry: root, escrowRoot: root }),
  z.strictObject({ type: z.literal("releaseUnbound"), reservationId: z.uuidv4(), reconciliation: root,
    outcome: z.literal("noSessionOrPayment"), reconciledAt: timestamp }),
  z.strictObject({ type: z.literal("order"), workOrder: root, paymentSettlement: root, grossUsdCents: z.literal(100) }),
  z.strictObject({ type: z.literal("plant"), evidenceRoot: root }),
  z.strictObject({ type: z.literal("verify"), evidenceRoot: root }),
  z.strictObject({ type: z.literal("expense"), bankEntry: root, category: budgetSchema.keyof(), usdCents: amount }),
  z.strictObject({ ...commonRight, kind: z.literal("nonCarbon"), product: z.enum(["produce", "services", "biodiversity"]) }),
  z.strictObject({ ...commonRight, kind: z.literal("carbon"), registry: z.string().regex(/^[A-Z0-9_-]{2,40}$/),
    // One canonical, indivisible registry serial per entitlement. Ranges are unsupported.
    serial: z.string().regex(/^[A-Z0-9][A-Z0-9._-]{1,119}$/), issuanceRoot: root }),
  z.strictObject({ type: z.literal("settle"), kind: categories, titleRoot: root, bankEntry: root, invoice: root,
    source: z.literal("externalBuyer"), buyerId: identifier, settledUsdCents: amount, settledAt: timestamp }),
  z.strictObject({ type: z.literal("close"), survivalReview: root, finalReconciliation: root,
    observedAt: timestamp, openObligations: z.literal(0) }),
  z.strictObject({ type: z.literal("freeze"), caseRoot: root }),
] as const;
export const commandSchema = z.union(operator);
export type Command = z.infer<typeof commandSchema>;
export const actionSchema = z.union([
  commandSchema,
  z.strictObject({ type: z.literal("reserve"), mode, channel, receiptHash: root, reservationId: z.uuidv4(), expiresAt: z.int().positive() }),
  z.strictObject({ type: z.literal("session"), reservationId: z.uuidv4(), sessionId: identifier }),
  z.strictObject({ type: z.literal("paid"), eventId: identifier, sessionId: identifier, paymentId: identifier,
    unitId: z.uuidv4(), reservationId: z.uuidv4() }),
  z.strictObject({ type: z.literal("expired"), eventId: identifier, sessionId: identifier,
    unitId: z.uuidv4(), reservationId: z.uuidv4() }),
  z.strictObject({ type: z.literal("hold"), eventId: identifier, paymentId: identifier }),
]);
export type Action = z.infer<typeof actionSchema>;
type Stage = "registered" | "ready" | "reserved" | "expired" | "paid" | "ordered" | "planted" | "verified" | "closed" | "held";
type Right = Extract<Command, { type: "right" }>;
export type Actor = { id: string; role: "owner" | "admin" | "verifier" | "community" | "researcher" | "checkout" | "stripe" };
export type Unit = {
  unitId: string; stage: Stage; updatedAt: string; registration: z.infer<typeof registration>;
  registrar: string; reservedCents: number; spent: z.infer<typeof budgetSchema>;
  rights: Partial<Record<Right["kind"], Right>>; revenue: { carbon: number; nonCarbon: number };
  reservation?: Extract<Action, { type: "reserve" }>; sessionId?: string; paymentId?: string;
  orderedAt?: string; evidenceRoot?: string; verifiedBy?: string;
};

export class Gate extends Error {}
export function requireGate(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Gate(reason);
}
export function sum(values: Record<string, number>) {
  return Object.values(values).reduce((a, b) => a + b, 0);
}

// Participant cash is restricted. It never funds a different REU or counts as revenue.
// Costs consume their own envelope. Never subtract both a paid cost and its original provision.
export function economics(u: Unit) {
  const expenseCents = sum(u.spent);
  const remainingCents = sum(u.registration.budget) - expenseCents;
  const investedCents = u.reservedCents + (u.paymentId ? 100 : 0);
  const realizedCents = u.stage === "held" ? 0 : sum(u.revenue);
  const netCents = realizedCents - expenseCents - remainingCents;
  return { investedCents, realizedCents, expenseCents, remainingCents, netCents,
    aboveTarget: u.stage === "closed" && investedCents > 0 ? netCents > investedCents : null };
}

// These keys are inserted atomically with each event and unique across tenants.
// A cash line can serve exactly one purpose, even across revenue and expense categories.
export function claims(a: Action): string[] {
  switch (a.type) {
    case "register": return ["location/" + a.gpsHash, "stock/" + a.nurseryAllocation];
    case "fund": return ["bank/" + a.bankEntry, "escrow/" + a.escrowRoot,
      ...(a.source === "regeneration" ? ["surplus/" + a.sourceUnitId] : [])];
    case "releaseUnbound": return ["reconciliation/" + a.reconciliation];
    case "reserve": return ["receipt/" + a.receiptHash, "reservation/" + a.reservationId];
    case "session": return ["session/" + a.sessionId];
    case "paid": return ["stripe/" + a.eventId, "payment/" + a.paymentId];
    case "expired": case "hold": return ["stripe/" + a.eventId];
    case "order": return ["order/" + a.workOrder, "bank/" + a.paymentSettlement];
    case "plant": return ["evidence/" + a.evidenceRoot];
    case "expense": return ["bank/" + a.bankEntry];
    case "right": return ["title/" + a.titleRoot, ...(a.kind === "carbon"
      ? ["serial/" + a.registry + "/" + a.serial, "issuance/" + a.issuanceRoot] : [])];
    case "settle": return ["bank/" + a.bankEntry, "invoice/" + a.invoice,
      ...(a.kind === "carbon" ? ["carbon-sale/" + a.titleRoot] : [])];
    case "close": return ["survival/" + a.survivalReview, "close/" + a.finalReconciliation];
    default: return [];
  }
}
export function transition(unitId: string, prior: Unit | undefined, a: Action, actor: Actor, at: string): Unit {
  const admin = actor.role === "admin" || actor.role === "owner";
  const t = Date.parse(at);
  if (a.type === "register") {
    requireGate(admin && !prior && actor.id !== a.guardianId && Date.parse(a.monitorUntil) > t, "registration_denied");
    return { unitId, stage: "registered", updatedAt: at, registration: a, registrar: actor.id,
      reservedCents: 0, revenue: { carbon: 0, nonCarbon: 0 }, rights: {},
      spent: { nursery: 0, planting: 0, care: 0, replacement: 0, monitoring: 0, operations: 0, risk: 0, obligations: 0 } };
  }
  requireGate(prior && prior.unitId === unitId && t >= Date.parse(prior.updatedAt), "invalid_stream");
  const u = structuredClone(prior);
  const r = u.registration;
  const beforeEnd = t < Date.parse(r.monitorUntil);
  const verifier = actor.role === "verifier" && actor.id !== r.guardianId && actor.id !== u.registrar;
  const manager = admin && actor.id !== r.guardianId;
  u.updatedAt = at;
  switch (a.type) {
    case "fund":
      requireGate(manager && u.stage === "registered" && beforeEnd && a.clearedUsdCents === sum(r.budget), "reserve_required");
      u.reservedCents = a.clearedUsdCents;
      u.stage = "ready";
      break;
    case "reserve":
      requireGate(actor.role === "checkout" && ["ready", "expired"].includes(u.stage)
        && a.expiresAt * 1000 > t && a.expiresAt * 1000 < Date.parse(r.monitorUntil), "unit_unavailable");
      u.reservation = a;
      delete u.sessionId;
      u.stage = "reserved";
      break;
    case "session":
      requireGate(((actor.role === "checkout" && u.stage === "reserved")
        || (actor.role === "stripe" && ["reserved", "held"].includes(u.stage))) && !u.sessionId
        && u.reservation?.reservationId === a.reservationId, "invalid_session");
      u.sessionId = a.sessionId;
      break;
    case "releaseUnbound":
      requireGate(manager && u.stage === "reserved" && !u.sessionId && !u.paymentId
        && u.reservation?.reservationId === a.reservationId
        && Date.parse(a.reconciledAt) >= u.reservation.expiresAt * 1000 && Date.parse(a.reconciledAt) <= t,
      "reconciliation_required");
      u.stage = "expired";
      break;
    case "paid": case "expired":
      requireGate(actor.role === "stripe" && a.unitId === u.unitId && (u.stage === "reserved" || (u.stage === "held" && !u.paymentId))
        && u.sessionId === a.sessionId && u.reservation?.reservationId === a.reservationId, "unmatched_notice");
      if (a.type === "paid") u.paymentId = a.paymentId;
      if (u.stage !== "held") u.stage = a.type;
      break;
    case "order":
      requireGate(manager && u.stage === "paid" && beforeEnd && u.reservedCents === sum(r.budget), "order_unfunded");
      u.orderedAt = at;
      u.stage = "ordered";
      break;
    case "plant":
      requireGate(["community", "researcher", "owner", "admin"].includes(actor.role)
        && actor.id === r.guardianId && u.stage === "ordered" && beforeEnd, "guardian_required");
      u.evidenceRoot = a.evidenceRoot;
      u.stage = "planted";
      break;
    case "verify":
      requireGate(verifier && u.stage === "planted" && u.evidenceRoot === a.evidenceRoot, "independent_verification_required");
      u.verifiedBy = actor.id;
      u.stage = "verified";
      break;
    case "expense":
      requireGate(manager && ["ordered", "planted", "verified"].includes(u.stage)
        && u.spent[a.category] + a.usdCents <= r.budget[a.category], "expense_out_of_budget");
      u.spent[a.category] += a.usdCents;
      break;
    case "right":
      requireGate(verifier && u.stage === "verified" && !u.rights[a.kind], "title_denied");
      u.rights[a.kind] = a;
      break;
    case "settle": {
      const right = u.rights[a.kind];
      requireGate(manager && u.stage === "verified" && right?.titleRoot === a.titleRoot
        && (a.kind !== "carbon" || u.revenue.carbon === 0)
        && a.buyerId !== right.holderId && Date.parse(a.settledAt) <= t
        && Date.parse(a.settledAt) >= Date.parse(u.orderedAt!), "unsettled");
      u.revenue[a.kind] += a.settledUsdCents;
      break;
    }
    case "close":
      requireGate(verifier && u.stage === "verified" && Date.parse(a.observedAt) <= t
        && Date.parse(a.observedAt) >= Date.parse(r.monitorUntil)
        && u.spent.nursery && u.spent.planting && u.spent.care && u.spent.monitoring && u.spent.operations,
      "lifecycle_incomplete");
      u.stage = "closed";
      break;
    case "freeze":
      requireGate(manager || verifier, "review_required");
      u.stage = "held";
      break;
    case "hold":
      requireGate(actor.role === "stripe" && u.paymentId === a.paymentId, "payment_mismatch");
      u.stage = "held";
  }
  requireGate(Number.isSafeInteger(sum(u.revenue)), "overflow");
  return u;
}

export const genesis = hashJson({ domain: "DROPIN/REU/v1" });
