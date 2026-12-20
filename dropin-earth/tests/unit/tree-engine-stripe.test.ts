import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import {
  createCheckout, parseStripeEvent, readStripeConfig,
} from "../../services/api/src/domain/tree-engine/stripe.js";

// No process environment, HTTP transport or Stripe account is used by these tests.
const nonce = () => randomBytes(16).toString("hex");
const env = {
  TREE_STRIPE_SECRET_KEY: "rk_live_" + nonce(),
  TREE_STRIPE_WEBHOOK_SECRET: "whsec_" + nonce(),
  TREE_WEB_ORIGIN: "https://trees.example.org",
};
const config = readStripeConfig(env);
assert.ok(config);
const now = Math.floor(Date.now() / 1000);
const metadata = { unitId: randomUUID(), reservationId: randomUUID() };
const input = { ...metadata, expiresAt: now + 3600 };
const eventId = "evt_" + nonce();
const paymentId = "pi_" + nonce();
const sessionId = "cs_live_" + nonce();
const checkoutUrl = "https://checkout.stripe.com/c/pay/" + sessionId;
const session = {
  id: sessionId, object: "checkout.session", livemode: true, mode: "payment", status: "open",
  currency: "usd", amount_total: 100, metadata, url: checkoutUrl, expires_at: input.expiresAt,
};
const paid = { ...session, status: "complete", url: null, payment_status: "paid", payment_intent: paymentId };
const completed = "checkout.session.completed";
const expired = "checkout.session.expired";

function event(type: string, object: object) {
  return { id: eventId, object: "event", livemode: true, type, data: { object } };
}
function signature(raw: string, timestamp = now) {
  const digest = createHmac("sha256", env.TREE_STRIPE_WEBHOOK_SECRET)
    .update(String(timestamp) + "." + raw).digest("hex");
  return `t=${timestamp},v1=${digest}`;
}
const notice = (payload: object) => {
  const raw = JSON.stringify(payload);
  return parseStripeEvent(config, raw, signature(raw), now);
};

test("checkout stays disabled without complete live credentials and a secure web origin", () => {
  assert.equal(readStripeConfig({}), undefined);
  assert.ok(readStripeConfig({ ...env, TREE_STRIPE_SECRET_KEY: "sk_live_" + nonce() }));
  for (const patch of [
    { TREE_STRIPE_SECRET_KEY: "sk_test_" + nonce() }, { TREE_STRIPE_SECRET_KEY: "rk_live_short" },
    { TREE_STRIPE_WEBHOOK_SECRET: "" }, { TREE_STRIPE_WEBHOOK_SECRET: "whsec_short" },
    { TREE_WEB_ORIGIN: "http://trees.example.org" }, { TREE_WEB_ORIGIN: env.TREE_WEB_ORIGIN + "/trees" },
  ]) assert.equal(readStripeConfig({ ...env, ...patch }), undefined);
});

test("checkout posts a fixed US dollar for one REU and retries the same reservation idempotently", async () => {
  const keys: string[] = [];
  const transport: typeof fetch = async (resource, init) => {
    const request = new Request(resource, init);
    assert.equal(request.url, "https://api.stripe.com/v1/checkout/sessions");
    assert.equal(request.method, "POST");
    assert.equal(request.redirect, "error");
    assert.ok(request.headers.get("authorization") === "Bearer " + env.TREE_STRIPE_SECRET_KEY);
    const key = request.headers.get("idempotency-key");
    assert.ok(key);
    keys.push(key);
    const form = new URLSearchParams(await request.text());
    assert.equal(form.get("mode"), "payment");
    assert.equal(form.get("payment_method_types[0]"), "card");
    assert.equal(form.get("line_items[0][price_data][currency]"), "usd");
    assert.equal(form.get("line_items[0][price_data][unit_amount]"), "100");
    assert.equal(form.get("line_items[0][quantity]"), "1");
    assert.equal(form.get("expires_at"), String(input.expiresAt));
    assert.equal(form.get("metadata[unitId]"), input.unitId);
    const reservationId = form.get("metadata[reservationId]");
    assert.ok(reservationId);
    for (const field of ["success_url", "cancel_url"]) {
      assert.equal(new URL(form.get(field) ?? "").origin, env.TREE_WEB_ORIGIN);
    }
    return Response.json({ ...session, metadata: { ...metadata, reservationId } });
  };
  const expected = { sessionId, checkoutUrl };
  assert.deepEqual(await createCheckout(config, input, transport), expected);
  assert.deepEqual(await createCheckout(config, input, transport), expected);
  await createCheckout(config, { ...input, reservationId: randomUUID() }, transport);
  assert.equal(keys.length, 3);
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[1], keys[2]);
});

test("invalid reservations and expired deadlines never reach the payment provider", async () => {
  let requests = 0;
  const transport: typeof fetch = async () => {
    requests++;
    return Response.json(session);
  };
  for (const patch of [
    { unitId: "unknown" }, { reservationId: "unknown" }, { expiresAt: now - 1 },
    { expiresAt: input.expiresAt + 0.5 },
  ]) await assert.rejects(createCheckout(config, { ...input, ...patch }, transport));
  assert.equal(requests, 0);
});

test("checkout rejects failed responses and sessions with a different reservation, amount or destination", async () => {
  await assert.rejects(createCheckout(config, input, async () => Response.json(session, { status: 503 })));
  for (const patch of [
    { id: "cs_test_" + nonce() }, { object: "charge" }, { status: "expired" }, { mode: "subscription" }, { livemode: false },
    { amount_total: 101 }, { currency: "eur" }, { expires_at: input.expiresAt + 1 },
    { metadata: { ...metadata, unitId: randomUUID() } }, { metadata: { ...metadata, reservationId: randomUUID() } },
    { url: "https://merchant.example.org/pay" }, { url: "http://checkout.stripe.com/c/pay/" + sessionId },
  ]) await assert.rejects(createCheckout(config, input, async () => Response.json({ ...session, ...patch })));
});

test("Stripe signatures bind the original bytes and delivery timestamp, including for ignored events", () => {
  const raw = JSON.stringify(event(completed, paid), null, 2);
  const header = signature(raw);
  assert.equal(parseStripeEvent(config, raw, header, now)?.type, "paid");
  // A webhook secret rotation can produce multiple v1 digests for one timestamp.
  assert.equal(parseStripeEvent(config, raw, "v1=" + nonce() + nonce() + "," + header, now)?.type, "paid");
  assert.throws(() => parseStripeEvent(config, raw, header + ",t=" + now, now));
  assert.throws(() => parseStripeEvent(config, raw, header.replace("v1=", "v0="), now));
  assert.throws(() => parseStripeEvent(config, raw + "\n", header, now));
  assert.throws(() => parseStripeEvent(config, raw, "", now));
  for (const offset of [-3600, 3600]) {
    assert.throws(() => parseStripeEvent(config, raw, signature(raw, now + offset), now));
  }
  const unrelated = event("customer.created", { object: "customer", id: "cus_" + nonce() });
  assert.throws(() => parseStripeEvent(config, JSON.stringify(unrelated), header, now));
  assert.equal(notice(unrelated), null);
});

test("signed payment and expiry map only to the exact session, unit and reservation", () => {
  assert.deepEqual(notice(event(completed, paid)), { type: "paid", eventId, sessionId, ...metadata, paymentId });
  const ended = { ...session, status: "expired", url: null, payment_status: "unpaid", payment_intent: null };
  assert.deepEqual(notice(event(expired, ended)), { type: "expired", eventId, sessionId, ...metadata });
  assert.throws(() => notice(event(expired, paid)));
  assert.throws(() => notice(event(expired, { ...ended, amount_total: 99 })));
});

test("valid signatures cannot promote test events, incomplete payments or malformed reservation metadata", () => {
  const envelope = event(completed, paid);
  assert.throws(() => notice({ ...envelope, livemode: false }));
  assert.throws(() => notice({ ...envelope, object: "checkout.session" }));
  for (const patch of [
    { object: "payment_intent" }, { livemode: false }, { mode: "setup" }, { status: "open" },
    { amount_total: 99 }, { amount_total: "100" }, { currency: "eur" }, { payment_status: "unpaid" },
    { payment_intent: null }, { payment_intent: sessionId }, { metadata: {} }, { metadata: { ...metadata, reservationId: "invalid" } },
    { metadata: { ...metadata, unitId: "00000000-0000-0000-0000-000000000000" } },
  ]) assert.throws(() => notice(event(completed, { ...paid, ...patch })));
});

test("refund and dispute notifications hold the original payment without granting new rights", () => {
  for (const [type, object, prefix] of [
    ["charge.refunded", "charge", "ch_"], ["refund.created", "refund", "re_"],
    ["charge.dispute.created", "dispute", "dp_"], ["charge.dispute.funds_withdrawn", "dispute", "dp_"],
  ] as const) {
    const observed = { id: prefix + nonce(), object, livemode: true, payment_intent: paymentId };
    assert.deepEqual(notice(event(type, observed)), { type: "hold", eventId, paymentId });
    assert.throws(() => notice(event(type, { ...observed, payment_intent: null })));
  }
});
