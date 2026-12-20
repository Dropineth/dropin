import test from "node:test";
import assert from "node:assert/strict";
import {parseAction,pickSeat} from "../lib/lucky/preview.mjs";
test("uniform seat range 1 to 100 with high bytes discarded",()=>{
  const counts=Array(100).fill(0);
  for(let i=0;i<200;i++)counts[pickSeat({getRandomValues:()=>[i]})-1]++;
  assert.deepEqual(counts,Array(100).fill(2));
  const samples=[255,200,199];
  assert.equal(pickSeat({getRandomValues:()=>[samples.shift()]}),100);
  assert.throws(()=>pickSeat({getRandomValues:()=>[251]}));
});
test("no client-selected result, slot, round, payment or amount",()=>{
  const valid={action:"rehearse",order:"TR-"+"A".repeat(24),key:"a".repeat(64)};
  assert.deepEqual(parseAction(valid),valid);
  for(const k of ["seed","paid","verified","seat","slot","winner","roundNo","amount","txId","currency"])
    assert.equal(parseAction({...valid,[k]:1}),null);
  assert.equal(parseAction({...valid,order:"TL-"+"A".repeat(24)}),null);
  for(const action of ["pay","settle","draw","withdraw","reopen"])assert.equal(parseAction({...valid,action}),null);
});
test("synthetic fill is tightly scoped to one round, never client-defined counts",()=>{
  const f={action:"fill",roundNo:1};
  assert.deepEqual(parseAction(f),f);
  for(const x of [{roundNo:0},{roundNo:"2"},{roundNo:1.5},{count:100},{winner:22}])
    assert.equal(parseAction({...f,...x}),null);
});
