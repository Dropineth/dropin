// End-to-end rehearsal. Only the public Quicknet chain is queried with --future.
// All wallets, fee sponsorship, multisig signatures and balances stay in LiteSVM.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import console from "node:console";
import process from "node:process";
import { createLab, createNextVault } from "./svm.mjs";
import { fixtureWallet, unit, outcome } from "./custody.mjs";
import { LabRound } from "./round.mjs";
import { dueTime,verifyProof } from "../lib/lucky/proof.mjs";
import sample from "../tests/fixtures/42.json" with {type:"json"};

const network=process.argv.includes("--future");
const lab=createLab(),space=mkdtempSync(join(tmpdir(),"dropin-lab-"));
const path=join(space,"round.sqlite");
let db=new DatabaseSync(path);
let now=1692803481000;
const opts=network?{}:{clock:()=>now,beacon:async()=>sample};
const deadline=network?Date.now()+600_000:now+600_000;
const id=i=>"TR-"+String(i).padStart(24,"0");
const emit=data=>console.log(JSON.stringify(data));
try{
  let pool=new LabRound(db,lab,1,deadline,opts);
  for(let i=0;i<99;i++)await pool.enter(id(i+1),fixtureWallet(lab.users[i].wallet));
  assert.equal(lab.balance(lab.vault),99n*unit);
  assert.equal(pool.legs().length,0);
  assert.equal(pool.info().proof,null);
  emit({simulation:true,network:"LiteSVM",asset:"synthetic SPL",seats:99,vault:99,distributions:0});
  await pool.enter(id(100),fixtureWallet(lab.users[99].wallet));
  const seal=pool.locked(),target=seal.base.beacon_round;
  assert.equal(pool.info().state,"WAITING");
  assert.equal(lab.balance(lab.vault),100n*unit);
  assert.ok(pool.info().anchor);
  const emittedAt=network?Date.now():now;
  assert.ok(emittedAt<dueTime(target));
  emit({source:network?"future Quicknet":"historical replay",emittedAt,seal,anchor:pool.info().anchor,rows:pool.entries(),config:pool.info().routing});
  const next=createNextVault(lab);
  const second=new LabRound(db,next,2,deadline,opts);
  await second.enter(id(101),fixtureWallet(lab.users[100].wallet));
  assert.equal(lab.balance(next.vault),unit);
  assert.equal(lab.balance(lab.vault),100n*unit);
  db.close();
  db=new DatabaseSync(path);
  pool=new LabRound(db,lab,1,deadline,opts);
  assert.deepEqual(seal,pool.locked());
  if(!network)now+=10000;
  let attempt=0;
  while(++attempt<=5){
    if(network)await sleep(Math.max(0,dueTime(target)+750-Date.now())+(attempt-1)*500);
    const state=await pool.tick();
    if(state==="PAID")break;
    assert.equal(state,"WAITING");
  }
  assert.equal(pool.info().state,"PAID");
  const proof=JSON.parse(pool.info().proof);
  assert.equal(verifyProof(proof,seal.pin),proof.winner);
  const winner=lab.users[proof.winner-1].ata;
  const expected=[winner,lab.planting,lab.operations];
  assert.deepEqual(expected.map(lab.balance),[70n*unit,20n*unit,10n*unit]);
  const paid=pool.info().paid;
  assert.equal(outcome(lab,paid),"OK");
  for(let k=0;k<3;k++)assert.equal(await pool.tick(),"PAID");
  const legs=pool.legs();
  assert.equal(legs.length,3);
  assert.equal(pool.info().paid,paid);
  assert.deepEqual(legs.map(x=>x.account),expected.map(k=>k.toBase58()));
  assert.ok(legs.every(l=>l.signature===paid));
  assert.equal(lab.balance(lab.vault),0n);
  assert.equal(lab.balance(next.vault),unit);
  assert.equal(lab.users.slice(0,100).filter(x=>lab.balance(x.ata)>0n).length,1);
  emit({simulation:true,reopenedJournal:true,keptSameVM:true,proof,legs,attempt,
    balancesAfter:{vault:0,winner:70,planting:20,operations:10,nextVault:1},
    businessMetrics:{actualUSDT:null,actualRevenue:null,people:null,trees:null}});
}finally{
  if(db.isOpen)db.close();
  rmSync(space,{recursive:true,force:true});
}
