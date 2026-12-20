import assert from "node:assert/strict";
import test from "node:test";
import { oneUSDTAtoms, reconcileUSDT, type Receipt } from "../lib/lucky/settlement.ts";

// Synthetic transfer attestations only. These are not real payment details.
const route = { network: "fixture", assetId: "fixture-token", recipient: "test-fund", decimals: 6 };
const ok: Receipt = {
  ...route, verified: true, finalized: true, state: "settled", atoms: "1000000",
  txId: "tx-a", orderId: "order-a", currency: "USDT",
};
const run = (rows: Receipt[], ids = ["order-a"]) => reconcileUSDT(route, ids, rows);
const status = (rows: Receipt[]) => run(rows).orders[0]?.state;

test("one token uses configured precision, without floating point", () => {
  for (const decimals of [0, 6, 18]) {
    const atoms = "1" + "0".repeat(decimals);
    assert.equal(oneUSDTAtoms(decimals), atoms);
    const r = reconcileUSDT({ ...route, decimals }, ["order-a"], [{ ...ok, decimals, atoms }]);
    assert.equal(r.eligibleContributionAtoms, atoms);
    assert.equal(r.eligibleCount, 1);
  }
  for (const bad of [-1, 0.1, 19, NaN, Infinity]) assert.throws(() => oneUSDTAtoms(bad));
});

test("no payment, unverified, pending, failed and non-final transfers cannot enter", () => {
  assert.equal(status([]), "waiting");
  assert.equal(status([{ ...ok, verified: false }]), "waiting");
  assert.equal(status([{ ...ok, finalized: false }]), "waiting");
  assert.equal(status([{ ...ok, state: "pending" }]), "waiting");
  assert.equal(status([{ ...ok, state: "failed" }]), "failed");
  assert.equal(status([{ ...ok, state: "failed" }, ok]), "review");
  assert.equal(run([{ ...ok, orderId: "other" }]).unmatchedRows, 1);
  assert.equal(run([{ ...ok, orderId: "other" }]).eligibleCount, 0);
});

test("wrong route, wrong token, wrong beneficiary or wrong precision requires review", () => {
  for (const patch of [
    { network: "different" }, { assetId: "lookalike" }, { recipient: "different" },
    { currency: "USD" }, { currency: "USDC" }, { decimals: 18 }, { txId: " " },
  ]) assert.equal(status([{ ...ok, ...patch }]), "review");
});

test("no rounding, tolerance, exponents, padding or coercion", () => {
  for (const atoms of ["0", "999999", "1000001", "01000000", "1e6", "1000000.0", " 1000000", "+1000000"]) {
    assert.equal(status([{ ...ok, atoms }]), "review");
  }
  assert.equal(status([{ ...ok, atoms: 1000000 as unknown as string }]), "review");
});

test("multiple deliveries and pending notices issue a single eligibility", () => {
  const result = run([ok, { ...ok }, { ...ok, state: "pending" }, ok]);
  assert.equal(result.eligibleCount, 1);
  assert.equal(result.eligibleContributionAtoms, "1000000");
  assert.equal(result.earnedExternalRevenueUSD, null);
  assert.equal(result.verifiedTreeCount, null);
  assert.equal(result.issuedCarbonCredits, null);
});

test("duplicate transaction across orders quarantines all claims, even unknown ones", () => {
  const b = { ...ok, orderId: "order-b" };
  const ids = ["order-a", "order-b"];
  const result = run([ok, b], ids);
  assert.equal(result.eligibleCount, 0);
  assert.deepEqual(result.orders.map((order) => order.state), ["review", "review"]);
  assert.deepEqual(run([b, ok], ids), result);
  assert.equal(status([ok, b]), "review");
  assert.equal(status([{ ...b, verified: false }, ok]), "eligible");
});

test("two transactions against one order cannot be credited twice or silently merged", () => {
  assert.equal(status([ok, { ...ok, txId: "another" }]), "review");
  assert.equal(status([ok, { ...ok, atoms: "1" }]), "review");
});

test("refund and reversal tombstones dominate success in every arrival order", () => {
  for (const state of ["reversed", "refunded"] as const) {
    const revoke = { ...ok, state };
    for (const rows of [[revoke, ok], [ok, revoke], [ok, revoke, ok], [revoke]]) {
      assert.equal(status(rows), "reversed");
      assert.equal(run(rows).eligibleContributionAtoms, "0");
    }
  }
});

test("unrelated orders remain independently reconcilable", () => {
  const b = { ...ok, orderId: "order-b", txId: "tx-b" };
  const c = { ...ok, orderId: "order-c", txId: "tx-c" };
  const result = run([ok, b, c, { ...ok, state: "refunded" }], ["order-c", "order-a", "order-b"]);
  assert.equal(result.eligibleCount, 2);
  assert.equal(result.eligibleContributionAtoms, "2000000");
});

test("invalid authority data fail closed", () => {
  assert.throws(() => run([], ["same", "same"]));
  assert.throws(() => run([], [" "]));
  assert.throws(() => run([{ ...ok, orderId: "" }]));
  assert.throws(() => reconcileUSDT({ ...route, recipient: "" }, [], []));
});

test("authority identifiers containing embedded controls or whitespace remain inadmissible", () => {
  for (const bad of ["a b", "a\t", "a\u0000b", "a\u001fb", "a\u007fb"]) {
    assert.throws(() => run([], [bad]));
    assert.equal(status([{...ok, txId: bad}]), "review");
  }
});
