# Implementation report: Default menu order: monthly best-sellers first (available ti

- Plan: `.AI/plans/active/default-menu-order-monthly-best-sellers-first-av-2026-12-16.md`
- Task: T-20261216-08
- Status: in-progress
- Generated: 2026-12-16T14:05:23.128Z
- Last verification: 2026-12-16T14:05:14.244Z (fail, mode: full)

## Files changed (working tree, staged + unstaged vs HEAD)

```
.AI/state/execution-history.json            | 566 ++++++++++++++++++++++++++++
 .AI/state/orchestrator-state.json           |  14 +-
 public/js/menu-table.js                     |  23 +-
 routes/shops.js                             |  16 +-
 tests/unit/category-timings-browser.test.js | 181 +++++++++
 tests/unit/menu-availability-sort.test.js   |  57 +++
 tests/unit/menu-sort-dropdown.test.js       |  97 +++++
 tests/unit/vendor-analytics.test.js         |  98 ++++-
 utils/menu-sort.js                          |  15 +-
 utils/vendor-analytics.js                   |  61 ++-
 views/partials/menu-table.ejs               |   1 +
 views/shops/menu.ejs                        |   3 +
 12 files changed, 1111 insertions(+), 21 deletions(-)
```

## Working-tree state (staged / unstaged / untracked / deleted)

- Staged (0):
- none

- Unstaged (12):
- `.AI/state/execution-history.json`
- `.AI/state/orchestrator-state.json`
- `public/js/menu-table.js`
- `routes/shops.js`
- `tests/unit/category-timings-browser.test.js`
- `tests/unit/menu-availability-sort.test.js`
- `tests/unit/menu-sort-dropdown.test.js`
- `tests/unit/vendor-analytics.test.js`
- `utils/menu-sort.js`
- `utils/vendor-analytics.js`
- `views/partials/menu-table.ejs`
- `views/shops/menu.ejs`

- Untracked (9):
- `.AI/plans/active/default-menu-order-monthly-best-sellers-first-av-2026-12-16.handoff.md`
- `.AI/plans/active/default-menu-order-monthly-best-sellers-first-av-2026-12-16.md`
- `.AI/reports/implementation/default-menu-order-monthly-best-sellers-first-av-2026-12-16-2026-12-16.md`
- `.AI/reports/testing/verify-2026-12-16-134318.md`
- `.AI/reports/testing/verify-2026-12-16-134533.md`
- `.AI/reports/testing/verify-2026-12-16-134742.md`
- `.AI/reports/testing/verify-2026-12-16-140315.md`
- `.AI/reports/testing/verify-2026-12-16-140514.md`
- `.AI/tasks/in-progress/T-20261216-08-default-menu-order-monthly-best-sellers-first-av.md`

- Deleted (0):
- none


## Outstanding issues

- none recorded
