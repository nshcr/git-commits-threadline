import assert from 'node:assert/strict';
import test from 'node:test';
import { zoomIdentity } from 'd3';
import { GraphRenderer } from '../src/renderer.ts';

test('hit testing tracks motion, zoom, overlap, filters and reset', () => {
  const renderer = new GraphRenderer({
    getContext: () => ({}),
    getBoundingClientRect: () => ({ left: 5, top: 7 }),
  }, () => {});
  renderer.transform = zoomIdentity.translate(10, 20).scale(4);
  const big = { x: 0, y: 0, radius: 12, original_branch: 'feature' };
  const near = { x: 7, y: 0, radius: 3, original_branch: 'main' };
  renderer.nodes = [near, big];
  for (const moving of [true, false]) {
    renderer.highlightFilter = null;
    renderer.positionsChanged(moving);
    assert.equal(renderer.findNodeAtPoint(47, 27), near);
    renderer.highlightFilter = { branches: new Set(['feature']), authors: new Set() };
    assert.equal(renderer.findNodeAtPoint(47, 27), big);
    assert.equal(renderer.findNodeAtPoint(63, 27), null);
  }
  big.x = 100;
  renderer.positionsChanged(true);
  assert.equal(renderer.findNodeAtPoint(459, 27), big);
  const coincident = { ...big };
  renderer.nodes = [big, coincident];
  for (const moving of [true, false]) {
    renderer.positionsChanged(moving);
    assert.equal(renderer.findNodeAtPoint(415, 27), coincident);
  }
  renderer.nodes = [];
  renderer.positionsChanged();
  assert.equal(renderer.findNodeAtPoint(459, 27), null);
});
