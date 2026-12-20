import assert from "node:assert/strict";
import test from "node:test";
import { projectPlantingFunds } from "../lib/lucky/batches.ts";
import type { Receipt } from "../lib/lucky/settlement.ts";

const config = {network:"fixture", recipient:"simulated-fund", decimals:6, assetId:"simulated-asset"};
const tx = (id:string): Receipt => ({...config, orderId:id, txId:"tx-"+id, state:"settled",
  currency:"USDT", atoms:"1000000", finalized:true, verified:true});
const ids = ["a","b","c","d"];
const receipts = ids.map(tx);
const batches = [{id:"forest", approved:true, capAtoms:"2000000"},{id:"pending",approved:false,capAtoms:"1000000"}];
const links = [{orderId:"b",batchId:"forest"},{orderId:"a",batchId:"forest"},{orderId:"c",batchId:"pending"}];

test("fund planning separates earmarked, held and unassigned money",()=>{
  const r=projectPlantingFunds(config,ids,receipts,batches,[...links,...links]);
  assert.deepEqual([r.eligibleContributionAtoms,r.plannedAtoms,r.heldAtoms,r.unassignedAtoms],
    ["4000000","2000000","1000000","1000000"]);
  assert.deepEqual([r.disbursedAtoms,r.verifiedTreeCount,r.issuedCarbonCredits,r.earnedExternalRevenueUSD,r.lifecycleNetUSD],
    [null,null,null,null,null]);
});
test("over-cap holds are independent of receipt order",()=>{
  const all=[...links,{orderId:"d",batchId:"forest"}];
  const a=projectPlantingFunds(config,ids,receipts,batches,all);
  const b=projectPlantingFunds(config,ids,[...receipts].reverse(),batches,[...all].reverse());
  assert.deepEqual(a,b);
  assert.deepEqual([a.plannedAtoms,a.heldAtoms,a.breakdown[0]?.reason],["0","4000000","over_cap"]);
});
test("refund and duplicate confirmation cannot inflate earmarked contributions",()=>{
  const r=projectPlantingFunds(config,ids,[{...tx("a"),state:"refunded"},...receipts,...receipts],batches,links);
  assert.deepEqual([r.eligibleContributionAtoms,r.plannedAtoms],["3000000","1000000"]);
});
test("no batch selected keeps all qualifying contributions unassigned",()=>{
  const r=projectPlantingFunds(config,ids,receipts,[],[]);
  assert.equal(r.unassignedAtoms,r.eligibleContributionAtoms);
  assert.equal(r.plannedAtoms,"0");
});
test("unknown or conflicting funding destinations and malformed caps are rejected",()=>{
  for(const link of [{orderId:"a",batchId:"pending"},{orderId:"a",batchId:"missing"},{orderId:"x",batchId:"forest"}])
    assert.throws(()=>projectPlantingFunds(config,ids,receipts,batches,[...links,link]));
  assert.throws(()=>projectPlantingFunds(config,ids,receipts,[{id:"x",approved:true,capAtoms:"1e6"}],[]));
});
