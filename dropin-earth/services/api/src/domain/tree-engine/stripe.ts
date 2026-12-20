import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

const webhookConfig = z.object({ webhook: z.string().regex(/^whsec_[A-Za-z0-9]{24,}$/) });
type WebhookConfig = z.infer<typeof webhookConfig>;
export function readStripeWebhook(env: NodeJS.ProcessEnv) {
  return webhookConfig.safeParse({ webhook: env.TREE_STRIPE_WEBHOOK_SECRET }).data;
}

const config = z.strictObject({
  ...webhookConfig.shape,
  secret: z.string().regex(/^[sr]k_live_[A-Za-z0-9]{24,}$/),
  origin: z.url({ protocol: /^https$/ }).refine(value => URL.canParse(value) && new URL(value).origin === value),
});
export type StripeConfig = z.infer<typeof config>;
export function readStripeConfig(env: NodeJS.ProcessEnv) {
  const result = config.safeParse({
    secret: env.TREE_STRIPE_SECRET_KEY, webhook: env.TREE_STRIPE_WEBHOOK_SECRET, origin: env.TREE_WEB_ORIGIN,
  });
  return result.success ? result.data : undefined;
}

const metadata = z.object({ unitId: z.uuidv4(), reservationId: z.uuidv4() });
const session = z.object({
  object: z.literal("checkout.session"), id: z.string().regex(/^cs_live_[a-zA-Z0-9]+$/),
  mode: z.literal("payment"), currency: z.literal("usd"), amount_total: z.literal(100),
  livemode: z.literal(true), metadata,
});
const payment = z.string().regex(/^pi_[a-zA-Z0-9]+$/);
const opened = session.extend({ status: z.literal("open"), expires_at: z.int(), url: z.url() });

export async function createCheckout(keys: StripeConfig, input: { unitId: string; reservationId: string; expiresAt: number },
  fetcher: typeof fetch = fetch) {
  if (!config.safeParse(keys).success || !metadata.safeParse(input).success
      || !Number.isSafeInteger(input.expiresAt) || input.expiresAt <= Date.now() / 1000) throw new Error("checkout_closed");
  const { unitId, reservationId, expiresAt } = input;
  const body = new URLSearchParams({
    mode: "payment", "payment_method_types[0]": "card", expires_at: String(expiresAt),
    "line_items[0][quantity]": "1", "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][unit_amount]": "100",
    "line_items[0][price_data][product_data][name]": "DROPIN restoration support · 1 REU",
    "metadata[unitId]": unitId, "metadata[reservationId]": reservationId,
    success_url: keys.origin + "/trees?checkout=return", cancel_url: keys.origin + "/trees?checkout=cancel",
  });
  const response = await fetcher("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST", headers: {
      Authorization: "Bearer " + keys.secret, "Stripe-Version": "2026-11-18.endive",
      "Idempotency-Key": "dropin-reu-" + reservationId, "Content-Type": "application/x-www-form-urlencoded",
    }, body, redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("checkout_unavailable");
  const result = opened.safeParse(await response.json());
  if (!result.success) throw new Error("invalid_checkout");
  const s = result.data;
  const url = new URL(s.url);
  if (url.origin !== "https://checkout.stripe.com" || url.username || url.password
    || s.metadata.reservationId !== reservationId || s.metadata.unitId !== unitId || s.expires_at !== expiresAt) {
    throw new Error("unbound_checkout");
  }
  return { sessionId: s.id, checkoutUrl: s.url };
}

type Base = { eventId: string; sessionId: string; unitId: string; reservationId: string };
export type StripeNotice = (Base & { type: "paid"; paymentId: string })
  | (Base & { type: "expired" }) | { type: "hold"; eventId: string; paymentId: string };

const eventSchema = z.object({
  object: z.literal("event"), id: z.string().regex(/^evt_[a-zA-Z0-9]+$/), type: z.string(),
  livemode: z.literal(true), data: z.object({ object: z.record(z.string(), z.unknown()) }),
});
const holds = new Set(["charge.refunded", "refund.created", "charge.dispute.created", "charge.dispute.funds_withdrawn"]);

export function parseStripeEvent(keys: WebhookConfig, raw: string, signature: string,
  now = Math.floor(Date.now() / 1000)): StripeNotice | null {
  const parts = signature.split(",").map(s => s.trim());
  const times = parts.filter(p => p.startsWith("t="));
  const time = times[0]?.slice(2);
  if (!webhookConfig.safeParse(keys).success || !time || times.length !== 1 || !/^\d+$/.test(time)
    || !Number.isSafeInteger(now) || Math.abs(now - Number(time)) > 300) throw new Error("invalid_signature");
  const expected = createHmac("sha256", keys.webhook).update(time + "." + raw).digest();
  if (!parts.some(p => /^v1=[a-f0-9]{64}$/.test(p) && timingSafeEqual(expected, Buffer.from(p.slice(3), "hex")))) {
    throw new Error("invalid_signature");
  }
  const e = eventSchema.parse(JSON.parse(raw));
  const obj = e.data.object;
  if (holds.has(e.type)) {
    const kind = e.type === "charge.refunded" ? "charge" : e.type === "refund.created" ? "refund" : "dispute";
    if (obj.object !== kind || obj.livemode === false) throw new Error("invalid_hold");
    return { type: "hold", eventId: e.id, paymentId: payment.parse(obj.payment_intent) };
  }
  if (e.type !== "checkout.session.completed" && e.type !== "checkout.session.expired") return null;
  const s = session.parse(obj);
  const base = { sessionId: s.id, eventId: e.id, ...s.metadata };
  if (e.type === "checkout.session.expired" && obj.status === "expired") return { ...base, type: "expired" };
  if (e.type !== "checkout.session.completed" || obj.status !== "complete" || obj.payment_status !== "paid") {
    throw new Error("payment_unconfirmed");
  }
  return { ...base, type: "paid", paymentId: payment.parse(obj.payment_intent) };
}
