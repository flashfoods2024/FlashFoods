# Reference — Payments

> Verified 2026-11-14 against `routes/orders.js`, `routes/webhooks.js`, `config/*`, `utils/*`
> (payment reliability remediation: shared confirmation service, webhook hardening,
> reconciliation, late-capture recovery).

## 1. Gateways

| Gateway | Initiation | Confirmation | Refunds | Webhook |
|---|---|---|---|---|
| Razorpay | `POST /create-razorpay-order` | `POST /verify-payment` + webhook | yes (captured only) | `POST /webhooks/razorpay` |
| Easebuzz | `POST /easebuzz/initiate` | `POST /easebuzz/callback` (hash) | **no** | none |
| PhonePe | `POST /phonepe/initiate` | `ALL /phonepe/callback` | yes | none |
| Paytm / BharatPe | — | — | — | — (schema only, not implemented) |

## 2. Credentials

- Per shop: `Shop.paymentSettings.{razorpay,easebuzz,phonepe}`; `paymentConfigured` marks
  shop-owned credentials.
- `config/razorpay.js#createRazorpayFromShop(shop)` returns shop credentials when
  configured, otherwise platform env (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`).
- `config/razorpay.js#resolveWebhookSecret(shop)` → `RAZORPAY_WEBHOOK_SECRET` fallback.
  Missing secret ⇒ **503, fail closed**.
- Secrets are stored plaintext in the shop document (schema decision). Never expose them.
- Env var **names** only; values are never documented. See `.AI/Reference/Operations.md`.

## 3. Amounts

- Integer paise everywhere (`utils/money.js#toPaise/fromPaise`).
- Order total computed server-side in `routes/orders.js#buildOrderItemsFromCart`:
  food subtotal − discount + parcel charge; client values ignored.
- Razorpay `amount` is compared against `amountChargedPaise`; refunds use
  `amountChargedPaise`, never the mutable `total`.

## 4. Razorpay flow

There are three independent confirmation channels; all of them call the same service
`utils/payment-confirmation.js#confirmCapturedRazorpayPayment`, so verification rules,
idempotency, vendor notification and refunds are identical everywhere.

1. `POST /create-razorpay-order` validates shop open + cart + variants, creates `Order` with
   `status: "pending_payment"`, returns gateway order id.
2. Client checkout completes; browser posts to `/verify-payment`.
   `utils/payment-verification.js#verifyRazorpayCapturedPayment` re-fetches the payment,
   checks signature, captured status, currency and exact paise amount. Failure ⇒ no
   confirmation; transient failures (uncaptured/5xx/network) are retried by the browser.
3. **Browser** (`POST /verify-payment`): ownership is resolved from the internal order and
   HMAC/gateway credentials from **that order's shop** — never from the session cart, so a
   lost cart cannot strand a captured payment. A valid signature with an uncaptured payment
   returns `409 PAYMENT_PENDING` (retryable), not a failure.
4. **Webhook** (`POST /webhooks/razorpay`): `payment.captured` (primary) and `order.paid`
   confirm only when the payload's payment entity is `captured`; `payment.authorized` is
   acknowledged and ignored; `payment.failed` records one failed payment **attempt** in
   `Order.paymentAttempts` (payment id, status, event timestamp, error code/description,
   webhook event id, capped at the 10 most recent) and changes nothing else — the order stays
   `pending_payment`, keeps its pickup slot and stays payable, because Razorpay allows
   another attempt on the same Razorpay order id (UPI retries emit `payment.failed` and then
   `payment.captured`). A `paid` order is never downgraded.
   Payload amount and currency are verified against the order, not trusted.
   **Same-order retry:** `POST /api/payments/razorpay/retry` (student-authenticated, JSON
   `{ razorpayOrderId }`) authorises a second attempt against the existing Razorpay order and
   returns `{ key_id, id, order_id, amount, currency }`. It refuses with `ALREADY_PAID` (also
   when the gateway already holds a capture — that payment is confirmed instead),
   `PAYMENT_PENDING` for an authorized/pending payment, `ORDER_NOT_PAYABLE` /
   `ORDER_EXPIRED` / `PAYMENT_UNDER_REVIEW` when the order can no longer be paid, and `404`
   for another student's order. It creates no order, slot or inventory hold and returns only
   public checkout fields. The cart page keeps the Razorpay order id in `sessionStorage` from
   the moment `/create-razorpay-order` succeeds, keeps it through `payment.failed` and
   checkout dismissal, offers **Retry payment** for a known failure and **Check payment
   status** for an unknown one, and clears it only on a verified terminal outcome or a
   confirmation.
5. **Reconciliation** (`utils/payment-reconciliation.js`): a bounded sweep every 2 minutes
   asks Razorpay (`orders.fetchPayments`) about unresolved `pending_payment` orders, with
   per-order exponential backoff (30 s → 10 min, max 8 attempts, 24 h escalation to a
   tracked manual-review case) and a single-flight lock. The 10-minute expiry sweep calls
   `collectPendingPaymentHoldIds()` first and skips every order whose payment is confirmed
   or unverifiable — an order is never cancelled because of an unverified assumption.
6. Success ⇒ `confirmOrderWithInventory` atomically deducts direct stock and transitions
   `pending_payment → paid`; then `emitPendingCount` and `dispatchNewOrderNotification` run.
   `paymentConfirmedVia` records which channel won (`browser_verify | webhook |
   reconciliation`).

### Late capture (order already cancelled)

A captured payment for a non-`pending_payment` order is never discarded:

- `payment_expired` / `payment_initiation_failed` / `pending` cancellation + pickup time not
  more than 30 minutes past ⇒ the order is atomically reopened to `pending_payment`, the
  pickup slot is re-reserved (capacity/lead-time rules apply) and confirmation proceeds
  normally. Stock is deducted only if it is still available.
- Otherwise (pickup window gone, stock/pickup unavailable) ⇒ refund with the captured
  amount, guarded once by `refundStatus: none|failed → pending`, `amount_refunded` checked
  before the gateway call, `refundId`/`refundProcessedAt` persisted.
- Non-recoverable cancellations (vendor cancel etc.) ⇒ tracked `paymentRecovery.state =
  "manual_review"`, no automatic refund, structured `[payment]` alert log.
- `Order.paymentRecovery` is the durable recovery/refund case ledger;
  `Order.paymentReconciliation` is the per-order gateway-check ledger (attempts, next
  attempt, last result).

## 5. Easebuzz flow

- `POST /easebuzz/initiate` builds the payment hash (`sha512`) and redirects to Easebuzz.
- `POST /easebuzz/callback` verifies the response hash before direct-stock confirmation.
- No webhook: if the browser never returns, the order stays `pending_payment`.
- Refund attempts throw "Refunds not supported" — vendors must refund manually and the
  refund status is recorded as pending.

## 6. PhonePe flow

- `POST /phonepe/initiate` creates a payment request with the shop/platform credentials.
- `ALL /phonepe/callback` checks status **and amount** via
  `verifyPhonePeCompletedPayment` before direct-stock confirmation.
- Refunds implemented; refund payloads must not be logged.

## 7. Idempotency and races

- `Order.webhookEventId` participates in the atomic status precondition; duplicate webhook
  deliveries ack 200 and do nothing.
- Refund claims: `refundStatus: "none" → "pending"` in the update filter; a second request
  cannot start a second refund.
- Adjustment claims use `adjustedAt`; cancellation uses the same single-flight pattern.

## 8. Mock checkout

`POST /orders/checkout` exists for tests. It is **403 unless the shop slug is exactly
`testing`** and confirms through the same direct-stock path with `paymentNote: "mock"`,
`transactionId: "mock"`, `status: "paid"`.
Never loosen this gate, never reuse the slug for a real shop.

## 9. Failure semantics

| Situation | Behaviour |
|---|---|
| Signature mismatch | reject, order unchanged |
| Amount mismatch | reject (fail closed) |
| Missing webhook secret | 503 |
| Gateway unreachable during verify | `502 GATEWAY_UNAVAILABLE`, order stays pending, browser retries |
| Payment authorized but not captured | `409 PAYMENT_PENDING`, order stays pending, retried by browser/reconciler |
| Payment amount/currency mismatch | rejected fail-closed + tracked `paymentRecovery.state = "manual_review"` |
| Stock unavailable after captured payment | order is cancelled, no oversold order is created; Razorpay/PhonePe attempt refund, Easebuzz is marked for manual reconciliation |
| Refund gateway error | refund marked failed/pending; reconciliation retries after cooldown, `amount_refunded` prevents duplicates |
| Duplicate webhook | 200, no state change |
| Late capture on an expired order | recovered into a live order, or refunded with `refundId`; never silently dropped |
| Gateway unreachable during expiry guard | order is held, not cancelled, and retried with backoff |

Student-facing status (`GET /api/orders/:id/status`, `GET /api/payments/razorpay/status/:razorpayOrderId`)
returns `paymentState` derived from the database: `awaiting_payment | confirming | paid |
refund_pending | refunded | refund_failed | manual_review | payment_expired | cancelled`.
Both are student-only and enforce order ownership.
