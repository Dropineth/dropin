import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { Buffer } from "node:buffer";
import { execPath } from "node:process";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beginCell,Address,storeMessage } from "@ton/core";
import { openObservationLedger } from "../observed.mjs";

const h=x=>x.repeat(64),id=x=>"TR-"+x.repeat(24),raw=x=>"0:"+h(x),hex=x=>"0x"+h(x);
const snapshots=()=>["one","two"].map(operator=>({operator,endpoint:"https://"+operator+".invalid",decimals:6}));
function evm({key="A",chainId=1,hash="6",block=10,nonce=4,index=0,logIndex=0}={}){
  const monad=chainId===143;
  const token=monad?"0xe7cd86e13ac4309349f30b3435a9d337750fc82d":"0xdac17f958d2ee523a2206206994597c13d831ec7";
  const wallet="0x"+"a".repeat(40),recipient="0x"+"b".repeat(40),txHash=hex(hash);
  const position={blockNumber:block,blockHash:hex(block===10?"c":"d"),transactionIndex:index};
  const order={...position,orderId:id(key),roundNo:2,chainId,asset:monad?"USDT0":"USDT",token,
    wallet,recipient,txHash,nonce,logIndex,firstBlock:8,lastBlock:15,minConfirmations:3,
    atoms:"1000000",decimals:6,...(monad?{executionDelay:3}:{})};
  const word=a=>a.slice(2).padStart(64,"0"),amount="f4240".padStart(64,"0");
  const topics=["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
    "0x"+word(wallet),"0x"+word(recipient)];
  const providers=snapshots().map(source=>({...source,chainId,token,latestHeight:20,confirmations:21-block,
    finality:{tag:"finalized",height:18,hash:hex("e"),...(monad?{executionDelay:3,verifiedHeight:15}:{})},
    block:{number:block,hash:position.blockHash,transactions:index?[hex("6"),txHash]:[txHash,hex("7")]},
    tx:{...position,chainId,nonce,hash:txHash,from:wallet,to:token,value:"0",
      input:"0xa9059cbb"+word(recipient)+amount},
    receipt:{...position,status:1,from:wallet,to:token,transactionHash:txHash,
      logs:[{...position,logIndex,transactionHash:txHash,removed:false,address:token,data:"0x"+amount,topics}]}
  }));
  return {kind:"evm",order,providers};
}
function ton(key="B",payment="3"){
  const master="EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs";
  const wallet=raw("a"),recipient=raw("b"),vault=raw("c");
  const order={orderId:id(key),roundNo:2,firstMc:300,lastMc:305,queryId:"7",wallet,recipient,vault};
  const body=beginCell().storeUint(0x7362d09c,32).storeUint(7,64).storeCoins(1000000n)
    .storeAddress(Address.parseRaw(wallet)).storeBit(true)
    .storeRef(beginCell().storeUint(0,32).storeBuffer(Buffer.from("DropIn:TL5:2:"+order.orderId))).endCell();
  const cell=beginCell().store(storeMessage({body,info:{type:"internal",bounce:false,bounced:false,
    ihrDisabled:true,src:Address.parseRaw(vault),dest:Address.parseRaw(recipient),
    value:{coins:1n},ihrFee:0n,forwardFee:0n,createdLt:11n,createdAt:1760000000}})).endCell();
  const hash=cell.hash().toString("hex"),pin={mcSeqno:301,mcRoot:h("8")};
  const tx={...pin,shardRoot:h("9"),success:true,bounced:false,aborted:false,finalized:true};
  const providers=snapshots().map(source=>({...source,globalId:-239,
    lookup:{...pin,method:"get_wallet_address",master,owner:recipient,result:vault},
    credit:{...tx,hash:h(payment),lt:"10",account:vault,owner:recipient,master,sender:wallet,queryId:"7",
      outgoingHash:hash,before:"0",after:"1000000"},
    delivery:{...tx,hash:h("4"),lt:"12",account:recipient,incomingHash:hash,incomingBoc:cell.toBoc().toString("base64")}
  }));
  return {kind:"ton",order,providers};
}
function pathFor(t){
  const dir=mkdtempSync(join(tmpdir(),"dropin-observed-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return join(dir,"observed.sqlite");
}
test("WAL persists one observation per verified order, rechecks both sources after restart",t=>{
  const path=pathFor(t),a=openObservationLedger(path);
  const events=[evm(),ton(),evm({key:"C",chainId:143,hash:"8"})];
  const first=a.recordBatch(events);
  assert.equal(a.count(),3);
  a.close();
  const b=openObservationLedger(path);
  try{
    for(const [i,event] of events.entries()){
      event.providers.reverse();
      assert.deepEqual(b.record(event),{...first[i],replayed:true});
      assert.equal(first[i].replayed,false);
      assert.equal(first[i].status,"OBSERVED");
      assert.equal(first[i].creditGranted,false);
      assert.match(first[i].evidenceHash,/^[a-f0-9]{64}$/);
      event.providers.pop();
      assert.throws(()=>b.record(event));
    }
    assert.equal(b.count(),3);
  }finally{b.close();}
  const db=new DatabaseSync(path,{readOnly:true});
  try{
    assert.equal(db.prepare("PRAGMA journal_mode").get().journal_mode,"wal");
    const rows=db.prepare("SELECT * FROM observations").all();
    assert.equal(rows.length,3);
    assert.ok(rows.every(x=>x.status==="OBSERVED"&&x.credit_granted===0));
    assert.ok(!JSON.stringify(rows).includes(id("A")));
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
  }finally{db.close();}
});
test("no preverified row, bad dual-source proof, sparse or empty request can write",t=>{
  const db=openObservationLedger(pathFor(t));
  try{
    const wrong=ton();wrong.providers[1].delivery.finalized=false;
    const single=evm();single.providers[1]=single.providers[0];
    for(const batch of [[],new Array(1),[evm(),wrong],[ton(),single],[{kind:"evm",status:"OBSERVED"}],
      [{...evm(),kind:"other"}]]){
      assert.throws(()=>db.recordBatch(batch));
      assert.equal(db.count(),0);
    }
  }finally{db.close();}
});
test("order, event, payment and changed policy collisions roll back entire mixed batches",t=>{
  const path=pathFor(t),writer=openObservationLedger(path);
  writer.record(evm());
  writer.close();
  const db=openObservationLedger(path);
  const changed=evm();changed.order.minConfirmations=4;
  try{
    for(const next of [ton("A"),evm({key:"C"}),evm({key:"C",chainId:143}),ton("C","6"),changed,
      evm({key:"C",logIndex:3,block:12,nonce:7})]){
      assert.throws(()=>db.recordBatch([ton(),next]),/order, event or payment conflict/);
      assert.equal(db.count(),1);
    }
    assert.equal(db.record(ton()).replayed,false);
    assert.throws(()=>db.record(ton("D","5")),/duplicate payment coordinate/);
    assert.equal(db.count(),2);
  }finally{db.close();}
});
test("durable block, nonce, transaction slot and log identities survive separate connections",t=>{
  const path=pathFor(t),a=openObservationLedger(path),b=openObservationLedger(path);
  try{
    const next={key:"D",hash:"7",index:1,logIndex:1,nonce:5};
    a.record(evm());
    const corrupt=evm(next);
    for(const p of corrupt.providers)p.block.transactions[0]=hex("9");
    assert.throws(()=>b.record(corrupt),/checkpoint conflict/);
    for(const change of [{nonce:4},{logIndex:0}])
      assert.throws(()=>b.record(evm({...next,...change})),/duplicate payment coordinate/);
    assert.equal(b.record(evm(next)).replayed,false);
    assert.equal(a.count(),2);
    assert.equal(a.record(evm(next)).replayed,true);
  }finally{a.close();b.close();}
});
test("parallel processes racing on one WAL file produce exactly one new observation",async t=>{
  const path=pathFor(t);
  const url=new globalThis.URL("../observed.mjs",import.meta.url).href;
  const script=`const {openObservationLedger}=await import(process.argv[1]);
    const db=openObservationLedger(process.argv[2]);
    try{console.log(JSON.stringify(db.record(JSON.parse(process.argv[3]))));}finally{db.close()}`;
  const run=()=>promisify(execFile)(execPath,["--input-type=module","-e",script,url,path,JSON.stringify(evm())]);
  const replies=await Promise.all([run(),run(),run()]);
  const rows=replies.map(x=>JSON.parse(x.stdout));
  assert.equal(rows.filter(x=>!x.replayed).length,1);
  assert.equal(new Set(rows.map(x=>x.evidenceHash)).size,1);
  const check=openObservationLedger(path);
  try{assert.equal(check.count(),1);}finally{check.close();}
});
test("refuse transient storage and preserve unrelated SQLite files",t=>{
  assert.throws(()=>openObservationLedger(":memory:"));
  const path=pathFor(t),other=new DatabaseSync(path);
  try{
    other.exec("CREATE TABLE unrelated(id INTEGER)");
    assert.throws(()=>openObservationLedger(path),/wrong database/);
    assert.equal(other.prepare("PRAGMA journal_mode").get().journal_mode,"delete");
    assert.equal(other.prepare("SELECT count(*) AS n FROM sqlite_schema").get().n,1);
  }finally{other.close();}
});
