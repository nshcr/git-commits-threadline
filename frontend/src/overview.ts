import type { ZoomTransform } from 'd3';
import type { SimLink, SimNode } from './types';

type Match = ((node: SimNode) => boolean) | null;
const stride = 6;
const textureWidth = 1024;
const segments = 12;

// One record per edge or author sector. Only the position texture changes
// while a fixed graph settles. RGB fits exactly in a 24-bit float mantissa.
export function buildOverview(nodes: SimNode[], links: SimLink[], match: Match) {
  const colors = new Map<string, number>();
  const rgb = (color: string) => {
    let value = colors.get(color);
    if (value === undefined) {
      if (!/^#[0-9a-f]{6}$/i.test(color)) throw new Error('Unsupported overview color');
      value = Number.parseInt(color.slice(1), 16);
      colors.set(color, value);
    }
    return value;
  };
  const selected = match ? nodes.map(match) : null;
  const special: SimNode[] = [];
  const dim = new Map<string, SimLink[]>(), bright = new Map<string, SimLink[]>();
  for (const link of links) {
    const group = !selected || selected[link.source.index!] || selected[link.target.index!] ? bright : dim;
    let batch = group.get(link.branch_color);
    if (!batch) group.set(link.branch_color, batch = []);
    batch.push(link);
  }

  const edges = new Float32Array(links.length * stride);
  let offset = 0, layer = 0;
  for (const group of [dim, bright]) {
    for (const [color, batch] of group) {
      const value = rgb(color);
      layer++;
      for (const link of batch) {
        edges[offset++] = link.source.index!;
        edges[offset++] = link.target.index!;
        edges[offset++] = value;
        edges[offset++] = group === dim ? 0.05 : 0.35;
        edges[offset++] = layer;
        offset++;
      }
    }
  }

  let sectors = 0, dimSectors = 0;
  for (const node of nodes) {
    if (node.is_root || node.is_main_tip) special.push(node);
    const count = node.colors.length || 1;
    sectors += count;
    if (selected && !selected[node.index!]) dimSectors += count;
  }
  const fills = new Float32Array(sectors * stride);
  let dimOffset = 0, brightOffset = dimSectors * stride;
  for (const node of nodes) {
    const active = !selected || selected[node.index!];
    const count = node.colors.length || 1;
    let i = active ? brightOffset : dimOffset;
    for (let j = 0; j < count; j++) {
      fills[i++] = node.index!;
      fills[i++] = node.radius;
      fills[i++] = rgb(node.colors[j] ?? node.color);
      fills[i++] = active ? 1 : 0.08;
      fills[i++] = j / count;
      fills[i++] = (j + 1) / count;
    }
    if (active) brightOffset = i;
    else dimOffset = i;
  }
  return { edges, fills, special, dimSectors };
}

const vertex = `#version 300 es
layout(location = 0) in vec4 item;
layout(location = 1) in vec2 range;
uniform highp sampler2D positions;
uniform vec4 view; // translation, zoom, device pixel ratio
uniform vec2 viewport;
uniform int pass;
out vec4 paint;

vec2 point(float index) {
  int i = int(index);
  return texelFetch(positions, ivec2(i % ${textureWidth}, i / ${textureWidth}), 0).xy * view.z + view.xy;
}

void main() {
  uint rgb = uint(item.z);
  paint = vec4(vec3((rgb >> 16u) & 255u, (rgb >> 8u) & 255u, rgb & 255u) / 255.0, item.w);
  int id = gl_VertexID;
  vec2 p = point(item.x);
  float depth = 0.0;
  if (pass == 0) {
    vec2 end = point(item.y);
    vec2 delta = end - p;
    vec2 normal = vec2(-delta.y, delta.x) / max(length(delta), 0.000001);
    p = (id < 2 ? p : end) + normal * ((id & 1) == 0 ? -0.5 : 0.5);
    depth = range.x / 32768.0;
  } else {
    bool border = pass == 2;
    float t = float(border ? id / 2 : max(0, id - 1)) / ${segments}.0;
    float angle = (mix(range.x, range.y, t) - 0.25) * 6.28318530718;
    float radius = item.y * view.z;
    if (border) {
      radius += (id & 1) == 0 ? -0.15 : 0.15;
      paint = vec4(1.0, 1.0, 1.0, 0.3 + view.z * 0.5);
      depth = 0.99;
    } else if (id == 0) {
      radius = 0.0;
    }
    p += max(0.0, radius) * vec2(cos(angle), sin(angle));
  }
  vec2 clip = p * view.w / viewport * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, depth, 1.0);
}`;

const fragment = `#version 300 es
precision highp float;
in vec4 paint;
out vec4 color;
void main() {
  color = vec4(paint.rgb * paint.a, paint.a);
}`;

function createProgram(gl: WebGL2RenderingContext) {
  const program = gl.createProgram()!;
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) ?? 'Overview shader link failed');
  }
  gl.useProgram(program);
  return {
    view: gl.getUniformLocation(program, 'view'),
    viewport: gl.getUniformLocation(program, 'viewport'),
    pass: gl.getUniformLocation(program, 'pass'),
  };
}

export function createOverview(canvas: HTMLCanvasElement, onLost: () => void) {
  const layer = document.createElement('canvas');
  const gl = layer.getContext('webgl2', { antialias: true, failIfMajorPerformanceCaveat: true });
  // Multisampling preserves coverage of subpixel dots and narrow borders.
  if (!gl || !gl.getContextAttributes()?.antialias) return null;
  // Chromium can still return SwiftShader with failIfMajorPerformanceCaveat.
  // Software rasterizers are much slower than Canvas on these triangle counts.
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
  if (/swiftshader|llvmpipe|softpipe|software rasterizer|microsoft basic render/i.test(renderer)) return null;
  const uniforms = createProgram(gl);
  const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const edges = gl.createBuffer(), fills = gl.createBuffer();
  const positions = gl.createTexture();
  if (!edges || !fills || !positions) return null;
  gl.bindTexture(gl.TEXTURE_2D, positions);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearDepth(0);
  gl.depthFunc(gl.GREATER);
  for (const location of [0, 1]) {
    gl.enableVertexAttribArray(location);
    gl.vertexAttribDivisor(location, 1);
  }
  layer.id = 'graph-overview';
  layer.setAttribute('aria-hidden', 'true');
  layer.addEventListener('webglcontextlost', onLost, { once: true });
  canvas.before(layer);

  let nodeCount = 0, edgeCount = 0, sectorCount = 0, dimSectors = 0;
  let special: SimNode[] = [];
  let xy = new Float32Array(0);
  let positionsDirty = true;
  const bind = (buffer: WebGLBuffer, start = 0) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, stride * 4, start * stride * 4);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride * 4, start * stride * 4 + 16);
  };

  return {
    layer,
    invalidateStyle() { nodeCount = 0; },
    invalidatePositions() { positionsDirty = true; },
    render(nodes: SimNode[], links: SimLink[], match: Match, transform: ZoomTransform, dpr: number) {
      if (gl.isContextLost()) throw new Error('Lost overview context');
      if (layer.width !== canvas.width || layer.height !== canvas.height) {
        layer.width = canvas.width;
        layer.height = canvas.height;
        if (gl.drawingBufferWidth !== layer.width || gl.drawingBufferHeight !== layer.height) {
          throw new Error('Overview exceeds drawing buffer capacity');
        }
      }
      if (nodeCount !== nodes.length || edgeCount !== links.length) {
        if (nodes.length > textureWidth * maxSize) throw new Error('Overview exceeds texture capacity');
        const scene = buildOverview(nodes, links, match);
        nodeCount = nodes.length;
        edgeCount = links.length;
        sectorCount = scene.fills.length / stride;
        dimSectors = scene.dimSectors;
        special = scene.special;
        gl.bindBuffer(gl.ARRAY_BUFFER, edges);
        gl.bufferData(gl.ARRAY_BUFFER, scene.edges, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, fills);
        gl.bufferData(gl.ARRAY_BUFFER, scene.fills, gl.STATIC_DRAW);
        positionsDirty = true;
      }
      const rows = Math.ceil(nodeCount / textureWidth);
      if (xy.length < rows * textureWidth * 2) {
        xy = new Float32Array(rows * textureWidth * 2);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, textureWidth, rows, 0, gl.RG, gl.FLOAT, null);
        if (gl.getError() !== gl.NO_ERROR) throw new Error('Cannot allocate overview buffers');
      }
      if (positionsDirty) {
        for (let i = 0; i < nodeCount; i++) {
          xy[i * 2] = nodes[i].x!;
          xy[i * 2 + 1] = nodes[i].y!;
        }
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, textureWidth, rows, gl.RG, gl.FLOAT, xy);
        positionsDirty = false;
      }

      layer.hidden = false;
      gl.viewport(0, 0, layer.width, layer.height);
      gl.uniform2f(uniforms.viewport, layer.width, layer.height);
      gl.uniform4f(uniforms.view, transform.x, transform.y, transform.k, dpr);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      // Each color is one translucent path on Canvas. Depth rejects repeated
      // coverage within the same batch, keeping dense crossings translucent.
      if (edgeCount) {
        gl.enable(gl.DEPTH_TEST);
        gl.uniform1i(uniforms.pass, 0);
        bind(edges);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, edgeCount);
      }
      gl.disable(gl.DEPTH_TEST);
      gl.uniform1i(uniforms.pass, 1);
      bind(fills);
      gl.drawArraysInstanced(gl.TRIANGLE_FAN, 0, segments + 2, sectorCount);
      if (transform.k > 0.08 && sectorCount > dimSectors) {
        gl.enable(gl.DEPTH_TEST);
        gl.uniform1i(uniforms.pass, 2);
        bind(fills, dimSectors);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (segments + 1), sectorCount - dimSectors);
      }
      return special;
    },
  };
}
