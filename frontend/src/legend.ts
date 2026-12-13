import '@ui-sdk/web/collapsible';
import '@ui-sdk/web/input';
import '@ui-sdk/web/switch';
import './legend.css';
import { getAuthorColorByEmail } from './colors';
import type { MailmapResolver } from './mailmap';
import type { HighlightFilter } from './renderer';
import type { BranchInfo, SimNode } from './types';
import { escapeHtml } from './utils';

const LEGEND_SIDE_KEY = 'legend-side';

interface AuthorStat {
  email: string;
  name: string;
  count: number;
  coCount: number;
  color: string;
  row?: { item: HTMLButtonElement; count: number; coCount: number };
}

interface MailmapToggleConfig {
  resolver?: MailmapResolver;
  enabled: boolean;
  available: boolean;
  onToggle: (enabled: boolean) => void;
}

export class DynamicLegend {
  private el: HTMLDivElement;
  private repoName: string;
  private allBranches: BranchInfo[];
  private onFilterChange: (filter: HighlightFilter | null) => void;
  private isPlayingFn: () => boolean;
  private onSideChange: (side: 'left' | 'right') => void;
  private githubUrl: string | null;
  private authorResolver?: MailmapResolver;
  private mailmapEnabled = false;
  private mailmapAvailable = false;
  private onMailmapToggle?: (enabled: boolean) => void;

  private seenBranches = new Set<string>();
  private authorMap = new Map<string, AuthorStat>();
  /** Currently selected branch names (multi-select). */
  private activeBranches = new Set<string>();
  /** Currently selected author emails (multi-select). */
  private activeAuthors = new Set<string>();
  /** Last-toggled branch name – used for scroll-to-active. */
  private lastToggledBranch: string | null = null;
  /** Last-toggled author email – used for scroll-to-active. */
  private lastToggledAuthor: string | null = null;
  /** branch name → email → commit count on that branch */
  private branchAuthorCount = new Map<string, Map<string, number>>();
  /** branch name → email → co-authored commit count on that branch */
  private branchAuthorCoCount = new Map<string, Map<string, number>>();
  private side: 'left' | 'right';

  private branchBody!: HTMLDivElement;
  private authorBody!: HTMLDivElement;
  private branchTitle!: HTMLDivElement;
  private authorTitle!: HTMLDivElement;
  private branchSearchQuery = '';
  private authorSearchQuery = '';
  private clearAllBtn!: HTMLButtonElement;
  private clearBranchBtn!: HTMLButtonElement;
  private clearAuthorBtn!: HTMLButtonElement;
  private dirty = false;

  constructor(
    el: HTMLDivElement,
    repoName: string,
    branches: BranchInfo[],
    onFilterChange: (filter: HighlightFilter | null) => void,
    isPlayingFn: () => boolean,
    onSideChange: (side: 'left' | 'right') => void,
    githubUrl: string | null,
    mailmapConfig?: MailmapToggleConfig,
  ) {
    this.el = el;
    this.repoName = repoName;
    this.allBranches = branches;
    this.onFilterChange = onFilterChange;
    this.isPlayingFn = isPlayingFn;
    this.onSideChange = onSideChange;
    this.githubUrl = githubUrl;
    if (mailmapConfig) {
      this.authorResolver = mailmapConfig.resolver;
      this.mailmapEnabled = mailmapConfig.enabled;
      this.mailmapAvailable = mailmapConfig.available;
      this.onMailmapToggle = mailmapConfig.onToggle;
    }
    this.side = (localStorage.getItem(LEGEND_SIDE_KEY) as 'left' | 'right') || 'right';
    this.buildSkeleton();
    this.applySide();
  }

  trackCommit(commit: SimNode) {
    if (commit.original_branch && !this.seenBranches.has(commit.original_branch)) {
      this.seenBranches.add(commit.original_branch);
      this.dirty = true;
    }
    for (const author of commit.authors) {
      const email = author.email;
      const existing = this.authorMap.get(email);
      if (existing) {
        existing.count++;
        if (author.role === 'co_author') existing.coCount++;
      } else {
        this.authorMap.set(email, {
          email,
          name: author.name,
          count: 1,
          coCount: author.role === 'co_author' ? 1 : 0,
          color: getAuthorColorByEmail(email),
        });
      }

      // Cross-index: branch ↔ author
      if (commit.original_branch) {
        // Per-branch commit count
        let bac = this.branchAuthorCount.get(commit.original_branch);
        if (!bac) {
          bac = new Map();
          this.branchAuthorCount.set(commit.original_branch, bac);
        }
        bac.set(email, (bac.get(email) ?? 0) + 1);

        // Per-branch co-authored commit count
        let bcc = this.branchAuthorCoCount.get(commit.original_branch);
        if (!bcc) {
          bcc = new Map();
          this.branchAuthorCoCount.set(commit.original_branch, bcc);
        }
        if (author.role === 'co_author') {
          bcc.set(email, (bcc.get(email) ?? 0) + 1);
        }
      }
    }
    this.dirty = true;
  }

  reset() {
    this.resetStats();
    this.activeBranches.clear();
    this.activeAuthors.clear();
    this.lastToggledBranch = null;
    this.lastToggledAuthor = null;
    this.onFilterChange(null);
    this.updateClearButtons();
    this.branchSearchQuery = '';
    this.authorSearchQuery = '';
    for (const panel of this.el.querySelectorAll('ui-collapsible')) {
      if (!panel.classList.contains('legend-section')) continue;
      panel.open = false;
      panel.querySelector('ui-input')!.value = '';
    }
  }

  getActiveFilters(): HighlightFilter {
    return {
      branches: new Set(this.activeBranches),
      authors: new Set(this.activeAuthors),
    };
  }

  rebuildFromNodes(nodes: SimNode[], active?: HighlightFilter) {
    const nextBranches = active?.branches ? new Set(active.branches) : new Set(this.activeBranches);
    const nextAuthors = active?.authors ? new Set(active.authors) : new Set(this.activeAuthors);

    this.resetStats();
    this.activeBranches = nextBranches;
    this.activeAuthors = nextAuthors;
    this.lastToggledBranch = null;
    this.lastToggledAuthor = null;

    for (const node of nodes) {
      this.trackCommit(node);
    }

    this.updateClearButtons();
    const hasAny = this.activeBranches.size > 0 || this.activeAuthors.size > 0;
    this.onFilterChange(hasAny
      ? { branches: new Set(this.activeBranches), authors: new Set(this.activeAuthors) }
      : null);
    this.render();
  }

  clearFilter() {
    if (this.activeBranches.size === 0 && this.activeAuthors.size === 0) return;
    this.activeBranches.clear();
    this.activeAuthors.clear();
    this.lastToggledBranch = null;
    this.lastToggledAuthor = null;
    this.onFilterChange(null);
    this.dirty = true;
    this.render();
    this.updateClearButtons();
  }

  render() {
    if (!this.dirty) return;
    this.dirty = false;
    this.renderBranches();
    this.renderAuthors();
    this.scrollToActive();
  }

  private resetStats() {
    this.seenBranches.clear();
    this.authorMap.clear();
    this.branchAuthorCount.clear();
    this.branchAuthorCoCount.clear();
    this.dirty = true;
    this.branchBody.innerHTML = '';
    this.authorBody.innerHTML = '';
    this.branchTitle.textContent = 'Branches (0)';
    this.authorTitle.textContent = 'Authors (0)';
  }

  private clearColumnFilter(type: 'branch' | 'author') {
    if (this.isPlayingFn()) return;
    if (type === 'branch') {
      if (this.activeBranches.size === 0) return;
      this.activeBranches.clear();
      this.lastToggledBranch = null;
    } else {
      if (this.activeAuthors.size === 0) return;
      this.activeAuthors.clear();
      this.lastToggledAuthor = null;
    }
    const hasAny = this.activeBranches.size > 0 || this.activeAuthors.size > 0;
    this.onFilterChange(hasAny
      ? { branches: new Set(this.activeBranches), authors: new Set(this.activeAuthors) }
      : null);
    this.dirty = true;
    this.render();
    this.updateClearButtons();
  }

  private updateClearButtons() {
    const hasBranch = this.activeBranches.size > 0;
    const hasAuthor = this.activeAuthors.size > 0;
    this.clearAllBtn.classList.toggle('hidden', !hasBranch && !hasAuthor);
    this.clearBranchBtn.classList.toggle('hidden', !hasBranch);
    this.clearAuthorBtn.classList.toggle('hidden', !hasAuthor);
  }

  private scrollToActive() {
    if (this.lastToggledBranch) {
      const el = this.branchBody.querySelector<HTMLElement>(
        `[data-branch="${ CSS.escape(this.lastToggledBranch) }"]`);
      el?.scrollIntoView({ block: 'nearest' });
    }
    if (this.lastToggledAuthor) {
      const el = this.authorBody.querySelector<HTMLElement>(
        `[data-email="${ CSS.escape(this.lastToggledAuthor) }"]`);
      el?.scrollIntoView({ block: 'nearest' });
    }
  }

  private buildSkeleton() {
    const displayName = this.getDisplayName();
    const ghLink = this.githubUrl && /^https?:\/\/github\.com\//i.test(this.githubUrl)
      ? `<a class="legend-gh-link" href="${ escapeHtml(this.githubUrl) }" target="_blank" rel="noopener noreferrer" title="View on GitHub"><svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg></a>`
      : '';
    const searchSvg = `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="7" cy="7" r="4.5"/><line x1="10.2" y1="10.2" x2="14" y2="14"/></svg>`;
    const mailmapToggle = this.mailmapAvailable
      ? `<div class="legend-toggle-row" id="legend-mailmap-row">
          <label class="legend-mailmap-toggle" title="Merge identities using .mailmap">
            <ui-switch id="legend-mailmap-toggle" ${ this.mailmapEnabled ? 'default-checked' : '' }>
              <ui-switch-thumb></ui-switch-thumb>
            </ui-switch>
            <span class="legend-mailmap-label">Merge .mailmap</span>
          </label>
        </div>`
      : '';
    const column = (key: 'branch' | 'author', label: string) => `
      <ui-collapsible class="legend-section">
        <div class="legend-title-bar">
          <div class="legend-title" id="legend-${ key }-title">${ label } (0)</div>
          <div class="legend-title-actions">
            <button class="legend-clear-col-btn hidden" id="legend-clear-${ key }-btn"
              aria-label="Clear ${ key } selections" title="Clear ${ key } selections">×</button>
            <ui-collapsible-trigger>
              <button class="legend-search-btn" id="legend-${ key }-search-btn"
                aria-label="Search ${ label.toLowerCase() }" title="Search ${ label.toLowerCase() }">${ searchSvg }</button>
            </ui-collapsible-trigger>
          </div>
        </div>
        ${ key === 'author' ? mailmapToggle : '' }
        <ui-collapsible-panel hidden keep-mounted>
          <ui-input><input class="legend-search-input" id="legend-${ key }-search" type="search"
            aria-label="Filter ${ label.toLowerCase() }" placeholder="Filter ${ label.toLowerCase() }…" autocomplete="off" /></ui-input>
        </ui-collapsible-panel>
        <div class="legend-body" id="legend-${ key }-body" role="toolbar"
          aria-orientation="vertical" aria-labelledby="legend-${ key }-title"></div>
      </ui-collapsible>`;
    this.el.innerHTML = `
      <ui-collapsible default-open>
        <div class="legend-header">
          <div class="legend-repo-info">
            <span class="legend-repo-name">${ escapeHtml(displayName) }</span>
            ${ ghLink }
          </div>
          <button class="legend-header-btn legend-clear-all-btn hidden" id="legend-clear-all-btn"
            title="Clear all selections" aria-label="Clear all selections">×</button>
          <button class="legend-header-btn" id="legend-move-btn" title="Move legend" aria-label="Move legend">↔</button>
          <ui-collapsible-trigger>
            <button class="legend-header-btn" id="legend-collapse-btn" aria-label="Toggle legend" title="Toggle legend">▼</button>
          </ui-collapsible-trigger>
        </div>
        <ui-collapsible-panel keep-mounted>
          <div class="legend-columns" id="legend-columns">
            ${ column('branch', 'Branches') }
            ${ column('author', 'Authors') }
          </div>
        </ui-collapsible-panel>
      </ui-collapsible>`;
    this.branchBody = this.el.querySelector('#legend-branch-body')!;
    this.authorBody = this.el.querySelector('#legend-author-body')!;
    this.branchTitle = this.el.querySelector('#legend-branch-title')!;
    this.authorTitle = this.el.querySelector('#legend-author-title')!;
    this.clearAllBtn = this.el.querySelector('#legend-clear-all-btn')!;
    this.clearBranchBtn = this.el.querySelector('#legend-clear-branch-btn')!;
    this.clearAuthorBtn = this.el.querySelector('#legend-clear-author-btn')!;

    this.el.querySelector('#legend-move-btn')!.addEventListener('click', () => this.toggleSide());
    this.clearAllBtn.addEventListener('click', () => this.clearFilter());
    this.clearBranchBtn.addEventListener('click', () => this.clearColumnFilter('branch'));
    this.clearAuthorBtn.addEventListener('click', () => this.clearColumnFilter('author'));
    this.el.querySelector('ui-switch')?.addEventListener('checkedchange', ({ detail }) => {
      this.mailmapEnabled = detail.value;
      this.onMailmapToggle?.(detail.value);
    });

    this.bindColumn(this.branchBody, query => {
      this.branchSearchQuery = query;
      this.applyBranchSearch();
    });
    this.bindColumn(this.authorBody, query => {
      this.authorSearchQuery = query;
      this.applyAuthorSearch();
    });
  }

  private bindColumn(body: HTMLElement, filter: (query: string) => void) {
    const section = body.closest('ui-collapsible')!;
    const search = section.querySelector('ui-input')!;
    section.addEventListener('openchangecomplete', ({ detail }) => {
      if (detail.value) search.querySelector('input')!.focus();
      else {
        search.value = '';
        filter('');
      }
    });
    search.addEventListener('valuechange', ({ detail }) => filter(detail.value.toLowerCase()));

    // Keep one tab stop per list, including when search hides the current row.
    body.addEventListener('focusin', ({ target }) => {
      if (!(target instanceof HTMLButtonElement)) return;
      const previous = body.querySelector<HTMLButtonElement>('button[tabindex="0"]');
      if (previous && previous !== target) previous.tabIndex = -1;
      target.tabIndex = 0;
    });
    body.addEventListener('keydown', event => {
      const row = event.target;
      if (!(row instanceof HTMLButtonElement)) return;
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const rows = [...body.querySelectorAll<HTMLButtonElement>('button:not([hidden])')];
      const index = rows.indexOf(row);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1
        : index + (event.key === 'ArrowDown' ? 1 : -1);
      rows[next]?.focus();
    });
  }

  private ensureTabStop(body: HTMLElement) {
    if (body.querySelector('button[tabindex="0"]:not([hidden])')) return;
    const first = body.querySelector<HTMLButtonElement>('button:not([hidden])');
    if (first) first.tabIndex = 0;
  }

  private getAuthorMergeBadge(email: string): { text: string; title: string; state: 'merged' | 'mergeable' } | null {
    if (!this.mailmapAvailable || !this.authorResolver) return null;
    const canonical = this.authorResolver.getCanonicalEmail(email);
    if (!canonical) return null;

    if (this.mailmapEnabled) {
      const aliases = this.authorResolver.getAliases(canonical);
      if (aliases.length === 0) return null;
      const canonicalName = this.authorResolver.getCanonicalName(canonical);
      const canonicalLabel = canonicalName ? `${ canonicalName } <${ canonical }>` : canonical;
      const aliasList = aliases.join(', ');
      return {
        text: 'Merged',
        title: `Merged identity: ${ canonicalLabel } (includes ${ aliasList })`,
        state: 'merged',
      };
    }

    if (canonical !== email) {
      const canonicalName = this.authorResolver.getCanonicalName(canonical);
      const canonicalLabel = canonicalName ? `${ canonicalName } <${ canonical }>` : canonical;
      return {
        text: 'Mergeable',
        title: `Will merge into ${ canonicalLabel }`,
        state: 'mergeable',
      };
    }

    return null;
  }

  private getDisplayName(): string {
    if (this.githubUrl) {
      const match = this.githubUrl.match(/github\.com\/([^/]+\/[^/]+)/);
      if (match) return match[1];
    }
    return this.repoName;
  }

  private applyBranchSearch() {
    this.branchBody.querySelectorAll<HTMLElement>('[data-branch]').forEach(el => {
      const name = el.dataset.branch!.toLowerCase();
      el.hidden = !name.includes(this.branchSearchQuery);
      if (el.hidden) el.tabIndex = -1;
    });
    this.ensureTabStop(this.branchBody);
  }

  private applyAuthorSearch() {
    this.authorBody.querySelectorAll<HTMLElement>('[data-email]').forEach(el => {
      const name = el.querySelector('.legend-label')?.textContent?.toLowerCase() ?? '';
      const email = el.dataset.email!.toLowerCase();
      el.hidden = !name.includes(this.authorSearchQuery) && !email.includes(this.authorSearchQuery);
      if (el.hidden) el.tabIndex = -1;
    });
    this.ensureTabStop(this.authorBody);
  }

  private toggleSide() {
    this.side = this.side === 'right' ? 'left' : 'right';
    localStorage.setItem(LEGEND_SIDE_KEY, this.side);
    this.applySide();
  }

  private applySide() {
    this.el.classList.toggle('legend-left', this.side === 'left');
    this.onSideChange(this.side);
  }

  private renderBranches() {
    // When authors are selected, only show branches any selected author committed on.
    const hasAuthorFilter = this.activeAuthors.size > 0;
    const visible = this.allBranches.filter(b => {
      if (!this.seenBranches.has(b.name)) return false;
      if (!hasAuthorFilter) return true;
      const bAuthors = this.branchAuthorCount.get(b.name);
      if (!bAuthors) return false;
      for (const email of this.activeAuthors) {
        if (bAuthors.has(email)) return true;
      }
      return false;
    });
    this.branchTitle.textContent = `Branches (${ visible.length })`;

    const existing = new Set<string>();
    this.branchBody.querySelectorAll<HTMLElement>('[data-branch]').forEach(el => existing.add(el.dataset.branch!));

    let needsRebuild = existing.size !== visible.length;
    if (!needsRebuild) for (const b of visible) {
      if (!existing.has(b.name)) {
        needsRebuild = true;
        break;
      }
    }
    if (!needsRebuild) {
      this.branchBody.querySelectorAll<HTMLElement>('[data-branch]').forEach(el => {
        const pressed = String(this.activeBranches.has(el.dataset.branch!));
        if (el.ariaPressed !== pressed) el.ariaPressed = pressed;
      });
      return;
    }

    const frag = document.createDocumentFragment();
    for (const b of visible) {
      const item = document.createElement('button');
      item.tabIndex = -1;
      item.className = 'legend-item';
      item.dataset.branch = b.name;
      item.ariaPressed = String(this.activeBranches.has(b.name));
      const labelText = `${ escapeHtml(b.name) }${ b.is_main ? ' (main)' : '' }`;
      item.innerHTML = `<span class="legend-line"></span>
        <span class="legend-label" title="${ escapeHtml(b.name) }">${ labelText }</span>`;
      item.querySelector<HTMLElement>('.legend-line')!.style.backgroundColor = b.color;
      item.addEventListener('click', () => this.toggleFilter('branch', b.name));
      frag.appendChild(item);
    }
    this.branchBody.innerHTML = '';
    this.branchBody.appendChild(frag);
    if (this.branchSearchQuery) this.applyBranchSearch();
    else this.ensureTabStop(this.branchBody);
  }

  private renderAuthors() {
    // When branches are selected, only show authors who committed on any selected branch,
    // and show counts summed across all selected branches.
    const hasBranchFilter = this.activeBranches.size > 0;

    // Build a combined per-author count across all selected branches.
    let combinedCounts: Map<string, number> | null = null;
    let combinedCoCounts: Map<string, number> | null = null;
    if (hasBranchFilter) {
      combinedCounts = new Map();
      combinedCoCounts = new Map();
      for (const branch of this.activeBranches) {
        const bac = this.branchAuthorCount.get(branch);
        const bcc = this.branchAuthorCoCount.get(branch);
        if (!bac) continue;
        for (const [email, cnt] of bac) {
          combinedCounts.set(email, (combinedCounts.get(email) ?? 0) + cnt);
        }
        if (bcc) {
          for (const [email, cnt] of bcc) {
            combinedCoCounts.set(email, (combinedCoCounts.get(email) ?? 0) + cnt);
          }
        }
      }
    }

    const sorted = [...this.authorMap.values()]
      .filter(a => !hasBranchFilter || (combinedCounts?.has(a.email) ?? false))
      .map(a => ({
        author: a,
        displayCount: combinedCounts ? (combinedCounts.get(a.email) ?? 0) : a.count,
        displayCoCount: combinedCoCounts ? (combinedCoCounts.get(a.email) ?? 0) : a.coCount,
      }))
      .sort((a, b) => b.displayCount - a.displayCount);
    this.authorTitle.textContent = `Authors (${ sorted.length })`;

    // Preserve unchanged rows and their handlers as counts and rankings change.
    let next = this.authorBody.firstElementChild;
    for (const { author, displayCount, displayCoCount } of sorted) {
      if (!author.row) {
        const item = document.createElement('button');
        item.tabIndex = -1;
        item.className = 'legend-item';
        item.dataset.email = author.email;
        item.addEventListener('click', () => this.toggleFilter('author', author.email));
        author.row = { item, count: -1, coCount: -1 };
      }
      const { item } = author.row;
      if (author.row.count !== displayCount || author.row.coCount !== displayCoCount) {
        author.row.count = displayCount;
        author.row.coCount = displayCoCount;
        const coCountTitle = 'Co-authored commits';
        const badge = this.getAuthorMergeBadge(author.email);
        const badgeHtml = badge
          ? `<span class="legend-merge-badge" data-state="${ badge.state }" title="${ escapeHtml(badge.title) }">${ escapeHtml(badge.text) }</span>`
          : '';
        item.innerHTML = `<span class="legend-dot" style="background:${ author.color }"></span>
          <span class="legend-label" title="${ escapeHtml(author.email) }">${ escapeHtml(author.name) }</span>
          ${ badgeHtml }
          <span class="legend-count">${ displayCount.toLocaleString() }<span class="legend-co-count" title="${ coCountTitle }">(${ displayCoCount.toLocaleString() })</span></span>`;
      }
      const pressed = String(this.activeAuthors.has(author.email));
      if (item.ariaPressed !== pressed) item.ariaPressed = pressed;
      if (item !== next) {
        // A detached row may have missed a search reset.
        if (!this.authorSearchQuery) item.hidden = false;
        this.authorBody.insertBefore(item, next);
      }
      next = item.nextElementSibling;
    }
    while (next) {
      const stale = next;
      next = stale.nextElementSibling;
      stale.setAttribute('tabindex', '-1');
      stale.remove();
    }
    if (this.authorSearchQuery) this.applyAuthorSearch();
    else this.ensureTabStop(this.authorBody);
  }

  private toggleFilter(type: 'branch' | 'author', value: string) {
    if (this.isPlayingFn()) return;
    if (type === 'branch') {
      if (this.activeBranches.has(value)) {
        this.activeBranches.delete(value);
        if (this.lastToggledBranch === value) this.lastToggledBranch = null;
      } else {
        this.activeBranches.add(value);
        this.lastToggledBranch = value;
      }
    } else {
      if (this.activeAuthors.has(value)) {
        this.activeAuthors.delete(value);
        if (this.lastToggledAuthor === value) this.lastToggledAuthor = null;
      } else {
        this.activeAuthors.add(value);
        this.lastToggledAuthor = value;
      }
    }
    const hasAny = this.activeBranches.size > 0 || this.activeAuthors.size > 0;
    this.onFilterChange(hasAny
      ? { branches: new Set(this.activeBranches), authors: new Set(this.activeAuthors) }
      : null);
    this.dirty = true;
    this.render();
    this.updateClearButtons();
  }
}
