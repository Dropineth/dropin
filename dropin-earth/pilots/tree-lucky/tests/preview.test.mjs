import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { URL } from "node:url";
import { start, progress, read, confirmCommands, reverseCommands, fillCommands, receipt, ttl } from "../lib/lucky/preview.mjs";
function fixture(){
  const db=new DatabaseSync(":memory:");
  const folder=new URL("../drizzle/",import.meta.url);
  for(const f of readdirSync(folder).filter(n=>n.endsWith(".sql")).sort())db.exec(readFileSync(new URL(f,folder),"utf8"));
  function write(commands){
    db.exec("BEGIN IMMEDIATE");
    try{for(const [sql,...values] of commands)db.prepare(sql).run(...values);db.exec("COMMIT")}
    catch(e){db.exec("ROLLBACK");throw e}
  }
  const ticket=i=>"TR-"+String(i).padStart(24,"0");
  const add=i=>write([[start,"k"+i,ticket(i),100]]);
  const state=i=>receipt(db.prepare(read).get("k"+i),500);
  const put=(i,b=0,tx="sim-"+i,now=200)=>write(confirmCommands("k"+i,ticket(i),tx,now,{getRandomValues:()=>[b]}));
  const undo=i=>write(reverseCommands("k"+i,ticket(i),300));
  const live=()=>{const r=db.prepare(progress).get();return [r.roundNo,r.count]};
  const fill=id=>write(fillCommands(id,123));
  return {add,put,state,undo,live,fill,db};
}
test("0 to 99 are unsettled; the hundredth seals one winner, 101 opens round two",()=>{
  const {add,put,state,live}=fixture();
  assert.deepEqual(live(),[1,0]);
  for(let i=1;i<=99;i++){
    add(i);put(i);
    assert.deepEqual(live(),[1,i]);
    const x=state(i);
    assert.deepEqual([x.state,x.winner,x.simulatedGrossUSDT,x.splitUSDT],["waiting",null,null,null]);
  }
  add(100);put(100,41);
  const closed=Array.from({length:100},(_,i)=>state(i+1));
  assert.equal(closed.filter(x=>x.simulatedGrossUSDT===70).length,1);
  assert.equal(closed.filter(x=>x.simulatedGrossUSDT===0).length,99);
  assert.ok(closed.every(x=>x.state==="drawn"&&x.winner===42&&x.roundNo===1&&x.paidPrizeUSDT===null));
  assert.deepEqual(state(42).splitUSDT,{prize:70,planting:20,operationsRevenue:10});
  assert.equal(state(42).simulatedGrossUSDT,70);
  add(101);put(101);
  assert.deepEqual(live(),[2,1]);
  assert.equal(state(101).seat,1);
});
test("repeated confirmations and stale synthetic requests cannot alter a result or fill a new round",()=>{
  const {add,put,fill,state,live}=fixture();
  fill(1);fill(1);assert.deepEqual(live(),[1,99]);
  add(1);put(1,99);
  for(let b=0;b<100;b++)put(1,b);
  fill(1);
  assert.deepEqual(live(),[2,0]);
  assert.deepEqual([state(1).seat,state(1).winner,state(1).simulatedGrossUSDT],[100,100,70]);
});
test("cancel before seal releases a slot but preserves the receipt tombstone",()=>{
  const {add,put,fill,undo,state,live}=fixture();
  add(1);put(1);fill(1);undo(1);put(1);
  assert.equal(state(1).state,"reversed");
  assert.deepEqual(live(),[1,98]);
  add(2);assert.throws(()=>put(2,0,"sim-1"),/UNIQUE/);
  put(2);
  assert.equal(state(2).seat,1);
  add(3);put(3);
  assert.equal(state(2).simulatedGrossUSDT,70);
});
test("disputed closed ticket freezes the whole round with original result and no second draw",()=>{
  const {add,put,fill,undo,state,live}=fixture();
  add(1);put(1);fill(1);add(2);put(2,0);
  const sealed=state(1).sealed;
  undo(2);undo(2);put(2,99);
  assert.deepEqual([state(1).state,state(1).winner,state(1).sealed,state(2).state],["frozen",1,sealed,"frozen"]);
  assert.equal(state(1).simulatedGrossUSDT,70);
  assert.deepEqual(live(),[2,0]);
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
  add(1);put(1,0,"a",100+ttl);put(1,0,"a",99);
  add(2);undo(2);put(2);
  db.prepare(start).run("k3","TL-"+"A".repeat(24),100);
  assert.equal(state(3).state,"archive");
  assert.deepEqual(live(),[1,0]);
});
test("synthetic slots participate in the same single-prize audit and legacy records stay outside",()=>{
  const {add,put,fill,db,state}=fixture();
  fill(1);add(1);put(1,4);
  assert.equal(state(1).simulatedGrossUSDT,0);
  const rows=db.prepare("SELECT lookup FROM tree_lucky_rehearsals WHERE round_no=1").all();
  const receipts=rows.map(r=>receipt(db.prepare(read).get(r.lookup),500));
  assert.equal(receipts.length,100);
  assert.equal(receipts.filter(x=>x.state==="drawn"&&x.simulatedGrossUSDT===70).length,1);
  assert.equal(receipts.find(x=>x.seat===5).simulatedGrossUSDT,70);
});
