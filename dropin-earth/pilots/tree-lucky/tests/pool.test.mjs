import test from "node:test";
import assert from "node:assert/strict";
import {parseAction} from "../lib/lucky/preview.mjs";
import {seatFromBytes} from "../lib/lucky/proof.mjs";

test("uniform seat range 1 to 100 with high bytes discarded",()=>{
  const counts=Array(100).fill(0);
  for(let i=0;i<200;i++)counts[seatFromBytes([i])-1]++;
  assert.deepEqual(counts,Array(100).fill(2));
  assert.equal(seatFromBytes([255,200,199]),100);
  assert.equal(seatFromBytes([200,201,255,0,199]),1);
  assert.equal(seatFromBytes(Array.from({length:56},(_,i)=>200+i)),null);
});
test("no client-selected result, slot, round, payment, beacon or amount",()=>{
  const valid={action:"rehearse",order:"TR-"+"A".repeat(24),key:"a".repeat(64)};
  assert.deepEqual(parseAction(valid),valid);
  for(const k of ["seed","paid","verified","seat","slot","winner","roundNo","amount","txId","currency",
                  "beacon","beacon_round","target","roster","proof","randomness","signature","sealed","commitment"])
    assert.equal(parseAction({...valid,[k]:1}),null);
  assert.equal(parseAction({...valid,order:"TL-"+"A".repeat(24)}),null);
  for(const action of ["pay","settle","draw","withdraw","reopen","finalize"])assert.equal(parseAction({...valid,action}),null);
});
test("synthetic fill is tightly scoped to one round, never client-defined counts",()=>{
  const f={action:"fill",roundNo:1};
  assert.deepEqual(parseAction(f),f);
  for(const x of [{roundNo:0},{roundNo:"2"},{roundNo:1.5},{count:100},{winner:22}])
    assert.equal(parseAction({...f,...x}),null);
});
