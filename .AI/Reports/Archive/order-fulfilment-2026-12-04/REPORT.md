# Order Fulfilment — Automatic Readiness + Manual Completion

Date: 2026-12-04 · Base revision: `00dd9d369fa16f84abfab64e2d4a1df99a75c450` · Tree: uncommitted

## Goal

Let a vendor opt in to marking accepted orders ready at their scheduled pickup time, and let
the vendor close a ready order manually when a QR/OTP handover is not practical — without
changing payments, checkout, pickup slots, inventory deduction/restoration or the existing
QR/OTP verification. The vendor still accepts, adjusts and cancels every order.

## Implemented

### Setting and snapshot

- `Shop.orderAutomation.autoReadyAtPickupTime` (Boolean, default `false`) and the same field on
  `Order`, written in the same `paid → accepted` update. Existing orders and shops read false.
- `POST /vendor/shop/order-automation` — owner-only (`requireVendorShop`), accepts only the
  exact string `"true"` (or no field for off), rejects other values without overwriting.
- The Manage Menu card is vendor-only (admin unchanged), explains the behaviour, and warns
  that orders without a scheduled pickup time still need manual readiness.

### Durable automatic readiness

- `utils/order-readiness.js` owns the shared `accepted → ready_for_pickup` transition
  (`markOrderReady`), the bounded sweep (`runDueAutomaticReadyOrders`) and its single-flight
  wrapper.
- The order's persisted `pickupTime` is the only schedule. No new `autoReadyAt`, lease, queue,
  outbox or processed flag: `accepted` is the unprocessed state and the atomic transition is
  the claim.
- A candidate must be `accepted`, have the acceptance snapshot `true`, and a BSON `Date`
  `pickupTime <= now`. Missing/null/invalid dates never transition automatically. The vendor
  can still mark ready early.
- `server.js` sweeps at boot and every 30 seconds (`unref`ed), so overdue orders catch up after
  downtime. Multiple instances are safe; only the atomic winner emits the pending count and
  dispatches the ready notification.
- New index: `{ status: 1, "orderAutomation.autoReadyAtPickupTime": 1, pickupTime: 1 }`.

### Manual completion

- `POST /vendor/orders/:id/complete` — full guard chain, owning shop only, JSON for the card
  script and an HTML redirect fallback.
- Uses existing `completeOrderWithInventory` with the atomic filter `{ _id, shop, status:
  "ready_for_pickup" }`; the server stamps `collectedAt` and `pickupMethod: "manual"`.
  Replays, wrong shop, illegal statuses and manual↔QR/OTP races change nothing.
- Reuses the same inventory completion and `issueInvoiceBestEffort` path; success shows a
  handover card and removes the card locally, failure restores the action.
- `pickupMethod` enum gains `"manual"`. The student completed-order copy says the vendor
  confirmed collection instead of falsely claiming a code was used.

### UI

- Pending Orders: **Complete Order** is the primary action; per-card **Verify OTP** is an
  outline secondary action; QR/global verification controls unchanged. Both SSR and polling
  card rendering implement the same single-flight behaviour.
- Manage Menu: Order Automation shares the existing compact settings-card layout; native
  checkbox, normal POST save, no new client framework.
- Student order page keeps OTP/QR copy unchanged and renders truthful manual-handover copy.

## Verification

| Check | Result |
|---|---|
| `node --test tests/unit/order-automation.test.js` | 19/19 |
| `node --test tests/unit/vendor-manual-complete.test.js` | 19/19 |
| `node --test tests/unit/billing-access.test.js` | 13/13 (manual invoice issuance + reuse) |
| `node --test tests/unit/f07-pickup.test.js tests/unit/order-automation.test.js` | 38/38 |
| Full `npm test` | **730/730 pass, 0 fail** (51 files) |
| Isolated Chromium QA | **71/71** at 320/375/390/768/1280/1440 |
| `node --check`, EJS compile, `git diff --check` | clean |

The automation suite includes two real Node.js workers: one is SIGKILLed after its completed
sweep and a fresh process catches up without duplicate notifications; the other starts two
fresh processes against the same due order and proves exactly one winner and one persisted
notification. In-process tests cover repeated sweeps, conflicts, batch draining, per-order
failure continuation and wrapper recovery.

Stale tests were updated positively: `f07-pickup` previously prohibited any vendor
confirmation action, which the new requirement supersedes; all OTP/QR assertions were kept.
`discount` expected two settings cards and now expects three.

## Known limits

- The ready push is dispatched exactly once per successful transition, but it is not replayed
  after a crash between the database write and FCM dispatch. The order state is always correct.
- The sweep runs only while an application instance is up; boot catch-up covers restarts.
- `utils/order-cancel.js` still accepts only `paid` orders (pre-existing; `accepted`
  cancellation was not part of this task).
- No migration was run; old documents read the default `false`.

## Files

New: `utils/order-readiness.js`, `tests/unit/order-automation.test.js`,
`tests/unit/vendor-manual-complete.test.js`, `tests/fixtures/order-automation-worker.mjs`.

Modified: `models/Shop.js`, `models/Order.js`, `routes/vendor.js`, `server.js`,
`views/vendor/menu.ejs`, `views/partials/menu-manager.ejs`, `views/vendor/pending-orders.ejs`,
`views/orders/show.ejs`, `tests/unit/f07-pickup.test.js`, `tests/unit/discount.test.js`,
`tests/unit/billing-access.test.js`, permanent `.AI/` docs, Graphify output.

No commit, push, deploy, migration or configured/production database action was performed.
