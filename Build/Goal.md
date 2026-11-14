# Goal — Payment reliability remediation (2026-11-14)

## Request (verbatim, abbreviated)

Fix the production payment reliability issue documented in
`Build/Reports/FLASHFOODS_PAYMENT_FAILURE_ROOT_CAUSE_AUDIT.md`: a captured ₹88 Razorpay payment
left the order in `pending_payment`, never reached the vendor, and needed a manual refund.
Eliminate these failure conditions while retaining the existing Razorpay checkout and
integration:

- frontend verification must retry, time out and recover instead of hanging on "Processing...";
- webhooks (`payment.captured`, `payment.failed`, `order.paid`) must confirm payments
  independently of the browser;
- a late capture after the 60-minute expiry must never be silently swallowed;
- reconciliation must verify unresolved pending payments against Razorpay before/without expiry;
- the student portal must reflect payment/refund recovery states;
- the vendor must receive confirmed orders through the existing architecture;
- payment observability without secrets;
- regression tests for every scenario in the brief.

## Problem

`confirmOrderWithInventory` (the only `pending_payment → paid` writer) is reachable from two
callers: the browser `POST /verify-payment` and the webhook. No webhook was registered, so the
browser was the sole channel; its single unguarded `fetch` can be lost on a slow connection, and
nothing server-side ever recovers the captured payment. The 60-minute sweep cancels on age alone,
and a late `payment.captured` on a cancelled order is swallowed without refund or alert.

## Desired outcome

A captured Razorpay payment always ends in exactly one of: a confirmed order (visible to the
vendor), or a tracked refund/recovery record. No silent "money captured, no order" state.

## In scope

- `POST /verify-payment` hardening (cart decoupling, terminal/pending classification, idempotency).
- `routes/webhooks.js` hardening (`payment.captured`, `payment.failed`, `order.paid`, payload
  amount/currency verification, shared confirmation service).
- Shared confirmation service used by browser, webhook and reconciliation.
- Late-capture recovery/refund for cancelled (`payment_expired`) orders.
- Backend reconciliation sweep + expiry guard + student-triggered status recovery.
- Student portal payment/refund states; cart-page recovery UI.
- Structured payment logging (allowlisted fields only) and removal of the plaintext credential
  debug block.
- Regression tests, two reports under `Build/Reports/`.

## Out of scope

- Replacing Razorpay Checkout or the gateway; changing prices, discounts, commissions or totals.
- Rotating API keys; configuring the production Razorpay Dashboard webhook; deploying.
- New payment gateways, schema migrations, or rewriting existing payment routes.
- Real charges/refunds in testing; touching production data.

## Acceptance criteria

1. A `payment.captured` webhook confirms a pending order with no browser involvement.
2. A late capture on an expired order is either recovered (stock + pickup availability permit) or
   refunded with a persisted refund reference and a tracked recovery record.
3. Browser verify, webhook and reconciliation racing produce exactly one confirmation and one
   stock deduction.
4. Invalid signature / wrong amount / wrong currency never confirm an order.
5. Expiry does not cancel an order whose gateway state is ambiguous or unreachable.
6. Student status endpoints expose payment state, enforce ownership, and trigger a bounded check.
7. Vendor pending list shows recovered/confirmed orders (unchanged architecture).
8. No secret is logged; the credential debug block is gone.
9. `npm test` passes with no new failures; new payment tests pass.
10. Reports produced: implementation + test matrix.
