# Reference — Payments

> Verified 2026-11-03 against `routes/orders.js`, `routes/webhooks.js`, `config/*`, `utils/*`.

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

1. `POST /create-razorpay-order` validates shop open + cart + variants, creates `Order` with
   `status: "pending_payment"`, returns gateway order id.
2. Client checkout completes; browser posts to `/verify-payment`.
3. `utils/payment-verification.js#verifyRazorpayCapturedPayment` re-fetches the payment,
   checks signature, captured status, currency and exact paise amount. Failure ⇒ order stays
   `pending_payment`, user sees an error.
4. Success ⇒ `confirmOrderWithInventory` atomically deducts direct stock and transitions
   `pending_payment → paid`; then `emitPendingCount` and `dispatchNewOrderNotification` run.
5. Webhook `payment.captured` repeats the confirmation idempotently (`webhookEventId` and
   the order deduction ledger); `payment.failed` ⇒ `cancelled` + `releaseSlot` with no stock
   release because pending payments never held stock.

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
| Gateway unreachable during verify | reject, order stays pending |
| Stock unavailable after captured payment | order is cancelled, no oversold order is created; Razorpay/PhonePe attempt refund, Easebuzz is marked for manual reconciliation |
| Refund gateway error | refund marked failed; retry is a new explicit action |
| Duplicate webhook | 200, no state change |
