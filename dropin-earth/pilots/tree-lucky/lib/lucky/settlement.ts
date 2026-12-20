// Tree Lucky • read-only projection over a complete, trusted receipt history.
// The upstream adapter authenticates the provider and binds an order to a transfer.
// Never feed client assertions here. Canonical network, transaction, asset and
// recipient identifiers come from that adapter. One transaction funds one order.
export type USDTRoute = {
  network: string;
  assetId: string;
  recipient: string;
  decimals: number;
};

export type Receipt = USDTRoute & {
  orderId: string;
  txId: string;
  verified: boolean;
  currency: string;
  atoms: string;
  state: "pending" | "settled" | "failed" | "reversed" | "refunded";
  finalized: boolean;
};

export type OrderState = "waiting" | "eligible" | "failed" | "reversed" | "review";

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !/\s/.test(value) &&
    [...value].every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127);
}

export function oneUSDTAtoms(decimals: number): string {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new RangeError("Invalid USDT precision");
  }
  return "1" + "0".repeat(decimals);
}

// Supply one route and its full order history, including previous batches and
// reversals. The result replaces a snapshot. Never add two snapshots together.
// Production ingestion separately needs durable uniqueness and atomic writes.
export function reconcileUSDT(
  route: Readonly<USDTRoute>,
  orderIds: readonly string[],
  receipts: readonly Readonly<Receipt>[],
) {
  if (![route.network, route.assetId, route.recipient].every(validId)) {
    throw new Error("Incomplete USDT route");
  }
  const unit = oneUSDTAtoms(route.decimals);
  const orders = new Map<string, Set<string>>();
  const claims = new Map<string, string>();
  const review = new Set<string>();
  const reversed = new Set<string>();
  const failed = new Set<string>();
  const paid = new Set<string>();
  let unverifiedRows = 0;
  let unmatchedRows = 0;

  for (const id of orderIds) {
    if (!validId(id) || orders.has(id)) throw new Error("Invalid or duplicate authorized order");
    orders.set(id, new Set());
  }

  for (const row of receipts) {
    if (row.verified !== true) {
      unverifiedRows++;
      continue;
    }
    const id = row.orderId;
    if (!validId(id)) throw new Error("Missing order binding");
    const transactions = orders.get(id);
    if (!transactions) unmatchedRows++;
    if (!validId(row.txId) || !validId(row.network)) {
      review.add(id);
      continue;
    }

    // Detect competing claims even when one refers to an unknown order.
    const key = JSON.stringify([row.network, row.txId]);
    const owner = claims.get(key);
    if (owner !== undefined && owner !== id) {
      review.add(owner);
      review.add(id);
    } else {
      claims.set(key, id);
    }
    if (!transactions) continue;
    transactions.add(key);
    if (transactions.size > 1 || row.network !== route.network ||
        row.assetId !== route.assetId || row.recipient !== route.recipient ||
        row.currency !== "USDT" || row.decimals !== route.decimals || row.atoms !== unit) {
      review.add(id);
      continue;
    }
    switch (row.state) {
      case "reversed":
      case "refunded":
        reversed.add(id);
        break;
      case "failed":
        failed.add(id);
        break;
      case "settled":
        if (row.finalized === true) paid.add(id);
        break;
      case "pending":
        break;
      default:
        review.add(id);
    }
  }

  // No arrival order can revive a reversal or settle a conflicting claim.
  const results = [...orders.keys()].sort().map((orderId) => {
    const state: OrderState =
      review.has(orderId) || (failed.has(orderId) && paid.has(orderId)) ? "review" :
      reversed.has(orderId) ? "reversed" :
      failed.has(orderId) ? "failed" :
      paid.has(orderId) ? "eligible" : "waiting";
    return { orderId, state };
  });
  const eligibleCount = results.filter((order) => order.state === "eligible").length;
  return {
    orders: results,
    unverifiedRows,
    unmatchedRows,
    eligibleCount,
    currency: "USDT" as const,
    decimals: route.decimals,
    // Qualifying contributions only, never a bank balance or earned income.
    eligibleContributionAtoms: (BigInt(eligibleCount) * BigInt(unit)).toString(),
    earnedExternalRevenueUSD: null,
    verifiedTreeCount: null,
    issuedCarbonCredits: null,
  };
}
