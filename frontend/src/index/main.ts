import '@ui-sdk/web/input';
import '@ui-sdk/web/select';
import { formatNumber } from '../utils';

interface RepoInfo {
  display_name: string;
  dir_name: string;
  total_commits: number;
  branch_count: number;
  author_count: number;
  github_url: string | null;
}

const template = document.querySelector<HTMLTemplateElement>('#repo-template')!;
const status = document.querySelector('#status')!;
const count = document.querySelector('.section-count')!;
const list = document.querySelector('#repo-list')!;
const search = document.querySelector('ui-input')!;
const sort = document.querySelector('ui-select')!;

function createRow(repo: RepoInfo) {
  const row = template.content.firstElementChild!.cloneNode(true) as HTMLLIElement;
  row.querySelector('a')!.href = `./${ encodeURIComponent(repo.dir_name) }/`;
  row.querySelector('.repo-name')!.textContent = repo.display_name;
  row.querySelector('.commits')!.textContent = formatNumber(repo.total_commits);
  row.querySelector('.branches')!.textContent = formatNumber(repo.branch_count);
  row.querySelector('.authors')!.textContent = formatNumber(repo.author_count);

  const github = row.querySelector<HTMLAnchorElement>('.repo-gh-link')!;
  if (repo.github_url?.startsWith('https://github.com/')) {
    github.href = repo.github_url;
    github.title = `View ${ repo.display_name } on GitHub`;
    github.setAttribute('aria-label', github.title);
  } else {
    github.remove();
  }
  return row;
}

function renderPage(repos: RepoInfo[]) {
  const rows = repos.map(repo => ({
    repo,
    name: repo.display_name.toLowerCase(),
    element: createRow(repo),
  }));

  function filter(query: string) {
    query = query.trim().toLowerCase();
    let matches = 0;
    for (const { name, element } of rows) {
      element.hidden = !name.includes(query);
      if (!element.hidden) matches++;
    }
    count.textContent = String(matches);
    status.textContent = matches ? '' : repos.length ? 'No matching repositories.' : 'No repositories available.';
  }

  function order(key: unknown) {
    rows.sort(({ repo: a, name }, { repo: b, name: other }) => {
      switch (key) {
        case 'commits': return b.total_commits - a.total_commits;
        case 'branches': return b.branch_count - a.branch_count;
        case 'authors': return b.author_count - a.author_count;
        default: return name.localeCompare(other);
      }
    });
    list.replaceChildren(...rows.map(row => row.element));
  }

  search.addEventListener('valuechange', event => filter(event.detail.value));
  sort.addEventListener('valuechange', event => order(event.detail.value));
  order(sort.value);
  filter(search.value);
}

async function main() {
  try {
    const res = await fetch('data/repos.json');
    if (!res.ok) throw new Error(`HTTP ${ res.status }`);
    renderPage(await res.json());
  } catch (err) {
    status.textContent = `Failed to load repositories: ${ err instanceof Error ? err.message : 'Unknown error' }`;
    status.setAttribute('role', 'alert');
  }
}

main();
