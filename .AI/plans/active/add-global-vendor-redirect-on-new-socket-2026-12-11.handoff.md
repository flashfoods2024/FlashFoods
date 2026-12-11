# Handoff: Add global vendor redirect on new Socket

- Plan: `.AI/plans/active/add-global-vendor-redirect-on-new-socket-2026-12-11.md`
- Task: T-20261211-15 (pending → in-progress)
- Started: 2026-12-11T19:15:15.352Z

## For the executing agent

1. Read root `AGENTS.md`, then `.AI/README.md` and the mapped docs.
2. Implement the plan's tasks in order; keep diffs minimal.
3. Run focused tests, then `node scripts/orchestrator.mjs verify --check-only`.
4. Record evidence in this file; do not claim unverified completion.

## Checkpoints

- [ ] task implementation
- [ ] focused tests pass
- [ ] verification recorded

## Implementation evidence

- [x] task implementation
  - `socket/index.js`: `emitNewOrder(shopId, orderId)` → `new_order` in `shop:<id>`.
  - `routes/orders.js` (Easebuzz callback, PhonePe/Razorpay post-verify, mock
    checkout) and `utils/payment-confirmation.js#notifyVendor`: emit on new
    captured orders only.
  - `public/js/notification-manager.js`: `new_order` listener → redirect to
    `/vendor/orders/pending` for `/vendor/*` pages other than the pending page.
  - `views/partials/header.ejs`: one `NotificationManager` per vendor page;
    `views/vendor/pending-orders.ejs` keeps a guarded fallback.
  - `tests/unit/fcm.test.js`: `emitNewOrder` no-op before socket init.
- [x] focused tests pass — `node --test tests/unit/fcm.test.js` 17/17;
  `vendor-completed-orders` + `f07-pickup` 63/63.
- [x] verification recorded — `.AI/reports/testing/verify-2026-12-11-192406.md`
  PASS (full) on the final tree, `npm test` 866/866; earlier `191701` run also PASS.

Not committed or pushed.
