# Implementation plan: Investigate and correct daily order number production UI mis

- Plan id: `investigate-and-correct-daily-order-number-produ-2026-12-11`
- Created: 2026-12-11T12:09:27.982Z
- Status: planned

## Requirement

Investigate and correct daily order number production UI mismatch

## Affected components

- `views/vendor/pending-orders.ejs` — SSR header (L276) + `cardHtml` + reminder text + verify input; all prefer daily number with shortId fallback (verified correct, no change)
- `routes/vendor.js` — `getPendingOrders` (no field exclusion) + `pending.json` (`dailyOrderNumber/Date/Label`, OTP excluded); 3 handover builders (verified correct, no change)
- `models/Order.js` — daily fields + partial-unique/sparse-unique indexes (verified correct, no change)
- Production build `flashfoods.in/version.json` → `311ccea` (2026-12-10): predates the feature, which exists only uncommitted in this tree

## Finding (read-only investigation, 2026-12-11)

- `#CDF602` is the legacy shortId fallback branch rendering for an order row
  without daily fields — correct behavior for the code production runs.
- Historical-vs-new is moot on the current production build: build `311ccea`
  has no allocator, so even orders created today carry no daily number.
- Render path in this tree is proven correct (F07 HTML asserts `#007` for
  numbered orders, shortId fallback for historical; verify label reads
  "Enter OTP or daily number", button "Verify").
- Correction required: commit the feature and redeploy production. No
  application-code change is warranted (fallback must be retained per scope).

## Dependencies

1. Code-correctness evidence before any deploy claim (tasks 1-2).
2. Human/CI deploy step is outside agent authority (no prod access, no unilateral commits sweeping unrelated work).

## Risks

- Deploying from this dirty tree would sweep unrelated changes (orchestrator mods, cleanup deletions, .AI churn) — deploy from a clean feature branch cut from `311ccea` plus only the reviewed feature diff.
- First production boot runs `ensureCriticalIndexes` + partial/sparse index builds — deploy off-peak.

## Tasks (each independently verifiable)

1. [ ] Record render-path evidence: EJS conditional, `pending.json` projection, handover fallback, verify input label/button/pattern (acceptance: cited line numbers, no edits needed)
2. [ ] Re-run focused regression suites: `daily-order-number`, `f07-pickup`, `f07-qr-guard`, `qr-pickup`, `otp`, `inventory`, `invoice-flow` (acceptance: all green)
3. [ ] Confirm production build id vs feature lineage: `version.json` commit vs `git ls-files` feature-file absence (acceptance: recorded above — prod `311ccea`, feature uncommitted)
4. [ ] Write deploy handoff: commit scope (feature files only), redeploy step, post-deploy rendered-page checklist (`#NNN` on new orders, shortId on pre-deploy orders, label/button text, daily+OTP verify live test) (acceptance: report filed, no prod touched by agent)

## Rollback & safety boundaries

- No application-code modifications in this task; no commits, pushes, or production deploys by the agent.
- Never remove the shortId fallback; never weaken OTP/QR/auth.



> Planning only. No application code was modified to produce this plan.
