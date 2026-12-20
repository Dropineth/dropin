import test from "node:test";
import assert from "node:assert/strict";
import { commitment, snapshot, targetAfter, dueTime, makeProof, verifyProof } from "../lib/lucky/proof.mjs";
import beacon from "./fixtures/42.json" with {type:"json"};

const members=Array.from({length:100},(_,i)=>"TR-"+String(i+1).padStart(24,"0"));
const row={round_no:1, sealed:1692803481000, beacon_round:42, roster:JSON.stringify(members)};
// Fixed vector calculated separately using node:crypto on the canonical JSON transcript.
const digest="85824c6494b2a42940d56eaed49c3c2e7073f98746250ec4ebdf7008698325e5";

test("the pinned future round is strictly later than the six-second guard",()=>{
  assert.equal(targetAfter(row.sealed-1),41);
  assert.equal(targetAfter(row.sealed),42);
  assert.equal(dueTime(42),1692803490000);
  assert.equal(targetAfter(row.sealed+2999),42);
  assert.equal(targetAfter(row.sealed+3000),43);
  for(let delay=0;delay<3000;delay++){
    const ms=row.sealed+delay;
    const lag=dueTime(targetAfter(ms))-ms;
    assert.ok(lag>6000 && lag<=9000);
  }
});
test("historical round 42 plus the fixed simulated roster reproduces seat 32",()=>{
  const lock=snapshot(row);
  assert.equal(lock.commitment,digest);
  const proof=makeProof(row,beacon);
  assert.equal(proof.winner,32);
  assert.equal(verifyProof(JSON.parse(JSON.stringify(proof)),digest),32);
  assert.deepEqual(makeProof(row,{round:42,signature:beacon.signature}),proof);
});
test("reject malformed or duplicate members and arbitrary targets before sampling",()=>{
  for(const ids of [members.slice(1),[...members,"SAMPLE-1-1"],[members[1],...members.slice(1)],
    ["",...members.slice(1)],[null,...members.slice(1)],["TL-"+"A".repeat(24),...members.slice(1)]]){
    assert.throws(()=>commitment({...row,roster:JSON.stringify(ids)}));
  }
  for(const change of [{round_no:0},{sealed:null},{beacon_round:41},{beacon_round:43},{sealed:row.sealed+3000}]){
    assert.throws(()=>snapshot({...row,...change}));
  }
});
test("independent verification requires the previously saved exact lock",()=>{
  const proof=makeProof(row,beacon);
  assert.throws(()=>verifyProof(proof));
  assert.throws(()=>verifyProof(proof,"f".repeat(64)));
  // Even a consistent recalculation from a different roster must fail against the saved digest.
  const reordered=makeProof({...row,roster:JSON.stringify([...members].reverse())},beacon);
  assert.notEqual(reordered.commitment,digest);
  assert.throws(()=>verifyProof(reordered,digest));
  for(const change of [{rule:"other"},{network:"other"},{round:2},{sealed:row.sealed+1},
    {target:41},{due:proof.due+1},{members:[...members].reverse()},{commitment:"0".repeat(64)},
    {signature:"00".repeat(48)},{randomness:"0".repeat(64)},{winner:33},{paid:true}]){
    assert.throws(()=>verifyProof({...proof,...change},digest),Object.keys(change).join());
  }
});
