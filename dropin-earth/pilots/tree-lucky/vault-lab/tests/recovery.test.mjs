// Recovery tests use an isolated local SPL ledger and a public historical beacon.
// Reopening SQLite leaves the ledger and all fixture keys in memory.
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LabRound } from "../round.mjs";
import { createLab, createNextVault } from "../svm.mjs";
import { fixtureWallet } from "../custody.mjs";
import historical from "../../tests/fixtures/42.json" with { type: "json" };

const start = 1692803481000;
const expiry = start + 60000;
const one = 1_000_000n;
const id = i => "TR-" + String(i + 1).padStart(24, "0");
function setup(t, count) {
  const dir = mkdtempSync(join(tmpdir(), "tree-lucky-journal-"));
  const filename = join(dir, "ledger.db");
  const handles = new Set();
  t.after(() => {
    for (const db of handles) if (db.isOpen) db.close();
    rmSync(dir, {recursive:true, force:true});
  });
  const lab = createLab(count);
  const requests = [];
  let now = start;
  const options = {
    clock: () => now,
    beacon: async round => {
      requests.push(round);
      assert.equal(round, historical.round);
      return historical;
    },
  };
  const open = (state=lab, n=1) => {
    const db = new DatabaseSync(filename);
    handles.add(db);
    return new LabRound(db,state,n,expiry,options);
  };
  const wallet = i => fixtureWallet(lab.users[i].wallet);
  const fund = async (r,n) => {
    for (let i=0;i<n;i++) await r.enter(id(i), wallet(i));
  };
  return {lab, requests, open, wallet, fund, time: ms => {now=ms;}};
}

test("lost payout acknowledgement recovers original SPL signature and all three legs once", async t => {
  const {lab, requests, open, fund, time} = setup(t,100);
  const r = open();
  await fund(r,100);
  const seal = r.info().seal;
  assert.equal(await r.tick(),"WAITING");
  assert.equal(lab.balance(lab.vault),100n*one);
  assert.deepEqual(requests,[]);
  const send = lab.send;
  let sends = 0;
  let committed;
  lab.send = tx => {
    sends++;
    const signature = send(tx);
    if (!committed) {
      committed = signature;
      throw Error("fixture dropped the acknowledgement");
    }
    return signature;
  };
  time(start+10000);
  await assert.rejects(r.tick(),/dropped the acknowledgement/);
  assert.equal(r.pending().signature,committed);
  assert.equal(r.info().state,"DRAWN");
  assert.deepEqual(r.legs(),[]);
  const proof = r.info().proof;
  const winner = JSON.parse(proof).winner;
  const balances = () => [lab.vault,lab.users[winner-1].ata,lab.planting,lab.operations].map(lab.balance);
  const paid = [0n,70n*one,20n*one,10n*one];
  assert.deepEqual(balances(),paid);
  r.db.close();
  const reopened=open();
  for(let i=0;i<3;i++) assert.equal(await reopened.tick(),"PAID");
  assert.equal(reopened.info().paid,committed);
  assert.equal(reopened.info().proof,proof);
  assert.equal(reopened.info().seal,seal);
  assert.equal(reopened.pending(),undefined);
  assert.deepEqual(reopened.legs().map(l=>[l.ix,l.atoms,l.signature]),[
    [0,70000000,committed],[1,20000000,committed],[2,10000000,committed],
  ]);
  assert.equal(reopened.legs()[0].account,lab.users[winner-1].ata.toBase58());
  assert.deepEqual(balances(),paid);
  assert.equal(sends,1);
  assert.deepEqual(requests,[42]);
});

test("two signed requests for seat 100 compete across separate SQLite handles; losing wallet is not charged", async t => {
  const {lab, requests, open, fund, wallet} = setup(t,101);
  const a=open(), b=open();
  await fund(a,99);
  let count=0;
  const barrier=Promise.withResolvers();
  const contender = i => {
    const signer=wallet(i);
    return {publicKey:signer.publicKey, async signTransaction(tx){
      const signed=await signer.signTransaction(tx);
      if (++count===2) barrier.resolve();
      await barrier.promise;
      return signed;
    }};
  };
  const results=await Promise.allSettled([a.enter(id(99),contender(99)),b.enter(id(100),contender(100))]);
  assert.equal(count,2);
  const won=results.findIndex(v=>v.status==="fulfilled");
  assert.ok(won>=0);
  assert.equal(results[1-won].status,"rejected");
  const last=99+won, next=100-won;
  assert.equal(a.entries().length,100);
  assert.equal(b.entries().at(-1).id,id(last));
  assert.equal(a.info().state,"WAITING");
  assert.equal(lab.balance(lab.vault),100n*one);
  assert.equal(lab.balance(lab.users[last].ata),0n);
  assert.equal(lab.balance(lab.users[next].ata),one);
  assert.equal(await b.enter(id(last),wallet(last)),results[won].value);
  const secondVault=createNextVault(lab);
  const second=open(secondVault,2);
  await second.enter(id(next),wallet(next));
  assert.equal(second.entries().length,1);
  assert.equal(second.entries()[0].slot,1);
  assert.equal(lab.balance(secondVault.vault),one);
  assert.equal(lab.balance(lab.vault),100n*one);
  assert.deepEqual(requests,[]);
});

test("incomplete round expires at cutoff; each original token account is refunded once across restart", async t => {
  const {lab, open, fund, wallet, time, requests} = setup(t,4);
  const r=open();
  await fund(r,3);
  time(expiry-1);
  assert.equal(await r.tick(),"OPEN");
  assert.equal(lab.balance(lab.vault),3n*one);
  time(expiry);
  await assert.rejects(r.enter(id(3),wallet(3)),/unavailable/);
  assert.equal(lab.balance(lab.users[3].ata),one);
  const send=lab.send;
  let sends=0;
  lab.send=tx=>{
    const signature=send(tx);
    if (++sends===1) throw Error("fixture lost refund acknowledgement");
    return signature;
  };
  await assert.rejects(r.tick(),/lost refund acknowledgement/);
  const first=r.pending().signature;
  assert.equal(lab.balance(lab.vault),2n*one);
  assert.equal(lab.balance(lab.users[0].ata),one);
  r.db.close();
  const resumed=open();
  for(let i=0;i<6;i++) await resumed.tick();
  assert.equal(resumed.info().state,"REFUNDED");
  assert.equal(resumed.info().proof,null);
  assert.equal(resumed.info().seal,null);
  assert.equal(resumed.info().paid,null);
  assert.equal(resumed.entries()[0].refunded,first);
  assert.equal(new Set(resumed.entries().map(e=>e.refunded).filter(Boolean)).size,3);
  assert.deepEqual(resumed.legs(),[]);
  assert.equal(sends,3);
  for(const {ata} of lab.users) assert.equal(lab.balance(ata),one);
  for(const k of [lab.vault,lab.planting,lab.operations]) assert.equal(lab.balance(k),0n);
  assert.deepEqual(requests,[]);
});
