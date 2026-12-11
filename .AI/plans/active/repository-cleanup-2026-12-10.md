# Implementation plan: Production-Safe Repository Cleanup

- Plan id: `repository-cleanup-2026-12-10`
- Task ID: `T-20261210-02`
- Status: in-progress

## Requirement

Remove only proven junk; reorganize `.gitignore`; preserve 100% of runtime,
operational and user work. When uncertain → keep.

## Baseline (2026-12-10, branch `main`, commit `311ccea`)

- `git status`: 3 unstaged deletions, all pre-existing user work:
  `.AI/Reports/implementation/vendor-analytics-dashboard-2026-12-10-2026-12-10.md`,
  `.AI/Reports/scans/scan-2026-12-10.json`,
  `.AI/Reports/testing/verify-2026-12-10.md`
  (capital-R paths; byte-identical content exists at lowercase `.AI/reports/`
  — a user-side case consolidation. DO NOT TOUCH.)
- `sales-query/` committed (`package.json` + lock); hands off entirely.
-money/order-math baseline: 16/16 pass.

## Classification result (evidence in audit report)

DELETE (3 tracked files, unreferenced one-shot/superseded artifacts):
1. `fix_docs.py` — one-shot 2026-11-05 History.md patch script; applied
   (History.md contains "Global mobile shell"); no code references.
2. `~/fix_docs.py` — variant of the same script inside stray `~/` dir; then `rmdir ~/`.
3. `public/js/billing-template-editor.js.backup` — superseded 2026-11-01
   snapshot (current file 72K vs 32K backup, 1837 diff lines); unreferenced.

GITIGNORE: reorganize into sections, dedupe (`storage/`, `temp/`,
`test-results/`, `.env` listed twice), add local-only tool dirs
(`.freebuff/`, `.kilo/`, `.kombai/`). No rule removed; no source ever ignored.

KEEP (documented in report): temp/ + storage/ on-disk contents (ignored;
app-data/throwaway — deleting helps git nothing, risks something), QA + Build
reports (referenced by Status.md/History.md), `test/data/checkout.json`
(unreferenced but tiny → uncertain → keep), all deps (every package traced to
an importer), all views/partials (includes verified), Transcity + Roboto fonts
(referenced; license files kept).

## Risks

- Deleting tracked files is the only irreversible step; mitigated by tiny
  blast radius (3 files, all with full evidence) + git history recovery.
- `~/` rmdir only after both fix_docs copies are gone and dir is empty.

## Tasks

1. [x] Discovery + baseline (acceptance: status recorded, suite spot-check 16/16)
2. [x] Classification + dry-run audit (acceptance: report written before deletions)
3. [ ] Execute deletions + `.gitignore` (acceptance: `git status` shows exactly the intended paths)
4. [ ] Verification: `git diff --check`, syntax, EJS compile, full `test:unit`, orchestrator `verify`, `git check-ignore -v` (acceptance: counts recorded)
5. [ ] Final audit report + Status/History updates (acceptance: `report` generated)

> Planning only. No application code was modified to produce this plan.
