import { oneUSDTAtoms, reconcileUSDT, type Receipt, type USDTRoute } from "./settlement.ts";

export type RoundOrder = { roundId: string; orderId: string };
export type PlantingBatch = {
  id: string;
  approved: boolean;
  // Remaining authority in planting atoms, after all previously committed rounds.
  capAtoms: string;
};
export type Binding = { orderId: string; batchId: string };

const size = 100;
const validKey = (id: string) => typeof id === "string" && id.length > 0 &&
  !/\s/.test(id) && [...id].every(c => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127);

// Read-only candidate allocations. Supply every order and receipt on this route,
// including the sealed history. Order -> round is an immutable, trusted assignment.
// Never add two snapshots. A live ledger must atomically seal the exact 100 entries
// once, post the three legs and persist the outcome request. Late reversals belong
// in a separate adjustment journal. They cannot reopen or reallocate a sealed round.
export function projectPlantingFunds(
  route: Readonly<USDTRoute>, orders: readonly RoundOrder[],
  receipts: readonly (Receipt & { roundId?: string })[],
  batches: readonly PlantingBatch[], bindings: readonly Binding[],
  sealedRoundIds: readonly string[],
) {
  if (!Array.isArray(sealedRoundIds)) throw new Error("Missing sealed history");
  const owner = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const { orderId, roundId } of orders) {
    if (!validKey(roundId) || owner.has(orderId)) throw new Error("Invalid round or repeated order");
    owner.set(orderId, roundId);
    counts.set(roundId, 0);
  }
  const sealed = new Set<string>();
  for (const id of sealedRoundIds) {
    if (!counts.has(id) || sealed.has(id)) throw new Error("Incomplete or duplicate sealed history");
    sealed.add(id);
  }
  for (const row of receipts) {
    if (row.verified === true && row.roundId !== undefined && owner.has(row.orderId) &&
        row.roundId !== owner.get(row.orderId)) throw new Error("Conflicting round assignment");
  }
  // One global reconciliation catches a duplicate transfer even across two rounds.
  const ledger = reconcileUSDT(route, [...owner.keys()], receipts);
  const unit = BigInt(oneUSDTAtoms(route.decimals));
  if (unit % BigInt(10) !== BigInt(0)) throw new RangeError("Inexact planting attribution");
  const plantingPerOrder = unit / BigInt(5);
  for (const order of ledger.orders) {
    if (order.state !== "eligible") continue;
    const id = owner.get(order.orderId)!;
    const next = counts.get(id)! + 1;
    if (next > size) throw new Error("Overfilled round");
    counts.set(id, next);
  }
  const ready = new Set<string>();
  let pending = BigInt(0), sealedEligible = BigInt(0);
  const rounds = [...counts.keys()].sort().map(roundId => {
    const eligibleCount = counts.get(roundId)!;
    const gross = BigInt(eligibleCount) * unit;
    const status: "pending" | "ready" | "sealed" =
      sealed.has(roundId) ? "sealed" : eligibleCount === size ? "ready" : "pending";
    if (status === "sealed") sealedEligible += gross;
    else if (status === "pending") pending += gross;
    else ready.add(roundId);
    const base = status === "ready" ? unit : BigInt(0);
    return {
      roundId, eligibleCount, status,
      pendingAtoms: status === "pending" ? gross.toString() : "0",
      prizePoolAtoms: (BigInt(70) * base).toString(),
      plantingFundAtoms: (BigInt(20) * base).toString(),
      operationsRevenueAtoms: (BigInt(10) * base).toString(),
    };
  });
  const units = BigInt(ready.size) * unit;
  const prizePool = BigInt(70) * units;
  const plantingFund = BigInt(20) * units;
  const operationsRevenue = BigInt(10) * units;
  if (sealedEligible + pending + prizePool + plantingFund + operationsRevenue !==
      BigInt(ledger.eligibleContributionAtoms)) throw new Error("Round allocation mismatch");

  const index = new Map<string, { checked: boolean; cap: bigint; total: bigint }>();
  const bound = new Map<string, string>();
  for (const b of batches) {
    if (!b.id?.trim() || index.has(b.id) || typeof b.capAtoms !== "string" ||
        !/^(0|[1-9][0-9]{0,37})$/.test(b.capAtoms)) throw new Error("Invalid batch or cap");
    index.set(b.id, { checked: b.approved === true, cap: BigInt(b.capAtoms), total: BigInt(0) });
  }
  for (const link of bindings) {
    if (!index.has(link.batchId) || !owner.has(link.orderId)) throw new Error("Unmatched binding");
    if (bound.has(link.orderId) && bound.get(link.orderId) !== link.batchId)
      throw new Error("Conflicting batch attribution");
    bound.set(link.orderId, link.batchId);
  }
  let unassigned = BigInt(0);
  for (const order of ledger.orders) {
    if (order.state !== "eligible" || !ready.has(owner.get(order.orderId)!)) continue;
    const batch = index.get(bound.get(order.orderId) ?? "");
    if (batch) batch.total += plantingPerOrder;
    else unassigned += plantingPerOrder;
  }
  let planned = BigInt(0), held = BigInt(0);
  const breakdown = [...index.keys()].sort().map(batchId => {
    const batch = index.get(batchId)!;
    const reason = !batch.checked ? "unapproved" : batch.total > batch.cap ? "over_cap" : null;
    if (reason) held += batch.total;
    else planned += batch.total;
    return { batchId, reason, contributionAtoms: batch.total.toString() };
  });
  if (unassigned + planned + held !== plantingFund) throw new Error("Planting accounting mismatch");
  return {
    route: { network: route.network, assetId: route.assetId },
    currency: ledger.currency, decimals: ledger.decimals, rounds,
    eligibleContributionAtoms: ledger.eligibleContributionAtoms,
    // Sealed eligible totals are diagnostics only, never the prior posted balance.
    sealedEligibleAtoms: sealedEligible.toString(), pendingAtoms: pending.toString(),
    prizePoolAtoms: prizePool.toString(), plantingFundAtoms: plantingFund.toString(),
    operationsRevenueAtoms: operationsRevenue.toString(),
    unassignedAtoms: unassigned.toString(), heldAtoms: held.toString(),
    plannedAtoms: planned.toString(), breakdown,
    reviewCount: ledger.orders.filter(o => o.state === "review").length,
    unmatchedRows: ledger.unmatchedRows, unverifiedRows: ledger.unverifiedRows,
    // Projected participation revenue is distinct from external earnings and profit.
    disbursedAtoms: null, verifiedTreeCount: null, issuedCarbonCredits: null,
    earnedExternalRevenueUSD: null, lifecycleNetUSD: null,
  };
}
