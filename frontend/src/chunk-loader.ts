import { fetchChunk } from './api.ts';
import type { ChunkInfo, CommitNode } from './types';

/**
 * Manages on-demand loading of commit data chunks.
 * Supports both sequential streaming (animate mode) and
 * concurrent bulk loading (snapshot mode) with a sliding-window
 * concurrency limit.
 */
export class ChunkLoader {
  private chunkInfos: ChunkInfo[];
  private loaded: (CommitNode[] | null)[];
  private pending = new Map<number, Promise<CommitNode[]>>();

  constructor(chunks: ChunkInfo[]) {
    this.chunkInfos = chunks;
    this.loaded = new Array(chunks.length).fill(null);
  }

  get totalChunks(): number {
    return this.chunkInfos.length;
  }

  getChunk(i: number): CommitNode[] | null {
    return this.loaded[i];
  }

  /** Fetch a single chunk. Deduplicates concurrent requests for the same index. */
  fetch(i: number): Promise<CommitNode[]> {
    if (i < 0 || i >= this.chunkInfos.length) {
      return Promise.reject(new Error(`Chunk index out of range: ${ i }`));
    }
    if (this.loaded[i]) return Promise.resolve(this.loaded[i]!);
    if (this.pending.has(i)) return this.pending.get(i)!;

    const promise = fetchChunk(this.chunkInfos[i].file).then((data) => {
      this.loaded[i] = data.commits;
      this.pending.delete(i);
      return data.commits;
    });
    this.pending.set(i, promise);
    return promise;
  }

  // Advance the request window as the consumer drains it. Both readers share
  // the same cached promises, even if Final starts during animated playback.
  async *stream(start: number, concurrency: number) {
    let next = start;
    const prefetch = () => {
      // The ordered await below reports failures, including early rejections.
      if (next < this.totalChunks) void this.fetch(next++).catch(() => {});
    };
    for (let i = 0; i < concurrency; i++) prefetch();
    for (let i = start; i < this.totalChunks; i++) {
      const commits = await this.fetch(i);
      prefetch();
      yield commits;
    }
  }
}
