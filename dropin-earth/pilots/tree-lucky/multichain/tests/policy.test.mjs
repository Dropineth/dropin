// Synthetic ephemeral signers only. None of these records or signatures is a wallet instruction.
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { propose,approvalBytes,preflight,consume } from "../policy.mjs";

const t0 = 1900000000000;
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),"dropin-review-"));
  const path = join(dir,"fixture.sqlite");
  let db = new DatabaseSync(path), now = t0;
  t.after(() => { db.close(); rmSync(dir,{recursive:true,force:true}); });
  const expected = {
    route:"fixture:local",chain:"test-chain",genesis:"test-genesis",asset:"mock-usdt",vault:"test-vault",
    round:1,proofHash:"a".repeat(64),commitment:"b".repeat(64),winnerSeat:41,
    winnerAccount:"test-winner",plantingAccount:"test-planting",operationsAccount:"test-operations",
    decimals:6,prizeAtoms:"70000000",plantingAtoms:"20000000",operationsAtoms:"10000000",
  };
  const pairs = Array.from({length:3},() => generateKeyPairSync("ed25519"));
  const registry = {version:1,keys:pairs.map(({publicKey},i) => ({
    keyId:"s"+i,role:"custodian",controlDomain:"trust-"+i,independentOfOperator:true,
    publicKey:publicKey.export({type:"spki",format:"der"}).toString("base64url"),
    revoked:false,validAfter:t0-5000,expiresAt:t0+60000,
    eligibility:{
      membership:"ACTIVE",liveness:true,openChallenge:false,
      verdict:{decision:"PASS",severity:"NONE",finality:"FINALIZED"},
      kya:{active:true,continuity:true,level:"KYA_2_HUMAN_ANCHORED_DIGITAL_TWIN"},
    },
  }))};
  function envelope(ids=[0,1],time={},terms={}) {
    const payload = propose({...expected,...terms},registry,{issuedAt:t0,deadline:t0+30000,...time});
    const approvals = ids.map(i => ({
      keyId:registry.keys[i].keyId,
      signature:sign(null,approvalBytes(payload),pairs[i].privateKey).toString("base64url"),
    }));
    return {payload,approvals};
  }
  const read = () => ({expected,registry});
  return {
    registry,expected,envelope,setNow:v=>now=v,reopen(){db.close();db=new DatabaseSync(path);},
    pre:e=>preflight(db,e,read,()=>now),use:e=>consume(db,e,read,()=>now),
  };
}

test("two of three, no CAI/payment authority, durable nonce and round checks after reopen", t => {
  const f = fixture(t), e = f.envelope([2,0]);
  const check = f.pre(e);
  assert.equal(check.status,"LOCAL_REVIEW_PREFLIGHT");
  assert.equal(f.pre(e).payloadHash,check.payloadHash);
  const result = f.use(e);
  assert.equal(result.status,"LOCAL_REVIEW_CONSUMED");
  assert.equal(result.payloadHash,check.payloadHash);
  for (const k of ["caiSigner","paymentAuthorized","productionAuthority","finalAuthority","chainrankAuthorization"])
    assert.equal(result[k],false);
  f.reopen();
  assert.throws(()=>f.pre(e),/already consumed/);
  assert.throws(()=>f.use(e),/already consumed/);
  assert.throws(()=>f.use(f.envelope([0,1,2])),/already consumed/);
  f.expected.round++;
  assert.throws(()=>f.use(f.envelope([1,2],{nonce:e.payload.nonce})),/already consumed/);
  assert.equal(f.use(f.envelope([1,2])).status,"LOCAL_REVIEW_CONSUMED");
});

test("one vote, repeats, wrong key, malformed signatures and CAI-only assertions cannot consume", t => {
  const f = fixture(t);
  assert.throws(()=>f.use(f.envelope([0])),/threshold/);
  assert.throws(()=>f.use(f.envelope([0,0])),/duplicate signer/);
  const e = f.envelope();
  e.approvals[0].keyId = "s2";
  assert.throws(()=>f.use(e),/invalid approval/);
  e.approvals[0].signature = "PASS";
  assert.throws(()=>f.use(e),/encoding/);
  assert.throws(()=>f.use({...f.envelope(),caiSigner:true}),/schema/);
  f.use(f.envelope());
});

test("independent domains and key material, CAI role and operator rejected", t => {
  const f = fixture(t), [a,b] = f.registry.keys;
  for (const field of ["controlDomain","publicKey","keyId"]) {
    const save = b[field];
    b[field] = a[field];
    assert.throws(()=>f.envelope(),/duplicate signer/);
    b[field] = save;
  }
  a.role = "CAI";
  assert.throws(()=>f.envelope(),/custodian/);
  a.role = "custodian";
  a.independentOfOperator = false;
  assert.throws(()=>f.envelope(),/custodian/);
});

test("preflight never survives fresh revocation, KYA failure, dispute or registry rotation", t => {
  const f = fixture(t), e = f.envelope();
  const [a,,c] = f.registry.keys, h = a.eligibility;
  for (const [obj,k,v,why] of [
    [a,"revoked",true,/revocation/],[a,"expiresAt",t0+100,/key window/],
    [h,"liveness",false,/KYA/],[h,"openChallenge",true,/KYA/],[h,"membership","INACTIVE",/KYA/],
    [h.kya,"active",false,/KYA/],[h.kya,"continuity",false,/KYA/],[h.kya,"level","KYA_1",/KYA/],
    [h.verdict,"decision","DENY",/KYA/],[h.verdict,"severity","HIGH",/KYA/],
    [h.verdict,"finality","PENDING",/KYA/],[c,"revoked",true,/registry changed/],
    [f.registry,"version",2,/registry changed/],
  ]) {
    const before = obj[k];
    f.pre(e);
    obj[k]=v;
    assert.throws(()=>f.use(e),why);
    assert.throws(()=>f.pre(e),why);
    obj[k]=before;
  }
  f.use(e);
});

test("freshly signed alternatives cannot override trusted proof, route or destinations", t => {
  const f = fixture(t);
  for (const [k,v] of Object.entries({
    route:"alt",chain:"alt",genesis:"alt",asset:"alt",vault:"alt",round:2,proofHash:"d".repeat(64),
    commitment:"e".repeat(64),winnerSeat:42,winnerAccount:"alt",plantingAccount:"alt",operationsAccount:"alt",
  })) assert.throws(()=>f.use(f.envelope([0,1],{},{[k]:v})),/pinned terms/);
  for (const k of ["prizeAtoms","plantingAtoms","operationsAtoms","decimals"])
    assert.throws(()=>f.envelope([0,1],{},{[k]:"1"}),/atomic amounts/);
  assert.throws(()=>f.envelope([0,1],{},{winnerAccount:f.expected.vault}),/recipients/);
  const e = f.envelope();
  f.pre(e);
  f.expected.winnerAccount = "new-account";
  assert.throws(()=>f.use(e),/pinned terms/);
});

test("action, nonce, deadline and signer snapshot are signed with strict schema", t => {
  const f = fixture(t);
  for (const [k,v] of Object.entries({
    nonce:f.envelope().payload.nonce,deadline:t0+29000,signerSnapshot:"e".repeat(64),
  })) {
    const e = f.envelope();
    e.payload[k]=v;
    assert.throws(()=>f.use(e),/invalid approval/);
  }
  const e = f.envelope();
  e.payload.action="PAY";
  assert.throws(()=>f.use(e),/action/);
  const extra = f.envelope();
  extra.payload.paymentAuthorized=true;
  assert.throws(()=>f.use(extra),/schema/);
});

test("30-second exclusive deadline rechecked at consume", t => {
  const f = fixture(t), e = f.envelope();
  assert.throws(()=>f.envelope([0,1],{deadline:t0+30001}),/TTL/);
  assert.throws(()=>f.envelope([0,1],{deadline:t0}),/TTL/);
  f.setNow(t0-1);
  assert.throws(()=>f.pre(e),/not yet valid/);
  f.setNow(t0+29999);
  f.pre(e);
  f.setNow(t0+30000);
  assert.throws(()=>f.use(e),/expired/);
});
