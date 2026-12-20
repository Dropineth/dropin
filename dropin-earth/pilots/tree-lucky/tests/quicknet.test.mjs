import {Buffer} from "node:buffer";
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chain, verifyBeacon, getBeacon, roundAfter } from '../lib/lucky/quicknet.mjs';
import early from './fixtures/42.json' with { type: 'json' };
import later from './fixtures/27000000.json' with { type: 'json' };

for (const vector of [early, later]) {
  test('Official v1 and v2, verified randomness for round ' + vector.round, () => {
    const { round, signature, randomness } = vector;
    assert.equal(verifyBeacon(vector, round), randomness);
    assert.equal(verifyBeacon({ round, signature }, round), randomness);
    assert.equal(createHash('sha256').update(Buffer.from(signature, 'hex')).digest('hex'), randomness);
  });
}
test('Reject a different round and signature re-labeled with another round', () => {
  assert.throws(() => verifyBeacon(early, later.round), /Wrong beacon round/);
  assert.throws(() => verifyBeacon({ ...early, round: later.round }, later.round), /Invalid beacon signature/);
});
test('Reject an inconsistent randomness field, malformed signatures and wrong parameters', () => {
  assert.throws(() => verifyBeacon({ ...early, randomness: later.randomness }, 42), /Inconsistent/);
  assert.throws(() => verifyBeacon({ ...early, randomness: null }, 42), /Inconsistent/);
  for (const signature of [null, '00', 'x'.repeat(96), '00'.repeat(48)]) {
    assert.throws(() => verifyBeacon({ ...early, signature }, 42));
  }
  for (const key of Object.keys(chain)) {
    assert.throws(() => verifyBeacon({ ...early, [key]: 'other' }, 42), /parameters/);
  }
  assert.ok(Object.isFrozen(chain));
});
test('Round boundaries are strictly after the supplied time, including exactly at genesis', () => {
  const g = 1692803367000;
  assert.equal(roundAfter(g - 1), 1);
  assert.equal(roundAfter(g), 2);
  assert.equal(roundAfter(g + 2999), 2);
  assert.equal(roundAfter(g + 3000), 3);
  assert.equal(roundAfter(1692803490000 - 1), 42);
  assert.equal(roundAfter(1692803490000), 43);
  assert.equal(roundAfter(g + (later.round - 1) * 3000 - 1), later.round);
  assert.throws(() => roundAfter(NaN));
  assert.throws(() => roundAfter('1692803490000'));
});
test('Prohibit latest, zero, unsafe and malformed rounds before any network use', async t => {
  const mock = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected network'); });
  for (const round of ['latest', 0, NaN, '42', null, 1.5, 2 ** 53, -1]) {
    await assert.rejects(getBeacon(round), RangeError);
    assert.throws(() => verifyBeacon(early, round), RangeError);
  }
  assert.equal(mock.mock.callCount(), 0);
});
test('An unavailable relay can only switch to another fixed relay on the same chain and round', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls.push([url, opts.redirect]);
    if (calls.length === 1) return new globalThis.Response('not ready', { status: 404 });
    return globalThis.Response.json({ round: 42, signature: early.signature });
  });
  assert.deepEqual(await getBeacon(42), early);
  assert.deepEqual(calls, ['api', 'api2'].map(host => [
    'https://' + host + '.drand.sh/v2/chains/' + chain.chain_hash + '/rounds/42', 'error',
  ]));
});
test('Network, parse, body-size, round and signature failures all remain pending', async t => {
  let relay;
  t.mock.method(globalThis, 'fetch', async () => relay());
  for (relay of [
    () => { throw new TypeError('offline'); },
    () => new globalThis.Response('unpublished', { status: 404 }),
    () => new globalThis.Response('invalid'),
    () => new globalThis.Response(JSON.stringify(early) + ' '.repeat(2048)),
    () => globalThis.Response.json(later),
    () => globalThis.Response.json({ ...later, round: 42 }),
    () => globalThis.Response.json({ ...early, randomness: later.randomness }),
  ]) {
    await assert.rejects(getBeacon(42), { code: 'BEACON_PENDING', round: 42 });
  }
});
