import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { URL } from "node:url";
import { start, progress, read, confirmCommands, reverseCommands, fillCommands, finalizeCommands, receipt, ttl } from "../lib/lucky/preview.mjs";
import { verifyProof } from "../lib/lucky/proof.mjs";
import beacon from "./fixtures/42.json" with {type:"json"};
import other from "./fixtures/27000000.json" with {type:"json"};

// Historical replay only. This clock is set relative to a published Quicknet fixture.
const sealTime=1692803481000, completeTime=1692803491000, creation=sealTime-100;
const ticket=i=>"TR-"+String(i).padStart(24,"0");
function fixture(beforeMigration){
  const db=new DatabaseSync(":memory:");
  const folder=new URL("../drizzle/",import.meta.url);
  for(const f of readdirSync(folder).filter(n=>n.endsWith(".sql")).sort()){
    if(f.startsWith("0003_"))beforeMigration?.(db);
    db.exec(readFileSync(new URL(f,folder),"utf8"));
  }
  function write(commands){
    db.exec("BEGIN IMMEDIATE");
    try{
      let changes=0;
      for(const [sql,...values] of commands)changes+=db.prepare(sql).run(...values).changes;
      db.exec("COMMIT");
      return changes;
    }catch(e){db.exec("ROLLBACK");throw e}
  }
  const add=i=>write([[start,"k"+i,ticket(i),creation]]);
  const row=i=>db.prepare(read).get("k"+i);
  const state=i=>receipt(row(i),completeTime);
  const put=(i,b=0,tx="sim-"+i,now=sealTime)=>write(confirmCommands("k"+i,ticket(i),tx,now,{getRandomValues:()=>[b]}));
  const undo=i=>write(reverseCommands("k"+i,ticket(i),completeTime+1));
  const live=()=>{const r=db.prepare(progress).get();return [r.roundNo,r.count]};
  const fill=id=>write(fillCommands(id,creation+23));
  const finish=i=>write(finalizeCommands(row(i),beacon,completeTime));
  return {add,put,row,state,undo,live,fill,db,write,finish};
}
test("0 to 99 wait, 100 locks the roster, 101 joins round two before verification",()=>{
  const {add,put,state,live,finish}=fixture();
  assert.deepEqual(live(),[1,0]);
  for(let i=1;i<=99;i++){
    add(i);put(i);
    assert.deepEqual(live(),[1,i]);
    const x=state(i);
    assert.deepEqual([x.state,x.winner,x.simulatedGrossUSDT,x.splitUSDT,x.lock,x.proof],["waiting",null,null,null,null,null]);
  }
  add(100);put(100,41);
  const sealed=state(100);
  assert.deepEqual([sealed.state,sealed.winner,sealed.simulatedGrossUSDT,sealed.splitUSDT,sealed.proof],["beacon",null,null,null,null]);
  assert.equal(sealed.lock.target,42);
  assert.deepEqual(sealed.lock.members,Array.from({length:100},(_,i)=>ticket(i+1)));
  assert.deepEqual(state(1).lock,sealed.lock);
  add(101);put(101);
  assert.deepEqual(live(),[2,1]);
  assert.equal(state(101).seat,1);
  assert.equal(finish(100),1);
  const closed=Array.from({length:100},(_,i)=>state(i+1));
  assert.equal(closed.filter(x=>x.simulatedGrossUSDT===70).length,1);
  assert.equal(closed.filter(x=>x.simulatedGrossUSDT===0).length,99);
  assert.ok(closed.every(x=>x.state==="drawn"&&x.winner===32&&x.roundNo===1));
  assert.ok(closed.every(x=>[x.paidPrizeUSDT,x.cashReceived,x.plantingVerified,x.externalRevenue,x.carbonCredits].every(n=>n===null)));
  assert.deepEqual(state(32).splitUSDT,{prize:70,planting:20,operationsRevenue:10});
  assert.equal(state(32).simulatedGrossUSDT,70);
  assert.equal(verifyProof(state(1).proof,sealed.lock.commitment),32);
  assert.equal(state(101).state,"waiting");
});
test("early, wrong and inconsistent beacons do not publish results or replace the pinned target",()=>{
  const {add,put,fill,state,row,finish}=fixture();
  fill(1);add(1);put(1);
  const before=state(1);
  assert.throws(()=>finalizeCommands(row(1),beacon,before.lock.due-1),/not due/);
  for(const value of [undefined,null,other,{...beacon,randomness:other.randomness},{...beacon,signature:other.signature}]){
    assert.throws(()=>finalizeCommands(row(1),value,completeTime));
    assert.deepEqual(state(1),before);
  }
  assert.equal(finish(1),1);
  assert.deepEqual(state(1).lock,before.lock);
});
test("repeated confirmations, stale fills and duplicate finalizers cannot alter the result",()=>{
  const {add,put,fill,state,live,row,write,finish}=fixture();
  fill(1);fill(1);assert.deepEqual(live(),[1,99]);
  add(1);put(1,99);
  const first=state(1);
  const stale=finalizeCommands(row(1),beacon,completeTime);
  put(1,3,"sim-1",completeTime);
  assert.deepEqual(state(1),first);
  assert.equal(finish(1),1);
  const closed=state(1);
  assert.equal(write(stale),0);
  for(let b=0;b<100;b++)put(1,b);
  fill(1);
  assert.deepEqual(live(),[2,0]);
  assert.deepEqual(state(1),closed);
  assert.deepEqual([closed.seat,closed.winner,closed.simulatedGrossUSDT],[100,85,0]);
});
test("cancel before seal releases a slot but preserves the receipt tombstone",()=>{
  const {add,put,fill,undo,state,live,finish}=fixture();
  add(1);put(1);fill(1);undo(1);put(1);
  assert.equal(state(1).state,"reversed");
  assert.deepEqual(live(),[1,98]);
  add(2);assert.throws(()=>put(2,0,"sim-1"),/UNIQUE/);
  put(2);
  assert.equal(state(2).seat,1);
  add(3);put(3);
  assert.equal(state(2).lock.members[0],ticket(2));
  assert.ok(!state(2).lock.members.includes(ticket(1)));
  assert.equal(finish(2),1);
  assert.equal(state(2).winner,65);
  assert.equal(state(1).state,"reversed");
});
test("a dispute while waiting prevents even a previously prepared completion",()=>{
  const {add,put,fill,undo,state,live,row,write}=fixture();
  add(1);put(1);fill(1);add(2);put(2);
  const pending=state(1);
  const stale=finalizeCommands(row(1),beacon,completeTime);
  undo(2);undo(2);
  assert.equal(write(stale),0);
  const frozen=state(1);
  assert.deepEqual([frozen.state,frozen.proof,frozen.winner,frozen.splitUSDT,frozen.simulatedGrossUSDT],["frozen",null,null,null,null]);
  assert.deepEqual(frozen.lock,pending.lock);
  assert.equal(state(2).state,"frozen");
  assert.deepEqual(live(),[2,0]);
});
test("disputed closed ticket freezes the whole round with original result and no second draw",()=>{
  const {add,put,fill,undo,state,live,finish}=fixture();
  add(1);put(1);fill(1);add(2);put(2);
  assert.equal(finish(2),1);
  const drawn=state(1);
  undo(2);undo(2);put(2,99);
  assert.deepEqual(state(1),{...drawn,state:"frozen"});
  assert.equal(state(2).state,"frozen");
  assert.equal(state(1).winner,21);
  assert.deepEqual(live(),[2,0]);
});
test("a stale completion fails if active membership or the persisted lock changes",()=>{
  for(const sql of [
    "UPDATE tree_lucky_rehearsals SET seat=101 WHERE seat=100",
    "UPDATE tree_lucky_rehearsals SET seat=NULL WHERE seat=2",
    "UPDATE tree_lucky_rehearsals SET reversed=1 WHERE seat=2",
    "UPDATE tree_lucky_rehearsals SET receipt=NULL WHERE seat=2",
    "UPDATE tree_lucky_rehearsals SET order_id='SAMPLE-9-1' WHERE seat=2",
    "UPDATE tree_lucky_preview_rounds SET sealed=sealed+1",
    "UPDATE tree_lucky_preview_rounds SET beacon_round=beacon_round+1",
    "UPDATE tree_lucky_preview_rounds SET roster='[]'"
  ]){
    const {add,put,fill,db,row,write}=fixture();
    fill(1);add(1);put(1);
    const stale=finalizeCommands(row(1),beacon,completeTime);
    db.exec(sql);
    assert.equal(write(stale),0,sql);
    assert.equal(row(1).winner,null);
    assert.equal(row(1).proof,null);
  }
});
test("different orders cannot take the same receipt in either round",()=>{
  const {add,put,fill,live}=fixture();
  add(1);put(1);add(2);
  assert.throws(()=>put(2,2,"sim-1"),/UNIQUE/);
  fill(1);put(2);
  add(3);assert.throws(()=>put(3,2,"sim-1"),/UNIQUE/);
  assert.deepEqual(live(),[2,0]);
});
test("expired, predated, cancelled and archived attempts never enter",()=>{
  const {add,put,undo,live,db,state}=fixture();
  add(1);put(1,0,"a",creation+ttl);put(1,0,"a",creation-1);
  add(2);undo(2);put(2);
  db.prepare(start).run("k3","TL-"+"A".repeat(24),creation);
  assert.equal(state(3).state,"archive");
  assert.deepEqual(live(),[1,0]);
});
test("synthetic slots participate in the same single-prize audit",()=>{
  const {add,put,fill,db,state,finish}=fixture();
  fill(1);add(1);put(1,4);
  assert.equal(finish(1),1);
  assert.equal(state(1).simulatedGrossUSDT,0);
  const rows=db.prepare("SELECT lookup FROM tree_lucky_rehearsals WHERE round_no=1").all();
  const receipts=rows.map(r=>receipt(db.prepare(read).get(r.lookup),completeTime));
  assert.equal(receipts.length,100);
  assert.equal(receipts.filter(x=>x.state==="drawn"&&x.simulatedGrossUSDT===70).length,1);
  assert.equal(receipts.find(x=>x.seat===85).simulatedGrossUSDT,70);
});
test("existing v3 winners survive the migration and cannot receive a v4 proof",()=>{
  const {state,live,add,put}=fixture(db=>{
    db.prepare("INSERT INTO tree_lucky_preview_rounds(round_no,winner,sealed) VALUES(1,32,?)").run(sealTime);
    const ins=db.prepare("INSERT INTO tree_lucky_rehearsals(lookup,order_id,created,receipt,confirmed,round_no,seat) VALUES(?,?,?,?,?,1,?)");
    for(let i=1;i<=100;i++)ins.run("k"+i,ticket(i),creation,"sim-"+i,sealTime,i);
  });
  const old=state(32);
  assert.deepEqual([old.version,old.winner,old.simulatedGrossUSDT,old.proof,old.lock],["tree-lucky-round-v3",32,70,null,null]);
  put(32);add(101);put(101);
  assert.deepEqual(live(),[2,1]);
  assert.deepEqual(state(32),old);
});
