import test from "node:test";
import assert from "node:assert/strict";
import {verifyEvmEntry,verifyEvmBatch} from "../evm.mjs";

const hex=(s,n=64)=>"0x"+s.repeat(n);
const wallet=hex("a",40),recipient=hex("b",40),txHash=hex("c"),blockHash=hex("d");
const amount="0".repeat(59)+"f4240";
const topic=a=>"0x"+"0".repeat(24)+a.slice(2);
const transfer="0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
function fixture(chainId=1,txHash=hex("c")){
  const monad=chainId===143;
  const token=monad?"0xe7cd86e13ac4309349f30b3435a9d337750fc82d":"0xdac17f958d2ee523a2206206994597c13d831ec7";
  const pos={blockNumber:81,transactionIndex:1,blockHash};
  const order={...pos,roundNo:7,orderId:"TR-"+"A".repeat(24),chainId,asset:monad?"USDT0":"USDT",
    token,wallet,recipient,txHash,decimals:6,atoms:"1000000",firstBlock:79,lastBlock:83,nonce:3,
    minConfirmations:3,logIndex:8,...(monad?{executionDelay:4}:{})};
  const providers=["one","two"].map(operator=>({
    operator,endpoint:"https://"+operator+".invalid",chainId,token,decimals:6,
    latestHeight:91,confirmations:11,finality:{tag:"finalized",height:86,hash:hex("f"),
      ...(monad?{executionDelay:4,verifiedHeight:82}:{})},
    block:{number:81,hash:blockHash,transactions:[hex("e"),txHash]},
    tx:{...pos,chainId,hash:txHash,from:wallet,to:token,nonce:3,value:"0",
      input:"0xa9059cbb"+topic(recipient).slice(2)+amount},
    receipt:{...pos,status:1,from:wallet,to:token,transactionHash:txHash,logs:[{
      ...pos,address:token,logIndex:8,transactionHash:txHash,removed:false,data:"0x"+amount,
      topics:[transfer,topic(wallet),topic(recipient)]}]}
  }));
  return {order,providers};
}
test("Ethereum USDT and Monad USDT0 remain distinct observations, never a wallet credit",()=>{
  for(const id of [1,143]){
    const {order,providers}=fixture(id);
    const row=verifyEvmEntry(order,providers);
    assert.equal(row.asset,id===1?"USDT":"USDT0");
    assert.equal(row.issuerNative,id===1);
    assert.equal(row.status,"OBSERVED");
    assert.equal(row.creditGranted,false);
    assert.equal(row.eventKey,"eip155:"+id+":"+txHash+":8");
    assert.ok(Object.isFrozen(row));
    assert.throws(()=>verifyEvmEntry({...order,asset:id===1?"USDT0":"USDT"},providers));
  }
});
test("Monad requires verified execution after ordering finality, pinned deployment delay only",()=>{
  for(const edit of [f=>f.verifiedHeight=80,f=>delete f.verifiedHeight,f=>f.executionDelay=1,
    f=>{f.height=84;f.verifiedHeight=80;}]){
    const {order,providers}=fixture(143);
    edit(providers[1].finality);
    assert.throws(()=>verifyEvmEntry(order,providers));
  }
  const {order,providers}=fixture(143);
  delete order.executionDelay;
  assert.throws(()=>verifyEvmEntry(order,providers));
});
test("confirmation depth cannot replace finality or canonical block inclusion",()=>{
  for(const edit of [p=>p.chainId=143,p=>p.tx.chainId=143,p=>p.block.hash=hex("a"),
    p=>p.block.transactions[0]=hex("b"),p=>p.finality.height=87,
    p=>p.block.transactions.reverse(),p=>p.block.transactions.push(txHash),p=>p.confirmations=20,
    p=>p.finality.tag="safe",p=>p.finality.height=80,p=>p.finality.hash=hex("9"),
    p=>p.latestHeight=80,p=>p.receipt.status=0,p=>p.receipt.blockNumber=80,
    p=>p.receipt.logs[0].transactionIndex=2,p=>p.receipt.logs[0].removed=true]){
    const {order,providers}=fixture();
    edit(providers[1]);
    assert.throws(()=>verifyEvmEntry(order,providers));
  }
});
test("exact contract, transfer selector, source wallet, amount and event in both observations",()=>{
  for(const edit of [p=>p.token=hex("a",40),p=>p.decimals=18,p=>p.tx.from=recipient,p=>p.tx.value="1",
    p=>p.tx.input=p.tx.input.replace("a9059cbb","095ea7b3"),p=>p.tx.input+="00",p=>p.tx.nonce=2,
    p=>p.receipt.logs[0].address=recipient,p=>p.receipt.logs[0].data=hex("a"),
    p=>p.receipt.logs[0].topics[0]=hex("a"),p=>p.receipt.logs[0].topics[2]=topic(wallet),
    p=>p.receipt.logs[0].transactionHash=hex("a"),p=>p.receipt.logs[0].logIndex=4,
    p=>p.receipt.logs.push(p.receipt.logs[0])]){
    const {order,providers}=fixture();
    edit(providers[0]);
    assert.throws(()=>verifyEvmEntry(order,providers));
  }
});
test("no ambiguous route, invalid authorization window, duplicate node or stale nonce",()=>{
  const {order,providers}=fixture();
  for(const edit of [{chainId:999},{decimals:18},{atoms:"1"},{nonce:7},{firstBlock:82},{lastBlock:80},
    {recipient:wallet},{orderId:"SAMPLE-1"},{minConfirmations:15},{logIndex:9}]){
    assert.throws(()=>verifyEvmEntry({...order,...edit},providers));
  }
  const [a,b]=providers;
  for(const pair of [[a],[a,a],[a,{...b,operator:"ONE"}],[a,{...b,endpoint:a.endpoint+"/alias"}]]){
    assert.throws(()=>verifyEvmEntry(order,pair));
  }
});
test("dedup identical replay, hold cross-chain order and transaction reuse",()=>{
  const eth=fixture(),monad=fixture(143,hex("a"));
  assert.equal(verifyEvmBatch([eth,eth]).length,1);
  assert.throws(()=>verifyEvmBatch([eth,monad]));
  const duplicate=fixture();
  duplicate.order.orderId="TR-"+"B".repeat(24);
  assert.throws(()=>verifyEvmBatch([eth,duplicate]));
  const cross=fixture(143);
  cross.order.orderId=duplicate.order.orderId;
  assert.throws(()=>verifyEvmBatch([eth,cross]));
  monad.order.orderId="TR-"+"B".repeat(24);
  assert.equal(verifyEvmBatch([eth,monad]).length,2);
});
test("a block must have one canonical body and unique transaction and log slots",()=>{
  const a=fixture(),b=fixture(1,hex("e"));
  Object.assign(b.order,{orderId:"TR-"+"B".repeat(24),nonce:2,transactionIndex:0,logIndex:7});
  for(const p of b.providers){
    p.block.transactions=[hex("e"),txHash];
    p.tx.nonce=2;
    p.tx.transactionIndex=p.receipt.transactionIndex=p.receipt.logs[0].transactionIndex=0;
    p.receipt.logs[0].logIndex=7;
  }
  assert.equal(verifyEvmBatch([a,b]).length,2);
  const wrong=globalThis.structuredClone(b);
  for(const p of wrong.providers)p.block.transactions[1]=hex("b");
  assert.throws(()=>verifyEvmBatch([a,wrong]),/conflicting block/);
  for(const p of b.providers)p.receipt.logs[0].logIndex=8;
  b.order.logIndex=8;
  assert.throws(()=>verifyEvmBatch([a,b]),/conflicting order/);
});
