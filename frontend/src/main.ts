import '@ui-sdk/web/progress';
import * as d3 from 'd3';
import { AnimationController } from './animation';
import { fetchMeta } from './api';
import { ChunkLoader } from './chunk-loader';
import { getAuthorColorByEmail } from './colors';
import { bindControls } from './controls';
import { ForceGraph } from './graph';
import { DynamicLegend } from './legend';
import { MailmapResolver } from './mailmap';
import { GraphRenderer } from './renderer';
import { Tooltip } from './tooltip';
import type { CommitNode, GraphMeta, SimNode } from './types';

async function main() {
  const mailmapPrefKey = 'legend-mailmap-enabled';
  const canvas = document.getElementById('graph-canvas') as HTMLCanvasElement;
  const tooltipEl = document.getElementById('tooltip') as HTMLDivElement;
  const legendEl = document.getElementById('legend') as HTMLDivElement;
  const backBtn = document.getElementById('back-btn') as HTMLAnchorElement;
  const snapshotDot = document.getElementById('snapshot-dot') as HTMLSpanElement;
  const snapshotLabel = document.getElementById('snapshot-label') as HTMLSpanElement;
  const loadingOverlay = document.getElementById('loading-overlay') as HTMLDivElement;
  const loadingText = document.getElementById('loading-text') as HTMLDivElement;
  const loadingProgress = loadingOverlay.querySelector('ui-progress')!;
  const loadingProgressText = document.getElementById('loading-progress-text') as HTMLDivElement;
  const chunkIndicator = document.getElementById('chunk-indicator') as HTMLDivElement;

  // --- Phase 1: Fetch metadata ---
  loadingText.textContent = 'Loading metadata\u2026';
  const meta: GraphMeta = await fetchMeta();
  const repoDisplayName = getRepoDisplayName(meta);
  document.title = `${ repoDisplayName } - Git Commits Threadline`;

  const chunkLoader = new ChunkLoader(meta.chunks);
  const mailmap = new MailmapResolver(meta.mailmap);
  const storedMailmapPref = localStorage.getItem(mailmapPrefKey);
  const defaultMailmapEnabled = mailmap.hasData();
  const mailmapEnabled = mailmap.hasData()
    ? (storedMailmapPref === null ? defaultMailmapEnabled : storedMailmapPref === '1')
    : false;
  mailmap.setEnabled(mailmapEnabled);

  // --- Setup rendering ---
  const renderer = new GraphRenderer(canvas, requestRender);
  let framePending = false;
  function requestRender() {
    if (framePending) return;
    framePending = true;
    requestAnimationFrame(renderFrame);
  }
  renderer.zoomBehavior.on('zoom.render', requestRender);
  const resizeCanvas = () => {
    renderer.resize(window.innerWidth, window.innerHeight);
    requestRender();
  };
  resizeCanvas();
  window.addEventListener('resize', resizeCanvas);

  const forceGraph = new ForceGraph(
    window.innerWidth,
    window.innerHeight,
    meta.branches,
    meta.main_branch,
    () => {
      renderer.positionsChanged(forceGraph.layout.moving);
      requestRender();
    },
    mailmap,
  );
  forceGraph.setTotalCommits(meta.total_commits);
  window.addEventListener('resize', () => forceGraph.resize(window.innerWidth, window.innerHeight));

  for (const author of meta.authors) {
    const email = mailmapEnabled ? mailmap.resolveEmailAlways(author.email) : author.email;
    getAuthorColorByEmail(email);
  }

  const animation = new AnimationController(meta.total_commits);

  let legend: DynamicLegend;
  const remapAuthorSelection = (authors: Set<string>, enabled: boolean): Set<string> => {
    const next = new Set<string>();
    if (!mailmap.hasData()) return new Set(authors);
    if (enabled) {
      for (const email of authors) {
        const resolved = mailmap.resolveEmailAlways(email);
        if (resolved) next.add(resolved);
      }
    } else {
      for (const email of authors) {
        const aliases = mailmap.expandCanonical(email);
        if (aliases.length === 0) continue;
        for (const alias of aliases) next.add(alias);
      }
    }
    return next;
  };
  const handleMailmapToggle = (enabled: boolean) => {
    localStorage.setItem(mailmapPrefKey, enabled ? '1' : '0');
    mailmap.setEnabled(enabled);
    forceGraph.applyAuthorResolver();
    const active = legend.getActiveFilters();
    const remappedAuthors = remapAuthorSelection(active.authors, enabled);
    legend.rebuildFromNodes(forceGraph.nodes, {
      branches: active.branches,
      authors: remappedAuthors,
    });
  };

  legend = new DynamicLegend(
    legendEl,
    repoDisplayName,
    meta.branches,
    (filter) => {
      renderer.highlightFilter = filter;
      requestRender();
    },
    () => animation.getIsPlaying(),
    (side) => {
      backBtn.classList.toggle('back-btn-right', side === 'left');
    },
    meta.github_url ?? null,
    {
      resolver: mailmap,
      enabled: mailmapEnabled,
      available: mailmap.hasData(),
      onToggle: handleMailmapToggle,
    },
  );

  const tooltip = new Tooltip(tooltipEl, meta.main_branch);

  const resetGraph = () => {
    releaseDrag();
    forceGraph.reset();
    renderer.hoveredNode = null;
    renderer.positionsChanged();
    tooltip.hide();
    legend.reset();
  };

  // --- Mode state ---
  let snapshotSettling = false;
  let snapshotDateRange = '';

  function addCommit(commit: CommitNode) {
    const node = forceGraph.addCommit(commit);
    if (node) legend.trackCommit(node);
  }

  // --- Phase 2: Fetch first chunk, then show UI ---
  loadingText.textContent = 'Loading initial data\u2026';
  const firstChunk = await chunkLoader.fetch(0);
  animation.appendCommits(firstChunk);

  const controls = bindControls(animation, () => legend.clearFilter(), async (snapshot) => {
    snapshotSettling = false;
    if (snapshot) await switchToSnapshot().catch(showError);
  });
  animation.setCallbacks(
    addCommit,
    (...progress) => {
      if (forceGraph.flush()) renderer.positionsChanged(true);
      requestRender();
      controls.updateProgress(...progress);
      legend.render();
    },
    resetGraph,
    (waiting) => chunkIndicator.classList.toggle('hidden', !waiting),
  );
  loadingOverlay.classList.add('hidden');

  async function startChunkStreaming() {
    for await (const commits of chunkLoader.stream(1, 3)) {
      animation.appendCommits(commits);
      controls.updateRange();
    }
    animation.setAllLoaded();
  }

  // Start streaming immediately in background
  startChunkStreaming().catch((err) => {
    animation.pause();
    showError(err);
  });

  // --- Mode switching ---
  async function switchToSnapshot() {
    legendEl.inert = true;
    chunkIndicator.classList.add('hidden');

    // Show loading overlay with progress bar
    loadingText.textContent = 'Loading all commits\u2026';
    loadingProgress.classList.remove('hidden');
    loadingProgress.value = 0;
    loadingProgressText.textContent = '';
    loadingOverlay.classList.remove('hidden');

    forceGraph.setTotalCommits(meta.total_commits);

    const total = chunkLoader.totalChunks;
    let loaded = 0;
    let sliceStart = performance.now();
    for await (const commits of chunkLoader.stream(0, 6)) {
      for (const commit of commits) addCommit(commit);
      loaded++;
      loadingProgress.value = (loaded / total) * 100;
      loadingProgressText.textContent = `${ loaded } / ${ total } chunks`;
      // Cached promises finish in microtasks. Yield between batches so the
      // browser can paint progress and process input during a large rebuild.
      if (loaded < total && performance.now() - sliceStart >= 12) {
        await new Promise(resolve => setTimeout(resolve, 0));
        sliceStart = performance.now();
      }
    }

    forceGraph.flush();
    renderer.positionsChanged(true);
    forceGraph.layout.reheat(0.3);
    requestRender();

    loadingOverlay.classList.add('hidden');

    legendEl.inert = false;
    snapshotDot.classList.remove('settled');
    snapshotLabel.textContent = 'Settling\u2026';
    snapshotSettling = true;

    // Compute date range from first and last loaded chunks
    const firstChunkData = chunkLoader.getChunk(0);
    const lastChunkData = chunkLoader.getChunk(chunkLoader.totalChunks - 1);
    if (firstChunkData && lastChunkData && firstChunkData.length > 0 && lastChunkData.length > 0) {
      const oldest = firstChunkData[0];
      const newest = lastChunkData[lastChunkData.length - 1];
      snapshotDateRange = `${ formatMonthYear(oldest.author_date) } \u2013 ${ formatMonthYear(newest.author_date) }`;
    } else {
      snapshotDateRange = '';
    }

    legend.render();
  }

  function renderFrame() {
    framePending = false;
    if (!loadingOverlay.classList.contains('hidden')) return;
    const { layout } = forceGraph;
    if (layout.tick()) {
      renderer.positionsChanged(layout.moving);
      if (layout.moving) requestRender();
    }
    if (snapshotSettling && layout.alpha < 0.01) {
      snapshotSettling = false;
      snapshotDot.classList.add('settled');
      snapshotLabel.textContent = snapshotDateRange;
    }
    renderer.nodes = forceGraph.nodes;
    renderer.links = forceGraph.links;
    renderer.render();
  }

  // --- Drag support ---
  let draggedNode: SimNode | null = null;
  let dragPointer: number | null = null;

  renderer.zoomBehavior.filter((event: Event) => {
    const e = event as PointerEvent | MouseEvent | WheelEvent;
    if (e.type === 'wheel') return true;
    if (e.type === 'dblclick') return true;
    if (e.type === 'mousedown' || e.type === 'pointerdown' || e.type === 'touchstart') {
      if ('clientX' in e && renderer.findNodeAtPoint(e.clientX, e.clientY)) return false;
      return !e.ctrlKey && !('button' in e && e.button);
    }
    return true;
  });
  d3.select(canvas).call(renderer.zoomBehavior);

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || draggedNode) return;
    const hit = renderer.findNodeAtPoint(e.clientX, e.clientY);
    if (!hit) return;
    draggedNode = hit;
    dragPointer = e.pointerId;
    forceGraph.layout.pin(hit.index!, hit.x!, hit.y!);
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
    tooltip.hide();
    // Keep renderer.hoveredNode as-is during the drag so the hover ring stays visible.
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!draggedNode || e.pointerId !== dragPointer) return;
    const t = renderer.transform;
    const rect = canvas.getBoundingClientRect();
    forceGraph.layout.pin(
      draggedNode.index!,
      (e.clientX - rect.left - t.x) / t.k,
      (e.clientY - rect.top - t.y) / t.k,
    );
    renderer.positionsChanged(true);
    forceGraph.layout.reheat(0.1);
    requestRender();
  });

  function releaseDrag(event?: PointerEvent) {
    if (!draggedNode || (event && event.pointerId !== dragPointer)) return;
    forceGraph.layout.release();
    draggedNode = null;
    dragPointer = null;
    canvas.style.cursor = 'grab';
    // hoveredNode will be re-evaluated naturally on the next mousemove.
  }
  canvas.addEventListener('pointerup', releaseDrag);
  canvas.addEventListener('pointercancel', releaseDrag);
  canvas.addEventListener('lostpointercapture', releaseDrag);

  canvas.addEventListener('mousemove', (e) => {
    if (draggedNode) return;
    const node = renderer.findNodeAtPoint(e.clientX, e.clientY);
    if (renderer.hoveredNode !== node) requestRender();
    renderer.hoveredNode = node;
    if (node) {
      tooltip.show(node, e.clientX, e.clientY);
      canvas.style.cursor = 'pointer';
    } else {
      tooltip.hide();
      canvas.style.cursor = 'grab';
    }
  });
  canvas.addEventListener('mouseleave', () => {
    if (renderer.hoveredNode) requestRender();
    renderer.hoveredNode = null;
    tooltip.hide();
  });
}

function formatMonthYear(dateStr: string): string {
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr.substring(0, 7);
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

function getRepoDisplayName(meta: GraphMeta): string {
  if (meta.github_url) {
    const match = meta.github_url.match(/^https?:\/\/github\.com\/([^/]+)\/([^/?#]+?)(?:\.git)?\/?$/i);
    if (match) return `${ match[1] }/${ match[2] }`;
  }
  return meta.repo_name;
}

function showError(err: unknown) {
  console.error('Failed to load graph', err);
  const overlay = document.getElementById('loading-overlay')!;
  overlay.classList.remove('hidden');
  document.getElementById('controls')!.inert = true;
  document.getElementById('legend')!.inert = true;
  document.getElementById('play-hint')!.classList.add('hidden');
  document.getElementById('loading-spinner')!.hidden = true;
  document.getElementById('loading-progress-wrap')!.classList.add('hidden');
  document.getElementById('loading-progress-text')!.textContent = '';
  document.getElementById('loading-text')!.textContent =
    err instanceof Error ? err.message : 'Failed to load graph';
  overlay.querySelector('a')!.hidden = false;
}

main().catch(showError);
