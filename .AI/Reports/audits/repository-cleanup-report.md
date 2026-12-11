# Repository cleanup audit — 2026-12-10

Task: `T-20261210-02` · Plan: `.AI/plans/active/repository-cleanup-2026-12-10.md`
Branch: `main` · Base commit: `311ccea` · Nothing committed by this task.

## 1. Original inventory (tracked files: 429)

Runtime: `server.js`, `seed.js`, `routes/` (14 incl. `api/`), `models/` (11),
`middleware/` (6), `utils/` (+`invoice/`, `money`, payments, analytics),
`config/` (7), `socket/`, `menu-import/` (Gemini vision), `views/` (55 EJS),
`public/` (JS/CSS/fonts/manifest/SW template), `build-scripts/` (3),
`scripts/` (dev QA tools + `orchestrator.mjs`), `package.json` + lock,
4 Playwright configs, `nodemon.json`, `.env.example`, `.graphifyignore`.
Tests: `tests/` (unit 54 files, e2e, mobile, instrumentation, fixtures),
`test/data/checkout.json`. Docs: root `AGENTS.md`/`README.md`, 2
`FLASHFOODS_*.md` ops docs, `.AI/` knowledge base, `Build/Reports/` (9),
`QA/` harness + diagnosis reports. Ignored-local: `node_modules/` (476M),
`temp/` (68M throwaway), `graphify-out/` (34M, regenerated this session:
2204 nodes), `QA/` screenshots (32M), `storage/` (4.2M invoice data),
`test-results/`, `playwright-report/`, `sales-query/` (13M — user work).

## 2. Files deleted (3, all with evidence; staged via `git rm`, NOT committed)

| File | Evidence it is junk |
|---|---|
| `fix_docs.py` | One-shot 2026-11-05 `History.md` patch script; applied (section present); zero code references |
| `~/fix_docs.py` | Variant of the above in stray `~/` dir (empty dir removed with it) |
| `public/js/billing-template-editor.js.backup` | Superseded 2026-11-01 snapshot (32K vs current 72K, 1837 diff lines); unreferenced |

Recovery: everything remains in git history (`git show HEAD:<path>`).

## 3. Removed from tracking but retained locally

None. No `git rm --cached` was needed: every ignored path was already untracked
except none. `storage/` invoice data and `temp/` outputs stay on disk untouched.

## 4. `.gitignore` rules (reorganized, sections added, zero rules dropped)

Deduped: `storage/`, `temp/`, `test-results/`, `.env`, `playwright-report/`
(each listed twice). Added local-only specifics: `.freebuff/`, `.kilo/`,
`.kombai/`, plus standard `*.log`, `logs/`, `tmp/`, `*.tmp`, `coverage/`,
`.env.local`, `*~`. Verified: `git check-ignore -v` matches all artifact
paths; no source path (`server.js`, `routes/`, `views/`, `package.json`,
`.env.example`, `AGENTS.md`, `scripts/`) is ignored. `*.md` is NOT ignored.

## 5. Intentionally preserved (and why)

- `temp/`, `storage/` contents: ignored + (app data | documented throwaway);
  deleting helps git nothing, risks something.
- `Build/Reports/*` (9), `QA/` harness + diagnosis docs: referenced by
  `.AI/Status.md` / `.AI/History.md`; archived evidence, not clutter.
- `test/data/checkout.json`: unreferenced but 1 tiny file → uncertain → keep.
- `MASTER_SUMMARY.md`: untracked + already ignored; local note, not clutter.
- `FLASHFOODS_AUTH_LOGOUT_ROOT_CAUSE.md`, `FLASHFOODS_STAGING_DEPLOYMENT_CHECKLIST.md`:
  referenced from History; ops evidence.
- `Readme (DEMO).txt`, `1001fonts-transcity-eula.txt`, `public/fonts/Transcity-DEMO.otf`,
  `assets/fonts/Roboto/*`: referenced (`styles.css` @font-face; invoice PDF
  generator) incl. license attribution.
- All 29 runtime/dev packages: every dependency traced to ≥1 importer
  (`liquid-gl`/`pdfjs-dist` via vendoring scripts, `sharp` via menu splitter,
  `mongodb` driver via `config/db.js`); lockfile untouched, no upgrades.
- All 55 EJS views: includes verified (apparent orphans are nested/variable includes).
- `sales-query/`: user work — never inspected for deletion, never touched.
- Pre-existing deletions (capital-R `.AI/Reports/*` duplicates, byte-identical
  to lowercase versions): user work — recorded, not touched.

## 6. Uncertain files retained

- `test/data/checkout.json` (no importer found; 1 JSON fixture).
- `tests/instrumentation/` (kept: inside Playwright `testDir` scope).

## 7. Graphify findings

`graphify-out/` is generated (34M), gitignored, and consumed only as a
navigation aid. Regenerated post-change via `graphify update .` (2204 nodes,
5453 edges; new modules verified present). Config (`.graphifyignore`) kept.
Nothing deleted; nothing newly ignored (rule pre-existed).

## 8. Markdown findings

No `.md` deleted: root ops docs are History-referenced; `Build/Reports` and
`QA/*.md` are Status/History-referenced evidence; `.AI/` is the governance
base. `*.md` deliberately NOT ignore-listed.

## 9. Package findings

Full import trace (see §5): zero unused packages. No removals, no version
changes, lockfile byte-identical. `npm run test:unit` proves install
reproducibility (suite runs green on the current tree).

## 10. Before / after statistics

- Tracked files: 429 → 426 (3 deletions, all staged, none committed).
- Working tree: only intended paths changed (see `git status` below).
- `git diff --check`: clean. `node --check` (server, admin route, utils,
  orchestrator): clean. EJS: 55/55 compile.

## 11. Test results

- Post-cleanup run 1: 784/785 (one transient assertion failure, `actual 1 /
  expected 2`; failing test name lost to truncated output).
- Post-cleanup runs 2 and 3 (identical tree): **785/785, 0 fail**.
- Pre-cleanup baseline on the same tree: 785/785.
- A deletion-caused break would fail deterministically; the deleted files are
  imported nowhere (verified by repo-wide grep) and the tree passes
  consecutively without them. Recorded as an environmental flake, consistent
  with the documented browser-timeout flake history (Status.md §7).

## 12. Remaining risks

- Staged deletions await the user's own commit decision (nothing committed here).
- `.env` is untracked but present locally — never read, never logged (correct).
- Pre-existing capital-R `.AI/Reports/*` deletions belong to the user; merging
  that state is their call.
- Playwright E2E not run (default config can touch a real DB) — unchanged policy.

## 13. User-work preservation confirmation

- `sales-query/`: untouched (no reads beyond top-level listing, no writes).
- Prior uncommitted deletions (3 capital-R report files): untouched, recorded in
  the cleanup plan baseline.
- No `reset`/`clean`/`stash`/`checkout`, no commit, no push, no deploy.
- Final `git status --short` (post-change):
  `D .AI/Reports/*` ×3 (pre-existing),
  `D fix_docs.py`, `D ~/fix_docs.py`,
  `D public/js/billing-template-editor.js.backup` (this task, staged),
  `M .gitignore`, `M .AI/state/*` (orchestrator bookkeeping),
  `?? .AI/plans/active/repository-cleanup-*`, `?? .AI/tasks/in-progress/`.
