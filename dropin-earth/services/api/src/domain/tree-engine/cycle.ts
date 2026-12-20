import { hashJson } from "@dropin/crypto";
import { z } from "zod";

const timestamp = z.iso.datetime({ offset: true });
const snapshot = z.object({
  unitId: z.string().trim().min(1),
  stage: z.enum(["registered", "ready", "reserved", "expired", "paid", "ordered", "planted", "verified", "closed", "held"]),
  updatedAt: timestamp,
  mode: z.enum(["individual", "gift", "brand"]).optional(),
  channel: z.enum(["web", "merchant", "telegram", "agent"]).optional(),
  netCents: z.int(),
  investedCents: z.int().nonnegative(),
  realizedCents: z.int().nonnegative(),
  head: z.string().trim().min(1),
});

export type CycleRow = z.infer<typeof snapshot>;

const hour = 3_600_000;
const interval = 6 * hour;
// Follow-up reminders measure time since the last event, not contractual deadlines.
const reviewAfterHours = { reserved: 6, paid: 6, ordered: 24, planted: 24 } as const;
type Advice = { priority: 0 | 1 | 2; action: string; affectedUnits: number };

function channelCounts() {
  return { reserved: 0, expired: 0, confirmed: 0 };
}

function addCents(total: number, value: number) {
  const sum = total + value;
  if (!Number.isSafeInteger(sum)) throw new RangeError("TREE_CYCLE_CENTS_OVERFLOW");
  return sum;
}

// A current, authority-checked snapshot for one tenant. It is not a count of
// events in the window. A paid REU counts once, even after further transitions.
export function evaluateCycle(rows: readonly CycleRow[], at: string) {
  const now = Date.parse(timestamp.parse(at));
  const windowStart = new Date(Math.floor(now / interval) * interval).toISOString();
  const units = rows.map(row => snapshot.parse(row))
    .sort((a, b) => a.unitId < b.unitId ? -1 : a.unitId > b.unitId ? 1 : 0);
  const stages = {
    registered: 0, ready: 0, reserved: 0, expired: 0, paid: 0,
    ordered: 0, planted: 0, verified: 0, closed: 0, held: 0,
  };
  const followUp = { reserved: 0, paid: 0, ordered: 0, planted: 0 };
  const channels = {
    web: channelCounts(), merchant: channelCounts(), telegram: channelCounts(),
    agent: channelCounts(), unknown: channelCounts(),
  };
  const confirmedByMode = { individual: 0, gift: 0, brand: 0, unknown: 0 };
  const closedEconomics = {
    realizedCents: 0, netCents: 0, investedCents: 0,
    aboveTarget: 0, atOrBelowTarget: 0, missingInvestment: 0,
  };

  let previousId: string | undefined;
  for (const unit of units) {
    if (unit.unitId === previousId) throw new Error("TREE_CYCLE_DUPLICATE_UNIT");
    previousId = unit.unitId;
    const age = now - Date.parse(unit.updatedAt);
    if (age < 0) throw new Error("TREE_CYCLE_FUTURE_EVENT");
    const stage = unit.stage;
    stages[stage]++;
    if (stage === "reserved" || stage === "paid" || stage === "ordered" || stage === "planted") {
      if (age >= reviewAfterHours[stage] * hour) followUp[stage]++;
    }

    const channel = channels[unit.channel ?? "unknown"];
    if (stage === "expired" || stage === "reserved") channel[stage]++;
    if (stage === "paid" || stage === "ordered" || stage === "planted" || stage === "verified" || stage === "closed") {
      channel.confirmed++;
      confirmedByMode[unit.mode ?? "unknown"]++;
    }
    if (stage !== "closed") continue;
    closedEconomics.realizedCents = addCents(closedEconomics.realizedCents, unit.realizedCents);
    closedEconomics.netCents = addCents(closedEconomics.netCents, unit.netCents);
    closedEconomics.investedCents = addCents(closedEconomics.investedCents, unit.investedCents);
    if (unit.investedCents === 0) closedEconomics.missingInvestment++;
    else if (unit.netCents > unit.investedCents) closedEconomics.aboveTarget++;
    else closedEconomics.atOrBelowTarget++;
  }

  const recommendations: Advice[] = [];
  function advise(priority: Advice["priority"], affectedUnits: number, action: string) {
    if (affectedUnits) recommendations.push({ priority, action, affectedUnits });
  }
  advise(0, stages.held, "Investigate payment disputes and recheck project, reserve and evidence authority before release.");
  advise(0, followUp.paid, "Reconcile receipts against reserved fulfillment funds and confirm nursery capacity.");
  advise(0, closedEconomics.missingInvestment, "Reconcile invested capital before evaluating lifetime economics.");
  advise(1, followUp.ordered, "Confirm delivery and observation dates with the nursery and steward.");
  advise(1, followUp.planted, "Request independent review of the planting record and media custody.");
  advise(1, closedEconomics.atOrBelowTarget, "Review settled external proceeds, costs, reserves and obligations per unit before expansion.");
  advise(1, followUp.reserved, "Reconcile outstanding checkout sessions with the payment provider before releasing inventory.");
  advise(2, stages.expired, "Compare expired reservations by channel and test checkout recovery.");
  advise(2, channels.unknown.confirmed, "Check channel attribution for confirmed units.");

  return {
    version: "tree-cycle/v1",
    windowStart,
    observedAt: new Date(now).toISOString(),
    inputRoot: hashJson({ domain: "tree-cycle/snapshot/v1", units }),
    unitCount: units.length,
    stages, channels, confirmedByMode,
    reviewAfterHours: { ...reviewAfterHours },
    followUp,
    closedEconomics: stages.closed ? closedEconomics : null,
    recommendations,
    advisoryOnly: true,
    humanReviewRequired: true,
  };
}
