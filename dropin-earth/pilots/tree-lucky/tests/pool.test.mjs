import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { URL } from "node:url";
import { start, read, award, awardPreview, receipt, reverse, ttl, previewBucket, grossForBucket, parseAction } from "../lib/lucky/preview.mjs";
const build=()=>{
  const db=new DatabaseSync(":memory:");
  const folder=new URL("../drizzle/",import.meta.url);
  const files=readdirSync(folder).filter(f=>f.endsWith(".sql")).sort();
  db.exec(readFileSync(new URL(files[0],folder),"utf8"));
  const run=(sql,...args)=>db.prepare(sql).run(...args).changes;
  run(start,"a","legacy",100);
  run(award,"old",2,101,"a","legacy",101,101-ttl);
  for(const f of files.slice(1))db.exec(readFileSync(new URL(f,folder),"utf8"));
  run(start,"b","new",100);
  return {run,state:(k="b")=>receipt(db.prepare(read).get(k),130),
    put:(b,card=1,time=125)=>run(awardPreview,"demo",card,b,time,"b","new",time,time-ttl)};
};
test("100 equiprobable buckets give 70 zero, 25 two, 5 four, 70 USDT total gross",()=>{
  const p=Array.from({length:100},(_,i)=>grossForBucket(i));
  assert.deepEqual([0,2,4].map(v=>p.filter(x=>x===v).length),[70,25,5]);
  assert.equal(p.reduce((a,b)=>a+b,0),70);
  for (const x of [-1,100,1.5,NaN,null,"70"])assert.throws(()=>grossForBucket(x));
});
test("two copies of each bucket with high-byte rejection and explicit failure",()=>{
  const hit=Array(100).fill(0);
  for(let i=0;i<200;i++)hit[previewBucket({getRandomValues:()=>[i]})]++;
  assert.ok(hit.every(n=>n===2));
  const bytes=[255,200,195];
  assert.equal(previewBucket({getRandomValues:()=>[bytes.shift()]}),95);
  assert.throws(()=>previewBucket({getRandomValues:()=>[255]}));
});
test("old and pending orders get no retroactive prize",()=>{
  const {state}=build();
  assert.deepEqual([state("a").card,state("a").simulatedGrossUSDT,state().simulatedGrossUSDT],[2,null,null]);
});
test("one atomic preview result, replays and reversal cannot pay or re-roll",()=>{
  const {run,state,put}=build();
  assert.equal(put(95),1);
  for(let i=0;i<100;i++)assert.equal(put(i,3),0);
  assert.deepEqual([state().card,state().simulatedGrossUSDT,state().paidPrizeUSDT,state().cashReceived],[1,4,null,null]);
  assert.equal(run(reverse,135,"b","new"),1);
  assert.equal(put(95),0);
  assert.deepEqual([state().card,state().simulatedGrossUSDT,state().paidPrizeUSDT],[null,null,null]);
});
test("all illustration choices allow every outcome and no provisional result is paid",()=>{
  for(let card=0;card<4;card++)for(const [b,v] of [[0,0],[69,0],[70,2],[94,2],[95,4],[99,4]]){
    const {state,put}=build(); assert.equal(put(b,card),1);
    assert.deepEqual([state().card,state().simulatedGrossUSDT,state().paidPrizeUSDT],[card,v,null]);
  }
});
test("invalid buckets, expired orders and client-supplied results never qualify",()=>{
  const {state,put}=build();
  for(const b of [-1,100])assert.equal(put(b),0);
  assert.equal(put(99,2,100+ttl),0);
  assert.equal(state().state,"pending");
  for(const field of ["demo_bucket","simulatedGrossUSDT","paidPrizeUSDT","seed"])
    assert.equal(parseAction({action:"rehearse",key:"a".repeat(64),order:"TL-"+"1".repeat(24),[field]:99}),null);
});
