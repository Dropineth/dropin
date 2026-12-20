import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { Hono } from "hono";
// Use the same static app import as the rest of the API suite so V8 records one build per source.
import { app } from "../../services/api/src/app.js";
import type { CanopyProofAuthorizationBinding as Binding } from "../../services/api/src/domain/canopyproof/authorization-binding.js";
import type { CanopyProofAuthenticatedPrincipal as Principal } from "../../services/api/src/domain/canopyproof/identity-authentication.js";
import { CanopyProofSecurityPolicyService } from "../../services/api/src/domain/canopyproof/security-policy.js";
import { Gate } from "../../services/api/src/domain/tree-engine/engine.js";
import type { TreeLedger } from "../../services/api/src/domain/tree-engine/ledger.js";
import { treeRuntime } from "../../services/api/src/domain/tree-engine/runtime.js";
import { treeRoutes } from "../../services/api/src/routes/tree-engine/index.js";

const base = "/canopyproof/tree/v1";
const scope = { organizationId: "forest", projectId: "pilot" };
const unitId = randomUUID();
const reservationId = randomUUID();
const reservation = { unitId, reservationId, expiresAt: Math.floor(Date.now() / 1000) + 3600 };
const intent = { receiptKey: randomUUID(), mode: "gift", channel: "merchant" };
const receipt = { unitId, mode: intent.mode, stage: "paid", updatedAt: new Date().toISOString() };
const sessionId = "cs_live_" + randomBytes(16).toString("hex");
const checkoutUrl = "https://checkout.stripe.com/c/pay/" + sessionId;
const stripe = {
  secret: "rk_live_" + randomBytes(16).toString("hex"),
  webhook: "whsec_" + randomBytes(16).toString("hex"),
  origin: "https://trees.example.org",
};
const audit = "/units/" + unitId + "/audit";
const post = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST", headers: { "content-type": "application/json", ...headers },
  body: typeof body === "string" ? body : JSON.stringify(body),
});
function signed(payload: object) {
  const timestamp = Math.floor(Date.now() / 1000);
  const raw = JSON.stringify(payload, null, 2);
  const digest = createHmac("sha256", stripe.webhook).update(timestamp + "." + raw).digest("hex");
  return post(raw, { "stripe-signature": `t=${timestamp},v1=${digest}` });
}

type Identity = { principal?: Principal; binding?: Binding };
function identity(role: Principal["role"] = "admin", actorId = "reviewer") {
  const principal: Principal = {
    actorId, role, authenticationMethod: "cloudflare_access_jwt", issuer: "fixture",
    audience: ["tree"], authenticatedAt: new Date().toISOString(),
  };
  const binding: Binding = {
    actorId, role, participantVerificationStatus: "verified", source: "postgres",
    decisionHash: "a".repeat(64), evaluatedAt: principal.authenticatedAt,
    ...(role === "agent" ? { participantType: "agent" } : {
      participantType: "human", organizationId: scope.organizationId, membershipId: "member",
      organizationVerificationStatus: "verified", organizationAccreditationStatus: "approved",
    }),
  };
  return { principal, binding };
}

function fixture(auth: Identity = {}, options: {
  paused?: boolean; noStripe?: boolean; failure?: [string, Error];
} = {}) {
  const calls: unknown[][] = [];
  function record(operation: string, ...params: unknown[]) {
    calls.push([operation, ...params]);
    if (options.failure?.[0] === operation) throw options.failure[1];
  }
  // Remain entirely in-process. Only the persistence and checkout boundaries are replaced.
  const ledger = {
    async availability() { record("availability"); return { checkoutEnabled: true, availableUnits: 1 }; },
    async reserve(value) { record("reserve", value); return reservation; },
    async bindSession(...args) { record("bind", ...args); },
    async receipt(key) { record("receipt", key); return receipt; },
    async notice(value) { record("notice", value); },
    async execute(actor, command) { record("execute", actor, command); return { unitId }; },
    async audit(actor, id) { record("audit", actor, id); return { head: "reviewed" }; },
    async cycle(persist = false) { record("cycle", persist); return { advisoryOnly: true }; },
  } satisfies { [K in keyof TreeLedger]: (...args: Parameters<TreeLedger[K]>) => Promise<unknown> };
  const runtime = {
    scope, ledger: ledger as unknown as TreeLedger, stripe: options.noStripe ? undefined : stripe,
    checkoutEnabled: !options.paused, agentIds: ["advisory"],
  };
  const router = new Hono<{ Variables: {
    canopyProofPrincipal: Principal | undefined; canopyProofAuthorizationBinding: Binding | undefined;
  } }>();
  router.use("*", async (c, next) => {
    c.set("canopyProofPrincipal", auth.principal);
    c.set("canopyProofAuthorizationBinding", auth.binding);
    await next();
  });
  router.route(base, treeRoutes(() => runtime, async (_keys, input) => {
    record("checkout", input);
    return { sessionId, checkoutUrl };
  }));
  const request = (path: string, init?: RequestInit) => router.request(base + path, init);
  return { request, calls };
}

async function check(response: Response | Promise<Response>, status: number, body: unknown) {
  const result = await response;
  assert.equal(result.status, status);
  assert.equal(result.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await result.json(), body);
}

test("the mounted API is closed by default and only scoped public POSTs omit operator authentication", async t => {
  assert.equal(treeRuntime({}), undefined);
  assert.equal(treeRuntime({ TREE_ENGINE: "pilot", DROPIN_REPOSITORY: "memory" }), undefined);
  const settings = {
    TREE_ENGINE: "off", DROPIN_REPOSITORY: "memory", DROPIN_CANOPYPROOF_MODE: "development",
    DROPIN_CANOPYPROOF_AUTH_MODE: "development_headers",
  };
  for (const [key, value] of Object.entries(settings)) {
    const old = process.env[key];
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
    process.env[key] = value;
  }
  await check(app.request(base + "/status"), 200, { checkoutEnabled: false, availableUnits: 0 });
  const policies = new CanopyProofSecurityPolicyService();
  for (const [route, limit, error] of [
    ["checkout", 10, "checkout_closed"], ["receipt", 120, "tree_unavailable"],
    ["stripe", 120, "reconciliation_unavailable"],
  ] as const) {
    const path = base + "/" + route;
    const result = policies.evaluateRequest({ method: "POST", path });
    assert.equal(result.policy.id, "tree-" + route);
    assert.equal(result.policy.actorRequired, false);
    assert.equal(result.allowed, true);
    const response = await app.request(path, post({}));
    assert.equal(response.headers.get("x-ratelimit-limit"), String(limit));
    await check(response, 503, { error });
  }
  assert.equal(policies.evaluateRequest({ method: "POST", path: base + "/commands" }).allowed, false);
  assert.equal((await app.request(base + "/commands", post({}))).status, 401);
  await check(app.request(base + "/commands", post({}, {
    "x-dropin-actor-id": "reviewer", "x-dropin-actor-role": "owner", "x-dropin-organization-id": scope.organizationId,
  })), 403, { error: "accredited_human_required" });
  await check(app.request(base + audit), 403, { error: "reviewer_required" });
  await check(app.request(base + "/agent"), 403, { error: "project_binding_required" });
});

test("availability and checkout bind the provider session before returning the minimal public response", async () => {
  const { request, calls } = fixture();
  await check(request("/status"), 200, { checkoutEnabled: true, availableUnits: 1 });
  await check(request("/checkout", post(intent)), 200, { unitId, checkoutUrl });
  assert.deepEqual(calls, [
    ["availability"], ["reserve", intent], ["checkout", reservation], ["bind", unitId, reservationId, sessionId],
  ]);
});

test("invalid requests and missing Stripe configuration cannot reserve stock", async () => {
  const disabled = fixture({}, { noStripe: true });
  await check(disabled.request("/checkout", post(intent)), 503, { error: "checkout_closed" });
  await check(disabled.request("/stripe", post({})), 503, { error: "reconciliation_unavailable" });
  assert.deepEqual(disabled.calls, []);
  const { request, calls } = fixture();
  for (const body of ["{", { ...intent, price: 1 }, { ...intent, channel: "unknown" }]) {
    await check(request("/checkout", post(body)), 400, { error: "invalid_request" });
  }
  await check(request("/receipt", post({ receiptKey: "unknown" })), 400, { error: "invalid_request" });
  await check(request("/checkout", post("x".repeat(131073))), 413, { error: "payload_too_large" });
  assert.deepEqual(calls, []);
});

test("gate failures preserve useful status codes while operational errors never disclose private data", async () => {
  const missing = fixture({}, { failure: ["receipt", new Gate("receipt_missing")] });
  await check(missing.request("/receipt", post({ receiptKey: intent.receiptKey })), 404, { error: "receipt_missing" });
  const empty = fixture({}, { failure: ["reserve", new Gate("no_available_unit")] });
  await check(empty.request("/checkout", post(intent)), 409, { error: "no_available_unit" });
  assert.deepEqual(empty.calls, [["reserve", intent]]);
  for (const phase of ["checkout", "bind"]) {
    const failed = fixture({}, { failure: [phase, new Error("private provider details " + intent.receiptKey)] });
    await check(failed.request("/checkout", post(intent)), 503, { error: "tree_unavailable" });
    assert.equal(failed.calls.at(-1)?.[0], phase);
  }
});

test("paused sales preserve receipt lookup and signed dispute reconciliation", async () => {
  const { request, calls } = fixture({}, { paused: true });
  await check(request("/status"), 200, { checkoutEnabled: false, availableUnits: 0 });
  await check(request("/checkout", post(intent)), 503, { error: "checkout_closed" });
  await check(request("/receipt", post({ receiptKey: intent.receiptKey })), 200, receipt);
  const event = {
    object: "event", id: "evt_fixture", type: "charge.dispute.created", livemode: true,
    data: { object: { object: "dispute", id: "dp_fixture", payment_intent: "pi_fixture", livemode: true } },
  };
  await check(request("/stripe", post(event)), 400, { error: "invalid_notice" });
  await check(request("/stripe", signed({ ...event, type: "customer.created" })), 200, { acknowledged: true });
  await check(request("/stripe", signed(event)), 200, { acknowledged: true });
  assert.deepEqual(calls, [
    ["receipt", intent.receiptKey], ["notice", { type: "hold", eventId: event.id, paymentId: "pi_fixture" }],
  ]);
});

test("a signed payment is acknowledged only after the ledger accepts its exact reservation", async () => {
  const eventId = "evt_" + randomBytes(16).toString("hex");
  const paymentId = "pi_" + randomBytes(16).toString("hex");
  const event = {
    object: "event", id: eventId, type: "checkout.session.completed", livemode: true,
    data: { object: {
      object: "checkout.session", id: sessionId, livemode: true, mode: "payment", status: "complete",
      payment_status: "paid", payment_intent: paymentId, currency: "usd", amount_total: 100,
      metadata: { unitId, reservationId },
    } },
  };
  const failed = fixture({}, { failure: ["notice", new Error("database unavailable")] });
  await check(failed.request("/stripe", signed(event)), 503, { error: "tree_unavailable" });
  const retry = fixture();
  await check(retry.request("/stripe", signed(event)), 200, { acknowledged: true });
  assert.deepEqual(retry.calls, [["notice", { type: "paid", eventId, sessionId, paymentId, unitId, reservationId }]]);
  assert.deepEqual(failed.calls, retry.calls);
});

test("reviewer requests carry the bound actor and validated unit ID into the ledger", async () => {
  const { request, calls } = fixture(identity("verifier"));
  const command = {
    unitId, requestId: randomUUID(), previousRoot: "a".repeat(64), signatures: [],
    validUntil: new Date(Date.now() + 60000).toISOString(), action: { type: "verify", evidenceRoot: "b".repeat(64) },
  };
  await check(request("/commands", post(command)), 200, { unitId });
  await check(request("/units/invalid/audit"), 400, { error: "invalid_request" });
  await check(request(audit), 200, { head: "reviewed" });
  await check(request("/agent"), 200, { advisoryOnly: true });
  assert.deepEqual(calls, [
    ["execute", { id: "reviewer", role: "verifier" }, command], ["audit", "reviewer", unitId], ["cycle", false],
  ]);
});

test("development identities, missing membership, mismatched bindings and observers never reach the ledger", async () => {
  const { principal, binding } = identity();
  const cases: Identity[] = [
    {}, { principal }, { binding }, identity("observer"),
    { principal: { ...principal, authenticationMethod: "development_headers" }, binding },
    { principal, binding: { ...binding, source: "development_isolation" } },
    { principal, binding: { ...binding, actorId: "other" } },
    { principal, binding: { ...binding, role: "owner" } },
    { principal, binding: { ...binding, membershipId: "" } },
    { principal, binding: { ...binding, organizationId: "another-project-org" } },
    { principal, binding: { ...binding, organizationAccreditationStatus: "suspended" } },
    { principal, binding: { ...binding, participantType: "agent" } },
  ];
  for (const auth of cases) {
    const { request, calls } = fixture(auth);
    await check(request("/commands", post({})), 403, { error: "accredited_human_required" });
    await check(request(audit), 403, { error: "reviewer_required" });
    await check(request("/agent"), 403, { error: "project_binding_required" });
    assert.deepEqual(calls, []);
  }
});

test("only listed agents can read a cycle and no agent can write or inspect private audit records", async () => {
  const { principal, binding } = identity("agent", "advisory");
  for (const b of [binding, { ...binding, organizationId: scope.organizationId }]) {
    const { request, calls } = fixture({ principal, binding: b });
    await check(request("/commands", post({})), 403, { error: "accredited_human_required" });
    await check(request(audit), 403, { error: "reviewer_required" });
    await check(request("/agent"), 200, { advisoryOnly: true });
    assert.deepEqual(calls, [["cycle", false]]);
  }
  for (const auth of [
    identity("agent", "unlisted"), { principal, binding: { ...binding, organizationId: "other" } },
  ]) {
    const { request, calls } = fixture(auth);
    await check(request("/agent"), 403, { error: "project_binding_required" });
    assert.deepEqual(calls, []);
  }
});

test("Open Tree API exposes strict request schemas and no authority credentials", async () => {
  const res = await treeRoutes(() => undefined).request("/openapi.json");
  assert.equal(res.status, 200);
  const api = await res.json();
  assert.equal(api.openapi, "3.1.0");
  for (const path of ["/commands", "/checkout", "/receipt"]) {
    const schema = api.paths[path].post.requestBody.content["application/json"].schema;
    assert.equal(schema.additionalProperties, false);
  }
  assert.equal(Object.keys(api.paths).length, 7);
  assert.equal(api.paths["/agent"].post, undefined);
});
