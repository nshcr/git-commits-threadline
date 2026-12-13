import assert from 'node:assert/strict';
import test from 'node:test';
import { buildOverview, createOverview } from '../src/overview.ts';

const node = (index, colors, selected = false) => ({
  index, colors, color: colors[0], radius: 2.5, selected,
});
const edge = (source, target, branch_color) => ({ source, target, branch_color });

test('overview keeps dimmed edges behind matches and groups strokes by color', () => {
  const a = node(0, ['#112233']), b = node(1, ['#112233']), c = node(2, ['#ff9900'], true);
  const links = [
    edge(a, c, '#123456'), edge(a, b, '#123456'),
    edge(c, b, '#abcdef'), edge(b, c, '#123456'),
  ];
  const { edges } = buildOverview([a, b, c], links, n => n.selected);
  const records = Array.from({ length: 4 }, (_, i) => [...edges.subarray(i * 6, i * 6 + 6)]);
  assert.deepEqual(records.map(r => r.slice(0, 3)), [
    [0, 1, 0x123456], [0, 2, 0x123456], [1, 2, 0x123456], [2, 1, 0xabcdef],
  ]);
  assert.deepEqual(records.map(r => Math.round(r[3] * 100)), [5, 35, 35, 35]);
  assert.equal(records[1][4], records[2][4]);
  assert.ok(records[0][4] < records[1][4] && records[2][4] < records[3][4]);
});

test('overview retains every coauthor sector and root or tip in draw order', () => {
  const a = node(0, ['#000001', '#112233', '#ffffff'], true);
  const b = node(1, ['#ff0000']);
  a.is_root = b.is_main_tip = true;
  const { fills, special } = buildOverview([a, b], [], n => n.selected);
  assert.equal(fills.length, 24);
  assert.equal(fills[0], 1);
  assert.equal(Math.round(fills[3] * 100), 8);
  for (let i = 0; i < 3; i++) {
    const j = (i + 1) * 6;
    assert.equal(fills[j], 0);
    assert.equal(fills[j + 1], a.radius);
    assert.equal(fills[j + 2], Number.parseInt(a.colors[i].slice(1), 16));
    assert.equal(fills[j + 3], 1);
    assert.ok(Math.abs(fills[j + 4] - i / 3) < 1e-6);
    assert.ok(Math.abs(fills[j + 5] - (i + 1) / 3) < 1e-6);
  }
  assert.deepEqual(special, [a, b]);
  assert.equal(buildOverview([a, b], [], null).fills[3], 1);
});

test('software WebGL falls back before allocating scene resources', t => {
  const gl = {
    getContextAttributes: () => ({ antialias: true }),
    getExtension: name => name === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL: 42 } : null,
    getParameter: () => 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)',
  };
  t.after(() => { delete globalThis.document; });
  globalThis.document = { createElement: () => ({ getContext: () => gl }) };
  assert.equal(createOverview({}, () => {}), null);
});
