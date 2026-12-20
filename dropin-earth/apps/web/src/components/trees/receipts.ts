export const modes = ["individual", "gift", "brand"] as const;
export type Mode = typeof modes[number];
export type Channel = "web" | "merchant" | "telegram";
export type Intent = { receiptKey: string; mode: Mode; channel: Channel };
export type Saved = Intent | { receiptKey: string };
export type Status = { checkoutEnabled: boolean; availableUnits: number };

const stages = ["reserved", "paid", "ordered", "planted", "verified", "closed", "held", "expired"] as const;
export type Receipt = { unitId: string; mode: Mode; stage: typeof stages[number]; updatedAt: string };
export const isKey = (key: string) => /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(key);

function endpoint() {
  const origin = process.env.NEXT_PUBLIC_TREE_API_ORIGIN || process.env.NEXT_PUBLIC_DROPIN_API_URL || window.location.origin;
  const url = new URL(origin);
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((!local && url.protocol !== "https:") || url.username || url.password || url.search || url.hash || !["/", "/api", "/api/"].includes(url.pathname)) {
    throw new Error("Invalid Tree API origin");
  }
  return url.origin + (url.pathname.startsWith("/api") ? "/api" : "") + "/canopyproof/tree/v1";
}

// Receipt keys are bearer capabilities. Never put them in URLs, navigation state or logs.
async function request(path: string, body?: Saved) {
  const response = await fetch(endpoint() + path, {
    ...(body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error("Tree service unavailable");
  return response.json();
}

export async function status(): Promise<Status> {
  const data = await request("/status");
  if (typeof data?.checkoutEnabled !== "boolean" || !Number.isSafeInteger(data.availableUnits) || data.availableUnits < 0) {
    throw new Error("Invalid availability");
  }
  return data;
}

export async function readReceipt(receiptKey: string): Promise<Receipt> {
  if (!isKey(receiptKey)) throw new Error("Invalid receipt code");
  const record = await request("/receipt", { receiptKey });
  if (!modes.includes(record?.mode) || !stages.includes(record.stage) || typeof record.unitId !== "string" ||
      !record.unitId || typeof record.updatedAt !== "string" || !Number.isFinite(Date.parse(record.updatedAt))) {
    throw new Error("Invalid receipt");
  }
  return record;
}

export async function checkout({ receiptKey, mode, channel }: Intent) {
  const response = await request("/checkout", { receiptKey, mode, channel });
  const url = new URL(response.checkoutUrl);
  if (url.protocol !== "https:" || url.origin !== "https://checkout.stripe.com" || url.username || url.password ||
      url.href.includes(receiptKey) || typeof response.unitId !== "string" || !response.unitId) {
    throw new Error("Invalid payment destination");
  }
  window.location.assign(url.href);
}

const prefix = "dropin.tree.receipt.v1.";

// One entry per intent keeps other tabs from overwriting a receipt during checkout.
export function save(item: Saved) {
  const value = JSON.stringify(item);
  localStorage.setItem(prefix + item.receiptKey, value);
  if (localStorage.getItem(prefix + item.receiptKey) !== value) throw new Error("Receipt storage failed");
}

export function forget(key: string) {
  localStorage.removeItem(prefix + key);
}

export function savedReceipts(): Saved[] {
  const entries: Saved[] = [];
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(prefix)) continue;
    const receiptKey = key.slice(prefix.length);
    if (!isKey(receiptKey)) continue;
    try {
      const item = JSON.parse(localStorage.getItem(key) ?? "null");
      if (item?.receiptKey !== receiptKey) continue;
      entries.push(modes.includes(item.mode) && ["web", "merchant", "telegram"].includes(item.channel)
        ? { receiptKey, mode: item.mode, channel: item.channel } : { receiptKey });
    } catch { /* Skip only the malformed local entry. */ }
  }
  return entries;
}
