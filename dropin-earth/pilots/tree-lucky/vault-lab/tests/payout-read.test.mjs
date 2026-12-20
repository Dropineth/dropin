import {projectPlanting,estimateBatch,surveyDue} from "../planting.mjs";
import {Buffer} from "node:buffer";
import assert from "node:assert/strict";
import test from "node:test";
import {Keypair,PublicKey,Transaction,TransactionInstruction} from "@solana/web3.js";
import {TOKEN_PROGRAM_ID,MultisigLayout,getAssociatedTokenAddressSync,createTransferCheckedInstruction} from "@solana/spl-token";
import {USDT_MINT,MAINNET_GENESIS} from "../mainnet-read.mjs";
import {DatabaseSync} from "node:sqlite";
import bs58 from "bs58";
import {observeSplitOnce} from "../observations.mjs";
import {verifyFinalizedSplit} from "../payout-read.mjs";
const pub=()=>Keypair.generate().publicKey;
const id=()=>pub().toBase58();
// Ephemeral synthetic authorities, wallets, blockhash and balances. Nothing is sent.
function fixture(change=""){
  const signers=Array.from({length:3},()=>Keypair.generate()),payer=Keypair.generate();
  const lab={mint:new PublicKey(USDT_MINT),authority:pub(),vault:pub(),signers,payer};
  const wallet=pub(),ata=getAssociatedTokenAddressSync(lab.mint,wallet);
  const e={closed:true,frozen:false,entryCount:100,roundNo:4,winnerSeat:7,firstSlot:60,lastSlot:70,
    payer:payer.publicKey.toBase58(),winnerWallet:wallet.toBase58(),winnerAta:ata.toBase58(),
    signers:signers.map(s=>s.publicKey.toBase58()),authority:lab.authority.toBase58(),vault:lab.vault.toBase58(),
    planting:id(),plantingOwner:id(),operations:id(),operationsOwner:id()};
  const legs=[[e.winnerAta,70000000],[e.planting,20000000],[e.operations,10000000]];
  if(change==="partial")legs.pop();
  if(change==="extra")legs.push([e.planting,1]);
  if(change==="swap")[legs[1][0],legs[2][0]]=[legs[2][0],legs[1][0]];
  if(change==="quorum")lab.signers=[signers[0],Keypair.generate()];
  const signed=new Transaction({feePayer:payer.publicKey,recentBlockhash:id()});
  const witnesses=lab.signers.slice(0,2);
  for(const [to,value] of legs)signed.add(createTransferCheckedInstruction(lab.vault,
    lab.mint,new PublicKey(to),lab.authority,value,6,witnesses.map(k=>k.publicKey)));
  signed.add(new TransactionInstruction({programId:new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"),
    keys:[],data:Buffer.from(change==="memo"?"DropIn:TL5:split:3":"DropIn:TL5:split:4")}));
  signed.sign(payer,...witnesses);
  e.signature=bs58.encode(signed.signature);
  const keys=signed.compileMessage().accountKeys.map(k=>k.toBase58());
  const rows=post=>[e.vault,e.winnerAta,e.planting,e.operations].map((address,i)=>({
    accountIndex:keys.indexOf(address),programId:TOKEN_PROGRAM_ID.toBase58(),mint:USDT_MINT,
    owner:[e.authority,e.winnerWallet,e.plantingOwner,e.operationsOwner][i],
    uiTokenAmount:{decimals:6,amount:String((post?[0,70000005,20000003,10000004]:[100000000,5,3,4])[i])}
  }));
  const packed=Buffer.alloc(MultisigLayout.span);
  packed.set([2,3,1]);signers.forEach((s,i)=>packed.set(s.publicKey.toBytes(),3+32*i));
  const pair=["x","y"].map(operator=>({operator,endpoint:"https://"+operator+".invalid",genesis:MAINNET_GENESIS,
    status:{slot:65,confirmationStatus:"finalized",confirmations:null,err:null},
    block:{signatures:[e.signature],blockTime:1770000000,blockhash:signed.recentBlockhash},
    multisig:{address:e.authority,slot:65,owner:TOKEN_PROGRAM_ID.toBase58(),executable:false,data:[packed.toString("base64"),"base64"]},
    tx:{slot:65,version:"legacy",blockTime:1770000000,transaction:[signed.serialize().toString("base64"),"base64"],
      meta:{err:null,innerInstructions:[],preTokenBalances:rows(false),postTokenBalances:rows(true).reverse()}}}));
  return {e,pair};
}
test("one finalized split reconciles three distinct instruction indexes under the same transaction",()=>{
  const {e,pair}=fixture();
  const r=verifyFinalizedSplit(e,pair);
  assert.equal(r.txId,e.signature);
  assert.deepEqual(r.postings.map(p=>[p.instructionIndex,p.atoms]),[[0,"70000000"],[1,"20000000"],[2,"10000000"]]);
  assert.ok(Object.isFrozen(r.postings)&&r.postings.every(Object.isFrozen));
});
test("a signed partial, extra, swapped, wrong-round or unapproved signing pair is held",()=>{
  for(const x of ["partial","extra","swap","memo","quorum"]){
    const {e,pair}=fixture(x);
    assert.throws(()=>verifyFinalizedSplit(e,pair),/unexpected instruction|quorum/);
  }
});
test("admissions, winner binding, custody threshold, execution failure and balance disagreements fail closed",()=>{
  const {e,pair}=fixture();
  for(const change of [{entryCount:99},{closed:false},{frozen:true},{winnerSeat:101},{winnerWallet:id()},
    {operations:e.planting},{payer:e.winnerWallet},{firstSlot:66},{signature:pair[0].block.blockhash}])
    assert.throws(()=>verifyFinalizedSplit({...e,...change},pair));
  for(const edit of [r=>r.operator="x",r=>r.endpoint=pair[0].endpoint,r=>r.genesis=id(),r=>r.status.err={},
    r=>r.tx.meta.err={},r=>r.status.confirmationStatus="confirmed",r=>r.block.signatures=[],r=>r.block.blockhash=id(),
    r=>r.multisig.slot=62,r=>{const b=Buffer.from(r.multisig.data[0],"base64");b[0]=1;r.multisig.data[0]=b.toString("base64");},
    r=>r.tx.meta.postTokenBalances[3].uiTokenAmount.amount="1",r=>r.tx.meta.preTokenBalances[0].uiTokenAmount.amount="99999999",
    r=>r.tx.meta.postTokenBalances[0].uiTokenAmount.amount="10000003",r=>r.tx.meta.postTokenBalances[2].owner=id(),
    r=>r.tx.meta.postTokenBalances.pop(),r=>r.tx.meta.innerInstructions=[{}]]){
    const changed=globalThis.structuredClone(pair);edit(changed[1]);
    assert.throws(()=>verifyFinalizedSplit(e,changed));
  }
});
test("all three verified evidence lines commit once, duplicates and competing signatures do not post",t=>{
  const db=new DatabaseSync(":memory:");
  t.after(()=>db.close());
  const {e,pair}=fixture();
  assert.equal(observeSplitOnce(db,e,pair).status,"OBSERVED");
  assert.equal(observeSplitOnce(db,e,pair).status,"REPLAY");
  const other=fixture();
  assert.throws(()=>observeSplitOnce(db,other.e,other.pair),/Split conflict/);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM tl_split_evidence").get().c,3);
  db.exec("DELETE FROM tl_split_evidence WHERE ix=2");
  assert.throws(()=>observeSplitOnce(db,e,pair),/Split conflict/);
});


const now = 1770000100;
function plantingCase(){
  const scope = {project:"demo",site:"block-a",lot:"demo-lot",species:"demo-species"};
  const source = reference => ({...scope,reference,from:now-50,until:now+50,hold:false,free:12});
  return {...scope,stock:source("nursery"),land:source("consent"),care:source("care-plan"),
    quote:{...source("terms"),unit:"USDT-6",seedling:"400000",transport:"100000",plant:"500000",
      care:"700000",inspection:"200000",risk:"100000",fixed:"1000000",replacementBps:2500,replantAllIn:"1500000"}};
}

test("a recorded split supports one read-only scenario, never a credit or planting claim",()=>{
  const db = new DatabaseSync(":memory:");
  try {
    const {e,pair} = fixture();
    const {evidence} = observeSplitOnce(db,e,pair);
    const receipt = verifyFinalizedSplit(e,pair);
    const snapshot = {evidence,owner:e.plantingOwner,account:e.planting,network:receipt.network,
      assetId:receipt.assetId,at:now,complete:true,hold:false,claims:[],unencumberedAtoms:"20000000"};
    const run = (s={},approval={}) => projectPlanting(db,{...e,...approval},pair,{...snapshot,...s},plantingCase(),now);
    const before = db.prepare("SELECT total_changes() AS n").get().n;
    const p = run();
    assert.deepEqual([p.capacity,p.replacementStock,p.costAtoms,p.remainingAtoms,p.planted,p.accepted],
      [8,2,"20000000","0",null,null]);
    assert.deepEqual(run(),p);
    assert.equal(before,db.prepare("SELECT total_changes() AS n").get().n);
    for(const change of [{entryCount:99},{entryCount:101},{frozen:true},{closed:false}])
      assert.throws(()=>run({},change));
    const claim = {id:"a",state:"SPENT",atoms:"1000000"};
    const prior = {claims:[claim,{...claim,id:"b",state:"COMMITTED"}],unencumberedAtoms:"18000000"};
    assert.equal(run(prior).capacity,7);
    for (const s of [{hold:true},{complete:false},{at:now-1},{owner:e.operationsOwner},{account:e.operations},
      {network:"bridge"},{assetId:"USDT0"},{evidence:"other"},{unencumberedAtoms:"20000001"},
      {claims:[claim]},{...prior,claims:[claim,claim]},{claims:[{...claim,atoms:"20000001"}]}])
      assert.throws(()=>run(s));
    db.exec("UPDATE tl_split_evidence SET atoms='1' WHERE ix=2");
    assert.throws(()=>run(),/split/);
    db.exec("DELETE FROM tl_split_evidence");
    assert.throws(()=>run(),/split/);
  } finally { db.close(); }
});

test("capacity reserves whole replacement seedlings and applies each independent constraint",()=>{
  const b = plantingCase(), project = () => estimateBatch("20000000",b,now);
  for(const [k,n] of [["land",6],["care",5],["stock",7]]) {
    b[k].free = n;
    assert.deepEqual(project().limits,[k]);
    assert.equal(project().capacity,k === "stock" ? 5 : n);
    b[k].free = 12;
  }
  assert.equal(estimateBatch("19999999",b,now).capacity,7);
  assert.equal(estimateBatch("0",b,now).costAtoms,"0");
  for (const [src,key,v] of [["quote","care",undefined],["quote","unit","USD"],["stock","species","other"],
    ["quote","risk","-1"],["quote","plant",1.3],["quote","fixed","01"],["care","free",null],
    ["stock","reference","consent"],["land","site","other"],["land","until",now],["care","hold",true]]) {
    const bad = plantingCase();
    bad[src][key] = v;
    assert.throws(()=>estimateBatch("20000000",bad,now));
  }
});

test("due original survival stays unknown until complete and excludes replacements",()=>{
  const row = id => ({id,lot:"L",steward:"S",planted:now-20,due:now-10});
  const review = (id,result) => ({original:id,lot:"L",at:now,result,reviewer:"R",reference:"ref-"+id});
  const cohort = {lot:"L",size:4,originals:[{...row("a"),review:review("a","ALIVE")},
    {...row("b"),review:review("b","REPLACED")},row("c"),{...row("d"),due:now+1}]};
  assert.throws(()=>surveyDue(cohort,now-11));
  assert.equal(surveyDue({lot:"L",size:1,originals:[row("a")]},now-11).originalSurvival,null);
  const read = () => surveyDue(cohort,now);
  assert.deepEqual(read(),{mode:"SCENARIO_ONLY",due:3,inspected:2,pending:1,replaced:1,originalSurvival:null});
  const c = cohort.originals[2];
  c.review = review("c","DEAD");
  assert.deepEqual(read().originalSurvival,{alive:1,due:3});
  for (const change of [{reference:"ref-a"},{original:"b"},{lot:"other"},{reviewer:"S"},{at:now-11},{at:now+1}]) {
    c.review = {...review("c","DEAD"),...change};
    assert.throws(read);
  }
  cohort.originals.pop();
  assert.throws(read);
});

test("exhaustive small lots match an independent enumerator across funding and replacement boundaries",()=>{
  const b = plantingCase();
  b.care.free = 9;
  b.land.free = 10;
  for (const bps of [0,1,2500,3333,9999,10000]) {
    b.quote.replacementBps = bps;
    for (let stock=0; stock<=20; stock++) {
      b.stock.free = stock;
      for (const budget of [0,1,2999999,3000000,4499999,4500000,10500000,19000000,19999999,20000000]) {
        let best = 0, cost = 0;
        for (let n=1; n<=9; n++) {
          let spare = 0;
          while (spare*10000 < bps*n) spare++;
          const amount = 1000000 + 2000000*n + 1500000*spare;
          if (n+spare <= stock && amount <= budget) {
            best = n;
            cost = amount;
          }
        }
        const result = estimateBatch(String(budget),b,now);
        assert.deepEqual([result.capacity,result.costAtoms,result.remainingAtoms],
          [best,String(cost),String(budget-cost)]);
      }
    }
  }
});
