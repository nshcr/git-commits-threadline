import assert from 'node:assert/strict';
import test from 'node:test';
import { ForceLayout, createWorkerStep } from '../src/layout.ts';

function fixture(count) {
  const nodes = [], links = [];
  function append() {
    const i = nodes.length;
    nodes.push({ index: i, x: i % 137, y: i / 137, vx: 0, vy: 0 });
    if (i) links.push({ source: nodes[i - 1], target: nodes[i] });
  }
  for (let i = 0; i < count; i++) append();
  return { nodes, links, append };
}

class TestWorker {
  step = createWorkerStep();
  postMessage(data, transfer) {
    assert.equal(this.request, undefined, 'only one frame in flight');
    this.request = structuredClone(data, { transfer });
  }
  complete() {
    const data = this.step(this.request);
    this.request = undefined;
    this.onmessage({ data: structuredClone(data, { transfer: [data.state.buffer] }) });
  }
  terminate() { this.stopped = true; }
}

test('worker matches local layout through growth, resize, dragging and fallback', () => {
  const worker = new TestWorker();
  const a = fixture(10000), b = fixture(10000);
  const local = new ForceLayout(a.nodes, a.links, () => {}, () => null);
  let frames = 0;
  const remote = new ForceLayout(b.nodes, b.links, () => frames++, () => worker);
  for (const layout of [local, remote]) {
    layout.resize(1280, 720);
    layout.flush();
    layout.tick();
  }
  assert.equal(worker.request, undefined);
  for (let i = 0; i < 5; i++) {
    if (i < 2) {
      a.append();
      b.append();
      local.flush();
      remote.flush();
    }
    if (i === 2) {
      for (const layout of [local, remote]) {
        layout.resize(800, 600);
        layout.pin(7, 10, 50);
      }
    }
    if (i === 3) {
      local.release();
      remote.release();
    }
    assert.equal(local.tick(), true);
    assert.equal(remote.tick(), false);
    assert.equal(remote.tick(), false);
    assert.equal(worker.request.edges?.length ?? 0, [20000, 2, 0, 0, 0][i]);
    worker.complete();
    assert.equal(frames, i + 1);
    assert.equal(remote.alpha, local.alpha);
    assert.deepEqual(a.nodes, b.nodes);
  }
  remote.tick();
  worker.onerror({ preventDefault() {} });
  assert.ok(worker.stopped);
  remote.tick();
  local.tick();
  assert.deepEqual(a.nodes, b.nodes);
});

test('edits during a tick survive its reply and reset discards late messages', () => {
  const worker = new TestWorker();
  const { nodes, links, append } = fixture(10001);
  let frames = 0;
  const layout = new ForceLayout(nodes, links, () => frames++, () => worker);
  layout.flush();
  layout.tick();
  append();
  layout.flush();
  layout.pin(5, -500, -600);
  layout.reheat(0.1);
  layout.release();
  worker.complete();
  assert.equal(layout.alpha, 0.1);
  assert.equal(nodes[5].x, -500);
  assert.equal(nodes[5].y, -600);
  assert.ok(Number.isFinite(nodes.at(-1).x));
  layout.tick();
  worker.complete();
  assert.ok(Math.abs(nodes[5].x + 500) < 100);
  layout.tick();
  nodes.length = links.length = 0;
  layout.reset();
  assert.ok(worker.stopped);
  append();
  layout.flush();
  worker.complete();
  assert.equal(frames, 2);
  assert.equal(nodes[0].x, 0);
  assert.equal(layout.alpha, 0.04);
});

test('the last synchronous tick invalidates positions before rendering stops', () => {
  const { nodes, links } = fixture(2);
  const layout = new ForceLayout(nodes, links, () => {}, () => null);
  layout.flush();
  layout.reheat(0.001);
  assert.equal(layout.tick(), true);
  assert.equal(layout.moving, false);
  assert.equal(layout.tick(), false);
});
