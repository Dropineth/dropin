import assert from "node:assert/strict";
import test from "node:test";
import { evaluateCycle, type CycleRow } from "../../services/api/src/domain/tree-engine/cycle.js";

const at = "2026-12-20T12:00:00.000Z";
function row(id: number, stage: CycleRow["stage"], extra: Partial<CycleRow> = {}): CycleRow {
  return {
    unitId: "private-unit-" + id, stage, updatedAt: at, head: "private-head-" + id,
    netCents: 0, investedCents: 100, realizedCents: 0, ...extra,
  };
}

test("six-hour buckets use UTC instants and empty data has no economic signal", () => {
  const empty = evaluateCycle([], "2026-12-20T19:59:59.999+08:00");
  assert.equal(empty.windowStart, "2026-12-20T06:00:00.000Z");
  assert.equal(evaluateCycle([], "2026-12-20T20:00:00+08:00").windowStart, at);
  assert.equal(empty.closedEconomics, null);
  assert.equal(empty.unitCount, 0);
  assert.deepEqual(empty.recommendations, []);
  assert.equal(empty.humanReviewRequired && empty.advisoryOnly, true);
});

test("snapshot digest binds each current authority decision and head, independent of order", () => {
  const a = row(1, "paid");
  const b = row(2, "held");
  const result = evaluateCycle([a, b], at);
  assert.deepEqual(evaluateCycle(Object.freeze([b, a]), at), result);
  assert.match(result.inputRoot, /^[a-f0-9]{64}$/);
  assert.notEqual(evaluateCycle([a, { ...b, head: "updated" }], at).inputRoot, result.inputRoot);
  assert.notEqual(evaluateCycle([a, { ...b, stage: "verified" }], at).inputRoot, result.inputRoot);
  assert.doesNotMatch(JSON.stringify(result), /private-unit|private-head/);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

test("strict per-unit economics cannot hide a shortfall behind another unit or an open estimate", () => {
  const report = evaluateCycle([
    row(1, "verified", { realizedCents: 5_000, netCents: 4_999 }),
    row(2, "closed", { realizedCents: 1_000, netCents: 980 }),
    row(3, "closed", { realizedCents: 150, netCents: 100 }),
    row(4, "closed", { netCents: -20 }),
    row(5, "closed", { investedCents: 0, realizedCents: 50, netCents: 25 }),
    row(6, "held", { realizedCents: 9_000, netCents: 8_000 }),
  ], at);
  assert.deepEqual(report.closedEconomics, {
    realizedCents: 1_200, investedCents: 300, netCents: 1_085,
    aboveTarget: 1, atOrBelowTarget: 2, missingInvestment: 1,
  });
  assert.equal(report.recommendations.find(r => r.action.includes("settled external"))?.affectedUnits, 2);
});

test("confirmed units, expired reservations and review reminders have distinct denominators", () => {
  const report = evaluateCycle([
    row(1, "paid", { updatedAt: "2026-12-20T06:00:00Z", channel: "telegram", mode: "gift" }),
    row(2, "reserved", { updatedAt: "2026-12-20T06:00:00.001Z", channel: "merchant" }),
    row(3, "expired", { channel: "merchant" }),
    row(4, "held", { channel: "agent" }),
    row(5, "planted", { updatedAt: "2026-12-19T12:00:00Z", mode: "brand" }),
    row(6, "ordered", { updatedAt: "2026-12-19T11:00:00Z", channel: "web" }),
    row(7, "ready", { channel: "web" }),
  ], at);
  assert.equal(report.closedEconomics, null);
  assert.deepEqual(report.followUp, { reserved: 0, paid: 1, ordered: 1, planted: 1 });
  assert.deepEqual(report.channels.merchant, { reserved: 1, expired: 1, confirmed: 0 });
  assert.equal(report.channels.telegram.confirmed, 1);
  assert.equal(report.channels.agent.confirmed, 0);
  assert.equal(report.channels.web.confirmed, 1);
  assert.equal(report.channels.unknown.confirmed, 1);
  assert.deepEqual(report.confirmedByMode, { individual: 0, gift: 1, brand: 1, unknown: 1 });
  assert.deepEqual(report.recommendations.map(r => r.priority), [0, 0, 1, 1, 2, 2]);
});

test("invalid, duplicated, future and overflowing inputs cannot produce a report", () => {
  const unit = row(1, "closed");
  assert.throws(() => evaluateCycle([unit, unit], at), /DUPLICATE_UNIT/);
  assert.throws(() => evaluateCycle([unit], "2026-12-19T00:00:00Z"), /FUTURE_EVENT/);
  assert.throws(() => evaluateCycle([], "2026-02-31T12:00:00Z"));
  assert.throws(() => evaluateCycle([row(1, "closed", { realizedCents: -1 })], at));
  assert.throws(() => evaluateCycle([row(1, "closed", { netCents: 0.1 })], at));
  assert.throws(() => evaluateCycle([unit, row(2, "closed", { investedCents: Number.MAX_SAFE_INTEGER })], at), /OVERFLOW/);
});
