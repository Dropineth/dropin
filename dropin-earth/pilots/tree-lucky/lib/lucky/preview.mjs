// Private rehearsal. No live payment method, address, callback or transfer.
export const VERSION = "tree-lucky-preview-v2";
export const AMOUNT = "1";
export const ASSET = "USDT";
export const cards = ["baobab", "acacia", "mahogany", "blackwood"];
export const start = "INSERT INTO tree_lucky_rehearsals (lookup, order_id, created) VALUES (?, ?, ?) ON CONFLICT(lookup) DO NOTHING";
export const read = "SELECT order_id, created, receipt, selected, demo_bucket, confirmed, reversed FROM tree_lucky_rehearsals WHERE lookup = ?";
export const award = "UPDATE tree_lucky_rehearsals SET receipt=?, selected=?, confirmed=? WHERE lookup=? AND order_id=? AND receipt IS NULL AND reversed IS NULL AND created<=? AND created>?";
export const reverse = "UPDATE tree_lucky_rehearsals SET reversed=? WHERE lookup=? AND order_id=? AND reversed IS NULL";
export const ttl = 900000;

export function parseAction(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  if (!["start", "status", "rehearse", "reverse"].includes(v.action)) return null;
  if (typeof v.key!=="string" || !/^[a-f0-9]{64}$/.test(v.key)) return null;
  const transition = ["rehearse","reverse"].includes(v.action);
  if (Object.keys(v).sort().join() !== (transition ? "action,key,order" : "action,key")) return null;
  if (transition && (typeof v.order!=="string" || !/^TL-[0-9A-F]{24}$/.test(v.order))) return null;
  return v;
}

// The receipt and card are written in one conditional statement. Concurrent retries read the winner.
export function draw(random = globalThis.crypto) {
  return random.getRandomValues(new Uint8Array(1))[0] % 4;
}
export function receipt(row, now) {
  if (!row) return null;
  const state = row.reversed != null ? "reversed" : row.confirmed != null ? "drawn" :
    row.created + ttl <= now ? "expired" : "pending";
  return {version:VERSION, order:row.order_id, created:row.created, expires:row.created+ttl,
    currency: ASSET, amount: AMOUNT, state, confirmed:row.confirmed, reversed:row.reversed,
    card: state === "drawn" ? row.selected : null, preview:true,
    simulatedGrossUSDT: state === "drawn" && row.demo_bucket != null ? grossForBucket(row.demo_bucket) : null,
    paidPrizeUSDT:null,
    cashReceived:null, plantingVerified:null, externalRevenue:null, carbonCredits:null};
}

// Same receipt and time guards as the legacy card-only update.
// One conditional write binds BOTH independently sampled results. No payout route.
export const awardPreview = "UPDATE tree_lucky_rehearsals SET receipt=?, selected=?, demo_bucket=?, confirmed=? WHERE lookup=? AND order_id=? AND receipt IS NULL AND reversed IS NULL AND created<=? AND created>? AND ?3 BETWEEN 0 AND 99";
export function grossForBucket(bucket) {
  if (!Number.isInteger(bucket) || bucket < 0 || bucket > 99) throw new RangeError("Invalid preview bucket");
  return bucket < 70 ? 0 : bucket < 95 ? 2 : 4;
}
export function previewBucket(random = globalThis.crypto) {
  // 200 usable byte values, exactly two per bucket. Do not round or clamp.
  for (let i=0;i<32;i++) {
    const n = random.getRandomValues(new Uint8Array(1))[0];
    if (n < 200) return n % 100;
  }
  throw new Error("Sampling unavailable");
}
