# The codebase graph (for agents working on GameGrid's code)

This page is for coding agents that **change GameGrid itself**. It is not about agents that use the app, which the rest of this folder covers. A graphify knowledge graph (the `graphifyy` Python package) of the repo turns "where is X, and what touches it?" into one query instead of a long grep-and-read session. Use it first.

Status: graph built 2026-11-30 from `main`. It covers the whole repo except images: about 8,300 nodes, 21,900 edges and 269 named communities.

## Where it is

`graphify-out/` at the repo root. The folder is git-ignored (`.gitignore`), so each machine builds its own copy. If it's missing, build it with `/graphify` (see below).

| File | Use it for |
|---|---|
| `graphify-out/GRAPH_REPORT.md` | The map: god nodes (the most connected things), the 269 communities with their files, surprising cross-links, and gaps |
| `graphify-out/graph.json` | The graph the query commands read |
| `graphify-out/graph.html` | An interactive view for people. At this size it shows one node per community |

## How to use it

Run these from the repo root. Install the tool with `pipx install graphifyy`. If `graphify` isn't on your PATH, it's in pipx's venv folder (`pipx environment` shows where). In Claude Code, `/graphify query …` does the same.

```powershell
graphify query "how does task sync reach GitHub?" --budget 2500   # broad: the nodes and edges around a question
graphify query "how does task sync reach GitHub?" --dfs           # follow one path deep
graphify path "syncConnection()" "src/desktop/githubBroker.ts::request()" --undirected   # shortest link between two things
graphify explain "createIndexer()"                                 # one node, its file, and its neighbours
```

- If a name matches several nodes, the command lists them. Retry with `path::symbol`, as in the `path` example above.
- `path` follows edge direction unless you add `--undirected`, and it often finds nothing without it. A shortest path that runs through a hub such as `payload`, `vitest` or `react` only means both ends import that package. To follow a real flow, use `query --dfs` and read the files it names.
- If the output says `TRUNCATED`, raise `--budget` or ask a narrower question.
- Every node gives its `src=` file and `loc=` line. **Open that file and check it before you edit.** The graph is a snapshot and lines move.

## Rules

1. **Query the graph before searching widely.** Start with `GRAPH_REPORT.md` or a `query`, then read only the files it points to.
2. **The source is the truth, not the graph.** About 2% of edges are `INFERRED` (guessed by a model), and each shows its confidence. Check those before relying on them.
3. **It's read-only.** Querying changes nothing, so it doesn't need `scripts/gate-lock.mjs`. Don't commit `graphify-out/`.
4. **Refresh after big merges** with `/graphify --update`. It re-extracts only changed files. It will also offer to read the repo's images, because the first build skipped them on purpose. Skip them unless you need them.
