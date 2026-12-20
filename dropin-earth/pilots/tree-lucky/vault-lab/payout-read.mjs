// Pure read-only reconciliation. No RPC, signing or broadcasting. Accept only trusted
// approved custody settings, independently verified winner and sealed membership.
// Evidence identity and RPC transport must be bound by the caller, never a participant.
import {Buffer} from "node:buffer";
import bs58 from "bs58";
import {PublicKey,Transaction,TransactionInstruction} from "@solana/web3.js";
import {TOKEN_PROGRAM_ID,MultisigLayout,createTransferCheckedInstruction,getAssociatedTokenAddressSync} from "@solana/spl-token";
import {MAINNET_GENESIS,USDT_MINT} from "./mainnet-read.mjs";

const mint=new PublicKey(USDT_MINT);
const program=TOKEN_PROGRAM_ID.toBase58();
const memo=new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const check=(ok,why)=>{if(!ok)throw Error("Payout held: "+why);};
const slot=n=>Number.isSafeInteger(n)&&n>0;
function key(s){
  check(typeof s==="string" && s.length<=44,"public identifier");
  const k=new PublicKey(s);
  check(!k.equals(PublicKey.default)&&k.toBase58()===s,"public identifier");
  return k;
}
function unpack(tuple,max){
  check(Array.isArray(tuple)&&tuple.length===2&&tuple[1]==="base64"&&
    typeof tuple[0]==="string"&&tuple[0].length<=4*Math.ceil(max/3),"wire encoding");
  const data=Buffer.from(tuple[0],"base64");
  check(data.length<=max&&data.toString("base64")===tuple[0],"wire size");
  return data;
}
function atomic(rows,index,owner){
  check(Array.isArray(rows)&&rows.length===4,"incomplete balance coverage");
  const row=rows.find(r=>r.accountIndex===index);
  const amount=row?.uiTokenAmount?.amount;
  check(row?.programId===program&&row.mint===USDT_MINT&&row.owner===owner&&
    row.uiTokenAmount.decimals===6&&typeof amount==="string"&&/^(0|[1-9][0-9]{0,19})$/.test(amount)&&
    BigInt(amount)<2n**64n,"account, asset or precision mismatch");
  return BigInt(amount);
}
function observe(e,s){
  const {tx,block,status,multisig}=s;
  check(s.genesis===MAINNET_GENESIS&&status?.confirmationStatus==="finalized"&&
    status.err===null&&status.confirmations===null&&slot(tx?.slot)&&status.slot===tx.slot&&
    tx.slot>=e.firstSlot&&tx.slot<=e.lastSlot,"finalized slot");
  check(slot(tx.blockTime)&&block?.blockTime===tx.blockTime&&Array.isArray(block.signatures)&&
    block.signatures.filter(id=>id===e.signature).length===1,"block inclusion");
  key(block.blockhash);
  check(multisig?.address===e.authority&&multisig.owner===program&&multisig.executable===false&&
    slot(multisig.slot)&&multisig.slot>=tx.slot,"multisig evidence");
  const packed=unpack(multisig.data,MultisigLayout.span);
  check(packed.length===MultisigLayout.span,"multisig length");
  const m=MultisigLayout.decode(packed);
  check(m.isInitialized&&m.m===2&&m.n===3&&
    [m.signer1,m.signer2,m.signer3].every((k,i)=>k.toBase58()===e.signers[i]),"2-of-3 authority");
  const meta=tx.meta;
  check(tx.version==="legacy"&&meta?.err===null&&Array.isArray(meta.innerInstructions)&&
    !meta.innerInstructions.length,"transaction status");
  const wire=unpack(tx.transaction,1232);
  const paid=Transaction.from(wire);
  check(paid.signature&&bs58.encode(paid.signature)===e.signature&&paid.signatures.length===3&&
    paid.verifySignatures(true)&&paid.serialize().equals(wire),"signature");
  const signers=paid.instructions[0].keys.slice(4).map(k=>k.pubkey.toBase58());
  check(signers.length===2&&new Set(signers).size===2&&signers.every(k=>e.signers.includes(k)),"quorum");
  const canonical=new Transaction({feePayer:key(e.payer),recentBlockhash:paid.recentBlockhash});
  const legs=[["prize",e.winnerAta,e.winnerWallet,70000000n],["planting",e.planting,e.plantingOwner,20000000n],
    ["operations",e.operations,e.operationsOwner,10000000n]];
  for(const [,destination,,value] of legs)canonical.add(createTransferCheckedInstruction(
    key(e.vault),mint,key(destination),key(e.authority),value,6,signers.map(key)));
  canonical.add(new TransactionInstruction({programId:memo,keys:[],data:Buffer.from("DropIn:TL5:split:"+e.roundNo)}));
  check(canonical.serializeMessage().equals(paid.serializeMessage()),"unexpected instruction or routing");
  const keys=canonical.compileMessage().accountKeys.map(k=>k.toBase58());
  const balance=(rows,address,owner)=>atomic(rows,keys.indexOf(address),owner);
  check(balance(meta.preTokenBalances,e.vault,e.authority)===100000000n&&
    balance(meta.postTokenBalances,e.vault,e.authority)===0n,"pool not exactly exhausted");
  const postings=legs.map(([purpose,recipient,owner,amount],instructionIndex)=>{
    const pre=balance(meta.preTokenBalances,recipient,owner);
    const post=balance(meta.postTokenBalances,recipient,owner);
    check(post-pre===amount,"wrong recipient credit");
    return Object.freeze({purpose,recipient,owner,instructionIndex,atoms:amount.toString(),
      openingAtoms:pre.toString(),closingAtoms:post.toString()});
  });
  return Object.freeze({roundNo:e.roundNo,winnerSeat:e.winnerSeat,txId:e.signature,slot:tx.slot,
    blockhash:block.blockhash,blockTime:tx.blockTime,network:"solana-mainnet-beta",assetId:USDT_MINT,
    currency:"USDT",decimals:6,vault:e.vault,finalized:true,verified:true,postings:Object.freeze(postings)});
}
// The consumer must durably deduplicate by round and transaction before posting all
// three legs together. This function neither releases funds nor creates journal rows.
export function verifyFinalizedSplit(e,pair){
  check(e.closed===true&&e.frozen===false&&e.entryCount===100&&slot(e.roundNo)&&slot(e.winnerSeat)&&
    e.winnerSeat<=100&&slot(e.firstSlot)&&slot(e.lastSlot)&&e.firstSlot<=e.lastSlot,"sealed round required");
  check(Array.isArray(e.signers)&&e.signers.length===3&&typeof e.signature==="string"&&
    e.signature.length<=88&&bs58.decode(e.signature).length===64,"custody settings");
  const ids=[USDT_MINT,e.vault,e.authority,e.payer,e.winnerWallet,e.winnerAta,e.planting,
    e.plantingOwner,e.operations,e.operationsOwner,...e.signers];
  ids.forEach(key);
  check(new Set(ids).size===ids.length&&getAssociatedTokenAddressSync(mint,key(e.winnerWallet)).toBase58()===e.winnerAta,
    "ambiguous identities or winner ATA");
  check(Array.isArray(pair)&&pair.length===2,"provider count");
  const hosts=pair.map(p=>{
    const u=new globalThis.URL(p.endpoint);
    check(u.protocol==="https:"&&!u.username&&!u.password&&typeof p.operator==="string"&&
      /^[a-z0-9-]{1,64}$/i.test(p.operator),"provider");
    return u.hostname.toLowerCase().replace(/\.$/,"");
  });
  check(hosts[0]!==hosts[1]&&pair[0].operator.toLowerCase()!==pair[1].operator.toLowerCase(),"same provider");
  const [a,b]=pair.map(p=>observe(e,p));
  check(JSON.stringify(a)===JSON.stringify(b),"provider disagreement");
  return a;
}
