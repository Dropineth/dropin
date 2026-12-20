// No RPC, no broadcast. This adapter accepts only the in-memory SPL fixture.
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { LiteSVM, FailedTransactionMetadata } from "litesvm";
import { PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import {
  createTransferCheckedInstruction, getAssociatedTokenAddressSync, unpackAccount,
  unpackMint, unpackMultisig,
} from "@solana/spl-token";
import bs58 from "bs58";

export const unit=1_000_000n;
export const digest=data=>createHash("sha256").update(JSON.stringify(data)).digest("hex");
const memoProgram=new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
export const memo=text=>new TransactionInstruction({programId:memoProgram,keys:[],data:Buffer.from(text)});
export function check(ok,reason){ if(!ok)throw new Error(reason); }

export function route(lab){
  check(lab.svm instanceof LiteSVM && lab.mint.toBase58()!=="Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB","Fixture only");
  const meta=unpackMint(lab.mint,lab.svm.getAccount(lab.mint));
  check(meta.decimals===6 && meta.isInitialized,"Fixture precision mismatch");
  const keys=lab.signers.map(k=>k.publicKey.toBase58());
  const m=unpackMultisig(lab.authority,lab.svm.getAccount(lab.authority));
  check(m.isInitialized && m.m===2 && m.n===3 && new Set(keys).size===3 &&
    [m.signer1,m.signer2,m.signer3].every(k=>keys.includes(k.toBase58())),"Missing 2-of-3 authority");
  const addresses=[lab.mint,lab.vault,lab.authority,lab.planting,lab.operations,lab.payer.publicKey].map(k=>k.toBase58());
  check(new Set([...addresses,...keys]).size===9,"Duplicate routing");
  for(const address of [lab.vault,lab.planting,lab.operations]){
    const a=unpackAccount(address,lab.svm.getAccount(address));
    check(a.mint.equals(lab.mint) && a.isInitialized && a.delegate===null &&
      a.closeAuthority===null && (!address.equals(lab.vault)||a.owner.equals(lab.authority)),"Untrusted custody account");
  }
  return digest(["DROPIN:LOCAL:SPL:v5",addresses,keys]);
}
function fresh(lab){
  route(lab);
  return new Transaction({feePayer:lab.payer.publicKey,recentBlockhash:lab.svm.latestBlockhash()});
}
export function checkWallet(lab,owner,ata){
  const source=unpackAccount(ata,lab.svm.getAccount(ata));
  check(source.owner.equals(owner) && source.mint.equals(lab.mint) &&
    ata.equals(getAssociatedTokenAddressSync(lab.mint,owner)) &&
    ![lab.vault,lab.planting,lab.operations].some(k=>k.equals(ata)),"Wrong wallet destination");
}
export function quote(lab,round,order,wallet){
  route(lab);
  check(Number.isSafeInteger(round)&&round>0&&/^TR-[0-9A-F]{24}$/.test(order),"Invalid order");
  const source=getAssociatedTokenAddressSync(lab.mint,wallet);
  checkWallet(lab,wallet,source);
  const tx=fresh(lab).add(createTransferCheckedInstruction(source,lab.mint,lab.vault,wallet,unit,6),
    memo("DropIn:TL5:"+round+":"+order));
  return {tx,source};
}
// The fee sponsor signs last, after comparing every byte to its own current quote.
export function sponsor(lab,round,order,wallet,signed) {
  const {tx,source}=quote(lab,round,order,wallet);
  check(signed instanceof Transaction && tx.serializeMessage().equals(signed.serializeMessage()) &&
    signed.signatures.some(s=>s.publicKey.equals(wallet) && s.signature!==null) &&
    signed.verifySignatures(false),"Wallet signature or transaction mismatch");
  signed.partialSign(lab.payer);
  check(signed.verifySignatures(),"Signature required");
  return {tx:signed,source};
}
export function fixtureWallet(keypair){
  return {publicKey:keypair.publicKey,async signTransaction(tx){
    tx.partialSign(keypair);
    return tx;
  }};
}
export function witness(lab,digestHex,target){
  const tx=fresh(lab).add(memo("DropIn:TL5:lock:"+digestHex+":"+target));
  tx.sign(lab.payer);
  return tx;
}
export function outflow(lab,legs,marker){
  const signers=lab.signers.slice(0,2);
  const tx=fresh(lab);
  for(const [address,atoms] of legs){
    tx.add(createTransferCheckedInstruction(lab.vault,lab.mint,new PublicKey(address),
      lab.authority,BigInt(atoms),6,signers.map(s=>s.publicKey)));
  }
  tx.add(memo("DropIn:TL5:"+marker));
  tx.sign(lab.payer,...signers);
  check(tx.verifySignatures(),"Missing custody signatures");
  return tx;
}
export const txid=tx=>bs58.encode(tx.signature);
export function outcome(lab,id){
  const receipt=lab.svm.getTransaction(bs58.decode(id));
  if(receipt==null)return "UNKNOWN";
  if(receipt instanceof FailedTransactionMetadata)return "FAILED";
  check(bs58.encode(receipt.signature())===id,"Mismatched signature");
  return "OK";
}
