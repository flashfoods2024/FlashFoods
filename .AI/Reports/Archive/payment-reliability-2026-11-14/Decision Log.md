# Decision Log — payment reliability

**D1 — One shared confirmation service instead of three implementations.**
Chosen: `utils/payment-confirmation.js#confirmCapturedRazorpayPayment`, called by browser,
webhook and reconciliation. Rejected: keeping the existing duplicated confirm blocks in
`routes/orders.js` and `routes/webhooks.js` (they had already drifted). Reason: identical
verification, idempotency and refund rules are the only way "exactly one confirmation" holds.

**D2 — Order-first verification (cart-independent).**
Chosen: `/verify-payment` resolves the internal order, then the order's shop credentials.
Rejected: keeping the session-cart requirement. Reason: an expired cart would make a captured
payment unverifiable (audit R1/R2). Backward compatible: the client body is unchanged.

**D3 — Render `authorized` as retryable, not a failure.**
Chosen: `409 PAYMENT_PENDING` + browser retry + reconciliation. Rejected: `400 AMOUNT_MISMATCH`
(the previous behaviour, which stranded the incident payment). Reason: capture commonly follows
authorization by seconds.

**D4 — Recover a late capture instead of always refunding.**
Chosen: reopen → re-reserve pickup slot → confirm through the normal atomic path, only while
the pickup time is ≤30 min past; otherwise refund. Rejected: flipping `cancelled → paid`
directly (no stock/slot validation) and refunding everything (the customer wanted the food).
Reason: requirement C.6 "attempt recovery only when inventory, pickup availability and
business rules permit".

**D5 — Expiry holds unverified orders.**
Chosen: `collectPendingPaymentHoldIds()` + `skipOrderIds`. Rejected: letting expiry ask Razorpay
itself (circular import: payout/inventory module depending on payment modules). Reason:
one-way dependency `server.js → payment-reconciliation → inventory`, and expiry stays a pure
state operation.

**D6 — Bounded reconciliation, not a queue.**
Chosen: 2-minute sweep, 25 orders, per-order backoff (30 s→10 min, 8 attempts), single-flight,
24-hour escalation. Rejected: a job queue/worker (new infrastructure for a Render single
process). Reason: smallest complete change on the existing architecture, documented in
§8 of the report.

**D7 — Tracked manual review instead of inventing an admin alert channel.**
Chosen: `Order.paymentRecovery.state = "manual_review"` + `[payment]` error log. Rejected: new
email/Slack destination (would need an operator-owned address or dependency). Reason: no admin
notification channel exists in the product; the requirement is documented as a limitation.

**D8 — Refund retries check `amount_refunded` first.**
Chosen: read the payment before refunding and treat `amount_refunded ≥ amount` as completed.
Rejected: relying on the `refundStatus` claim alone. Reason: dashboard refunds are invisible to
the app (audit R8), so the claim cannot know about them.

**D9 — Gateway seam for tests.**
Chosen: `utils/razorpay-gateway.js` with `setRazorpayGatewayForTests` (same pattern as
`emailTransport`). Rejected: monkey-patching the Razorpay SDK / `mock.module`. Reason: one
documented seam, production code always calls `razorpayGateway()`.
