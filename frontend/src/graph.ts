import { normalizeCommitAuthors } from './authors';
import { ForceLayout } from './layout';
import { getAuthorColorByEmail } from './colors';
import type { MailmapResolver } from './mailmap';
import type { BranchInfo, CommitNode, SimLink, SimNode } from './types';

export class ForceGraph {
  readonly layout: ForceLayout;
  readonly nodes: SimNode[] = [];
  readonly links: SimLink[] = [];
  private nodeMap = new Map<string, SimNode>();
  private branchColorMap = new Map<string, string>();
  private mainBranch: string;
  private width: number;
  private height: number;
  private dirty = false;
  private deferredLinks = new Map<string, { target: SimNode; branchColor: string }[]>();
  private nodeIndex = 0;
  private totalCommits = 1000;
  private authorResolver?: MailmapResolver;

  constructor(
    width: number,
    height: number,
    branches: BranchInfo[],
    mainBranch: string,
    requestRender: () => void,
    authorResolver?: MailmapResolver,
  ) {
    this.width = width;
    this.height = height;
    this.mainBranch = mainBranch;
    this.authorResolver = authorResolver;

    for (const b of branches) {
      this.branchColorMap.set(b.name, b.color);
    }

    this.layout = new ForceLayout(this.nodes, this.links, requestRender, () =>
      new Worker(new URL('./layout.worker.ts', import.meta.url), { type: 'module' }));
    this.layout.resize(width, height);
  }

  addCommit(commit: CommitNode): SimNode | undefined {
    if (this.nodeMap.has(commit.hash)) return;

    const node = this.createNode(commit, this.spawnX(), this.spawnY());

    node.index = this.nodes.length;
    this.nodes.push(node);
    this.nodeIndex++;
    this.nodeMap.set(commit.hash, node);

    for (const parentHash of commit.parent_hashes) {
      // Edge color: use the CHILD commit's original_branch color
      const edgeBranch = commit.original_branch;
      const branchColor = this.branchColorMap.get(edgeBranch)
        || this.branchColorMap.get(this.mainBranch)
        || '#8b949e';

      const parent = this.nodeMap.get(parentHash);
      if (parent) {
        this.links.push({ source: parent, target: node, branch_color: branchColor });
      } else {
        let deferred = this.deferredLinks.get(parentHash);
        if (!deferred) {
          deferred = [];
          this.deferredLinks.set(parentHash, deferred);
        }
        deferred.push({ target: node, branchColor });
      }
    }

    const waiting = this.deferredLinks.get(commit.hash);
    if (waiting) {
      for (const { target, branchColor } of waiting) {
        this.links.push({ source: node, target, branch_color: branchColor });
      }
      this.deferredLinks.delete(commit.hash);
    }

    this.dirty = true;
    return node;
  }

  flush(): boolean {
    if (!this.dirty) return false;
    this.dirty = false;
    this.layout.flush();
    return true;
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.layout.resize(width, height);
  }

  reset(): void {
    this.nodes.length = 0;
    this.links.length = 0;
    this.nodeMap.clear();
    this.deferredLinks.clear();
    this.nodeIndex = 0;
    this.dirty = false;
    this.layout.reset();
  }

  getNode(hash: string): SimNode | undefined {
    return this.nodeMap.get(hash);
  }

  setTotalCommits(n: number): void {
    this.totalCommits = Math.max(n, 1);
  }

  setAuthorResolver(resolver?: MailmapResolver): void {
    this.authorResolver = resolver;
    this.applyAuthorResolver();
  }

  applyAuthorResolver(): void {
    for (const node of this.nodes) {
      this.applyAuthorMapping(node);
    }
  }

  private createNode(commit: CommitNode, x: number, y: number): SimNode {
    const rawAuthors = commit.authors && commit.authors.length > 0
      ? commit.authors
      : [{ name: commit.author_name, email: commit.author_email, role: 'author' as const }];
    const authors = normalizeCommitAuthors({
      authors: rawAuthors,
      author_name: commit.author_name,
      author_email: commit.author_email,
    }, this.authorResolver);
    const primary = authors[0] ?? {
      name: commit.author_name,
      email: commit.author_email.trim().toLowerCase(),
    };
    const colors = authors.map((a) => getAuthorColorByEmail(a.email));
    return {
      hash: commit.hash,
      short_hash: commit.short_hash,
      authors,
      author_emails: authors.map((a) => a.email),
      author_name: primary.name,
      author_email: primary.email,
      raw_authors: rawAuthors,
      raw_author_name: commit.author_name,
      raw_author_email: commit.author_email,
      author_date: commit.author_date,
      committer_name: commit.committer_name,
      committer_email: (commit.committer_email ?? '').trim().toLowerCase(),
      committer_date: commit.committer_date,
      message: commit.message,
      branches: commit.branches,
      radius: computeRadius(commit),
      color: colors[0] ?? getAuthorColorByEmail(primary.email),
      colors,
      original_branch: commit.original_branch,
      timestamp: commit.timestamp,
      is_merge: commit.is_merge,
      is_root: commit.is_root,
      is_main_tip: commit.is_main_tip,
      child_count: commit.child_count,
      x,
      y,
    };
  }

  private applyAuthorMapping(node: SimNode): void {
    const authors = normalizeCommitAuthors({
      authors: node.raw_authors,
      author_name: node.raw_author_name,
      author_email: node.raw_author_email,
    }, this.authorResolver);
    const primary = authors[0] ?? {
      name: node.raw_author_name,
      email: node.raw_author_email.trim().toLowerCase(),
    };
    const colors = authors.map((a) => getAuthorColorByEmail(a.email));
    node.authors = authors;
    node.author_emails = authors.map((a) => a.email);
    node.author_name = primary.name;
    node.author_email = primary.email;
    node.colors = colors;
    node.color = colors[0] ?? getAuthorColorByEmail(primary.email);
  }

  /** Temporal drift from bottom-right to top-left; drift range scales with total commit count. */
  private spawnX(): number {
    const progress = Math.sqrt(this.nodeIndex / this.totalCommits);
    const driftRange = this.totalCommits * 0.15;
    return this.width / 2 + driftRange * (0.5 - progress) + (Math.random() - 0.5) * 150;
  }

  private spawnY(): number {
    const progress = Math.sqrt(this.nodeIndex / this.totalCommits);
    const driftRange = this.totalCommits * 0.08;
    return this.height / 2 + driftRange * (0.5 - progress) + (Math.random() - 0.5) * 150;
  }
}

function computeRadius(node: CommitNode): number {
  let r = 2.5;
  if (node.is_root) r += 3;
  if (node.is_main_tip) r += 3;
  if (node.child_count >= 2) r += Math.min(Math.sqrt(node.child_count) * 0.8, 3.5);
  return r;
}
