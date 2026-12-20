import assert from "node:assert/strict";
import test from "node:test";
import { projectPlantingFunds, type RoundOrder } from "../lib/lucky/batches.ts";
import type { Receipt } from "../lib/lucky/settlement.ts";

const config = {network:"fixture", recipient:"simulated-fund", decimals:6, assetId:"simulated-asset"};
const seats = (roundId:string,n:number) =>
  Array.from({length:n},(_,i)=>({roundId,orderId:roundId+"-"+i}));
function tx({orderId}:RoundOrder): Receipt {
  return {...config, orderId, txId:"tx-"+orderId, state:"settled",
    currency:"USDT", atoms:"1000000", finalized:true, verified:true};
}
const a=seats("A",100), b=seats("B",100);
const forest=[{id:"forest",approved:true,capAtoms:"20000000"}];
const assign=(orders:RoundOrder[])=>orders.map(({orderId})=>({orderId,batchId:"forest"}));
const full=["70000000","20000000","10000000"];
const none=["0","0","0"];
function check(r:ReturnType<typeof projectPlantingFunds>, split:string[], pending:string) {
  assert.deepEqual([r.prizePoolAtoms,r.plantingFundAtoms,r.operationsRevenueAtoms],split);
  assert.equal(r.pendingAtoms,pending);
  assert.equal(BigInt(r.eligibleContributionAtoms),BigInt(pending)+BigInt(r.sealedEligibleAtoms)+
    split.reduce((sum,x)=>sum+BigInt(x),BigInt(0)));
  assert.equal(BigInt(r.plantingFundAtoms),
    BigInt(r.plannedAtoms)+BigInt(r.heldAtoms)+BigInt(r.unassignedAtoms));
  assert.deepEqual([r.disbursedAtoms,r.verifiedTreeCount,r.issuedCarbonCredits,r.earnedExternalRevenueUSD,r.lifecycleNetUSD],
    [null,null,null,null,null]);
}

test("0 through 99 eligible entries remain fully pending, regardless of duplicate receipts",()=>{
  for(let count=0;count<100;count++){
    const paid=a.slice(0,count).map(tx);
    const r=projectPlantingFunds(config,a,[...paid,...paid],forest,assign(a),[]);
    check(r,none,String(count*1000000));
    assert.equal(r.rounds[0].status,"pending");
    assert.equal(r.rounds[0].eligibleCount,count);
    assert.equal(r.plannedAtoms,"0");
  }
});
test("entry 100 makes one 70/20/10 round ready with 10 as operating revenue",()=>{
  const paid=a.map(tx), links=assign(a);
  const r=projectPlantingFunds(config,a,paid,forest,links,[]);
  check(r,full,"0");
  assert.equal(r.plannedAtoms,"20000000");
  assert.deepEqual(r.rounds,[{roundId:"A",eligibleCount:100,status:"ready",pendingAtoms:"0",
    prizePoolAtoms:full[0],plantingFundAtoms:full[1],operationsRevenueAtoms:full[2]}]);
  assert.deepEqual(r,projectPlantingFunds(config,[...a].reverse(),[...paid,...paid].reverse(),forest,[...links,...links],[]));
});
test("101 entries in one round fail, while 100 and 1 assigned separately are conserved",()=>{
  const extra=seats("A",101);
  assert.throws(()=>projectPlantingFunds(config,extra,extra.map(tx),[],[],[]),/Overfilled/);
  const next=[...a,b[0]];
  const r=projectPlantingFunds(config,next,next.map(tx),[],[],[]);
  check(r,full,"1000000");
  assert.equal(r.unassignedAtoms,r.plantingFundAtoms);
  assert.deepEqual(r.rounds.map(x=>x.status),["ready","pending"]);
});
test("two independent incomplete rounds cannot combine into a draw",()=>{
  const orders=[...a.slice(0,99),b[0]];
  const r=projectPlantingFunds(config,orders,orders.map(tx),[],[],[]);
  check(r,none,"100000000");
  assert.deepEqual(r.rounds.map(x=>x.eligibleCount),[99,1]);
});
test("two complete rounds conserve both splits and share the planting cap",()=>{
  const orders=[...a,...b], rows=orders.map(tx);
  const r=projectPlantingFunds(config,orders,rows,forest,assign(orders),[]);
  check(r,["140000000","40000000","20000000"],"0");
  assert.equal(r.heldAtoms,"40000000");
  assert.equal(r.breakdown[0].reason,"over_cap");
});
test("duplicate transfer across rounds blocks both claims even in reverse delivery order",()=>{
  const orders=[...a,...b], rows=orders.map(tx);
  rows[100]={...rows[100],txId:rows[0].txId};
  const r=projectPlantingFunds(config,orders,rows,[],[],[]);
  check(r,none,"198000000");
  assert.equal(r.reviewCount,2);
  assert.deepEqual(r.rounds.map(x=>x.eligibleCount),[99,99]);
  assert.deepEqual(r,projectPlantingFunds(config,orders,rows.reverse(),[],[],[]));
});
test("sealed rounds never reallocate even on replay, late reversal or a conflicting new claim",()=>{
  const orders=[...a,...b], rows=orders.map(tx);
  const sealed=projectPlantingFunds(config,orders,rows,forest,assign(orders),["A"]);
  check(sealed,full,"0");
  assert.equal(sealed.sealedEligibleAtoms,"100000000");
  assert.equal(sealed.plannedAtoms,"20000000");
  assert.equal(sealed.rounds[0].status,"sealed");
  assert.equal(sealed.rounds[0].operationsRevenueAtoms,"0");
  rows[100]={...rows[100],txId:rows[0].txId};
  rows.push({...rows[1],state:"reversed"});
  const late=projectPlantingFunds(config,orders,rows,forest,assign(orders),["A"]);
  check(late,none,"99000000");
  assert.equal(late.sealedEligibleAtoms,"98000000");
  assert.equal(late.rounds[0].status,"sealed");
  assert.equal(late.reviewCount,2);
});
test("refunds, pending or unverifiable funds and USDC cannot trigger the 100th entry",()=>{
  for(const patch of [{state:"refunded"},{state:"reversed"},{verified:false},{finalized:false},
                     {currency:"USDC"},{atoms:"999999"},{state:"pending"}] as Partial<Receipt>[]){
    const rows=a.map(tx);
    const changed={...rows.pop()!,...patch};
    if(changed.state==="reversed" || changed.state==="refunded")rows.push(tx(a[99]));
    rows.push(changed);
    check(projectPlantingFunds(config,a,rows,[],[],[]),none,"99000000");
  }
});
test("approved, unapproved and unassigned planting remain separate once ready",()=>{
  const batches=[...forest,{id:"pending",approved:false,capAtoms:"20000000"}];
  const links=[...assign(a.slice(0,80)),{orderId:a[80].orderId,batchId:"pending"}];
  const r=projectPlantingFunds(config,a,a.map(tx),batches,links,[]);
  check(r,full,"0");
  assert.deepEqual([r.plannedAtoms,r.heldAtoms,r.unassignedAtoms],["16000000","200000","3800000"]);
  assert.equal(r.breakdown[1].reason,"unapproved");
  const tight=projectPlantingFunds(config,a,a.map(tx),[{...forest[0],capAtoms:"19999999"}],assign(a),[]);
  assert.equal(tight.heldAtoms,"20000000");
});
test("invalid, repeated or conflicting round assignments and missing sealed history fail closed",()=>{
  const bad=[{...a[0],roundId:"B"},{...a[0],roundId:""},{...a[0],roundId:" A"}];
  for(const x of bad)assert.throws(()=>projectPlantingFunds(config,[...a,x],[],[],[],[]));
  assert.throws(()=>projectPlantingFunds(config,[{orderId:"x",roundId:"bad id"}],[],[],[],[]));
  assert.throws(()=>projectPlantingFunds(config,a,[{...tx(a[0]),roundId:"B"}],[],[],[]));
  for(const history of [["B"],["A","A"],undefined as unknown as string[]])
    assert.throws(()=>projectPlantingFunds(config,a,a.map(tx),[],[],history));
});
test("unknown or conflicting funding destinations and malformed caps are rejected",()=>{
  const batches=[...forest,{id:"pending",approved:false,capAtoms:"20000000"}];
  for(const link of [{orderId:"A-0",batchId:"pending"},{orderId:"A-0",batchId:"missing"},{orderId:"x",batchId:"forest"}])
    assert.throws(()=>projectPlantingFunds(config,a,a.map(tx),batches,[...assign(a),link],[]));
  assert.throws(()=>projectPlantingFunds(config,a,a.map(tx),[{id:"x",approved:true,capAtoms:"1e6"}],[],[]));
});
test("round allocations use exact atomic units at 1 to 18 decimals",()=>{
  for(const decimals of [1,2,6,9,18]){
    const route={...config,decimals};
    const atoms="1"+"0".repeat(decimals);
    const rows=a.map(x=>({...tx(x),decimals,atoms}));
    const r=projectPlantingFunds(route,a,rows,[],[],[]);
    check(r,[70,20,10].map(n=>(BigInt(n)*BigInt(atoms)).toString()),"0");
  }
  assert.throws(()=>projectPlantingFunds({...config,decimals:0},[],[],[],[],[]),/Inexact/);
});
