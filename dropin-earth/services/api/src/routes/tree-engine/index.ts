import { openTreeApi } from "./openapi.js";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { CanopyProofAuthenticatedPrincipal } from "../../domain/canopyproof/identity-authentication.js";
import type { CanopyProofAuthorizationBinding } from "../../domain/canopyproof/authorization-binding.js";
import { checkoutInput, Gate, receiptInput, type Actor } from "../../domain/tree-engine/engine.js";
import { treeRuntime } from "../../domain/tree-engine/runtime.js";
import { createCheckout, parseStripeEvent } from "../../domain/tree-engine/stripe.js";

type Env = { Variables: {
  canopyProofPrincipal: CanopyProofAuthenticatedPrincipal | undefined;
  canopyProofAuthorizationBinding: CanopyProofAuthorizationBinding | undefined;
} };

function principal(c: Context<Env>, organizationId: string, agentIds: string[]) {
  const user = c.get("canopyProofPrincipal");
  const b = c.get("canopyProofAuthorizationBinding");
  if (user?.authenticationMethod !== "cloudflare_access_jwt" || b?.source !== "postgres"
    || b.actorId !== user.actorId || b.role !== user.role
    || b.participantVerificationStatus !== "verified") return;
  if (b.role === "agent" && b.participantType === "agent" && agentIds.includes(b.actorId)
    && (!b.organizationId || b.organizationId === organizationId)) return { id: b.actorId, role: b.role } as const;
  if (b.organizationId !== organizationId) return;
  if (b.participantType !== "human" || !b.membershipId || b.organizationAccreditationStatus !== "approved"
    || b.organizationVerificationStatus !== "verified" || b.role === "observer" || b.role === "agent") return;
  return { id: b.actorId, role: b.role } satisfies Actor;
}

export function treeRoutes(runtime: () => ReturnType<typeof treeRuntime> = treeRuntime, checkout = createCheckout) {
  const router = new Hono<Env>();
  router.use("*", async (c, next) => {
    c.header("cache-control", "private, no-store");
    await next();
  });
  router.use("*", bodyLimit({ maxSize: 131072, onError: c => c.json({ error: "payload_too_large" }, 413) }));
  router.onError((error, c) => {
    // Do not echo internal identifiers, financial documents, signatures or provider errors.
    if (error instanceof Gate) return c.json({ error: error.message }, error.message === "receipt_missing" ? 404 : 409);
    const db = error as { code?: string; meta?: { code?: string } };
    if (db.code === "P2002" || (db.code === "P2010" && db.meta?.code === "23505")) {
      return c.json({ error: "ledger_conflict" }, 409);
    }
    if (error instanceof z.ZodError || error instanceof SyntaxError) return c.json({ error: "invalid_request" }, 400);
    return c.json({ error: "tree_unavailable" }, 503);
  });
  router.get("/openapi.json", c => c.json(openTreeApi()));
  router.get("/status", async c => {
    const r = runtime();
    if (!r?.checkoutEnabled || !r.stripe) return c.json({ checkoutEnabled: false, availableUnits: 0 });
    return c.json(await r.ledger.availability());
  });
  router.post("/checkout", async c => {
    const r = runtime();
    if (!r?.checkoutEnabled || !r.stripe) return c.json({ error: "checkout_closed" }, 503);
    const input = checkoutInput.parse(await c.req.json());
    // Never hold a PostgreSQL transaction open over a network call. The reservation
    // pins the Stripe idempotency key and expiry across timeouts and retries.
    const binding = await r.ledger.reserve(input);
    const session = await checkout(r.stripe, binding);
    await r.ledger.bindSession(binding.unitId, binding.reservationId, session.sessionId);
    return c.json({ unitId: binding.unitId, checkoutUrl: session.checkoutUrl });
  });
  router.post("/receipt", async c => {
    const r = runtime();
    if (!r) return c.json({ error: "tree_unavailable" }, 503);
    const { receiptKey } = receiptInput.parse(await c.req.json());
    return c.json(await r.ledger.receipt(receiptKey));
  });
  router.post("/stripe", async c => {
    const r = runtime();
    if (!r?.webhook) return c.json({ error: "reconciliation_unavailable" }, 503);
    let notice;
    try {
      notice = parseStripeEvent(r.webhook, await c.req.text(), c.req.header("stripe-signature") ?? "");
    } catch {
      return c.json({ error: "invalid_notice" }, 400);
    }
    if (notice) await r.ledger.notice(notice);
    return c.json({ acknowledged: true });
  });
  router.post("/commands", async c => {
    const r = runtime();
    const actor = r && principal(c, r.scope.organizationId, r.agentIds);
    if (!r || !actor || actor.role === "agent") return c.json({ error: "accredited_human_required" }, 403);
    return c.json(await r.ledger.execute(actor, await c.req.json()));
  });
  router.get("/units/:id/audit", async c => {
    const r = runtime();
    const actor = r && principal(c, r.scope.organizationId, r.agentIds);
    if (!r || !actor || !["owner", "admin", "verifier"].includes(actor.role)) return c.json({ error: "reviewer_required" }, 403);
    return c.json(await r.ledger.audit(actor.id, z.uuidv4().lowercase().parse(c.req.param("id"))));
  });
  router.get("/agent", async c => {
    const r = runtime();
    const actor = r && principal(c, r.scope.organizationId, r.agentIds);
    if (!r || !actor || !["owner", "admin", "verifier", "agent"].includes(actor.role)) {
      return c.json({ error: "project_binding_required" }, 403);
    }
    return c.json(await r.ledger.cycle());
  });
  return router;
}
