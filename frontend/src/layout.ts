import * as d3 from 'd3';
import { createLargeGraphCharge } from './charge.ts';
import type { SimLink, SimNode } from './types';

type Point = d3.SimulationNodeDatum;
type Edge = d3.SimulationLinkDatum<Point>;
type Position = { index: number; x: number; y: number };
type Frame = {
  state: Float64Array<ArrayBuffer>;
  alpha: number;
  seed: number;
};
export interface LayoutRequest extends Frame {
  count: number;
  edges?: Uint32Array<ArrayBuffer>;
  width: number;
  height: number;
  moves: Position[];
  pinned?: Position;
}

const largeThreshold = 10000;
const stride = 4; // x, y, vx, vy, including velocity for lossless local fallback

function store(state: Float64Array, nodes: Point[], start: number) {
  for (let i = start; i < nodes.length; i++) {
    const node = nodes[i];
    state[i * stride] = node.x!;
    state[i * stride + 1] = node.y!;
    state[i * stride + 2] = node.vx ?? 0;
    state[i * stride + 3] = node.vy ?? 0;
  }
}

function createEngine(links: Edge[]) {
  // D3's default LCG, with transferable state for axis jitter at handoff.
  const rng = { seed: 1 };
  const center = d3.forceCenter().strength(0.005);
  const simulation = d3.forceSimulation<Point>([]).stop()
    .randomSource(() => (rng.seed = (rng.seed * 1664525 + 1013904223) >>> 0) / 4294967296)
    .force('link', d3.forceLink(links).distance(25).strength(0.5))
    .force('charge', d3.forceManyBody().strength(-80).theta(0.9).distanceMax(250))
    .force('center', center)
    .alphaDecay(0.03).velocityDecay(0.35).alpha(0);

  let limit = 500;
  function bind(nodes: Point[]) {
    // Node counts only increase over an engine's lifetime.
    const n = nodes.length;
    if (n > limit) {
      if (n > largeThreshold) {
        simulation.force('charge', createLargeGraphCharge());
        limit = Infinity;
      } else if (n > 5000) {
        simulation.force('charge', d3.forceManyBody().strength(-12).distanceMax(100).theta(1.2));
        limit = largeThreshold;
      } else if (n > 2000) {
        simulation.force('charge', d3.forceManyBody().strength(-20).distanceMax(120).theta(1));
        limit = 5000;
      } else {
        simulation.force('charge', d3.forceManyBody().strength(-35).distanceMax(150));
        limit = 2000;
      }
    }
    simulation.nodes(nodes);
  }
  function advance(count: number) {
    simulation.tick(count < 1000 ? 4 : count < 5000 ? 3 : count < 15000 ? 2 : 1);
  }
  return { simulation, center, rng, bind, advance };
}

function move(node: Point, position: Position) {
  node.x = position.x;
  node.y = position.y;
  node.vx = node.vy = 0;
}

// Only the numeric layout lives in the worker. Commit metadata, the DOM and
// the canvas stay on the main thread, even when the graph grows during replay.
export function createWorkerStep() {
  const nodes: Point[] = [];
  const links: Edge[] = [];
  const engine = createEngine(links);
  let previousPin: Point | undefined;
  return ({ state, count, edges, width, height, moves, pinned, alpha, seed }: LayoutRequest): Frame => {
    if (previousPin) {
      previousPin.fx = previousPin.fy = null;
      previousPin = undefined;
    }
    if (count > nodes.length) {
      for (let i = nodes.length * stride; i < count * stride; i += stride) {
        nodes.push({ x: state[i], y: state[i + 1], vx: state[i + 2], vy: state[i + 3] });
      }
      if (edges) {
        for (let i = 0; i < edges.length; i += 2) {
          links.push({ source: nodes[edges[i]], target: nodes[edges[i + 1]] });
        }
      }
      engine.bind(nodes);
    }
    for (const pos of moves) move(nodes[pos.index], pos);
    if (pinned) {
      previousPin = nodes[pinned.index];
      previousPin.fx = pinned.x;
      previousPin.fy = pinned.y;
    }
    engine.center.x(width / 2).y(height / 2);
    engine.simulation.alpha(alpha);
    engine.rng.seed = seed;
    engine.advance(count);
    store(state, nodes, 0);
    return { state, alpha: engine.simulation.alpha(), seed: engine.rng.seed };
  };
}

export class ForceLayout {
  private nodes: SimNode[];
  private links: SimLink[];
  private engine: ReturnType<typeof createEngine>;
  private requestRender: () => void;
  private createWorker: () => Worker | null;
  private worker: Worker | null = null;
  private unavailable = false;
  private busy = false;
  private reheated = false;
  private sentNodes = 0;
  private sentLinks = 0;
  private state = new Float64Array(0);
  private moves = new Map<number, Position>();
  private pinned?: Position;

  constructor(nodes: SimNode[], links: SimLink[], requestRender: () => void, createWorker: () => Worker | null) {
    this.nodes = nodes;
    this.links = links;
    this.engine = createEngine(links);
    this.requestRender = requestRender;
    this.createWorker = createWorker;
  }

  get alpha() { return this.engine.simulation.alpha(); }
  get moving() { return this.alpha >= this.engine.simulation.alphaMin(); }

  resize(width: number, height: number) {
    this.engine.center.x(width / 2).y(height / 2);
  }

  reheat(alpha: number) {
    this.engine.simulation.alpha(alpha);
    this.reheated = true;
  }

  flush() {
    if (this.nodes.length > largeThreshold && !this.worker && !this.unavailable) {
      try {
        const worker = this.createWorker();
        if (worker) {
          this.worker = worker;
          worker.onmessage = ({ data }: MessageEvent<Frame>) => {
            if (worker !== this.worker) return;
            this.receive(data);
          };
          worker.onerror = worker.onmessageerror = (event: Event) => {
            if (worker !== this.worker) return;
            event.preventDefault();
            this.fallback();
          };
        } else this.unavailable = true;
      } catch {
        this.unavailable = true;
      }
    }
    if (!this.worker) this.engine.bind(this.nodes);
    this.reheat(Math.min(0.12, this.alpha + 0.04));
  }

  pin(index: number, x: number, y: number) {
    const node = this.nodes[index];
    this.pinned = { index, x, y };
    node.fx = x;
    node.fy = y;
    move(node, this.pinned);
    if (this.worker) this.moves.set(index, this.pinned);
  }

  release() {
    if (!this.pinned) return;
    const node = this.nodes[this.pinned.index];
    node.fx = node.fy = null;
    this.pinned = undefined;
  }

  // A local tick needs another animation frame. Remote ticks wake the canvas
  // on completion, so slow layouts never queue work or poll while idle.
  tick(): boolean {
    if (!this.nodes.length || !this.moving || this.busy) return false;
    if (!this.worker) {
      this.engine.advance(this.nodes.length);
      return this.moving;
    }
    const count = this.nodes.length;
    if (this.state.length < count * stride) {
      this.state = new Float64Array(Math.max(count * stride, 2 * this.state.length));
    }
    store(this.state, this.nodes, this.sentNodes);
    let edges: Uint32Array<ArrayBuffer> | undefined;
    if (this.sentLinks < this.links.length) {
      edges = new Uint32Array((this.links.length - this.sentLinks) * 2);
      for (let i = this.sentLinks, j = 0; i < this.links.length; i++) {
        const link = this.links[i];
        edges[j++] = link.source.index!;
        edges[j++] = link.target.index!;
      }
    }
    const request: LayoutRequest = {
      state: this.state, count, edges, alpha: this.alpha, seed: this.engine.rng.seed,
      width: this.engine.center.x() * 2, height: this.engine.center.y() * 2,
      moves: [...this.moves.values()], pinned: this.pinned,
    };
    this.sentNodes = count;
    this.sentLinks = this.links.length;
    this.moves.clear();
    this.busy = true;
    this.reheated = false;
    try {
      this.worker.postMessage(request, edges ? [this.state.buffer, edges.buffer] : [this.state.buffer]);
    } catch {
      this.fallback();
    }
    return false;
  }

  private receive({ state, alpha, seed }: Frame) {
    this.busy = false;
    this.state = state;
    this.engine.rng.seed = seed;
    if (!this.reheated) this.engine.simulation.alpha(alpha);
    for (let i = 0; i < this.sentNodes; i++) {
      const node = this.nodes[i];
      node.x = state[i * stride];
      node.y = state[i * stride + 1];
      node.vx = state[i * stride + 2];
      node.vy = state[i * stride + 3];
    }
    // A pointer gesture may have started and ended while this step ran.
    for (const pos of this.moves.values()) move(this.nodes[pos.index], pos);
    this.requestRender();
  }

  private stopWorker() {
    this.worker?.terminate();
    this.worker = null;
    this.busy = false;
    this.sentNodes = this.sentLinks = 0;
    this.state = new Float64Array(0);
    this.moves.clear();
  }

  private fallback() {
    this.stopWorker();
    this.unavailable = true;
    this.engine.bind(this.nodes);
    this.requestRender();
  }

  reset() {
    this.stopWorker();
    this.pinned = undefined;
    const { center } = this.engine;
    this.engine = createEngine(this.links);
    this.engine.center.x(center.x()).y(center.y());
  }
}
