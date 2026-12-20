// Read-only, notification-based admission evidence. No RPC or wallet actions.
// https://docs.ton.org/applications/payments/jettons
// https://docs.ton.org/applications/payments/setup
// https://docs.ton.org/applications/payments/overview
// https://docs.ton.org/contracts/standard/tokens/jettons/how-it-works
import { Buffer } from "node:buffer";
import { Address, Cell, loadCommonMessageInfo } from "@ton/core";

export const TON_USDT_MASTER = "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs";
export const TON_USDT_RAW = Address.parseFriendly(TON_USDT_MASTER).address.toRawString();
const check=(value,problem)=>{if(!value)throw Error("TON receipt held: "+problem);};
const safe=n=>Number.isSafeInteger(n)&&n>0;
const hash=h=>typeof h==="string"&&/^[a-f0-9]{64}$/.test(h)&&!/^0+$/.test(h);
function uint(s,bits=64){
  check(typeof s==="string"&&s.length<=37&&/^(0|[1-9][0-9]*)$/.test(s)&&BigInt(s)<(1n<<BigInt(bits)),"integer");
  return BigInt(s);
}

// A narrow basechain-only profile. The test-only tag is never stripped.
export function canonicalTon(s){
  check(typeof s==="string"&&s.length<=66,"address");
  if(/^0:[0-9a-f]{64}$/.test(s)&&hash(s.slice(2)))return s;
  check(/^(?:[a-zA-Z0-9_-]{48}|[a-zA-Z0-9+/]{48})$/.test(s),"address notation");
  const a=Address.parseFriendly(s);
  const raw=a.address.toRawString();
  check(!a.isTestOnly&&a.address.workChain===0&&hash(raw.slice(2)),"not mainnet basechain");
  return raw;
}
function binding(e){
  const {roundNo,orderId,firstMc,lastMc,queryId}=e;
  check(safe(roundNo)&&typeof orderId==="string"&&/^TR-[A-F0-9]{24}$/.test(orderId),"order");
  check(safe(firstMc)&&safe(lastMc)&&firstMc<=lastMc&&uint(queryId)>0n,"order window");
  const wallet=canonicalTon(e.wallet),recipient=canonicalTon(e.recipient);
  const vault=canonicalTon(e.vault);
  check(new Set([wallet,recipient,vault,TON_USDT_RAW]).size===4,"ambiguous route");
  return {roundNo,orderId,firstMc,lastMc,queryId,wallet,recipient,vault};
}
function endpoint(p){
  check(typeof p.operator==="string"&&/^[a-z0-9-]{1,64}$/i.test(p.operator),"provider");
  const url=new globalThis.URL(p.endpoint);
  check(url.protocol==="https:"&&!url.username&&!url.password,"transport");
  return url.hostname.toLowerCase().replace(/\.$/,"");
}
function finalTx(tx,account,e){
  check(canonicalTon(tx.account)===account&&hash(tx.hash)&&uint(tx.lt)>0n&&
    tx.success===true&&tx.aborted===false&&tx.bounced===false,"execution");
  check(tx.finalized===true&&safe(tx.mcSeqno)&&tx.mcSeqno>=e.firstMc&&tx.mcSeqno<=e.lastMc&&
    hash(tx.mcRoot)&&hash(tx.shardRoot),"masterchain inclusion");
  return {lt:tx.lt,hash:tx.hash,mcSeqno:tx.mcSeqno,mcRoot:tx.mcRoot,shardRoot:tx.shardRoot};
}

function notification(boc,e,credit,delivery){
  check(typeof boc==="string"&&boc.length>0&&boc.length<=2048,"notification size");
  const bytes=Buffer.from(boc,"base64");
  check(bytes.toString("base64")===boc,"notification format");
  const roots=Cell.fromBoc(bytes);
  check(roots.length===1&&!roots[0].isExotic,"message root");
  const messageHash=roots[0].hash().toString("hex");
  check(credit.outgoingHash===messageHash&&delivery.incomingHash===messageHash,"message linkage");
  const envelope=roots[0].beginParse();
  const info=loadCommonMessageInfo(envelope);
  check(info.type==="internal"&&!info.bounced&&!envelope.loadBit()&&info.value.coins>=1n&&
    info.src.toRawString()===e.vault&&info.dest.toRawString()===e.recipient,"notification envelope");
  check(uint(credit.lt)<info.createdLt&&info.createdLt<uint(delivery.lt),"logical time");
  const bodyByRef=envelope.loadBit();
  const data=bodyByRef?envelope.loadRef().beginParse():envelope;
  if(bodyByRef)envelope.endParse();
  check(data.loadUint(32)===0x7362d09c&&data.loadUintBig(64)===uint(e.queryId)&&
    data.loadCoins()===1_000_000n&&data.loadAddress().toRawString()===e.wallet,"notification fields");
  // Either Cell ^Cell. Accept one plain UTF-8 invoice cell, inline or by reference.
  const byRef=data.loadBit();
  const payload=byRef?data.loadRef().beginParse():data;
  if(byRef)data.endParse();
  const invoice=Buffer.from("DropIn:TL5:"+e.roundNo+":"+e.orderId);
  check(payload.loadUint(32)===0&&payload.loadBuffer(invoice.length).equals(invoice),"invoice");
  payload.endParse();
  return messageHash;
}
function observe(e,p){
  const {lookup,credit,delivery}=p;
  check(p.globalId===-239&&p.decimals===6,"network or precision");
  const deposited=finalTx(credit,e.vault,e);
  const delivered=finalTx(delivery,e.recipient,e);
  check(deposited.hash!==delivered.hash&&deposited.mcSeqno<=delivered.mcSeqno&&
    (deposited.mcSeqno===delivered.mcSeqno)===(deposited.mcRoot===delivered.mcRoot),"finality order");
  // The trusted adapter runs the allowlisted master's getter at the credit checkpoint.
  check(lookup.method==="get_wallet_address"&&canonicalTon(lookup.master)===TON_USDT_RAW&&
    canonicalTon(lookup.owner)===e.recipient&&canonicalTon(lookup.result)===e.vault&&
    lookup.mcRoot===deposited.mcRoot&&lookup.mcSeqno===deposited.mcSeqno,"master lookup");
  check(canonicalTon(credit.master)===TON_USDT_RAW&&canonicalTon(credit.owner)===e.recipient&&
    canonicalTon(credit.sender)===e.wallet&&credit.queryId===e.queryId&&
    uint(credit.after,120)-uint(credit.before,120)===1_000_000n,"jetton credit");
  const messageHash=notification(delivery.incomingBoc,e,credit,delivery);
  const txId=["ton",-239,e.vault,deposited.lt,deposited.hash].join(":");
  return {network:"ton-mainnet",assetId:TON_USDT_RAW,currency:"USDT",decimals:6,atoms:"1000000",
    roundNo:e.roundNo,orderId:e.orderId,queryId:e.queryId,txId,recipient:e.vault,vaultAuthority:e.recipient,
    wallet:e.wallet,messageHash,openingAtoms:credit.before,closingAtoms:credit.after,
    deposited:Object.freeze(deposited),delivered:Object.freeze(delivered),
    status:"OBSERVED",eventKey:txId,asset:"USDT",issuerNative:true,
    verified:true,finalized:true,creditGranted:false};
}

/**
 * Trusted order fields: roundNo, orderId, decimal-string queryId, payer owner wallet,
 * receiving owner recipient, allowlisted receiver jetton wallet vault, firstMc and lastMc.
 * Compare two operator-bound, independently authenticated, normalized TON snapshots.
 * The adapters must confirm masterchain inclusion, run the pinned getter, and derive
 * per-transaction wallet balances. This is not a light client. No browser input.
 * Absent notifications require separate reconciliation, never an automatic second payment.
 * A caller must durably deduplicate by txId and orderId before any posting.
 */
export function verifyTonEntry(expected,pair){
  check(Array.isArray(pair)&&pair.length===2,"provider count");
  check(endpoint(pair[0])!==endpoint(pair[1])&&
    pair[0].operator.toLowerCase()!==pair[1].operator.toLowerCase(),"provider independence");
  const e=binding(expected);
  const [a,b]=pair.map(p=>observe(e,p));
  check(JSON.stringify(a)===JSON.stringify(b),"provider disagreement");
  return Object.freeze(a);
}
