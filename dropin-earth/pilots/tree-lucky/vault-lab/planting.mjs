// Offline scenario only. No order, inventory, fund or ecological ledger writes.
import { createHash } from "node:crypto";
import { MAINNET_GENESIS } from "./mainnet-read.mjs";
import { verifyFinalizedSplit } from "./payout-read.mjs";

const digest = value => createHash("sha256").update(value).digest("hex");
function requireInput(ok, field) {
  if (!ok) throw Error("Hold planting scenario: " + field);
}
function atoms(value) {
  requireInput(typeof value === "string" && /^(0|[1-9][0-9]{0,19})$/.test(value), "atomic cost or balance");
  return BigInt(value);
}
function count(x) {
  requireInput(Number.isSafeInteger(x) && x >= 0 && x <= 1e9, "count");
  return x;
}
function ref(value) {
  requireInput(typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value), "evidence reference");
  return value;
}
function instant(t) {
  requireInput(Number.isSafeInteger(t) && t > 0, "UTC second");
  return t;
}

// One prospective batch per call. Alternative scenarios are never additive.
export function estimateBatch(availableAtoms, batch, now) {
  instant(now);
  const {project, site, lot, species, quote, stock, land, care} = batch;
  const ids = [project, site, lot, species].map(ref);
  const sources = [quote, stock, land, care];
  requireInput(new Set(sources.map(s => ref(s?.reference))).size === 4, "distinct source records");
  for (const s of sources) {
    requireInput([s.project,s.site,s.lot,s.species].every((v,i) => v === ids[i]), "batch mismatch");
    requireInput(instant(s.from) <= now && now < instant(s.until) && s.hold === false, "window or hold");
  }
  requireInput(quote.unit === "USDT-6" && count(quote.replacementBps) <= 10000, "quote terms");
  const budget = atoms(availableAtoms);
  const unit = ["seedling","transport","plant","care","inspection","risk"]
    .reduce((sum,k) => sum + atoms(quote[k]), 0n);
  const fixed = atoms(quote.fixed), replacement = atoms(quote.replantAllIn);
  requireInput(unit > 0n && (quote.replacementBps === 0 || replacement > 0n), "missing cost");
  const seedlings = count(stock.free), plots = count(land.free), staffed = count(care.free);
  function price(n) {
    const extras = Math.ceil(n * quote.replacementBps / 10000);
    const total = n === 0 ? 0n : fixed + BigInt(n)*unit + BigInt(extras)*replacement;
    return {extras, total};
  }
  let low = 0, high = Math.min(plots, staffed, seedlings);
  while (low < high) {
    const n = Math.ceil((low + high)/2);
    const {extras,total} = price(n);
    if (n + extras <= seedlings && total <= budget) low = n;
    else high = n - 1;
  }
  const {extras,total} = price(low);
  const next = price(low + 1);
  const limits = [];
  if (low + 1 + next.extras > seedlings) limits.push("stock");
  if (low + 1 > plots) limits.push("land");
  if (low + 1 > staffed) limits.push("care");
  if (next.total > budget) limits.push("fund");
  return {mode:"SCENARIO_ONLY",project,site,lot,species,unit:"USDT-6",capacity:low,
    replacementStock:extras,baseUnitAtoms:String(unit),costAtoms:String(total),
    remainingAtoms:String(budget-total),limits,planted:null,accepted:null};
}

// Recheck both observations against the already recorded three-leg receipt.
// No implicit credit on read. No use of the planting account's entire balance.
export function projectPlanting(db, expected, pair, statement, batch, now) {
  const receipt = verifyFinalizedSplit(expected,pair);
  const evidence = digest(JSON.stringify(receipt));
  const signature = digest(MAINNET_GENESIS + ":" + receipt.txId);
  const rows = db.prepare("SELECT * FROM tl_split_evidence WHERE round=? OR signature_hash=? ORDER BY ix")
    .all(receipt.roundNo,signature);
  requireInput(rows.length === 3 && rows.every((r,i) =>
    r.round === receipt.roundNo && r.ix === i && r.signature_hash === signature &&
    r.evidence_hash === evidence && r.purpose === receipt.postings[i].purpose &&
    r.atoms === receipt.postings[i].atoms), "missing or conflicting split");
  const leg = receipt.postings[1];
  requireInput(statement?.evidence === evidence && statement.account === leg.recipient &&
    statement.owner === leg.owner && statement.assetId === receipt.assetId &&
    statement.network === receipt.network && statement.at === instant(now) && now >= receipt.blockTime &&
    statement.complete === true && statement.hold === false && Array.isArray(statement.claims), "fund snapshot");
  const ids = new Set();
  let free = atoms(leg.atoms);
  for (const c of statement.claims) {
    const id = ref(c.id);
    requireInput(!ids.has(id) && ["COMMITTED","SPENT"].includes(c.state), "duplicate or ambiguous claim");
    ids.add(id);
    free -= atoms(c.atoms);
  }
  requireInput(free >= 0n && free === atoms(statement.unencumberedAtoms), "unreconciled fund");
  return {...estimateBatch(String(free),batch,now),round:receipt.roundNo,evidence,availableAtoms:String(free)};
}

// Unique original sites for one survey milestone. A replacement never counts
// as a surviving original. Missing follow-up keeps the cohort ratio unknown.
export function surveyDue(cohort, now) {
  instant(now);
  ref(cohort.lot);
  requireInput(Array.isArray(cohort.originals) && cohort.originals.length === count(cohort.size) &&
    cohort.size > 0, "incomplete cohort");
  const ids = new Set(), reports = new Set();
  let due = 0, inspected = 0, alive = 0, replaced = 0;
  for (const row of cohort.originals) {
    const id = ref(row.id);
    requireInput(!ids.has(id) && row.lot === cohort.lot && instant(row.planted) <= now &&
      instant(row.due) > row.planted, "original record");
    ids.add(id);
    if (row.due <= now) due++;
    const r = row.review;
    if (r == null) continue;
    const key = ref(r.reference);
    requireInput(!reports.has(key) && r.original === id && r.lot === cohort.lot &&
      instant(r.at) >= row.due && r.at <= now && ref(r.reviewer) !== ref(row.steward) &&
      ["ALIVE","DEAD","REPLACED"].includes(r.result), "review");
    reports.add(key);
    inspected++;
    if (r.result === "ALIVE") alive++;
    if (r.result === "REPLACED") replaced++;
  }
  return {mode:"SCENARIO_ONLY",due,inspected,pending:due-inspected,replaced,
    originalSurvival:due > 0 && due === inspected ? {alive,due} : null};
}
