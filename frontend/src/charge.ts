/*! Barnes–Hut force adapted from d3-force and d3-quadtree (ISC).
Copyright 2010-2026 Mike Bostock

Permission to use, copy, modify, and/or distribute this software for any purpose
with or without fee is hereby granted, provided that the above copyright notice
and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.
*/
import type { SimulationNodeDatum } from 'd3';

// Same Barnes–Hut parameters as forceManyBody for histories above 10,000 commits.
// Build the tree directly in depth-first order. Each point can then skip whole
// subtrees without allocating a visit stack or temporary quadrant objects.
const strength = -6;
const maxDistance2 = 60 * 60;
const theta2 = 1.5 * 1.5;
const stride = 5; // center x, center y, total charge, width² / theta², end offset

export function createLargeGraphCharge() {
  let nodes: SimulationNodeDatum[];
  let random: () => number;
  let cells = new Float64Array(0);
  let end = 0;

  // Each point belongs to one linked list. Repartition it into four lists
  // at each level, retaining only the four head indices per recursion frame.
  let siblings = new Int32Array(0);
  const heads: number[] = [];

  function pack(first: number, x0: number, y0: number, x1: number, y1: number, offset: number) {
    const start = end;
    end += stride;
    if (end > cells.length) {
      const larger = new Float64Array(Math.max(2 * cells.length, nodes.length * 2 * stride));
      larger.set(cells);
      cells = larger;
    }

    // Coincident points form a single leaf, even when the list is long.
    const firstX = nodes[first].x!, firstY = nodes[first].y!;
    let count = 1, j = siblings[first];
    while (j >= 0 && nodes[j].x! === firstX && nodes[j].y! === firstY) {
      count++;
      j = siblings[j];
    }
    if (j < 0) {
      cells[start] = firstX;
      cells[start + 1] = firstY;
      cells[start + 2] = strength * count;
    } else {
      const xm = (x0 + x1) / 2, ym = (y0 + y1) / 2;
      heads[offset] = heads[offset + 1] = heads[offset + 2] = heads[offset + 3] = -1;
      for (let i = first; i >= 0;) {
        const quadrant = offset + Number(nodes[i].x! >= xm) + 2 * Number(nodes[i].y! >= ym);
        const following = siblings[i];
        siblings[i] = heads[quadrant];
        heads[quadrant] = i;
        i = following;
      }
      // Preserve D3's quadrant order for both summation and subsequent jitter.
      let x = 0, y = 0, weight = 0;
      for (let q = 0; q < 4; q++) {
        const child = heads[offset + q];
        if (child < 0) continue;
        const index = end;
        const right = q & 1, bottom = q & 2;
        pack(child, right ? xm : x0, bottom ? ym : y0, right ? x1 : xm, bottom ? y1 : ym, offset + 4);
        const mass = -cells[index + 2];
        weight += mass;
        x += mass * cells[index];
        y += mass * cells[index + 1];
      }
      cells[start] = x / weight;
      cells[start + 1] = y / weight;
      cells[start + 2] = -weight;
    }
    const width = x1 - x0;
    cells[start + 3] = width * width / theta2;
    cells[start + 4] = end;
  }

  function force(alpha: number) {
    if (!nodes.length) return;

    if (siblings.length < nodes.length) {
      siblings = new Int32Array(Math.max(nodes.length, siblings.length * 2));
    }
    let first = -1;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < nodes.length; ++i) {
      const node = nodes[i];
      const x = node.x!, y = node.y!;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      siblings[i] = first;
      first = i;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    }
    if (first < 0) return;
    // d3.quadtree.addAll starts at the integer minima and doubles the
    // half-open square until it includes both maxima.
    x0 = Math.floor(x0);
    y0 = Math.floor(y0);
    let width = 1;
    while (x1 >= x0 + width || y1 >= y0 + width) width *= 2;
    end = 0;
    pack(first, x0, y0, x0 + width, y0 + width, 0);

    for (const node of nodes) {
      const px = node.x!, py = node.y!;
      if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
      let vx = node.vx!, vy = node.vy!;
      for (let i = 0; i < end;) {
        let x = cells[i] - px;
        let y = cells[i + 1] - py;
        let distance2 = x * x + y * y;
        const next = cells[i + 4];
        const approximate = cells[i + 3] < distance2;
        if (!approximate && next !== i + stride) {
          // Descend into the first child. All descendants precede the next sibling.
          i += stride;
          continue;
        }
        const charge = cells[i + 2];
        i = next;
        if (distance2 >= maxDistance2) continue;

        // A coincident leaf includes the point itself. Preserve D3's jitter
        // sequence and arithmetic order, even for a chain of duplicates.
        const peers = charge / strength - Number(x === 0 && y === 0);
        if (!peers) continue;
        if (x === 0) {
          x = (random() - 0.5) * 1e-6;
          distance2 += x * x;
        }
        if (y === 0) {
          y = (random() - 0.5) * 1e-6;
          distance2 += y * y;
        }
        if (distance2 < 1) distance2 = Math.sqrt(distance2);
        if (approximate) {
          vx += x * charge * alpha / distance2;
          vy += y * charge * alpha / distance2;
        } else {
          const factor = strength * alpha / distance2;
          for (let j = 0; j < peers; j++) {
            vx += x * factor;
            vy += y * factor;
          }
        }
      }
      node.vx = vx;
      node.vy = vy;
    }
  }

  force.initialize = (points: SimulationNodeDatum[], rng: () => number) => {
    nodes = points;
    random = rng;
  };
  return force;
}
