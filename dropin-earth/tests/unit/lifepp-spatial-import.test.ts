import assert from 'node:assert/strict';
import test from 'node:test';
import { loadSpatialEngine } from '../../apps/web/src/components/life/spatial/load-spatial-engine.ts';

const interrupted = () => Object.assign(new Error('Interrupted script request'), { name: 'ChunkLoadError' });

test('the ordinary path returns the real spatial module', async () => {
  const engine = await loadSpatialEngine(() => true);
  assert.equal(typeof engine.mountSpatialOperations, 'function');
});

test('a transient chunk failure permits one fresh import and one mount', async () => {
  let attempts = 0;
  let mounts = 0;
  const engine = await loadSpatialEngine(() => true, async () => {
    if (++attempts === 1) throw interrupted();
    return { mountSpatialOperations(): never { ++mounts; throw new Error('mount failed'); } };
  });
  assert.throws(() => engine.mountSpatialOperations({} as HTMLElement), /mount failed/);
  assert.equal(attempts, 2);
  assert.equal(mounts, 1);
});

test('a second interruption reaches the existing fallback', async () => {
  let attempts = 0;
  const failure = interrupted();
  await assert.rejects(loadSpatialEngine(() => true, async () => {
    ++attempts;
    throw failure;
  }), error => error === failure);
  assert.equal(attempts, 2);
});

test('leaving a route before a chunk rejection suppresses the retry', async () => {
  let current = true;
  let attempts = 0;
  const pending = loadSpatialEngine(() => current, async () => {
    ++attempts;
    throw interrupted();
  });
  current = false;
  await assert.rejects(pending, { name: 'ChunkLoadError' });
  assert.equal(attempts, 1);
});

test('an engine initialization error never schedules another import', async () => {
  let attempts = 0;
  await assert.rejects(loadSpatialEngine(() => true, async () => {
    ++attempts;
    throw new TypeError('invalid module');
  }), /invalid module/);
  assert.equal(attempts, 1);
});
