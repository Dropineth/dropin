import { URL } from "node:url";
import test from "node:test";
import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { read, start, award, reverse, ttl, receipt, draw, parseAction } from "../lib/lucky/preview.mjs";
function fixture(){
  const db = new DatabaseSync(":memory:");
  const path = new URL("../drizzle/",import.meta.url);
  for (const name of readdirSync(path).filter(s=>s.endsWith(".sql")).sort()){
    db.exec(readFileSync(new URL(name,path),"utf8"));
  }
  const run=(sql,...args)=>db.prepare(sql).run(...args).changes;
  const state=(key="a",now=100)=>receipt(db.prepare(read).get(key),now);
  run(start,"a","order-1",100);
  return {run,state};
}
test("an entry is 1 USDT and has no receipt or impact until simulation",()=>{
  const {state}=fixture();
  const v=state();
  assert.deepEqual([v.preview,v.amount,v.currency,v.state,v.card],[true,"1","USDT","pending",null]);
  assert.equal(state("missing"),null);
});
test("retries preserve both the order and the first card",()=>{
  const {run,state}=fixture();
  assert.equal(run(start,"a","other-order",200),0);
  assert.equal(run(award,"receipt1",3,120,"a","wrong",120,120-ttl),0);
  for(let i=0;i<25;i++)assert.equal(run(award,"receipt1",(i+3)%4,120,"a","order-1",120,120-ttl),+(i===0));
  assert.equal(state().card,3);
  for (const property of ["cashReceived","plantingVerified","externalRevenue","carbonCredits"])assert.equal(state()[property],null);
});
test("receipt cannot be re-applied to another order",()=>{
  const {run,state}=fixture();
  run(start,"b","order-2",100);
  run(award,"shared",1,200,"a","order-1",200,200-ttl);
  assert.throws(()=>run(award,"shared",1,200,"b","order-2",200,200-ttl),/UNIQUE/);
  assert.equal(state("b").state,"pending");
});
test("revocation dominates on both sides of simulated confirmation",()=>{
  for(const initial of [true,false]){
    const {run,state}=fixture();
    if(initial)run(award,"r",2,200,"a","order-1",200,200-ttl);
    assert.equal(run(reverse,210,"a","order-1"),1);
    assert.equal(run(reverse,220,"a","order-1"),0);
    assert.equal(run(award,"r",1,230,"a","order-1",230,230-ttl),0);
    assert.deepEqual([state().state,state().card,state().reversed],["reversed",null,210]);
  }
});
test("stale and future orders cannot draw",()=>{
  const {run,state}=fixture();
  for(const now of [90,100+ttl,101+ttl]) assert.equal(run(award,"r",0,now,"a","order-1",now,now-ttl),0);
  assert.equal(state("a",100+ttl).state,"expired");
});
test("only the four preview operations are recognized and no client-set outcome or money fields",()=>{
  const v={action:"rehearse",key:"a".repeat(64),order:"TL-"+"1".repeat(24)};
  assert.deepEqual(parseAction(v),v);
  for(const extra of [{amount:"1"},{paid:true},{action:"settle"},{card:0},{order:""},{key:""},{txId:"abc"},{currency:"USD"}])
    assert.equal(parseAction({...v,...extra}),null);
});
test("four equal slots across all 256 possible byte values",()=>{
  const counts=[0,0,0,0];
  for(let i=0;i<256;i++)counts[draw({getRandomValues:()=>[i]})]++;
  assert.deepEqual(counts,[64,64,64,64]);
});
