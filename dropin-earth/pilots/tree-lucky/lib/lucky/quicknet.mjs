/**
 * DropIn • drand Quicknet • verified public randomness only.
 * The caller persists the roster and round before the future beacon exists.
 * No server-selected key, latest beacon, alternate round or local entropy.
 */
import { bls12_381 } from '@noble/curves/bls12-381.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

// https://api.drand.sh/v2/beacons/quicknet/info
export const chain = Object.freeze({
  beacon_id: 'quicknet',
  chain_hash: '52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971',
  scheme: 'bls-unchained-g1-rfc9380',
  public_key: '83cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a',
  genesis_time: 1692803367,
  period: 3,
});
const publicKey = hexToBytes(chain.public_key);
const suite = bls12_381.shortSignatures;
const dst = 'BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_';
const relays = ['https://api.drand.sh', 'https://api2.drand.sh'];
const maxBody = 2048;

function requireRound(round) {
  if (!Number.isSafeInteger(round) || round < 1) throw new RangeError('Invalid beacon round');
}

// Milliseconds since the Unix epoch. The first round is exactly at genesis.
export function roundAfter(ms) {
  if (!Number.isSafeInteger(ms) || ms < 0) throw new RangeError('Invalid timestamp');
  return Math.max(1, 2 + Math.floor((ms - chain.genesis_time * 1000) / (chain.period * 1000)));
}

/** Accept v2 { round, signature } or v1 { round, signature, randomness }. */
export function verifyBeacon(beacon, expectedRound) {
  requireRound(expectedRound);
  if (!beacon || typeof beacon !== 'object' || Array.isArray(beacon) ||
      beacon.round !== expectedRound) throw new Error('Wrong beacon round');
  for (const field of Object.keys(chain)) {
    if (Object.hasOwn(beacon, field) && beacon[field] !== chain[field]) {
      throw new Error('Wrong Quicknet parameters');
    }
  }
  const { signature, randomness } = beacon;
  if (typeof signature !== 'string' || !/^[a-f\d]{96}$/i.test(signature)) {
    throw new Error('Invalid beacon signature format');
  }
  // drand unchained message = SHA-256(uint64_be(round)).
  const data = new Uint8Array(8);
  new DataView(data.buffer).setBigUint64(0, BigInt(expectedRound), false);
  const message = suite.hash(sha256(data), dst);
  const bytes = hexToBytes(signature);
  if (!suite.verify(bytes, message, publicKey)) throw new Error('Invalid beacon signature');
  const verified = bytesToHex(sha256(bytes));
  if (Object.hasOwn(beacon, 'randomness') &&
      (typeof randomness !== 'string' || randomness.toLowerCase() !== verified)) {
    throw new Error('Inconsistent beacon randomness');
  }
  return verified;
}

async function readBeacon(response) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxBody) {
    await response.body?.cancel();
    throw new Error('Beacon not available');
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(maxBody);
  let offset = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.length > maxBody) {
      await reader.cancel();
      throw new Error('Oversized beacon');
    }
    bytes.set(value, offset);
    offset += value.length;
  }
  return JSON.parse(new globalThis.TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset)));
}

/** Retry only the same round. No result is returned unless BLS verification succeeds. */
export async function getBeacon(round) {
  requireRound(round);
  for (const origin of relays) {
    const controller = new globalThis.AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), 5000);
    try {
      const response = await globalThis.fetch(`${origin}/v2/chains/${chain.chain_hash}/rounds/${round}`, {
        redirect: 'error', signal: controller.signal,
      });
      const payload = await readBeacon(response);
      const randomness = verifyBeacon(payload, round);
      return Object.freeze({ round, signature: payload.signature.toLowerCase(), randomness });
    } catch {
      // Availability and signature failures must never supply random input.
    } finally {
      globalThis.clearTimeout(timer);
    }
  }
  throw Object.assign(new Error(`Waiting for verified Quicknet round ${round}`), {
    code: 'BEACON_PENDING', round,
  });
}
