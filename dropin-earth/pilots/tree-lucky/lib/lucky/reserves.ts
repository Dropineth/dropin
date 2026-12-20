import { oneUSDTAtoms } from "./settlement.ts";

// Offline checkpoint for one round, through prize settlement, before any other
// disbursement. The custody snapshot spans this round's three restricted balances
// after actual prize payment. It excludes all other rounds and future receipts.
// Inputs come from trusted reconciliation, never buyer claims. Keep the original
// seal even when a refund removes an entry from the current eligible set.
type Seal = {
  roundId: string;
  orderIds: readonly string[];
  winnerOrderId: string;
};
type PrizePayment = {
  roundId: string;
  winnerOrderId: string;
  txId: string;
  atoms: string;
};
export type Exposure = {
  roundId: string;
  currency: "USDT";
  decimals: number;
  escrowAtoms: string;
  eligibleOrderIds: readonly string[];
  seal: Readonly<Seal> | null;
  // Include disputes or refund notices even before a balance movement is final.
  disputed: boolean;
  // Authenticated, finalized USDT transfers on this route. Replays are expected.
  prizePayments: readonly Readonly<PrizePayment>[];
};
function validId(s: string) {
  return typeof s === "string" && s.length > 0 && !/\s/.test(s);
}
function ids(rows: readonly string[]) {
  if (!Array.isArray(rows) || rows.length > 100 || ![...rows].every(validId) ||
      new Set(rows).size !== rows.length) throw new Error("Invalid round membership");
  return new Set(rows);
}
export function projectCoverage(x: Readonly<Exposure>) {
  if (x.currency !== "USDT" || !validId(x.roundId) || typeof x.disputed !== "boolean" ||
      !Array.isArray(x.prizePayments) || typeof x.escrowAtoms !== "string" ||
      !/^(0|[1-9][0-9]{0,77})$/.test(x.escrowAtoms)) throw new Error("Invalid exposure");
  const unit = BigInt(oneUSDTAtoms(x.decimals));
  const cash = BigInt(x.escrowAtoms);
  const eligible = ids(x.eligibleOrderIds);
  const seal = x.seal;
  let changed = false;
  if (seal !== null) {
    const locked = ids(seal.orderIds);
    if (seal.roundId !== x.roundId || locked.size !== 100 || !locked.has(seal.winnerOrderId))
      throw new Error("Invalid original seal");
    changed = eligible.size !== 100 || [...locked].some(id => !eligible.has(id));
  }
  const prize = seal ? BigInt(70) * unit : BigInt(0);
  const planting = seal ? BigInt(20) * unit : BigInt(0);
  const operations = seal ? BigInt(10) * unit : BigInt(0);
  const pending = seal ? BigInt(0) : BigInt(eligible.size) * unit;
  const payments = new Set<string>();
  for (const p of x.prizePayments) {
    if (!seal || p.roundId !== x.roundId || p.winnerOrderId !== seal.winnerOrderId ||
        p.atoms !== prize.toString() || !validId(p.txId)) throw new Error("Unmatched prize payment");
    payments.add(p.txId);
  }
  if (payments.size > 1) throw new Error("Conflicting prize transfers");
  const paid = payments.size === 1 ? prize : BigInt(0);
  const due = prize - paid;
  const required = pending + due + planting + operations;
  if (required + paid !== BigInt(seal ? 100 : eligible.size) * unit)
    throw new Error("Round conservation failed");
  // Surplus also needs attribution. It cannot be silently moved to another round.
  const frozen = x.disputed || changed || cash !== required;
  return {
    roundId: x.roundId, currency: x.currency, decimals: x.decimals,
    status: frozen ? "frozen" : seal ? (paid ? "paid" : "payable") :
      eligible.size === 100 ? "ready" : "pending",
    readyToSeal: !frozen && !seal && eligible.size === 100,
    winnerOrderId: seal?.winnerOrderId ?? null,
    pendingAtoms: pending.toString(), prizePoolAtoms: prize.toString(),
    paidPrizeAtoms: paid.toString(), unpaidPrizeAtoms: due.toString(),
    plantingFundAtoms: planting.toString(), operationsRevenueAtoms: operations.toString(),
    requiredEscrowAtoms: required.toString(),
    deficitAtoms: cash < required ? (required - cash).toString() : "0",
    surplusAtoms: cash > required ? (cash - required).toString() : "0",
    earnedExternalRevenueUSD: null, verifiedTreeCount: null,
    simulationOnly: true, productionAuthorized: false,
  };
}
