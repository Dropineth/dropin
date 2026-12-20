import test from "node:test";
import assert from "node:assert/strict";
import { projectCoverage, type Exposure } from "../lib/lucky/reserves.ts";

const all = Array.from({length:100}, (_,i) => "entry-" + i);
const seal = {roundId:"A", orderIds:all, winnerOrderId:"entry-76"};
const row: Exposure = {roundId:"A", currency:"USDT", decimals:6,
  eligibleOrderIds:all, escrowAtoms:"100000000", disputed:false, seal, prizePayments:[]};
const pay = {roundId:"A", winnerOrderId:"entry-76", txId:"tx-1", atoms:"70000000"};

test("0–99 entries stay in escrow without a prize, planting allocation or revenue", () => {
  for (let i=0;i<100;i++) {
    const cash=String(i*1000000);
    const r=projectCoverage({...row,seal:null,eligibleOrderIds:all.slice(0,i),escrowAtoms:cash});
    assert.deepEqual([r.status,r.readyToSeal,r.pendingAtoms,r.unpaidPrizeAtoms,
      r.plantingFundAtoms,r.operationsRevenueAtoms],["pending",false,cash,"0","0","0"]);
  }
});
test("only a fully funded 100th slot is ready, allocation requires the original seal", () => {
  const r=projectCoverage({...row,seal:null});
  assert.deepEqual([r.readyToSeal,r.pendingAtoms,r.prizePoolAtoms],[true,"100000000","0"]);
  const s=projectCoverage(row);
  assert.deepEqual([s.status,s.winnerOrderId,s.unpaidPrizeAtoms,s.plantingFundAtoms,s.operationsRevenueAtoms],
    ["payable",seal.winnerOrderId,"70000000","20000000","10000000"]);
  assert.deepEqual([s.readyToSeal,s.earnedExternalRevenueUSD,s.verifiedTreeCount,s.productionAuthorized],
    [false,null,null,false]);
});
test("one atomic unit short freezes before or after sealing, excess is also held", () => {
  for (const locked of [null,seal]) {
    const s=projectCoverage({...row,seal:locked,escrowAtoms:"99999999"});
    assert.deepEqual([s.deficitAtoms,s.status,s.readyToSeal],["1","frozen",false]);
  }
  assert.equal(projectCoverage({...row,escrowAtoms:"100000001"}).status,"frozen");
});
test("repeated paid receipt leaves exactly 30 for trees and operations", () => {
  const paid={...row,escrowAtoms:"30000000",prizePayments:[pay]};
  const s=projectCoverage({...paid,prizePayments:[pay,{...pay},pay]});
  assert.deepEqual(s,projectCoverage(paid));
  assert.deepEqual([s.status,s.paidPrizeAtoms,s.unpaidPrizeAtoms,s.requiredEscrowAtoms],
    ["paid","70000000","0","30000000"]);
  assert.equal(projectCoverage({...paid,escrowAtoms:"29999999"}).deficitAtoms,"1");
});
test("post-seal refunds preserve original winner and paid or outstanding obligations", () => {
  for (const paid of [true,false]) {
    const r=projectCoverage({...row,eligibleOrderIds:all.filter(id=>id!==pay.winnerOrderId),
      escrowAtoms:paid?"29000000":"99000000",prizePayments:paid?[pay]:[]});
    assert.deepEqual([r.status,r.readyToSeal,r.winnerOrderId,r.deficitAtoms],
      ["frozen",false,pay.winnerOrderId,"1000000"]);
    assert.deepEqual([r.paidPrizeAtoms,r.unpaidPrizeAtoms],paid?["70000000","0"]:["0","70000000"]);
  }
  assert.equal(projectCoverage({...row,disputed:true}).status,"frozen");
  assert.equal(projectCoverage({...row,eligibleOrderIds:[...all.slice(1),"replacement"]}).status,"frozen");
  assert.equal(projectCoverage({...row,eligibleOrderIds:[...all].reverse()}).status,"payable");
});
test("reject early, duplicate, foreign, misdirected and wrong-value prize transfers", () => {
  assert.throws(()=>projectCoverage({...row,seal:null,prizePayments:[pay]}));
  for (const patch of [{txId:"tx-2"},{winnerOrderId:"entry-1"},{roundId:"B"},{atoms:"69999999"}])
    assert.throws(()=>projectCoverage({...row,prizePayments:[pay,{...pay,...patch}]}));
});
test("invalid seals, oversized rounds and noncanonical atomic amounts are rejected", () => {
  for(const patch of [{currency:"USDC"},{escrowAtoms:"1e8"},{escrowAtoms:"-1"},{escrowAtoms:"01"},
    {eligibleOrderIds:Array(1)},{eligibleOrderIds:[...all,"another"]},{seal:{...seal,winnerOrderId:"absent"}},
    {seal:{...seal,roundId:"B"}},{seal:{...seal,orderIds:[...all.slice(1),all[1]]}},
    {seal:{...seal,orderIds:all.slice(1)}}])
    assert.throws(()=>projectCoverage({...row,...patch} as Exposure));
  const s=projectCoverage({...row,decimals:18,escrowAtoms:"100"+"0".repeat(18)});
  assert.equal(s.unpaidPrizeAtoms,"70"+"0".repeat(18));
});
