// Private, single-host, append-only observation index. No balances or admission.
// https://www.sqlite.org/wal.html (local disk, patched SQLite, WAL-aware backups)
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { verifyEvmEntry } from "./evm.mjs";
import { verifyTonEntry } from "./ton.mjs";

const appId=0x44544c4f; // DTLO, dedicated DropIn Tree Lucky observations
const digest=(...parts)=>createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const requireThat=(ok,reason)=>{if(!ok)throw Error("Observation held: "+reason);};
const checkpoint=(network,height,hash,body=null)=>[
  digest(network,height),digest(network,hash),digest(network,hash,body)
];

function verify({kind,order,providers}){
  requireThat(kind==="evm"||kind==="ton","unsupported network family");
  const evm=kind==="evm";
  const row=(evm?verifyEvmEntry:verifyTonEntry)(order,providers);
  requireThat(row.status==="OBSERVED"&&row.creditGranted===false,"unexpected authority");
  const {chainId,blockNumber,blockHash,wallet,recipient,deposited,delivered}=row;
  const network=evm?"eip155:"+chainId:"ton:-239";
  // Always derive the payment identity from verified evidence, never a supplied ID.
  // Ignore the 0x representation and hold the same 32-byte hash on ANY route.
  const payment=evm?row.txHash.slice(2):deposited.hash;
  const claims=evm?[
    digest(network,"nonce",wallet,row.nonce),
    digest(network,"slot",blockNumber,row.transactionIndex),
    digest(network,"log",blockNumber,row.logIndex)
  ]:[
    digest(network,"query",wallet,row.queryId),
    digest(network,"lt",recipient,deposited.lt),
    digest(network,"lt",row.vaultAuthority,delivered.lt),
    digest(network,"notification",row.messageHash),
    digest(network,"delivery",delivered.hash)
  ];
  const pins=evm?[checkpoint(network,blockNumber,blockHash,providers[0].block.transactions)]:
    [deposited,delivered].map(tx=>checkpoint(network,tx.mcSeqno,tx.mcRoot));
  const policy=evm?[order.firstBlock,order.lastBlock,order.minConfirmations,order.executionDelay??null]:
    [order.firstMc,order.lastMc];
  // Stable verified facts and policy. Later provider heads and array order can change.
  const operators=providers.map(p=>p.operator.toLowerCase()).sort();
  return {orderHash:digest(row.orderId),eventHash:digest(row.eventKey),paymentHash:digest(payment),
    evidenceHash:digest("DTLO/1",kind,row,policy,operators,pins),claims,pins};
}

function checkOwner(db){
  const meta=db.prepare(`SELECT application_id AS app,user_version AS version,
    EXISTS(SELECT 1 FROM sqlite_schema) AS occupied FROM pragma_application_id,pragma_user_version`).get();
  const fresh=meta.app===0&&meta.version===0&&!meta.occupied;
  requireThat(fresh||(meta.app===appId&&meta.version===1),"wrong database or schema");
  return fresh;
}
function initialize(db){
  db.exec("PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON");
  checkOwner(db);
  requireThat(db.prepare("PRAGMA journal_mode=WAL").get().journal_mode==="wal","WAL required");
  db.exec("PRAGMA synchronous=FULL; BEGIN IMMEDIATE");
  if(checkOwner(db))db.exec(`
    CREATE TABLE observations(
      order_hash TEXT PRIMARY KEY, event_hash TEXT NOT NULL UNIQUE, payment_hash TEXT NOT NULL UNIQUE,
      evidence_hash TEXT NOT NULL UNIQUE, observed_at INTEGER NOT NULL DEFAULT(unixepoch()),
      status TEXT NOT NULL DEFAULT 'OBSERVED' CHECK(status='OBSERVED'),
      credit_granted INTEGER NOT NULL DEFAULT 0 CHECK(credit_granted=0)
    ) STRICT;
    CREATE TABLE claims(
      claim_hash TEXT PRIMARY KEY, order_hash TEXT NOT NULL REFERENCES observations(order_hash)
    ) STRICT;
    CREATE TABLE checkpoints(
      height_hash TEXT PRIMARY KEY, root_hash TEXT NOT NULL UNIQUE, body_hash TEXT NOT NULL
    ) STRICT;
    PRAGMA application_id=${appId}; PRAGMA user_version=1;
  `);
  db.exec("COMMIT");
}

/**
 * INPUT: use a fixed private local database path shared by all workers on ONE host.
 * Supply {kind:"evm"|"ton", order, providers} as trusted plain snapshots only.
 * The server must issue the order, pin its custody route, bind the payment and
 * authenticate both independent providers. The verifiers check normalized facts,
 * not operators' identities, RPC provenance or signatures. No public request body.
 * No preverified object or callback is accepted. Keep original proofs separately.
 * This index only covers routes recorded here. It cannot authorize entry, settle,
 * release funds or enforce order uniqueness against a separate database.
 */
export function openObservationLedger(localPath){
  requireThat(typeof localPath==="string"&&localPath.trim()&&localPath!==":memory:"&&
    !/^file:/i.test(localPath),"dedicated file required");
  const db=new DatabaseSync(localPath);
  try{
    initialize(db);
    const prior=db.prepare(`SELECT order_hash,event_hash,payment_hash,evidence_hash FROM observations
      WHERE order_hash=? OR event_hash=? OR payment_hash=?`);
    const insert=db.prepare(`INSERT INTO observations(order_hash,event_hash,payment_hash,evidence_hash)
      VALUES(?,?,?,?)`);
    const getPin=db.prepare("SELECT * FROM checkpoints WHERE height_hash=? OR root_hash=?");
    const setPin=db.prepare("INSERT INTO checkpoints VALUES(?,?,?)");
    const getClaim=db.prepare("SELECT order_hash FROM claims WHERE claim_hash=?");
    const setClaim=db.prepare("INSERT INTO claims VALUES(?,?)");
    const count=db.prepare("SELECT count(*) AS n FROM observations");
    function append({orderHash,eventHash,paymentHash,evidenceHash,claims,pins}){
      const matches=prior.all(orderHash,eventHash,paymentHash),replayed=matches.length>0;
      if(replayed){
        const [prev]=matches;
        requireThat(matches.length===1&&prev.order_hash===orderHash&&prev.event_hash===eventHash&&
          prev.payment_hash===paymentHash&&prev.evidence_hash===evidenceHash,"order, event or payment conflict");
      }else insert.run(orderHash,eventHash,paymentHash,evidenceHash);
      for(const [height,root,body] of pins){
        const found=getPin.all(height,root);
        if(!replayed&&!found.length)setPin.run(height,root,body);
        else requireThat(found.length===1&&found[0].height_hash===height&&
          found[0].root_hash===root&&found[0].body_hash===body,"checkpoint conflict");
      }
      for(const claim of claims){
        const found=getClaim.get(claim);
        if(replayed)requireThat(found?.order_hash===orderHash,"missing prior claim");
        else{
          requireThat(!found,"duplicate payment coordinate");
          setClaim.run(claim,orderHash);
        }
      }
      return Object.freeze({status:"OBSERVED",creditGranted:false,replayed,evidenceHash});
    }
    function recordBatch(items){
      requireThat(Array.isArray(items)&&items.length>0,"nonempty evidence batch required");
      // Re-verify even apparent retries, before acquiring SQLite's writer lock.
      const verified=Array.from(items,verify);
      db.exec("BEGIN IMMEDIATE");
      try{
        const outcomes=verified.map(append);
        db.exec("COMMIT");
        return Object.freeze(outcomes);
      }catch(error){
        if(db.isTransaction)db.exec("ROLLBACK");
        throw error;
      }
    }
    return Object.freeze({record:item=>recordBatch([item])[0],recordBatch,
      count:()=>count.get().n,close:()=>db.close()});
  }catch(error){
    db.close();
    throw error;
  }
}
