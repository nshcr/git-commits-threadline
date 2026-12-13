# Git Commits Threadline

Visualize and analyze complete Git commit histories as animated force-directed graphs.
See how commit density, branch activity, and contributor participation evolve over time.

**Live site:** https://nshcr.github.io/git-commits-threadline/

Open the demo index, pick a repository, and inspect its history immediately.

## Why this is useful

This project helps you quickly inspect:

- repository growth over long time ranges
- branch structure and active thread distribution
- contribution patterns across maintainers and collaborators

## Demo Gallery

### [Git](https://github.com/git/git)

https://nshcr.github.io/git-commits-threadline/git__git/

![git final mode - full history](./screenshots/git.png)

For `git`, the graph is showcased in **Final** mode because it better reveals long-range evolution, commit density, and time-stage distribution across a very large history.

![git final mode - origin/todo highlighted](./screenshots/git_highlight_todo.png)

For the same repository, this view highlights only `origin/todo`, making a single branch thread stand out inside the full historical topology.

### [Gitoxide](https://github.com/GitoxideLabs/gitoxide)

https://nshcr.github.io/git-commits-threadline/GitoxideLabs__gitoxide/

![gitoxide demo](./screenshots/gitoxide.png)

### [GitButler](https://github.com/gitbutlerapp/gitbutler)

https://nshcr.github.io/git-commits-threadline/gitbutlerapp__gitbutler/

![gitbutler demo](./screenshots/gitbutler.png)

### [tree-sitter](https://github.com/tree-sitter/tree-sitter)

https://nshcr.github.io/git-commits-threadline/tree-sitter__tree-sitter/

![tree-sitter demo](./screenshots/tree-sitter.png)

## Rendering Modes: Animate vs Final

The graph provides two complementary reading modes:

- **Animate mode**
    - Plays commits progressively over time.
    - Best for understanding **growth dynamics**: sparse early activity, gradual expansion, then dense late-stage development.
    - Tends to look more **non-linear**, with stronger accumulation near later phases.

- **Final mode**
    - Loads all chunks, renders the completed graph, then lets the force layout settle.
    - Best for understanding **global structure** and **time-stage correlation** at full scale.
    - Especially effective for large and long-lived repositories like `git`.

In short: **Animate shows how a project grows**, while **Final shows the full historical geometry at once**.

### Keyboard controls

- With focus on the page, press **Space** to play or pause and **← / →** to step by day.
- Use **Tab** to reach the mode selector, playback toolbar, timeline and speed slider. Arrow keys operate the focused control.
- Pause playback to filter the graph. In either legend column, use **↑ / ↓** to move and **Space** or **Enter** to select multiple entries.

## Getting Started

**Requirements** — [Rust](https://rustup.rs/) 1.95 or newer and [Node.js](https://nodejs.org/) with [pnpm](https://pnpm.io/). CI uses Node.js 24 and pnpm 10. The exact pnpm version is pinned in `frontend/package.json`.

```bash
git clone https://github.com/nshcr/git-commits-threadline.git
cd git-commits-threadline

cd frontend && pnpm install && cd ..
./scripts/export.sh        # builds frontend + generates graph data → dist/
npx serve dist             # preview locally
```

For GitHub Pages subpath deployments, set `BASE_PATH` before running export:

```bash
BASE_PATH=/git-commits-threadline/ ./scripts/export.sh
```

### Large repositories

The exporter uses up to four workers to write chunks. When Git's commit-graph index is available, it also decodes commits in parallel and merges the batches in traversal order. Repositories without an index use a shared object cache during traversal.

Once the graph contains more than 10,000 commits, both playback modes move the force simulation to a Web Worker. The page keeps drawing and handling input while the worker computes the next set of positions. Deploy the entire `assets/` directory, including the hashed worker script. If the browser cannot start the worker, the same layout runs on the main thread.

For graphs above that threshold, zooming out to 30% or less enables a WebGL 2 overview on supported hardware. Zooming in brings back the detailed Canvas view with directional arrows. The page also uses Canvas if WebGL is unavailable, a known software renderer is detected, or the graphics context is lost.

## Local Development — Adding Repositories

Each subdirectory under `repos/` is treated as a git repository. `repos/` is git-ignored and local-only.

```bash
# symlink, clone or copy — any works
git clone https://github.com/owner/repo.git repos/repo
ln -s /path/to/local-repo repos/local-repo
```

Then rebuild with `./scripts/export.sh`.

## CI Repository Config — `repos.yml`

`repos.yml` at the project root lists the repositories built and deployed by CI:

```yaml
repositories:
  git:
    - git
  GitoxideLabs:
    - gitoxide
```

The CI workflow reads `repos.yml`, expands it to a parallel matrix (one job per repo), aggregates successful artifacts, and deploys to GitHub Pages.

## Contributing

Contributions are welcome: repository additions, visualization improvements, bug fixes, and feature ideas.

**Add a repository:** edit `repos.yml` and open a PR. CI will start building it automatically once merged.

**Other contributions:** open an issue or PR. The architecture is straightforward:

- Rust backend exports commit graph data
- Vite and TypeScript bundle the two static pages. [UI SDK Web Components](https://ui-sdk.dev/docs/web-components/installation) handle the interface, while D3 handles the layout and Canvas and WebGL render the graph.

## Acknowledgements

- **[Gitoxide](https://github.com/GitoxideLabs/gitoxide)** — a pure-Rust Git implementation that makes traversing commit graphs both fast and a pleasure to work with
- **[D3.js](https://github.com/d3/d3)** — the force simulation and rendering backbone of every graph on this site
- **[UI SDK](https://ui-sdk.dev/)** — controls for repository search and sorting, playback, and the graph legend

## A Note on Authorship

The code in this repository was written almost entirely by Claude (Opus / Sonnet). I directed the design, skimmed the output, and occasionally said "that looks wrong".

If you spot something that indeed looks wrong — feel free to summon your own Claude and have it fix things!

## License

MIT
