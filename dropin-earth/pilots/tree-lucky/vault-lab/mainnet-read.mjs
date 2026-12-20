// Read-only. Never trust wallet-supplied RPC responses, operator names or order bindings.
// https://tether.to/en/supported-protocols/
// https://solana.com/developers/docs/payments/agentic-payments/x402
import { Buffer } from "node:buffer";
import bs58 from "bs58";
import { PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";

export const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const mint = new PublicKey(USDT_MINT);
const memoProgram = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const unit = 1000000n;
function check(ok, reason) {
  if (!ok) throw new Error("USDT evidence held: " + reason);
}
function key(value) {
  check(typeof value === "string" && value.length <= 44, "public identifier");
  const k = new PublicKey(value);
  check(k.toBase58() === value && !k.equals(PublicKey.default), "public identifier");
  return k;
}
function binding(expected) {
  const {roundNo,orderId,wallet,recipient,vaultAuthority,signature,firstSlot,lastSlot,payer=wallet}=expected;
  check(Number.isSafeInteger(roundNo) && roundNo>0 && typeof orderId==="string" &&
    /^TR-[0-9A-F]{24}$/.test(orderId), "order");
  check(Number.isSafeInteger(firstSlot) && firstSlot>0 && Number.isSafeInteger(lastSlot) &&
    lastSlot>=firstSlot, "slot bounds");
  check(typeof signature==="string" && signature.length<=88 &&
    bs58.decode(signature).length===64, "signature");
  const source=getAssociatedTokenAddressSync(mint,key(wallet)).toBase58();
  key(recipient); key(vaultAuthority); key(payer);
  const distinct = new Set([source, recipient, wallet, vaultAuthority, USDT_MINT, payer]);
  check(distinct.size===(payer===wallet?5:6), "ambiguous route");
  return {roundNo,orderId,wallet,recipient,vaultAuthority,signature,firstSlot,lastSlot,payer,source};
}
function pair(a,b) {
  const operator = p => {
    check(typeof p.operator==="string" && /^[a-z0-9-]{1,64}$/i.test(p.operator), "provider ID");
    return p.operator.toLowerCase();
  };
  const host = p => {
    const u=new globalThis.URL(p.endpoint);
    check(u.protocol==="https:" && !u.username && !u.password, "provider endpoint");
    return u.hostname.toLowerCase().replace(/\.$/,"");
  };
  check(a && b && operator(a)!==operator(b) && host(a)!==host(b), "two distinct providers required");
}
function atoms(rows, index, owner) {
  check(Array.isArray(rows) && rows.length===2, "token balance coverage");
  const row=rows.find(x=>x.accountIndex===index);
  const amount=row?.uiTokenAmount?.amount;
  check(row && row.owner===owner && row.programId===TOKEN_PROGRAM_ID.toBase58() &&
    row.mint===USDT_MINT && row.uiTokenAmount.decimals===6 &&
    typeof amount==="string" && /^(0|[1-9][0-9]{0,19})$/.test(amount) &&
    BigInt(amount)<2n**64n, "token balance binding");
  return BigInt(amount);
}
function observe(order, evidence) {
  const {signature,firstSlot,lastSlot,roundNo,orderId,payer,wallet,source,recipient,vaultAuthority}=order;
  const {genesis,status,tx,block}=evidence;
  check(genesis===MAINNET_GENESIS, "network");
  check(status?.confirmationStatus==="finalized" && status.confirmations===null &&
    status.err===null && status.slot===tx?.slot && Number.isSafeInteger(tx.slot) &&
    tx.slot>=firstSlot && tx.slot<=lastSlot, "finality or order window");
  check(block && Array.isArray(block.signatures) &&
    block.signatures.filter(s=>s===signature).length===1 &&
    block.blockTime===tx.blockTime && Number.isSafeInteger(tx.blockTime) && tx.blockTime>0, "block inclusion");
  key(block.blockhash);
  const meta=tx.meta;
  check(tx.version==="legacy" && meta?.err===null &&
    Array.isArray(meta.innerInstructions) && meta.innerInstructions.length===0 &&
    Array.isArray(tx.transaction) && tx.transaction.length===2 && tx.transaction[1]==="base64", "transaction status");
  const raw=tx.transaction[0];
  check(typeof raw==="string" && raw.length<=1644, "transaction length");
  const bytes=Buffer.from(raw,"base64");
  check(bytes.length<=1232 && bytes.toString("base64")===raw, "wire encoding");
  const entry=Transaction.from(bytes);
  check(entry.signature && bs58.encode(entry.signature)===signature &&
    entry.verifySignatures(true) && entry.serialize().equals(bytes), "signatures or wire");
  // Rebuild the exact legacy message. No incidental transfers, authority changes, CPIs,
  // extra signers, compute-budget instructions, writable extras or self-asserted amounts.
  const canonical=new Transaction({feePayer:key(payer),recentBlockhash:entry.recentBlockhash}).add(
    createTransferCheckedInstruction(key(source),mint,key(recipient),key(wallet),unit,6),
    new TransactionInstruction({programId:memoProgram,keys:[],data:Buffer.from("DropIn:TL5:"+roundNo+":"+orderId)})
  );
  check(canonical.serializeMessage().equals(entry.serializeMessage()), "unexpected instructions or wallet");
  const keys=canonical.compileMessage().accountKeys.map(k=>k.toBase58());
  const sourceIndex=keys.indexOf(source), destIndex=keys.indexOf(recipient);
  const before=atoms(meta.preTokenBalances,sourceIndex,wallet);
  const after=atoms(meta.postTokenBalances,sourceIndex,wallet);
  const prior=atoms(meta.preTokenBalances,destIndex,vaultAuthority);
  const next=atoms(meta.postTokenBalances,destIndex,vaultAuthority);
  check(before-after===unit && next-prior===unit, "exact 1 USDT required");
  return {
    network:"solana-mainnet-beta",assetId:USDT_MINT,recipient,decimals:6,
    orderId,txId:signature,verified:true,currency:"USDT",atoms:unit.toString(),state:"settled",finalized:true,
    roundNo,wallet,source,payer,vaultAuthority,slot:tx.slot,blockhash:block.blockhash,blockTime:tx.blockTime,
    openingAtoms:prior.toString(),closingAtoms:next.toString(),sourceBefore:before.toString(),sourceAfter:after.toString()
  };
}

/** Internal pure comparator for two trusted provider snapshots. Never expose as an HTTP handler.
 * Both provider identities must be deployment-owned. The caller must enforce durable
 * uniqueness of (genesis, signature) and orderId and authenticate the approved route.
 */
export function verifyFinalizedEntry(expected, observations) {
  check(Array.isArray(observations) && observations.length===2, "evidence count");
  pair(...observations);
  const order=binding(expected);
  const [a,b]=observations.map(r=>observe(order,r));
  check(JSON.stringify(a)===JSON.stringify(b), "provider disagreement");
  return Object.freeze(a);
}

/** Two injected {operator, endpoint, request(method,params)} providers return RPC result
 * values (not envelopes). Configure independent operators, transport timeouts and
 * validated TLS endpoints externally. A missing or conflicting reply throws and credits nothing.
 */
export async function readFinalizedEntry(expected, providers) {
  check(Array.isArray(providers) && providers.length===2, "provider count");
  pair(...providers);
  const order=binding(expected);
  const sig=order.signature;
  const snapshots=await Promise.all(providers.map(async p=>{
    const genesis=await p.request("getGenesisHash",[]);
    check(genesis===MAINNET_GENESIS,"network");
    const statuses=await p.request("getSignatureStatuses",[[sig],{searchTransactionHistory:true}]);
    const status=statuses?.value?.[0];
    check(status?.confirmationStatus==="finalized" && status.err===null &&
      Number.isSafeInteger(status.slot) && status.slot>=order.firstSlot && status.slot<=order.lastSlot,
    "finality or order window");
    const [tx,block]=await Promise.all([
      p.request("getTransaction",[sig,{encoding:"base64",commitment:"finalized",maxSupportedTransactionVersion:0}]),
      p.request("getBlock",[status.slot,{commitment:"finalized",transactionDetails:"signatures",rewards:false,maxSupportedTransactionVersion:0}])
    ]);
    return {operator:p.operator, endpoint:p.endpoint, genesis, status, tx, block};
  }));
  return verifyFinalizedEntry(order,snapshots);
}
