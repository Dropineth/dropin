// Isolated read-only evidence intake. No balances, admission or payout authority.
import { verifyFinalizedSplit } from "./payout-read.mjs";
import { createHash } from "node:crypto";
import { MAINNET_GENESIS, readFinalizedEntry } from "./mainnet-read.mjs";

const hash=x=>createHash("sha256").update(x,"utf8").digest("hex");
export async function observeOnce(db,expected,providers){
  const event=await readFinalizedEntry(expected,providers);
  const orderHash=hash(event.orderId);
  const signatureHash=hash(MAINNET_GENESIS+":"+event.txId);
  const evidenceHash=hash(JSON.stringify(event));
  db.exec(`CREATE TABLE IF NOT EXISTS tl_evidence(
    order_hash TEXT PRIMARY KEY, signature_hash TEXT NOT NULL UNIQUE,
    evidence_hash TEXT NOT NULL, checkpoint_slot INTEGER NOT NULL
  ); BEGIN IMMEDIATE`);
  try{
    const prior=db.prepare("SELECT * FROM tl_evidence WHERE order_hash=? OR signature_hash=?")
      .all(orderHash,signatureHash);
    if(prior.length && (prior.length!==1 || prior[0].order_hash!==orderHash ||
        prior[0].signature_hash!==signatureHash || prior[0].evidence_hash!==evidenceHash)){
      throw Error("Conflicting finalized evidence, hold for reconciliation");
    }
    if(!prior.length)db.prepare("INSERT INTO tl_evidence VALUES(?,?,?,?)")
      .run(orderHash,signatureHash,evidenceHash,event.slot);
    db.exec("COMMIT");
    return {status:prior.length?"REPLAY":"OBSERVED",evidenceHash,creditGranted:false};
  }catch(error){
    db.exec("ROLLBACK");
    throw error;
  }
}

// Hash and record all three evidence lines together or none. The inputs are observations
// of a submitted transaction, not an instruction to sign, credit an account or disburse.
export function observeSplitOnce(db,approved,pair){
  const result=verifyFinalizedSplit(approved,pair);
  const round=result.roundNo;
  const signature=hash(MAINNET_GENESIS+":"+result.txId);
  const evidence=hash(JSON.stringify(result));
  db.exec(`CREATE TABLE IF NOT EXISTS tl_split_evidence(
    round INTEGER NOT NULL, signature_hash TEXT NOT NULL, ix INTEGER NOT NULL,
    evidence_hash TEXT NOT NULL, purpose TEXT NOT NULL, atoms TEXT NOT NULL,
    PRIMARY KEY(round,ix),UNIQUE(signature_hash,ix)
  );BEGIN IMMEDIATE`);
  try{
    const old=db.prepare("SELECT * FROM tl_split_evidence WHERE round=? OR signature_hash=? ORDER BY ix").all(round,signature);
    if(old.length && (old.length!==3 || old.some((a,i)=>a.round!==round || a.ix!==i ||
       a.signature_hash!==signature || a.evidence_hash!==evidence ||
       a.atoms!==result.postings[i].atoms || a.purpose!==result.postings[i].purpose))){
      throw Error("Split conflict, manual reconciliation required");
    }
    if(!old.length){
      const insert=db.prepare("INSERT INTO tl_split_evidence VALUES(?,?,?,?,?,?)");
      for(const leg of result.postings)
        insert.run(round,signature,leg.instructionIndex,evidence,leg.purpose,leg.atoms);
    }
    db.exec("COMMIT");
    return {status:old.length?"REPLAY":"OBSERVED",evidence,creditGranted:false};
  }catch(error){
    db.exec("ROLLBACK");
    throw error;
  }
}
