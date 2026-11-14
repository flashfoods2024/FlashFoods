# Implementation Plan — payment reliability

## Modules

1. `utils/payment-log.js` (new) — allowlisted structured logging, `[payment] JSON`.
2. `utils/razorpay-gateway.js` (new) — `fetchPayment`, `fetchOrderPayments`, `refundPayment`
   behind one seam; `setRazorpayGatewayForTests` for tests.
3. `utils/payment-confirmation.js` (new) — `confirmCapturedRazorpayPayment`,
   `retryPendingRefund`, `describePaymentState`; late-capture recover/refund/manual-review.
4. `utils/payment-reconciliation.js` (new) — `reconcilePendingRazorpayPayment`,
   `reconcilePendingRazorpayPayments`, `collectPendingPaymentHoldIds`.
5. `routes/webhooks.js` — use the service; add `order.paid`; captured-only; payload amount check.
6. `routes/orders.js` — rewrite `/verify-payment`; `paymentState` in status endpoints; new
   Razorpay-order-id status route; remove credential debug block.
7. `utils/inventory.js` — `skipOrderIds` on expiry (additive).
8. `server.js` — reconcile-before-expire + 2-minute reconciliation interval.
9. `models/Order.js` — additive `paymentConfirmedVia`, `paymentRecovery`, `paymentReconciliation`.
10. `views/cart/index.ejs`, `views/orders/show.ejs` — recovery UI and honest states.

## Data flow

All confirms → `confirmCapturedRazorpayPayment` → `confirmOrderWithInventory` (atomic
`pending_payment → paid`, stock deduction) → `emitPendingCount` + `dispatchNewOrderNotification`.

## Risks and mitigations

- Double confirmation → atomic status precondition + `webhookEventId`; tested by race.
- Double refund → `refundStatus` claim + `amount_refunded` probe; tested.
- Expiry cancelling a paid order → guard holds ambiguous/confirmed orders; tested.
- Notification failure reversing payment → notifications isolated in try/catch.
- Backwards compatibility → additive schema, same route contracts, no new dependency.

## Rollout

Code only. Operator: set `RAZORPAY_WEBHOOK_SECRET`, deploy, register the dashboard webhook,
send a test delivery, verify 200 + logs. Rollback = redeploy `9e120e6`; no data migration.
