// Preview only. A valid signature proves the beacon, not when a roster was published.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { chain, roundAfter, verifyBeacon } from "./quicknet.mjs";

const digest = data => sha256(new globalThis.TextEncoder().encode(JSON.stringify(data)));
export const targetAfter = ms => roundAfter(ms + 6000);
export const dueTime = round => (chain.genesis_time + (round - 1) * chain.period) * 1000;
const rule = "dropin/tree-lucky/v4";
function members(row) {
  const ids = JSON.parse(row.roster);
  if (!Number.isSafeInteger(row.round_no) || row.round_no < 1 ||
      !Number.isSafeInteger(row.sealed) || row.sealed < chain.genesis_time * 1000 ||
      row.beacon_round !== targetAfter(row.sealed) ||
      !Array.isArray(ids) || ids.length !== 100 || new Set(ids).size !== 100 ||
      ids.some(id => typeof id !== "string" || !/^(TR-[A-F0-9]{24}|SAMPLE-[1-9][0-9]*-[1-9][0-9]?)$/.test(id))) {
    throw new Error("Invalid lock");
  }
  return ids;
}
export function commitment(row) {
  return bytesToHex(digest([rule,chain.chain_hash,row.round_no,row.sealed,row.beacon_round,members(row)]));
}
export function snapshot(row) {
  return {rule, network:chain.chain_hash, round:row.round_no, sealed:row.sealed,
    target:row.beacon_round, due:dueTime(row.beacon_round), members:members(row), commitment:commitment(row)};
}
// Exactly two accepted values per seat. Rehash with the next counter only if needed.
export function seatFromBytes(bytes) {
  for (const b of bytes) if (b < 200) return b % 100 + 1;
  return null;
}
export function makeProof(row, beacon) {
  const lock = snapshot(row);
  const randomness = verifyBeacon(beacon,lock.target);
  for (let counter=0; counter<32; counter++) {
    const bytes=digest(["dropin/tree-lucky/pick/v4",lock.commitment,randomness,counter]);
    const winner=seatFromBytes(bytes);
    if (winner !== null) return {...lock, signature:beacon.signature.toLowerCase(),randomness,winner};
  }
  throw new Error("Sampling unavailable");
}
// Pin expectedCommitment to the digest saved at seal to detect replacement.
export function verifyProof(p, expectedCommitment) {
  if (!p || typeof expectedCommitment !== "string" || p.commitment !== expectedCommitment)
    throw new Error("Different lock");
  const row={round_no:p.round,sealed:p.sealed,beacon_round:p.target,roster:JSON.stringify(p.members)};
  const verified=makeProof(row,{round:p.target,signature:p.signature,randomness:p.randomness});
  if (Object.keys(verified).length !== Object.keys(p).length ||
      Object.keys(verified).some(k=>JSON.stringify(verified[k])!==JSON.stringify(p[k])))
    throw new Error("Invalid draw proof");
  return verified.winner;
}
