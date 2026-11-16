# Test Plan — payment reliability

## Baseline

`node --test tests/unit/payment-verification.test.js tests/unit/webhook-signature.test.js` and
then a full `npm test` before/after the change.

## New suite: `tests/unit/payment-reliability.test.js`

In-memory MongoDB, Express app mounting `webhooksRouter` before `express.json()` (raw body) plus
`ordersRouter`; Razorpay SDK calls replaced through `utils/razorpay-gateway.js`
(`setRazorpayGatewayForTests`), never a real network request.

Covered: normal verify, repeated verify, webhook confirm, duplicate webhook, webhook/verify race,
invalid signature, wrong amount, wrong currency, `payment.failed`, `order.paid` (captured and
authorized payloads), `payment.authorized`, late capture recovered, late capture refunded,
duplicate late capture, reconciliation confirms, reconciliation holds on gateway error,
expiry guard skips ambiguous orders, expiry still cancels a verified-unpaid order, refund retry,
student status endpoint + ownership, cart recovery endpoint + ownership, single deduction across
three channels.

## Frontend

No browser checkout run is possible (requires a real gateway). A structural regression test
asserts the cart view wires timeout/AbortController/backoff retry/`ondismiss`/`payment.failed`/
status recovery and that the student view renders payment states. Browser behaviour is listed as
unverified in the report.

## Regression sets

`webhook-signature`, `payment-verification`, `inventory`, `order-cancel`, `order-adjust`,
`stage1-comprehensive`, `vendor-*`, `notification-dispatch`, then full `npm test`.
