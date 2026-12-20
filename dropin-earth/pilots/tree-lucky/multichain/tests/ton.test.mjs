import { Buffer } from "node:buffer";
import { Address,beginCell,storeMessage } from "@ton/core";
import assert from "node:assert/strict";
import test from "node:test";
import { canonicalTon,TON_USDT_MASTER,TON_USDT_RAW,verifyTonEntry } from "../ton.mjs";

const h=n=>n.repeat(64),raw=n=>"0:"+h(n),addr=n=>Address.parseRaw(raw(n));
const expected={wallet:raw("a"),recipient:raw("b"),vault:raw("c"),firstMc:120,lastMc:122,
  queryId:"123456789012345678",orderId:"TR-"+"A".repeat(24),roundNo:5};
function sample(change={}){
  const comment=beginCell().storeUint(0,32)
    .storeBuffer(Buffer.from("DropIn:TL5:5:"+expected.orderId+(change.extra?"X":""))).endCell();
  const body=beginCell().storeUint(change.op??0x7362d09c,32)
    .storeUint(change.query??BigInt(expected.queryId),64).storeCoins(change.amount??1000000n)
    .storeAddress(addr(change.sender??"a")).storeBit(!!change.ref);
  if(change.ref)body.storeRef(comment);else body.storeSlice(comment.beginParse());
  const envelope=beginCell().store(storeMessage({
    info:{type:"internal",ihrDisabled:true,bounce:false,bounced:change.bounced??false,
      src:addr(change.src??"c"),dest:addr(change.dest??"b"),value:{coins:change.fee??1n},
      ihrFee:0n,forwardFee:0n,createdLt:201n,createdAt:1770000000},
    init:null,body:body.endCell()
  }));
  if(change.trailing)envelope.storeBit(true);
  const msg=envelope.endCell();
  const hash=msg.hash().toString("hex");
  const base={success:true,aborted:false,bounced:false,finalized:true,mcSeqno:121,mcRoot:h("1"),shardRoot:h("2")};
  return ["a","b"].map(operator=>({operator,endpoint:"https://"+operator+".invalid",globalId:-239,decimals:6,
    lookup:{method:"get_wallet_address",master:TON_USDT_MASTER,owner:expected.recipient,
      result:expected.vault,mcSeqno:121,mcRoot:h("1")},
    credit:{...base,account:expected.vault,lt:"200",hash:h("3"),owner:expected.recipient,
      sender:expected.wallet,master:TON_USDT_RAW,queryId:expected.queryId,before:"89000000",after:"90000000",outgoingHash:hash},
    delivery:{...base,account:expected.recipient,lt:"202",hash:h("4"),
      incomingHash:hash,incomingBoc:msg.toBoc().toString("base64")}
  }));
}
test("TON pinned USDT master, network tag and canonical raw identity",()=>{
  assert.equal(TON_USDT_RAW,"0:b113a994b5024a16719f69139328eb759596c38a25f59028b146fecdc3621dfe");
  assert.equal(canonicalTon(addr("b").toString({bounceable:false})),expected.recipient);
  for(const x of [addr("b").toString({testOnly:true}),raw("0"),raw("A"),"-1:"+h("a"),"USDT"])
    assert.throws(()=>canonicalTon(x));
});
test("TON parses inline and referenced invoice, same credit dedup key across aliases and replays",()=>{
  for(const ref of [true,false]){
    const p=sample({ref});
    p[1].credit.master=TON_USDT_MASTER;
    p[1].lookup.owner=addr("b").toString({bounceable:false});
    const r=verifyTonEntry(expected,p);
    assert.equal(r.txId,"ton:-239:"+expected.vault+":200:"+h("3"));
    assert.equal(r.status,"OBSERVED");
    assert.equal(r.eventKey,r.txId);
    assert.equal(r.atoms,"1000000");
    assert.equal(r.creditGranted,false);
    assert.deepEqual(verifyTonEntry(expected,p.reverse()),r);
  }
});
test("TON checks BOC envelope, opcode, query, exact one USDt, sender and invoice",()=>{
  for(const change of [{op:0},{query:33n},{amount:999999n},{amount:1000001n},{fee:0n},
    {extra:true},{trailing:true},{ref:true,extra:true},{sender:"d"},{src:"e"},{dest:"e"},{bounced:true}])
    assert.throws(()=>verifyTonEntry(expected,sample(change)));
  for(const change of [{orderId:"TR-"+h("B").slice(0,24)},{roundNo:2},{queryId:"01"},{firstMc:122}])
    assert.throws(()=>verifyTonEntry({...expected,...change},sample()));
});
test("TON requires independent providers, linked execution, pinned getter and finalized credit balances",()=>{
  for(const edit of [
    x=>x.operator="A",x=>x.endpoint="https://a.invalid/other",x=>x.globalId=-3,x=>x.decimals=9,
    x=>x.lookup.master=raw("e"),x=>x.lookup.owner=raw("e"),x=>x.lookup.result=raw("d"),
    x=>x.lookup.mcRoot=h("7"),x=>x.lookup.method="",x=>x.credit.master=raw("d"),
    x=>x.credit.before="088000000",x=>x.credit.after="90000001",x=>x.credit.aborted=true,
    x=>x.credit.bounced=true,x=>x.credit.finalized=false,x=>x.delivery.finalized=false,
    x=>x.delivery.success=false,x=>x.delivery.aborted=true,x=>x.delivery.mcRoot=h("7"),
    x=>x.delivery.lt="199",x=>x.credit.outgoingHash=h("5"),x=>x.delivery.incomingBoc="",
    x=>x.credit.hash=h("f"),x=>x.delivery.hash=h("f"),x=>x.delivery.shardRoot=h("8")
  ]){
    const p=sample();edit(p[1]);assert.throws(()=>verifyTonEntry(expected,p));
  }
  assert.throws(()=>verifyTonEntry(expected,sample().slice(0,1)));
});
