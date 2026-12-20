// DropIn offline evidence projection, not an AHIN registry client or a wallet.
// Source boundaries (Dropineth/dropin@def0379, dropin-earth/):
// contracts/ahin-signer-profile/v1/openapi.json and integrations/cai/lifepp-child-boundary.ts.
// The 2/3 threshold, key encoding and action are local choices. CAI only gates eligibility.
// Trusted caller supplies independently authenticated, normalized current routing, proof,
// registry, KYA and time. This module cannot establish their provenance or key independence.
// No production keys, signing, broadcast, funds movement or final authority.
import { Buffer } from "node:buffer";
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";

const profile = {
  protocol: "dropin.tree-lucky.local.v1", environment: "SYNTHETIC",
  audience: "dropin.tree-lucky", action: "REVIEW_100_SHARE_SPLIT",
};
const terms = [
  "route","chain","genesis","asset","vault","round","proofHash","commitment",
  "winnerSeat","winnerAccount","plantingAccount","operationsAccount",
  "decimals","prizeAtoms","plantingAtoms","operationsAtoms",
];
const extra = ["issuedAt","deadline","nonce","signerSnapshot"];
const keys = [
  "keyId","role","controlDomain","independentOfOperator","publicKey",
  "revoked","validAfter","expiresAt","eligibility",
];
const levels = ["KYA_2_HUMAN_ANCHORED_DIGITAL_TWIN","KYA_3_HIGH_ASSURANCE_HUMAN_ANCHOR"];
const digest = value => createHash("sha256").update(value).digest("hex");
const positive = n => Number.isSafeInteger(n) && n > 0;
const label = s => typeof s === "string" && /^[a-z0-9][a-z0-9._-]{0,95}$/.test(s);
const hex = s => typeof s === "string" && /^[a-f0-9]{64}$/.test(s) && s !== "0".repeat(64);

function check(ok, why) {
  if (!ok) throw Error("Tree Lucky review held: " + why);
}
function fields(obj, names) {
  check(obj && Object.getPrototypeOf(obj) === Object.prototype &&
    Object.keys(obj).length === names.length && names.every(k => Object.hasOwn(obj,k)), "invalid schema");
  return names.map(k => obj[k]);
}
function decode(value, size) {
  check(typeof value === "string" && value.length === Math.ceil(size * 4 / 3), "encoding");
  const bytes = Buffer.from(value,"base64url");
  check(bytes.length === size && bytes.toString("base64url") === value,"encoding");
  return bytes;
}
function encodeTerms(expected) {
  const values = fields(expected,terms);
  const {round,winnerSeat,proofHash,commitment,decimals} = expected;
  check(positive(round) && positive(winnerSeat) && winnerSeat <= 100 &&
    hex(proofHash) && hex(commitment),"round or proof");
  const accounts = ["vault","winnerAccount","plantingAccount","operationsAccount"].map(k => expected[k]);
  check([expected.route,expected.chain,expected.genesis,expected.asset,...accounts]
    .every(s => typeof s === "string" && /^[!-~]{1,256}$/.test(s)) &&
    new Set(accounts).size === 4,"route or recipients");
  check(decimals === 6 && expected.prizeAtoms === "70000000" &&
    expected.plantingAtoms === "20000000" && expected.operationsAtoms === "10000000","70/20/10 atomic amounts");
  return values;
}
function inspect(registry) {
  const [version, rows] = fields(registry,["version","keys"]);
  check(positive(version) && Array.isArray(rows) && rows.length === 3,"registry");
  const byId = new Map(), domains = new Set(), material = new Set(), canonical = [];
  for (const k of rows) {
    const data = fields(k,keys);
    check(label(k.keyId) && label(k.controlDomain) && k.role === "custodian" &&
      k.independentOfOperator === true && typeof k.revoked === "boolean" &&
      positive(k.validAfter) && positive(k.expiresAt) && k.expiresAt > k.validAfter,"custodian");
    const der = decode(k.publicKey,44);
    const key = createPublicKey({key:der,format:"der",type:"spki"});
    check(key.asymmetricKeyType === "ed25519" &&
      key.export({format:"der",type:"spki"}).equals(der),"Ed25519 SPKI required");
    check(!byId.has(k.keyId) && !domains.has(k.controlDomain) && !material.has(k.publicKey),
      "duplicate signer, control domain or key");
    domains.add(k.controlDomain);
    material.add(k.publicKey);
    byId.set(k.keyId,{k,key});
    const e = k.eligibility;
    const state = fields(e,["membership","liveness","openChallenge","verdict","kya"]);
    const verdict = fields(e.verdict,["decision","severity","finality"]);
    const kya = fields(e.kya,["active","continuity","level"]);
    check([e.liveness,e.openChallenge,e.kya.active,e.kya.continuity].every(v => typeof v === "boolean")
      && [e.membership,...verdict,e.kya.level].every(v => typeof v === "string"),"eligibility shape");
    canonical.push([...data.slice(0,-1),...state.slice(0,3),...verdict,...kya]);
  }
  return {byId,snapshot:digest(JSON.stringify([profile.protocol,version,canonical]))};
}

export function propose(expected,registry,{issuedAt,deadline,nonce=randomBytes(32).toString("base64url")}) {
  encodeTerms(expected);
  const payload = {...profile,...expected,issuedAt,deadline,nonce,signerSnapshot:inspect(registry).snapshot};
  approvalBytes(payload);
  return payload;
}

// Canonical fixed-order JSON tuple. All times are UNIX milliseconds. This is not a chain transaction.
export function approvalBytes(payload) {
  const values = fields(payload,[...Object.keys(profile),...terms,...extra]);
  check(Object.entries(profile).every(([key,value]) => payload[key] === value),"action or audience");
  encodeTerms(Object.fromEntries(terms.map(k => [k,payload[k]])));
  check(positive(payload.issuedAt) && positive(payload.deadline) &&
    payload.deadline > payload.issuedAt && payload.deadline - payload.issuedAt <= 30000,"TTL");
  decode(payload.nonce,32);
  check(hex(payload.signerSnapshot),"signer snapshot");
  return Buffer.from(JSON.stringify(values));
}

const schema = `CREATE TABLE IF NOT EXISTS tl_local_review_v1(
  nonce_hash TEXT PRIMARY KEY NOT NULL, scope TEXT NOT NULL UNIQUE, payload_hash TEXT NOT NULL,
  signer_snapshot TEXT NOT NULL, reviewed_by TEXT NOT NULL, consumed_ms INTEGER NOT NULL
)`;

// Use one durable SQLite file per installation. The nonce and round checks are local to it.
// An approved preflight is deliberately insufficient to consume. Re-read under the write lock.
// readCurrent() must return authoritative synchronized state, not values from the envelope.
function review(db,envelope,readCurrent,clock,consumeOnce,staging=false) {
  const [payload,approvals] = fields(globalThis.structuredClone(envelope),["payload","approvals"]);
  const bytes = approvalBytes(payload);
  check(Array.isArray(approvals) && approvals.length >= 2 && approvals.length <= 3,"threshold");
  // For the synthetic SPL adapter only, consume and stage the one signed intent
  // inside the same outer journal transaction. Caller rolls back on any error.
  if (staging) check(db.isTransaction,"missing journal transaction");
  else db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(schema);
    const {expected,registry} = globalThis.structuredClone(readCurrent());
    check(encodeTerms(expected).every((v,i) => v === payload[terms[i]]),"pinned terms changed");
    const {byId,snapshot} = inspect(registry);
    const seen = new Set();
    for (const a of approvals) {
      const [id,signature] = fields(a,["keyId","signature"]);
      check(byId.has(id) && !seen.has(id),"unknown or duplicate signer");
      seen.add(id);
      const {k,key} = byId.get(id);
      check(!k.revoked && k.validAfter <= payload.issuedAt && k.expiresAt >= payload.deadline,
        "revocation or key window");
      const {membership,liveness,openChallenge,verdict,kya} = k.eligibility;
      check(membership === "ACTIVE" && liveness && !openChallenge &&
        verdict.decision === "PASS" && verdict.severity === "NONE" && verdict.finality === "FINALIZED" &&
        kya.active && kya.continuity && levels.includes(kya.level),"KYA or eligibility");
      check(verify(null,bytes,key,decode(signature,64)),"invalid approval");
    }
    check(snapshot === payload.signerSnapshot,"registry changed");
    const nonceHash = digest(decode(payload.nonce,32));
    const scope = digest(JSON.stringify([profile.protocol,profile.action,payload.chain,payload.genesis,
      payload.asset,payload.vault,payload.round]));
    check(!db.prepare("SELECT 1 FROM tl_local_review_v1 WHERE nonce_hash=? OR scope=?")
      .get(nonceHash,scope),"already consumed");
    const now = clock();
    check(positive(now) && payload.issuedAt <= now && now < payload.deadline,"expired or not yet valid");
    const payloadHash = digest(bytes);
    if (consumeOnce) {
      db.prepare("INSERT INTO tl_local_review_v1 VALUES(?,?,?,?,?,?)")
        .run(nonceHash,scope,payloadHash,snapshot,JSON.stringify([...seen]),now);
    }
    if (!staging) db.exec("COMMIT");
    return Object.freeze({
      status:consumeOnce ? "LOCAL_REVIEW_CONSUMED" : "LOCAL_REVIEW_PREFLIGHT", payloadHash,
      verificationScope:"local-evidence-projection", finalAuthority:false, caiSigner:false,
      chainrankAuthorization:false, productionAuthority:false, paymentAuthorized:false,
    });
  } catch (err) {
    if (!staging && db.isTransaction) db.exec("ROLLBACK");
    throw err;
  }
}
export const preflight = (db,envelope,readCurrent,clock=Date.now) =>
  review(db,envelope,readCurrent,clock,false);
export const consume = (db,envelope,readCurrent,clock=Date.now) =>
  review(db,envelope,readCurrent,clock,true);

export const consumeWhileStaging = (db,envelope,readCurrent,clock) =>
  review(db,envelope,readCurrent,clock,true,true);
