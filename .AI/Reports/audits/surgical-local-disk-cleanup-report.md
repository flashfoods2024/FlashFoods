# Surgical local disk cleanup — final report (2026-12-10)

Safety protocol: dry-run manifest approved with exact `APPROVED` before any
deletion. No wildcards, no recursive flags, no symlinks followed, no tracked
file touched, no directories removed, no commit/push/deploy.

## Baseline → post-cleanup

- Branch: `main` (unchanged).
- `git status --short`: byte-identical to baseline except the dry-run's own
  manifest file. Zero new `D` entries — no tracked file was deleted,
  modified, or staged by this task.
- Disk: `du -sh .` **755M → 634M** (121 MB recovered; manifest estimate 119.9 MB).

## Executed deletions (493 explicit paths, all re-verified pre-delete)

| Group | Files | Size |
|---|---|---|
| `temp/` throwaway generator outputs | 351 | 68.6 MB |
| `QA/` regenerable screenshots (`.md`/harness kept) | 65 | 29.1 MB |
| `graphify-out/2026-*` dated snapshot backups (live index + `cache/` kept) | 65 | 24.8 MB |
| `test-results/` run artifacts | 11 | 2.7 MB |
| `playwright-report/index.html` | 1 | 0.5 MB |

Per-file manifest: `.AI/reports/audits/surgical-disk-cleanup-manifest.md`
(493 rows: path, bytes, justification). Execution used an explicit
null-delimited path list (`xargs -0 rm --`), no globbing.

## Deliberately kept

- `storage/`: all 14 files intact (4.2 MB real invoice/template/preview PDFs).
- `.kilo/agent-manager.json`, `.freebuff/project-id`, `.kombai/`: auth/config
  caution, negligible size.
- Empty parent dirs left on disk per protocol (verified still present).
- Live graph index `graphify-out/graph.json` intact; `node --check server.js` passes.

## Remaining risks

- `temp/`, `test-results/`, QA screenshots regenerate on next generator/test
  run — disk will grow again with use; that is normal, not a regression.
- If any QA screenshot is later needed as evidence, it is recoverable only by
  re-running the corresponding check (nothing was tracked, nothing is in git).
