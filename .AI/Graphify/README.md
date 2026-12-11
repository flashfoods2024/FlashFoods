# Graphify — Structural Knowledge

## Authoritative location

The graph **stays in the repository root** at `graphify-out/`, because graphify 0.9.86
resolves its output there by default and `graphify update` operates against it. Do not move
or copy it into `.AI/`; this folder only documents it.

| Artifact | Purpose |
|---|---|
| `graphify-out/graph.json` | authoritative graph (nodes, links, communities, `built_at_commit`) |
| `graphify-out/graph.html` | self-contained visual browser |
| `graphify-out/GRAPH_REPORT.md` | human report: corpus, god nodes, surprises, questions |
| `graphify-out/manifest.json` | per-file semantic-extraction stamps for incremental updates |
| `graphify-out/cache/` | extraction cache |
| `.AI/Graphify/AI_CONTEXT.md` | compact verified context (2.5k words) |
| `.AI/Graphify/AI_CONTEXT_INDEX.md` | routing index (<400 words) |

Current graph (2026-12-12, incremental code update of working tree at `9201d5c` plus the
new-order redirect change): **2,796 nodes · 6,165 edges · 214 communities** over 403 files
(~506k words).
The 2026-12-08 build had 1,974 nodes · 5,093 links · 121 communities. EJS still has no AST
extractor — 55 `.ejs` files are detected as code but contribute no nodes; open views in source.

## How to use it

```bash
graphify query "how does a cart become a paid order"
graphify explain "reservePickupSlot"
graphify path "routes_orders" "utils_inventory"
```

Then open **only** the files the graph cites. The graph is a map, not evidence: verify
behaviour in source before changing it.

## How to update it

After a task is implemented, tested and documented — **once**, at the end:

```bash
graphify update .          # incremental (deterministic AST; no LLM needed)
graphify update . --force  # only if the graph is demonstrably incomplete/wrong
```

Do not update during implementation. Do not rebuild merely to validate this policy.

## Exclusions

`.graphifyignore` keeps temporary and generated material out of the corpus:
`Build/`, `QA/Order-Fulfilment-Diagnosis/`, `QA/Pickup-Verification-Recovery/`, `.AI/Reports/Archive/`, `node_modules/`, `graphify-out/`, `temp/`, `storage/`,
`test-results/`, `playwright-report/`, vendored bundles, `package-lock.json`, `.env`.

## Validation checklist (after an update)

1. `graph.json` loads; counts are plausible for the change size.
2. Changed modules appear with correct `source_file` paths.
3. `GRAPH_REPORT.md` reflects the new build date and corpus.
4. `graph.html` opens.
5. No `Build/` document, cache, report or secret entered the graph.
6. Record date, revision and limitations in the task report.

## Known limitations of the current graph

- EJS has no AST extractor. The 2026-12-08 code-only update omits template file nodes; use
  targeted source inspection for EJS. Earlier semantic graphs contained 49 file-level view nodes.
- Vendored libraries (pdf.js, liquid-gl, Firebase compat SDK) and heavy media were excluded;
  imports into them appear as external stubs.
- The graph is undirected (default build), so opposite-direction relations between the same
  pair collapse; rebuild with `--directed` if direction matters.
- Five thin communities are omitted from `GRAPH_REPORT.md`.
- Documentation concepts are only as complete as the docs that existed when the graph was
  built (reliability and pickup-recovery update 2026-12-08).
