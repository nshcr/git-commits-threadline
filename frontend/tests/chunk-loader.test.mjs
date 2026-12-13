import assert from 'node:assert/strict';
import test from 'node:test';
import { ChunkLoader } from '../src/chunk-loader.ts';

const chunks = Array.from({ length: 5 }, (_, index) => ({ index, file: String(index), commit_count: 1 }));

test('concurrent readers share requests and deliver chunks in order', async t => {
  const pending = new Map();
  t.mock.method(globalThis, 'fetch', url => new Promise(resolve => {
    assert.ok(!pending.has(url));
    pending.set(url, () => resolve(Response.json({ commits: [Number(url.slice(5))] })));
  }));
  const loader = new ChunkLoader(chunks);
  const snapshot = loader.stream(0, 3);
  const animation = loader.stream(1, 2);
  const first = snapshot.next();
  const second = animation.next();
  assert.equal(pending.size, 3);
  pending.get('data/2')();
  pending.get('data/1')();
  assert.deepEqual((await second).value, [1]);
  pending.get('data/0')();
  assert.deepEqual((await first).value, [0]);
  assert.deepEqual((await snapshot.next()).value, [1]);
  pending.get('data/3')();
  pending.get('data/4')();
  assert.deepEqual(await Array.fromAsync(snapshot), [[2], [3], [4]]);
  assert.deepEqual(await Array.fromAsync(animation), [[2], [3], [4]]);
  assert.equal(pending.size, chunks.length);
});

test('both readers report a failed prefetch at its position', async t => {
  t.mock.method(globalThis, 'fetch', async url => url === 'data/2'
    ? new Response(null, { status: 500 })
    : Response.json({ commits: [Number(url.slice(5))] }));
  const loader = new ChunkLoader(chunks);
  for (const start of [0, 1]) {
    const received = [];
    await assert.rejects(async () => {
      for await (const chunk of loader.stream(start, 3)) received.push(...chunk);
    }, /Failed to load chunk: 2/);
    assert.deepEqual(received, start === 0 ? [0, 1] : [1]);
  }
});
