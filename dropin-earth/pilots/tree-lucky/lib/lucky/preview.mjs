// Offline/private simulation only. No token transfers or payout authority.
// Execute each command list in a single D1 batch or SQLite write transaction.
import { targetAfter, dueTime, makeProof, snapshot } from "./proof.mjs";
export const VERSION="tree-lucky-round-v4";
export const ttl=900000;
const R="tree_lucky_preview_rounds";
const T="tree_lucky_rehearsals";
const next="(SELECT COALESCE(MAX(round_no),0)+1 FROM "+R+" WHERE sealed IS NOT NULL)";
const seats="WITH RECURSIVE slots(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM slots WHERE n<100)";
const open="INSERT INTO "+R+"(round_no) SELECT "+next+" WHERE 1 ON CONFLICT(round_no) DO NOTHING";
export const start="INSERT INTO "+T+"(lookup,order_id,created) VALUES(?,?,?) ON CONFLICT(lookup) DO NOTHING";
export const progress=`SELECT ${next} AS roundNo, COUNT(seat) AS count FROM ${T} WHERE round_no=${next}`;
export const read=`SELECT t.order_id,t.created,t.selected,t.confirmed,t.reversed,t.round_no,t.seat,
 r.sealed,r.winner,r.frozen,r.roster,r.beacon_round,r.proof,(SELECT COUNT(seat) FROM ${T} WHERE round_no=t.round_no) AS count
 FROM ${T} t LEFT JOIN ${R} r ON r.round_no=t.round_no WHERE t.lookup=?`;
const join=`${seats} UPDATE ${T} SET receipt=?,selected=?,confirmed=?,round_no=${next},
 seat=(SELECT MIN(n) FROM slots WHERE NOT EXISTS
   (SELECT 1 FROM ${T} a WHERE a.round_no=${next} AND a.seat=n))
 WHERE lookup=? AND order_id=? AND order_id LIKE 'TR-%' AND receipt IS NULL AND reversed IS NULL
 AND created<=? AND created>? AND (SELECT COUNT(seat) FROM ${T} WHERE round_no=${next})<100`;
const orderList=`(SELECT json_group_array(order_id) FROM
 (SELECT order_id FROM ${T} t WHERE t.round_no=${R}.round_no AND t.seat BETWEEN 1 AND 100
 AND t.confirmed IS NOT NULL AND t.receipt IS NOT NULL AND t.reversed IS NULL ORDER BY t.seat))`;
const seal=`UPDATE ${R} SET sealed=?,beacon_round=?,roster=${orderList}
 WHERE round_no=(SELECT round_no FROM ${T} WHERE lookup=? AND order_id=?)
 AND sealed IS NULL AND winner IS NULL AND frozen IS NULL
 AND (SELECT COUNT(*) FROM ${T} t WHERE t.round_no=${R}.round_no AND t.seat BETWEEN 1 AND 100
      AND t.confirmed IS NOT NULL AND t.receipt IS NOT NULL AND t.reversed IS NULL)=100`;
// Synthetic numbered fixtures exist only inside this private simulation.
// A stale request for round N must never fill N+1. Slot 100 is always left for confirmation.
const fill=`${seats} INSERT INTO ${T}(lookup,order_id,created,receipt,confirmed,round_no,seat)
 SELECT 'fixture.'||r.round_no||'.'||n, 'SAMPLE-'||r.round_no||'-'||n, ?,
 'sample.'||r.round_no||'.'||n, ?, r.round_no,n FROM slots CROSS JOIN ${R} r
 WHERE n<100 AND r.round_no=? AND r.round_no=${next} AND r.sealed IS NULL
 AND NOT EXISTS(SELECT 1 FROM ${T} t WHERE t.round_no=r.round_no AND t.seat=n)`;
// Before sealing, free the slot but retain the receipt tombstone. After sealing,
// preserve membership, the winning seat and original obligation. Never redraw.
const freeze=`UPDATE ${R} SET frozen=? WHERE sealed IS NOT NULL AND frozen IS NULL
 AND round_no=(SELECT round_no FROM ${T} WHERE lookup=? AND order_id=? AND reversed IS NULL)`;
const cancel=`UPDATE ${T} SET reversed=?,seat=NULL WHERE lookup=? AND order_id=? AND reversed IS NULL
 AND order_id LIKE 'TR-%' AND (round_no IS NULL OR round_no IN (SELECT round_no FROM ${R} WHERE sealed IS NULL))`;
export function parseAction(v){
  if(!v||typeof v!=="object"||Array.isArray(v))return null;
  const fields=Object.keys(v).sort().join();
  if(v.action==="fill")return fields==="action,roundNo"&&Number.isSafeInteger(v.roundNo)&&v.roundNo>0?v:null;
  if(!["start","status","rehearse","reverse"].includes(v.action)||typeof v.key!=="string"||!/^[a-f0-9]{64}$/.test(v.key))return null;
  const change=v.action==="rehearse"||v.action==="reverse";
  if(fields!==(change?"action,key,order":"action,key"))return null;
  if(change&&(typeof v.order!=="string"||!/^TR-[0-9A-F]{24}$/.test(v.order)))return null;
  return v;
}
const finish=`UPDATE ${R} SET winner=?,proof=? WHERE round_no=? AND sealed=? AND beacon_round=?
 AND winner IS NULL AND proof IS NULL AND frozen IS NULL AND roster=? AND roster=${orderList}`;
// Only a verified, exactly matching future beacon can complete the locked round.
export function finalizeCommands(row,beacon,now) {
  if(!Number.isSafeInteger(now)||now<dueTime(row.beacon_round))throw Error("Beacon not due");
  const p=makeProof(row,beacon);
  return [[finish,p.winner,JSON.stringify(p),row.round_no,row.sealed,row.beacon_round,row.roster]];
}
export function confirmCommands(key,order,tx,now,random=globalThis.crypto){
  if(!tx||!key||!order||!Number.isSafeInteger(now))throw new Error("Missing preview binding");
  const card=random.getRandomValues(new Uint8Array(1))[0]%4;
  // The cosmetic tree card never selects the winner. The 100th entry only fixes the roster and target.
  return [[open],[join,tx,card,now,key,order,now,now-ttl],[seal,now,targetAfter(now),key,order]];
}
export const fillCommands=(roundNo,now)=>[[open],[fill,now,now,roundNo]];
export const reverseCommands=(key,order,now)=>[[freeze,now,key,order],[cancel,now,key,order]];
export function receipt(row,now){
  if(!row)return null;
  const state=row.round_no==null&&!row.order_id.startsWith("TR-")?"archive":
    row.frozen!=null?"frozen":row.reversed!=null?"reversed":row.sealed!=null?(row.winner==null?"beacon":"drawn"):
    row.confirmed!=null?"waiting":row.created+ttl<=now?"expired":"pending";
  const closed=row.winner!=null && (state==="drawn"||state==="frozen");
  const lock=row.beacon_round!=null?snapshot(row):null;
  const proof=row.proof?JSON.parse(row.proof):null;
  return {version:row.sealed!=null&&!lock?"tree-lucky-round-v3":VERSION,preview:true,lock,proof,currency:"USDT",amount:"1",order:row.order_id,
    state,created:row.created,expires:row.created+ttl,card:row.selected,roundNo:row.round_no,
    count:row.count,seat:row.seat,winner:closed?row.winner:null,sealed:row.sealed,
    simulatedGrossUSDT:closed?(row.seat===row.winner?70:0):null,
    splitUSDT:closed?{prize:70,planting:20,operationsRevenue:10}:null,
    cashReceived:null,paidPrizeUSDT:null,plantingVerified:null,externalRevenue:null,carbonCredits:null};
}
