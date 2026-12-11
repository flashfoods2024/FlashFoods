# Handoff: Fix refund error persistence and add safe retry mechanism

- Plan: `.AI/plans/active/fix-refund-error-persistence-and-add-safe-retry--2026-12-11.md`
- Task: T-20261211-08 (in-progress)
- Started: 2026-12-11T13:20:00.000Z

## For the executing agent

Change the vendor cancel/refund flow so a gateway failure persists the exact
error (into `Order.paymentRecovery`) and can be safely retried, preserving the
atomic `refundStatus` single-flight claim. No schema change, no new dependency.

## Checkpoints

- [x] task implementation (order-cancel, routes/vendor, pending-orders view, tests)
- [x] focused tests pass (order-cancel 9/9; order-adjust + payment-reliability + f07-qr-guard 66/66; f07-pickup 41/41)
- [x] verification recorded (`verify --full` → **846/846 pass**, `git diff --check` clean)

## Changes (application code)

1. `utils/order-cancel.js`
   - `cancelOrderPaid` gains `retry = false`. The single-flight claim is now
     `refundStatus: none|null → pending` (first attempt) or
     `refundStatus: failed → pending` (explicit retry).
   - On gateway failure the catch now persists
     `paymentRecovery.{state:"manual_review", reason:"refund_failed", lastError}`
     (truncated to 200 chars) instead of leaving the ledger empty.
   - On success the finalize also sets `paymentRecovery.{state:"refunded", resolvedAt}`
     so the ledger never stays "manual_review" after a later success.

2. `routes/vendor.js`
   - `refundViaRazorpay` now checks the gateway's `amount_refunded` before issuing a
     refund and returns `{ id: "" }` when the money is already back (a timed-out first
     attempt that actually succeeded) — never a second refund. `status !== "captured"`
     guard unchanged.
   - Extracted `makeGatewayRefundFn(gateway, shop)` and reused it in the cancel route.
   - New `POST /vendor/orders/:id/retry-refund` (vendor-auth, shop-scoped) calls
     `cancelOrderPaid({ retry: true })` and reuses the existing result/flash handling.
   - `GET /vendor/orders/pending.json` now exposes `refundStatus` and `refundError`
     (`paymentRecovery.lastError`) so the polling client can render the retry UI.

3. `views/vendor/pending-orders.ejs`
   - Failed-refund cards show a `.refund-failed-banner` with the persisted error and a
     "Retry Refund" button (POST `/retry-refund`) in place of "Cancel". Wired through both
     the server EJS render and the client-side `cardHtml` poll renderer.

4. `tests/unit/order-cancel.test.js` — 5 new tests: error persistence, successful retry
   (gateway called once + ledger `refunded`), retry refused when not `failed`, concurrent
   retries single-flight, and the already-refunded sentinel finalizing without a second refund.

## Out of scope (unchanged, per task)

- No schema/migration; only existing `paymentRecovery` fields used.
- No webhook-secret handling change; no `.env` key changes.
- `utils/order-adjust.js` (partial/adjust refund) left as-is — its failed-refund error is
  still stdout-only (documented gap, not part of this task).

## Verification

- `node --test tests/unit/order-cancel.test.js` → 9/9.
- `node --test tests/unit/order-adjust.test.js tests/unit/payment-reliability.test.js tests/unit/f07-qr-guard.test.js` → 66/66.
- `node --test tests/unit/f07-pickup.test.js` → 41/41.
- `node scripts/orchestrator.mjs verify --full` → `npm test` **846/846 pass**; `git diff --check` clean.
