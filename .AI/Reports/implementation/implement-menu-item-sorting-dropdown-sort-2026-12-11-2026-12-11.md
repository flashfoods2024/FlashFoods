# Implementation report: Implement menu item sorting dropdown (?sort=)

- Plan: `.AI/plans/active/implement-menu-item-sorting-dropdown-sort-2026-12-11.md`
- Task: T-20261211-14
- Status: in-progress
- Generated: 2026-12-11T15:27:44.111Z
- Last verification: 2026-12-11T15:27:33.192Z (pass, mode: full)

## Files changed (working tree, staged + unstaged vs HEAD)

```
.AI/Reports/audits/repository-cleanup-report.md    | 128 -----
 .../audits/surgical-disk-cleanup-manifest.md       | 502 ------------------
 .../audits/surgical-local-disk-cleanup-report.md   |  42 --
 ...ction-for-pay-uajunsgd-2026-12-11-2026-12-11.md | 122 -----
 ...entation-plan-for-per--2026-12-11-2026-12-11.md | 118 -----
 ...rictly-enforcing-shop--2026-12-11-2026-12-11.md | 127 -----
 ...ce-and-add-safe-retry--2026-12-11-2026-12-11.md | 125 -----
 ...tion-to-expose-razorpa-2026-12-11-2026-12-11.md | 125 -----
 ...e-investigation-2026-12-11-2026-12-11-124321.md | 122 -----
 ...-failure-investigation-2026-12-11-2026-12-11.md | 122 -----
 ...ily-order-number-produ-2026-12-11-2026-12-11.md | 122 -----
 .../release-qa-audit-2026-12-10-2026-12-10.md      |  29 --
 .../repository-cleanup-2026-12-10-2026-12-10.md    |  25 -
 .../testing/flashfoods-full-e2e-qa-2026-12-10.md   |  75 ---
 .../flashfoods-regression-results-2026-12-10.md    |  53 --
 .../flashfoods-smoke-test-results-2026-12-10.md    |  46 --
 .AI/Reports/testing/verify-2026-12-11-120129.md    |  84 ---
 .AI/Reports/testing/verify-2026-12-11-120305.md    |  84 ---
 .AI/Reports/testing/verify-2026-12-11-120441.md    |  84 ---
 .AI/Reports/testing/verify-2026-12-11-121001.md    |  59 ---
 .AI/Reports/testing/verify-2026-12-11-124051.md    |  59 ---
 .AI/Reports/testing/verify-2026-12-11-124319.md    |  59 ---
 .AI/Reports/testing/verify-2026-12-11-125010.md    |  59 ---
 .AI/Reports/testing/verify-2026-12-11-132036.md    |  96 ----
 .AI/Reports/testing/verify-2026-12-11-132210.md    |  96 ----
 .AI/Reports/testing/verify-2026-12-11-132834.md    |  96 ----
 .AI/Reports/testing/verify-2026-12-11-133007.md    |  96 ----
 .AI/Reports/testing/verify-2026-12-11-135841.md    | 102 ----
 .AI/Reports/testing/verify-2026-12-11.md           |  84 ---
 .AI/state/execution-history.json                   | 566 +++++++++++++++++++++
 .AI/state/orchestrator-state.json                  |  34 +-
 public/js/menu-table.js                            |  44 ++
 routes/shops.js                                    |  28 +-
 routes/vendor.js                                   |  35 ++
 tests/unit/f07-pickup.test.js                      |  29 +-
 utils/menu-sort.js                                 |  74 +++
 utils/vendor-analytics.js                          |  18 +
 views/shops/menu.ejs                               |  13 +-
 views/vendor/completed-orders.ejs                  |  19 +-
 39 files changed, 843 insertions(+), 2958 deletions(-)
```

## Working-tree state (staged / unstaged / untracked / deleted)

- Staged (0):
- none

- Unstaged (39):
- `.AI/Reports/audits/repository-cleanup-report.md`
- `.AI/Reports/audits/surgical-disk-cleanup-manifest.md`
- `.AI/Reports/audits/surgical-local-disk-cleanup-report.md`
- `.AI/Reports/implementation/diagnose-razorpay-api-rejection-for-pay-uajunsgd-2026-12-11-2026-12-11.md`
- `.AI/Reports/implementation/finalize-executable-implementation-plan-for-per--2026-12-11-2026-12-11.md`
- `.AI/Reports/implementation/fix-access-forbidden-by-strictly-enforcing-shop--2026-12-11-2026-12-11.md`
- `.AI/Reports/implementation/fix-refund-error-persistence-and-add-safe-retry--2026-12-11-2026-12-11.md`
- `.AI/Reports/implementation/fix-refund-error-serialization-to-expose-razorpa-2026-12-11-2026-12-11.md`
- `.AI/Reports/implementation/historical-razorpay-refund-failure-investigation-2026-12-11-2026-12-11-124321.md`
- `.AI/Reports/implementation/historical-razorpay-refund-failure-investigation-2026-12-11-2026-12-11.md`
- `.AI/Reports/implementation/investigate-and-correct-daily-order-number-produ-2026-12-11-2026-12-11.md`
- `.AI/Reports/implementation/release-qa-audit-2026-12-10-2026-12-10.md`
- `.AI/Reports/implementation/repository-cleanup-2026-12-10-2026-12-10.md`
- `.AI/Reports/testing/flashfoods-full-e2e-qa-2026-12-10.md`
- `.AI/Reports/testing/flashfoods-regression-results-2026-12-10.md`
- `.AI/Reports/testing/flashfoods-smoke-test-results-2026-12-10.md`
- `.AI/Reports/testing/verify-2026-12-11-120129.md`
- `.AI/Reports/testing/verify-2026-12-11-120305.md`
- `.AI/Reports/testing/verify-2026-12-11-120441.md`
- `.AI/Reports/testing/verify-2026-12-11-121001.md`
- `.AI/Reports/testing/verify-2026-12-11-124051.md`
- `.AI/Reports/testing/verify-2026-12-11-124319.md`
- `.AI/Reports/testing/verify-2026-12-11-125010.md`
- `.AI/Reports/testing/verify-2026-12-11-132036.md`
- `.AI/Reports/testing/verify-2026-12-11-132210.md`
- `.AI/Reports/testing/verify-2026-12-11-132834.md`
- `.AI/Reports/testing/verify-2026-12-11-133007.md`
- `.AI/Reports/testing/verify-2026-12-11-135841.md`
- `.AI/Reports/testing/verify-2026-12-11.md`
- `.AI/state/execution-history.json`
- … +9 more

- Untracked (25):
- `.AI/plans/active/diagnose-daily-order-number-and-dual-verificatio-2026-12-11.handoff.md`
- `.AI/plans/active/diagnose-daily-order-number-and-dual-verificatio-2026-12-11.md`
- `.AI/plans/active/implement-menu-item-sorting-dropdown-sort-2026-12-11.handoff.md`
- `.AI/plans/active/implement-menu-item-sorting-dropdown-sort-2026-12-11.md`
- `.AI/plans/active/verify-env-guard-2026-12-11.handoff.md`
- `.AI/plans/active/verify-env-guard-2026-12-11.md`
- `.AI/plans/active/verify-ui-label-and-rate-limit-2026-12-11.handoff.md`
- `.AI/plans/active/verify-ui-label-and-rate-limit-2026-12-11.md`
- `.AI/reports/implementation/diagnose-daily-order-number-and-dual-verificatio-2026-12-11-2026-12-11.md`
- `.AI/reports/implementation/vendor-analytics-dashboard-2026-12-10-2026-12-10.md`
- `.AI/reports/implementation/verify-env-guard-2026-12-11-2026-12-11.md`
- `.AI/reports/implementation/verify-ui-label-and-rate-limit-2026-12-11-2026-12-11.md`
- `.AI/reports/scans/`
- `.AI/reports/testing/verify-2026-12-10.md`
- `.AI/reports/testing/verify-2026-12-11-143010.md`
- `.AI/reports/testing/verify-2026-12-11-145202.md`
- `.AI/reports/testing/verify-2026-12-11-145557.md`
- `.AI/reports/testing/verify-2026-12-11-145726.md`
- `.AI/reports/testing/verify-2026-12-11-152602.md`
- `.AI/reports/testing/verify-2026-12-11-152733.md`
- `.AI/tasks/in-progress/T-20261211-11-verify-env-guard.md`
- `.AI/tasks/in-progress/T-20261211-12-diagnose-daily-order-number-and-dual-verificatio.md`
- `.AI/tasks/in-progress/T-20261211-13-verify-ui-label-and-rate-limit.md`
- `.AI/tasks/in-progress/T-20261211-14-implement-menu-item-sorting-dropdown-sort.md`
- `tests/unit/menu-sort-dropdown.test.js`

- Deleted (29):
- `.AI/Reports/audits/repository-cleanup-report.md`
- `.AI/Reports/audits/surgical-disk-cleanup-manifest.md`
- `.AI/Reports/audits/surgical-local-disk-cleanup-report.md`
- `.AI/Reports/implementation/diagnose-razorpay-api-rejection-for-pay-uajunsgd-2026-12-11-2026-12-11.md`
- `.AI/Reports/implementation/finalize-executable-implementation-plan-for-per--2026-12-11-2026-12-11.md`
- `.AI/Reports/implementation/fix-access-forbidden-by-strictly-enforcing-shop--2026-12-11-2026-12-11.md`
- `.AI/Reports/implementation/fix-refund-error-persistence-and-add-safe-retry--2026-12-11-2026-12-11.md`
- `.AI/Reports/implementation/fix-refund-error-serialization-to-expose-razorpa-2026-12-11-2026-12-11.md`
- `.AI/Reports/implementation/historical-razorpay-refund-failure-investigation-2026-12-11-2026-12-11-124321.md`
- `.AI/Reports/implementation/historical-razorpay-refund-failure-investigation-2026-12-11-2026-12-11.md`
- `.AI/Reports/implementation/investigate-and-correct-daily-order-number-produ-2026-12-11-2026-12-11.md`
- `.AI/Reports/implementation/release-qa-audit-2026-12-10-2026-12-10.md`
- `.AI/Reports/implementation/repository-cleanup-2026-12-10-2026-12-10.md`
- `.AI/Reports/testing/flashfoods-full-e2e-qa-2026-12-10.md`
- `.AI/Reports/testing/flashfoods-regression-results-2026-12-10.md`
- `.AI/Reports/testing/flashfoods-smoke-test-results-2026-12-10.md`
- `.AI/Reports/testing/verify-2026-12-11-120129.md`
- `.AI/Reports/testing/verify-2026-12-11-120305.md`
- `.AI/Reports/testing/verify-2026-12-11-120441.md`
- `.AI/Reports/testing/verify-2026-12-11-121001.md`
- `.AI/Reports/testing/verify-2026-12-11-124051.md`
- `.AI/Reports/testing/verify-2026-12-11-124319.md`
- `.AI/Reports/testing/verify-2026-12-11-125010.md`
- `.AI/Reports/testing/verify-2026-12-11-132036.md`
- `.AI/Reports/testing/verify-2026-12-11-132210.md`
- `.AI/Reports/testing/verify-2026-12-11-132834.md`
- `.AI/Reports/testing/verify-2026-12-11-133007.md`
- `.AI/Reports/testing/verify-2026-12-11-135841.md`
- `.AI/Reports/testing/verify-2026-12-11.md`


## Outstanding issues

- none recorded
