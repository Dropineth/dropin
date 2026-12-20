import {DatabaseSync} from "node:sqlite";
import {observeOnce} from "../observations.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import bs58 from "bs58";
import { Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { MAINNET_GENESIS, USDT_MINT, verifyFinalizedEntry, readFinalizedEntry } from "../mainnet-read.mjs";

const id=()=>Keypair.generate().publicKey;
const copy=x=>globalThis.structuredClone(x);
// All addresses except the public mint and program IDs are local synthetic values.
// No network, tokens, RPC keys or client-provided proofs are used.
function sample({self=false,amount=1000000n,decimals=6,extra=false,wrongMemo=false,wrongSource=false}={}) {
  const wallet=Keypair.generate(),payer=self?wallet:Keypair.generate(),recipient=id(),vault=id();
  const mint=new PublicKey(USDT_MINT);
  const source=wrongSource?id():getAssociatedTokenAddressSync(mint,wallet.publicKey);
  const signed=new Transaction({feePayer:payer.publicKey,recentBlockhash:id().toBase58()});
  const orderId="TR-"+"F".repeat(24);
  const memo=new TransactionInstruction({
    programId:new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"),
    keys:[],data:Buffer.from("DropIn:TL5:"+(wrongMemo?"10":"1")+":"+orderId)
  });
  signed.add(createTransferCheckedInstruction(source,mint,recipient,wallet.publicKey,amount,decimals),memo);
  if(extra)signed.add(memo);
  signed.sign(...(self?[wallet]:[payer,wallet]));
  const signature=bs58.encode(signed.signature);
  const expected={signature,wallet:wallet.publicKey.toBase58(),recipient:recipient.toBase58(),
    vaultAuthority:vault.toBase58(),roundNo:1,orderId,firstSlot:5,lastSlot:11};
  if(!self)expected.payer=payer.publicKey.toBase58();
  const keys=signed.compileMessage().accountKeys;
  const balance=(account,owner,value)=>({accountIndex:keys.findIndex(k=>k.equals(account)),owner:owner.toBase58(),
    mint:USDT_MINT,programId:TOKEN_PROGRAM_ID.toBase58(),uiTokenAmount:{decimals:6,amount:value}});
  const tx={slot:9,blockTime:1770000000,version:"legacy",transaction:[signed.serialize().toString("base64"),"base64"],
    meta:{err:null,innerInstructions:[],
      preTokenBalances:[balance(source,wallet.publicKey,"2500000"),balance(recipient,vault,"99000000")],
      postTokenBalances:[balance(recipient,vault,"100000000"),balance(source,wallet.publicKey,"1500000")]}};
  const block={blockhash:id().toBase58(),blockTime:tx.blockTime,signatures:[signature]};
  const status={slot:9,confirmationStatus:"finalized",confirmations:null,err:null};
  const pair=["a","b"].map(operator=>({operator,endpoint:"https://"+operator+".example.invalid",
    genesis:MAINNET_GENESIS,tx:copy(tx),block:copy(block),status:copy(status)}));
  return {expected,pair};
}
function mock(evidence,log) {
  return {...evidence,async request(method,params) {
    log.push([method,params]);
    return ({getGenesisHash:evidence.genesis,getSignatureStatuses:{value:[evidence.status]},
      getTransaction:evidence.tx,getBlock:evidence.block})[method];
  }};
}
for(const self of [false,true])test("exact finalized wallet transfer with "+(self?"wallet":"sponsored")+" fees",async()=>{
  const {expected,pair}=sample({self});
  const log=[];
  const receipt=await readFinalizedEntry(expected,pair.map(p=>mock(p,log)));
  assert.equal(log.length,8);
  assert.deepEqual(log.map(row=>row[0]).sort(),[...Array(2).fill(["getGenesisHash","getSignatureStatuses","getTransaction","getBlock"])].flat().sort());
  for(const [method,args] of log){
    if(method==="getBlock"||method==="getTransaction")assert.equal(args[1].commitment,"finalized");
    if(method==="getBlock")assert.equal(args[0],9);
    if(method==="getTransaction")assert.equal(args[0],expected.signature);
  }
  assert.ok(Object.isFrozen(receipt));
  assert.equal(receipt.assetId,USDT_MINT);
  assert.equal(receipt.txId,expected.signature);
  assert.equal(receipt.atoms,"1000000");
  assert.equal(receipt.closingAtoms,"100000000");
  assert.equal(receipt.finalized,true);
  assert.equal(receipt.state,"settled");
  assert.equal(receipt.payer,expected.payer??expected.wallet);
  assert.deepEqual(receipt,verifyFinalizedEntry(expected,pair));
});
test("no second source, same RPC operator, same host and unreachable providers cannot credit",async()=>{
  const {expected,pair}=sample();
  const [a,b]=pair;
  for(const invalid of [[a],[a,a],[a,{...b,operator:"A"}],[a,{...b,endpoint:a.endpoint+"/api"}],
    [a,{...b,endpoint:"http://b.example.invalid"}]])assert.throws(()=>verifyFinalizedEntry(expected,invalid));
  await assert.rejects(readFinalizedEntry(expected,[mock(a,[]),{...b,request:()=>{throw Error("offline");}}]));
});
test("a signed instruction cannot be replaced with another amount, memo, token source, precision or extra call",()=>{
  for(const bad of [{amount:999999n},{amount:1000001n},{decimals:5},{extra:true},{wrongMemo:true},{wrongSource:true}]) {
    const {expected,pair}=sample(bad);
    assert.throws(()=>verifyFinalizedEntry(expected,pair),/unexpected instructions/);
  }
});
test("check exact signatures, ordered block membership, finalization, network and validity window",()=>{
  const {expected,pair}=sample();
  for(const edit of [
    r=>r.genesis=id().toBase58(),r=>r.status.err={},r=>r.status.confirmations=2,r=>r.status.slot=8,
    r=>r.status.confirmationStatus="confirmed",r=>r.tx.slot=3,r=>r.tx.meta.err={},
    r=>r.block.signatures=[],r=>r.block.signatures.push(expected.signature),
    r=>r.block.blockhash=id().toBase58(),r=>r.block.blockTime++,r=>r.tx.meta.innerInstructions=[{}],
    r=>r.tx.version=0,r=>{const data=Buffer.from(r.tx.transaction[0],"base64");data[66]^=1;r.tx.transaction[0]=data.toString("base64");}
  ]){
    const changed=copy(pair);edit(changed[1]);assert.throws(()=>verifyFinalizedEntry(expected,changed));
  }
  for(const change of [{signature:bs58.encode(Buffer.alloc(64,1))},{orderId:"TR-"+"B".repeat(24)},
    {firstSlot:10},{lastSlot:8},{vaultAuthority:id().toBase58()},{payer:id().toBase58()},
    {recipient:id().toBase58()},{wallet:id().toBase58()},{roundNo:2}])
    assert.throws(()=>verifyFinalizedEntry({...expected,...change},pair));
});
test("balance evidence binds actual pre/post atomic amounts and the SPL owner on both sides",()=>{
  const {expected,pair}=sample();
  for(const edit of [
    r=>r.preTokenBalances[1].mint=id().toBase58(),r=>r.preTokenBalances[0].owner=id().toBase58(),
    r=>r.postTokenBalances[0].programId=id().toBase58(),r=>r.postTokenBalances[1].uiTokenAmount.decimals=9,
    r=>r.preTokenBalances[1].uiTokenAmount.amount="99000001",r=>r.postTokenBalances[0].uiTokenAmount.amount="0100000000",
    r=>r.postTokenBalances[1].uiTokenAmount.amount="1499999",r=>r.postTokenBalances.pop(),
    r=>r.postTokenBalances[0].accountIndex=r.postTokenBalances[1].accountIndex,
    r=>{r.preTokenBalances[0].uiTokenAmount.amount="2000000";r.postTokenBalances[1].uiTokenAmount.amount="1000000";}
  ]){
    const changed=copy(pair); edit(changed[1].tx.meta); assert.throws(()=>verifyFinalizedEntry(expected,changed));
  }
});
test("durable evidence is idempotent, same order with another signature stays on hold",async t=>{
  const db=new DatabaseSync(":memory:");
  t.after(()=>db.close());
  const a=sample(),b=sample();
  const ingest=c=>observeOnce(db,c.expected,c.pair.map(p=>mock(p,[])));
  const first=await ingest(a);
  assert.equal(first.status,"OBSERVED");
  assert.equal(first.creditGranted,false);
  assert.equal((await ingest(a)).status,"REPLAY");
  await assert.rejects(ingest(b),/Conflicting finalized/);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM tl_evidence").get().c,1);
});
