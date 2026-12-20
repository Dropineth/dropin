import assert from "node:assert/strict";
import test from "node:test";
import { projectPlantingFunds } from "../lib/lucky/batches.ts";
import type { Receipt } from "../lib/lucky/settlement.ts";

const config = {network:"fixture", recipient:"simulated-fund", decimals:6, assetId:"simulated-asset"};
const tx = (id:string): Receipt => ({...config, orderId:id, txId:"tx-"+id, state:"settled",
  currency:"USDT", atoms:"1000000", finalized:true, verified:true});
const ids = ["a","b","c","d"];
const receipts = ids.map(tx);
const batches = [{id:"forest", approved:true, capAtoms:"400000"},{id:"pending",approved:false,capAtoms:"200000"}];
const links = [{orderId:"b",batchId:"forest"},{orderId:"a",batchId:"forest"},{orderId:"c",batchId:"pending"}];

function checkSplit(r:ReturnType<typeof projectPlantingFunds>, eligible:number) {
  const tenth=BigInt(eligible)*BigInt("1"+"0".repeat(r.decimals-1));
  const [gross,prize,planting,ops]=[r.eligibleContributionAtoms,r.prizePoolAtoms,
    r.plantingFundAtoms,r.operationsFundAtoms].map(BigInt);
  assert.deepEqual([gross,prize,planting,ops],[10,7,2,1].map(n=>BigInt(n)*tenth));
  assert.equal(BigInt(r.eligibleContributionAtoms),
    BigInt(r.prizePoolAtoms)+BigInt(r.plantingFundAtoms)+BigInt(r.operationsFundAtoms));
  assert.equal(BigInt(r.plantingFundAtoms),
    BigInt(r.plannedAtoms)+BigInt(r.heldAtoms)+BigInt(r.unassignedAtoms));
  assert.deepEqual([r.disbursedAtoms,r.verifiedTreeCount,r.issuedCarbonCredits,r.earnedExternalRevenueUSD,r.lifecycleNetUSD],
    [null,null,null,null,null]);
}
test("fund planning separates planned, held and unassigned planting shares",()=>{
  const r=projectPlantingFunds(config,ids,receipts,batches,[...links,...links]);
  checkSplit(r,4);
  assert.deepEqual([r.plannedAtoms,r.heldAtoms,r.unassignedAtoms],["400000","200000","200000"]);
  assert.deepEqual(r.breakdown,[
    {batchId:"forest",reason:null,contributionAtoms:"400000"},
    {batchId:"pending",reason:"unapproved",contributionAtoms:"200000"},
  ]);
});
test("over-cap holds are independent of receipt order",()=>{
  const all=[...links,{orderId:"d",batchId:"forest"}];
  const a=projectPlantingFunds(config,ids,receipts,batches,all);
  const b=projectPlantingFunds(config,ids,[...receipts].reverse(),batches,[...all].reverse());
  assert.deepEqual(a,b);
  checkSplit(a,4);
  assert.deepEqual([a.plannedAtoms,a.heldAtoms,a.breakdown[0]?.reason],["0","800000","over_cap"]);
});
test("refund and duplicate confirmation cannot inflate earmarked contributions",()=>{
  const r=projectPlantingFunds(config,ids,[{...tx("a"),state:"refunded"},...receipts,...receipts],batches,links);
  checkSplit(r,3);
  assert.equal(r.plannedAtoms,"200000");
});
test("no batch selected keeps only the planting fund unassigned",()=>{
  const r=projectPlantingFunds(config,ids,receipts,[],[]);
  checkSplit(r,4);
  assert.equal(r.unassignedAtoms,r.plantingFundAtoms);
  assert.equal(r.plannedAtoms,"0");
});
test("unknown or conflicting funding destinations and malformed caps are rejected",()=>{
  for(const link of [{orderId:"a",batchId:"pending"},{orderId:"a",batchId:"missing"},{orderId:"x",batchId:"forest"}])
    assert.throws(()=>projectPlantingFunds(config,ids,receipts,batches,[...links,link]));
  assert.throws(()=>projectPlantingFunds(config,ids,receipts,[{id:"x",approved:true,capAtoms:"1e6"}],[]));
});
test("100 eligible orders allocate 70, 20 and 10 USDT even after duplicate delivery",()=>{
  const orders=Array.from({length:100},(_,i)=>"o"+i);
  const confirmed=orders.map(tx);
  const bindings=orders.map(orderId=>({orderId,batchId:"forest"}));
  const budget=[{id:"forest",approved:true,capAtoms:"20000000"}];
  const result=projectPlantingFunds(config,orders,confirmed,budget,bindings);
  assert.deepEqual(projectPlantingFunds(config,[...orders].reverse(),
    [...confirmed,...confirmed].reverse(),budget,[...bindings].reverse()),result);
  checkSplit(result,100);
  assert.deepEqual([result.prizePoolAtoms,result.plannedAtoms,result.operationsFundAtoms],
    ["70000000","20000000","10000000"]);
  const tight=projectPlantingFunds(config,orders,confirmed,
    [{id:"forest",approved:true,capAtoms:"19999999"}],bindings);
  checkSplit(tight,100);
  assert.equal(tight.heldAtoms,"20000000");
});
test("conflicts, reversals and legacy USDC leave all funds untouched",()=>{
  const events:Receipt[]=[tx("a"),{...tx("b"),txId:"tx-a"},tx("c"),
    {...tx("c"),state:"reversed"},{...tx("d"),currency:"USDC"}];
  const r=projectPlantingFunds(config,ids,events,batches,links);
  assert.deepEqual(r,projectPlantingFunds(config,ids,[...events].reverse(),batches,links));
  checkSplit(r,0);
  assert.equal(r.reviewCount,3);
});
test("exact per-order tenths work from 1 to 18 decimals without floating point",()=>{
  for(const decimals of [1,2,6,9,18]){
    const route={...config,decimals};
    const payment={...tx("a"),decimals,atoms:"1"+"0".repeat(decimals)};
    const r=projectPlantingFunds(route,["a"],[payment],[],[]);
    checkSplit(r,1);
    assert.equal(r.unassignedAtoms,"2"+"0".repeat(decimals-1));
  }
});
test("a divisible aggregate cannot rescue an inexact per-order split",()=>{
  const orders=Array.from({length:10},(_,i)=>"order"+i);
  const rows=orders.map(id=>({...tx(id),decimals:0,atoms:"1"}));
  assert.throws(()=>projectPlantingFunds({...config,decimals:0},orders,rows,[],[]),/Inexact/);
});
