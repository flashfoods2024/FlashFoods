# Handoff: Delivery timings: daily delivery window on Shop Delivery set

- Plan: `.AI/plans/active/delivery-timings-daily-delivery-window-on-shop-d-2026-12-16.md`
- Task: T-20261216-02 (pending → in-progress)
- Started: 2026-12-16T10:40:57.604Z

## For the executing agent

1. Read root `AGENTS.md`, then `.AI/README.md` and the mapped docs.
2. Implement the plan's tasks in order; keep diffs minimal.
3. Run focused tests, then `node scripts/orchestrator.mjs verify --check-only`.
4. Record evidence in this file; do not claim unverified completion.

## Checkpoints

- [x] task implementation
- [x] focused tests pass
- [x] verification recorded

## Evidence (2026-12-16)

- Implemented per plan: additive `Shop.deliveryStartTime`/`deliveryEndTime`; IST window validation and matching in `utils/delivery.js` reusing `utils/shop-hours.js`; `validateDeliveryRequest` window check with `now`; vendor POST `/vendor/menu/delivery` validates first; cart route/view hide Delivery and show window hint when outside; Delivery card time inputs added.
- Focused: `delivery-settings.test.js` 14/14, `delivery-checkout.test.js` 20/20, `delivery-browser-flow.test.js` 9/9.
- `verify --full`: 972 tests, 970 pass, 2 fail — exactly `tests/unit/inventory.test.js:658` and `tests/unit/shop-hours.test.js:1621` (deferred Category Timings).
- `check-goal.mjs`: 13/13, exit 0.
- `routes/orders.js` needed no edit: all four checkout paths already call `validateDeliveryRequest`.
- Live mobile visual check of the vendor Delivery card and cart hint was not done here.
