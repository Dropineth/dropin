// Synthetic-only observer. One operator-controlled SQLite history per witness.
// Sign the opaque binding only. No names, wallets, amounts or credentials on the wire.
import {createHash,createPublicKey,sign,verify} from "node:crypto";
import {Buffer} from "node:buffer";
import {chain} from "../lib/lucky/quicknet.mjs";
import {targetAfter,dueTime} from "../lib/lucky/proof.mjs";

export function demand(condition,message){
  if(!condition)throw Error("Seal witness: "+message);
}
const hash=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const label=x=>typeof x==="string"&&/^[a-z0-9][a-z0-9.-]{0,62}$/.test(x);
const hex=x=>typeof x==="string"&&/^[0-9a-f]{64}$/.test(x)&&x!=="0".repeat(64);
const positive=x=>Number.isSafeInteger(x)&&x>0;
const ver="dropin/tree-lucky/lab-seal/1";
function exact(row,keys){
  demand(row&&Object.getPrototypeOf(row)===Object.prototype&&Object.keys(row).length===keys.length&&
    keys.every(k=>Object.hasOwn(row,k)),"shape");
}
function keyInfo(k){
  exact(k,["operator","publicKey"]);
  demand(label(k.operator)&&typeof k.publicKey==="string"&&k.publicKey.length===59,"identity");
  const pub=createPublicKey({key:Buffer.from(k.publicKey,"base64url"),type:"spki",format:"der"});
  demand(pub.asymmetricKeyType==="ed25519"&&
    pub.export({type:"spki",format:"der"}).toString("base64url")===k.publicKey,"public key");
  return pub;
}
export function witnessPin(pair){
  demand(Array.isArray(pair)&&pair.length===2,"two witnesses");
  for(const k of pair)keyInfo(k);
  demand(pair[0].operator!==pair[1].operator&&pair[0].publicKey!==pair[1].publicKey,"distinct operators and keys");
  return hash([ver,...pair.map(k=>[k.operator,k.publicKey])]);
}
function tuple(s){
  exact(s,["series","round","sealed","target","root","pin","route","anchorHash","witnesses"]);
  demand(label(s.series)&&positive(s.round)&&positive(s.sealed)&&s.sealed>=dueTime(1)&&
    positive(s.target)&&s.target===targetAfter(s.sealed)&&Number.isSafeInteger(dueTime(s.target))&&
    [s.root,s.pin,s.route,s.anchorHash,s.witnesses].every(hex),"invalid binding or target");
  return [ver,chain.chain_hash,s.series,s.round,s.sealed,s.target,s.root,s.pin,s.route,s.anchorHash,s.witnesses];
}
export function sealRequest(series,pair,seal,row){
  const request={series,round:row.n,sealed:seal.base.sealed,target:seal.base.beacon_round,
    root:seal.root,pin:seal.pin,route:row.routing,anchorHash:hash(row.anchor),witnesses:witnessPin(pair)};
  demand(row.anchor&&row.n===seal.base.round_no,"anchor");
  tuple(request);
  return request;
}
const signed=(s,k,time)=>Buffer.from(JSON.stringify([...tuple(s),k.operator,k.publicKey,time]));
function validate(s,k,r,now){
  exact(r,["operator","observed","signature"]);
  demand(r.operator===k.operator&&positive(r.observed)&&r.observed>=s.sealed&&
    r.observed<dueTime(s.target)&&r.observed<=now,"outside window or wrong witness");
  demand(typeof r.signature==="string"&&r.signature.length===86,"signature format");
  const sig=Buffer.from(r.signature,"base64url");
  demand(sig.toString("base64url")===r.signature&&verify(null,signed(s,k,r.observed),keyInfo(k),sig),"signature");
}
export function validatePair(s,pair,receipts,accepted){
  tuple(s);
  demand(positive(accepted)&&accepted<dueTime(s.target)&&witnessPin(pair)===s.witnesses&&
    Array.isArray(receipts)&&receipts.length===2,"late or incomplete pair");
  for(const i of [0,1])validate(s,pair[i],receipts[i],accepted);
}

// Passing a clock is for historical tests only. Never accept a client timestamp as observation time.
// The UNIQUE key deliberately excludes route, signer set, seal and beacon round.
export function observer(db,series,pair,index,privateKey,clock=Date.now){
  const keys=globalThis.structuredClone(pair);
  const pin=witnessPin(keys),k=keys[index];
  demand(label(series)&&(index===0||index===1)&&privateKey.type==="private"&&
    createPublicKey(privateKey).equals(keyInfo(k)),"observer identity");
  db.exec(`PRAGMA busy_timeout=2000; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS seal_log(series TEXT NOT NULL,n INTEGER NOT NULL,
    binding TEXT NOT NULL,observed INTEGER NOT NULL,receipt TEXT NOT NULL, PRIMARY KEY(series,n));`);
  return input=>{
    const s=globalThis.structuredClone(input);
    const binding=hash(tuple(s));
    demand(s.series===series&&s.witnesses===pin,"untrusted series or witness pair");
    db.exec("BEGIN IMMEDIATE");
    try{
      const prior=db.prepare("SELECT * FROM seal_log WHERE series=? AND n=?").get(series,s.round);
      const now=clock();
      demand(positive(now)&&now>=s.sealed,"clock");
      let receipt;
      if(prior){
        demand(prior.binding===binding,"conflicting seal");
        receipt=JSON.parse(prior.receipt);
        validate(s,k,receipt,now);
      }else{
        const last=db.prepare("SELECT MAX(observed) AS high FROM seal_log").get().high;
        demand(now>=last&&now<dueTime(s.target),"missed window or clock regression");
        receipt={operator:k.operator,observed:now,signature:sign(null,signed(s,k,now),privateKey).toString("base64url")};
        db.prepare("INSERT INTO seal_log VALUES(?,?,?,?,?)").run(series,s.round,binding,now,JSON.stringify(receipt));
        const end=clock();
        demand(positive(end)&&end>=now&&end<dueTime(s.target),"write window");
      }
      db.exec("COMMIT");
      return receipt;
    }catch(e){if(db.isTransaction)db.exec("ROLLBACK");throw e;}
  };
}
