import test from "node:test";
import assert from "node:assert/strict";
import { projectCoverage, type Exposure } from "../lib/lucky/reserves.ts";
const row:Exposure={currency:"USDT",decimals:6,prizeCash:"4000000",unpaidPrizes:"0",pendingResults:0,
  refundCash:"1000000",outstandingRefundLiability:"0",incrementalRefundLiability:"1000000"};
test("before acceptance the maximum is reserved without counting the next 0.70",()=>{
  const ok=projectCoverage(row);
  assert.equal(ok.oneMoreCovered,true);
  assert.equal(ok.productionAuthorized,false);
  const gap=projectCoverage({...row,prizeCash:"3300000"});
  assert.deepEqual([gap.oneMoreCovered,gap.nextPrizeGapAtoms],[false,"700000"]);
  assert.equal(projectCoverage({...row,prizeCash:"3999999"}).oneMoreCovered,false);
});
test("outstanding winnings and pending results reduce capacity only once",()=>{
  const open={...row,prizeCash:"70000000",unpaidPrizes:"2000000",pendingResults:16};
  const before=projectCoverage(open);
  assert.equal(before.additionalPrizeCapacity,"1");
  assert.equal(projectCoverage({...open,pendingResults:17}).oneMoreCovered,false);
  const after=projectCoverage({...open,prizeCash:"68000000",unpaidPrizes:"0"});
  assert.deepEqual(after,before);
});
test("unfunded refunds block even a well capitalized prize pool",()=>{
  const r=projectCoverage({...row,prizeCash:"999999999999999999999",outstandingRefundLiability:"1"});
  assert.deepEqual([r.nextPrizeGapAtoms,r.nextRefundGapAtoms,r.oneMoreCovered],["0","1",false]);
});
test("a full set of 100 unresolved results locks 400, then one more requires 4",()=>{
  for(const n of [0,1,99,100]){
    const r=projectCoverage({...row,prizeCash:"400000000",pendingResults:n});
    assert.deepEqual([r.additionalPrizeCapacity,r.oneMoreCovered],[String(100-n),n<100]);
  }
});
test("inexact, unknown, negative and malformed exposures never qualify",()=>{
  for(const patch of [{currency:"USDC"},{decimals:0},{prizeCash:"1e6"},{prizeCash:"-4"},{prizeCash:"01"},
    {pendingResults:0.5},{unpaidPrizes:0},{refundCash:null},{incrementalRefundLiability:"1000001"}])
    assert.throws(()=>projectCoverage({...row,...patch} as Exposure));
});
