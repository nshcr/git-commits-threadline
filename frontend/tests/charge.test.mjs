import assert from 'node:assert/strict';
import test from 'node:test';
import { forceManyBody } from 'd3';
import { createLargeGraphCharge } from '../src/charge.ts';

function randomSource(seed) {
  return () => (seed = seed * 16807 % 2147483647) / 2147483647;
}

function compare(positions, charge = createLargeGraphCharge()) {
  const nodes = positions.map(([x, y], index) => ({ x, y, index, vx: 0, vy: 0 }));
  const actual = structuredClone(nodes);
  const reference = forceManyBody().strength(-6).distanceMax(60).theta(1.5);
  const expectedRandom = randomSource(1), actualRandom = randomSource(1);
  reference.initialize(nodes, expectedRandom);
  charge.initialize(actual, actualRandom);
  for (const alpha of [0.3, 0.21, 0.1, 0.001]) {
    reference(alpha);
    charge(alpha);
    assert.deepEqual(actual, nodes);
    assert.equal(actualRandom(), expectedRandom());
    for (const group of [nodes, actual]) {
      for (const node of group) {
        node.x += node.vx;
        node.y += node.vy;
      }
    }
  }
}

test('matches D3 across multiple ticks of a large graph', () => {
  const random = randomSource(72);
  compare(Array.from({ length: 12000 }, () => [random() * 2500 - 900, random() * 1200 - 600]));
});

test('preserves self exclusion, overlapping nodes, axis jitter and cutoff', () => {
  compare([]);
  compare([[1, 1]]);
  compare([[0, 0], [0, 0], [0, 0], [0, 1], [0, 60], [1, 0], [-60, 0], [0.01, 0.01]]);
  compare([[0, 0], [1e-10, 1e-10], [1, 1], [0, 0]]);
  // Distinct points whose squared separation underflows still need axis jitter.
  compare([[0, 0], [1e-170, 0]]);
});

test('reuses the tree across changes in size, density and quadrant boundaries', () => {
  const charge = createLargeGraphCharge();
  const random = randomSource(935);
  compare([[0, 0], [0, 0]], charge);
  const cluster = Array.from({ length: 1500 }, () => [random() - 1, random() - 1]);
  compare([[-512, -512], [512, 512], [0, 0], [0, -512], ...cluster], charge);
  compare([[0, 0], [1, 0], [1 + Number.EPSILON, 0], [1, 0]], charge);
});
