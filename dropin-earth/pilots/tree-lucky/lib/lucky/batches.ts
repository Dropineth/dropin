import { oneUSDTAtoms, reconcileUSDT, type Receipt, type USDTRoute } from "./settlement.ts";

// Planning attribution only. No outgoing transfer, stock reservation or grant of title.
// Only the planting share of an order can support a batch. Caps are in planting atoms.
// Bindings come from an approved registry, never client-controlled payment metadata.
export type PlantingBatch = {
  id: string;
  approved: boolean;
  capAtoms: string;
};
export type Binding = { orderId: string; batchId: string };

export function projectPlantingFunds(
  route: Readonly<USDTRoute>, orders: readonly string[], receipts: readonly Receipt[],
  batches: readonly PlantingBatch[], bindings: readonly Binding[],
) {
  const ledger = reconcileUSDT(route, orders, receipts);
  const unit = BigInt(oneUSDTAtoms(route.decimals));
  // Each eligible order must split exactly, even when its peers are later reversed.
  if (unit % BigInt(10) !== BigInt(0)) throw new RangeError("Inexact 70/20/10 split");
  const tenth = unit / BigInt(10);
  const plantingPerOrder = BigInt(2) * tenth;
  const count = BigInt(ledger.eligibleCount);
  const prizePool = BigInt(7) * tenth * count;
  const plantingFund = plantingPerOrder * count;
  const operationsFund = tenth * count;
  if (prizePool + plantingFund + operationsFund !== BigInt(ledger.eligibleContributionAtoms))
    throw new Error("Fund split mismatch");
  const index = new Map<string, { checked: boolean; cap: bigint; total: bigint }>();
  const ids = new Set(orders);
  const bound = new Map<string, string>();
  for (const b of batches) {
    if (!b.id?.trim() || index.has(b.id) || typeof b.capAtoms !== "string" ||
        !/^(0|[1-9][0-9]{0,37})$/.test(b.capAtoms)) throw new Error("Invalid batch or cap");
    index.set(b.id, { checked: b.approved === true, cap: BigInt(b.capAtoms), total: BigInt(0) });
  }
  for (const link of bindings) {
    if (!index.has(link.batchId) || !ids.has(link.orderId)) throw new Error("Unmatched binding");
    if (bound.has(link.orderId) && bound.get(link.orderId) !== link.batchId)
      throw new Error("Conflicting batch attribution");
    bound.set(link.orderId, link.batchId);
  }
  let unassigned = BigInt(0);
  for (const order of ledger.orders) {
    if (order.state !== "eligible") continue;
    const batch = index.get(bound.get(order.orderId) ?? "");
    if (batch) batch.total += plantingPerOrder;
    else unassigned += plantingPerOrder;
  }
  let planned = BigInt(0);
  let held = BigInt(0);
  const breakdown = [...index.keys()].sort().map(batchId => {
    const batch = index.get(batchId)!;
    // Hold the entire over-cap batch for review. Arrival order never decides priority.
    const reason = !batch.checked ? "unapproved" : batch.total > batch.cap ? "over_cap" : null;
    if (reason) held += batch.total;
    else planned += batch.total;
    return { batchId, reason, contributionAtoms: batch.total.toString() };
  });
  if (unassigned + planned + held !== plantingFund)
    throw new Error("Planting accounting mismatch");
  return {
    route: { network: route.network, assetId: route.assetId },
    currency: ledger.currency, decimals: ledger.decimals,
    eligibleContributionAtoms: ledger.eligibleContributionAtoms,
    // Allocations only. Outstanding prize obligations require a separate ledger.
    prizePoolAtoms: prizePool.toString(),
    plantingFundAtoms: plantingFund.toString(),
    operationsFundAtoms: operationsFund.toString(),
    unassignedAtoms: unassigned.toString(), heldAtoms: held.toString(),
    plannedAtoms: planned.toString(), breakdown,
    reviewCount: ledger.orders.filter(o => o.state === "review").length,
    unmatchedRows: ledger.unmatchedRows, unverifiedRows: ledger.unverifiedRows,
    // Never infer a beneficiary payment, planting outcome, carbon asset or profit.
    disbursedAtoms: null, verifiedTreeCount: null, issuedCarbonCredits: null,
    earnedExternalRevenueUSD: null, lifecycleNetUSD: null,
  };
}
