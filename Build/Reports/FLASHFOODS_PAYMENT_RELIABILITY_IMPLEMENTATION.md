# FLASHFOODS — Payment Reliability Implementation

**Task:** eliminate the failure conditions in
`Build/Reports/FLASHFOODS_PAYMENT_FAILURE_ROOT_CAUSE_AUDIT.md` while retaining the existing
Razorpay Checkout and integration.

**Date:** 2026-11-14 · **Revision:** working tree at `9e120e6` + these uncommitted changes ·
**Status:** implemented and tested locally. **Not deployed, no dashboard change, no real
payment or refund performed.**

---

## 1. Executive summary

The incident happened because the browser was the only configured confirmation channel for a
captured payment. That is now structurally impossible:

1. **The browser is no longer trusted and no longer alone.** `/verify-payment` retries with
   timeouts and shows honest states; it never marks anything paid (the server does).
2. **The webhook is a real, hardened channel.** It verifies signature, raw body, amount,
   currency and order id, and handles `payment.captured`, `order.paid` (captured only) and
   `payment.failed`. `payment.authorized` is deliberately not treated as a capture.
3. **A third, independent channel exists.** A 2-minute reconciliation sweep asks Razorpay about
   unresolved `pending_payment` orders and confirms captures the browser and webhook missed.
4. **Expiry can no longer cancel money.** Before the 60-minute sweep cancels anything it asks
   the gateway; confirmed or unverifiable orders are held.
5. **Late captures are never swallowed.** A capture for an expired order is recovered into a
   live order when stock/pickup allow, otherwise refunded with a persisted refund id, otherwise
   recorded as a tracked manual-review case.
6. **All three channels share one confirmation service**, so races produce exactly one `paid`
   order and one stock deduction.

Verified locally: `npm test` → **633/633 pass** (46 files), including 34 new payment-reliability
tests. Not verified: a live Razorpay checkout, a live dashboard webhook delivery, and the
production environment.

---

## 2. Root-cause references addressed

| Audit finding | Status after this change |
|---|---|
| C1 single unguarded browser `fetch` | **Fixed** — `AbortController` timeout (12 s) + 4 attempts with exponential backoff |
| C2 no `callback_url` / `ondismiss` / `payment.failed` fallback | **Fixed** — `modal.ondismiss`, `rzp.on("payment.failed")`, status recovery by Razorpay order id |
| C3 no webhook registered; no readiness signal | **Code side fixed** (handler hardened, events added). Dashboard registration remains an operator step — §15 |
| C4 `authorized` treated as a terminal rejection | **Fixed** — `409 PAYMENT_PENDING` (retryable) instead of "verification failed" |
| C5 no reconciliation/retry/recovery | **Fixed** — reconciliation sweep, refund retries, late-capture scan, status recovery |
| C6 expiry cancels on age alone | **Fixed** — `collectPendingPaymentHoldIds()` guard before expiry |
| C7 vendor cannot see a stuck payment | **Mitigated** — recovered orders appear in the existing pending list; a stuck one still does not (by design) but is now visible to the student and in logs |
| C8 no observability | **Fixed** — structured `[payment]` JSON logs with correlation ids |
| C9 misleading copy ("Payment is simulated") | **Fixed** — honest copy + three visible payment states |
| R1 verification depends on the session cart | **Fixed** — resolves order first, credentials from the order's shop |
| R2 credentials from the cart's shop | **Fixed** — order's shop |
| R3 `success: true` for cancelled orders | **Fixed** — `409 ORDER_NOT_CONFIRMABLE` + honest `paymentState` |
| R4 late `payment.captured` silently swallowed | **Fixed** — recovery or refund or manual-review record; never dropped |
| R5 `order.paid` unhandled | **Fixed** — handled, captured-only |
| R6 orphan pending order + second slot on create retry | **Partially mitigated** — reconciliation/expiry guard clear it safely; the create-retry itself is unchanged (out of scope) |
| R7 partial secret in debug logs | **Fixed** — debug block deleted; `utils/payment-log.js` allowlists fields only |
| R8 dashboard refunds invisible | **Partially mitigated** — `amount_refunded` is checked before every refund retry, so a dashboard refund is detected and recorded as completed |
| R9 no test for `/verify-payment` | **Fixed** — 34 tests cover all three channels |

---

## 3. Files changed and why

### New

| File | Why |
|---|---|
| `utils/payment-confirmation.js` | One idempotent confirmation service (amount/currency/order verification, atomic `pending_payment → paid`, vendor notification, inventory-failure refund, late-capture recovery/refund, manual-review record, `describePaymentState`) |
| `utils/payment-reconciliation.js` | Independent gateway reconciliation sweep, expiry hold guard, refund retries, late-capture scan |
| `utils/razorpay-gateway.js` | Single SDK seam (`fetchPayment`, `fetchOrderPayments`, `refundPayment`) so all channels share one implementation and tests replace the network layer |
| `utils/payment-log.js` | Structured payment logging with a field allowlist (no keys, secrets, signatures or payloads) |
| `tests/unit/payment-reliability.test.js` | 34 regression tests for every required scenario |

### Modified

| File | Change |
|---|---|
| `routes/orders.js` | `/verify-payment` rewritten (order-first, cart-independent, pending vs terminal outcomes); `paymentState` + bounded recovery on `GET /api/orders/:id/status`; new `GET /api/payments/razorpay/status/:razorpayOrderId`; `paymentState` passed to the order view; **plaintext credential debug block removed** |
| `routes/webhooks.js` | Uses the shared service; `order.paid` support; captured-only rule; payload amount/currency verification; `payment.failed` cannot downgrade a paid order; structured logging; note: one commented-parameter-free rewrite, same route and mount |
| `utils/inventory.js` | `expireStalePendingPaymentOrders({ skipOrderIds })` — expiry can skip held orders (22 lines added, nothing removed) |
| `server.js` | Expiry sweep consults the payment guard first; new 2-minute reconciliation interval |
| `models/Order.js` | Additive fields `paymentConfirmedVia`, `paymentRecovery`, `paymentReconciliation` (no migration; absent values read as defaults) |
| `views/cart/index.ejs` | Timeout, retry/backoff, double-submit guard, `ondismiss`, `payment.failed`, three payment states, session-storage recovery, honest copy |
| `views/orders/show.ejs` | Payment/refund states, "do not pay again" guidance, stop polling terminal orders |

**Not changed:** prices, discounts, parcel charge, commission/payout logic, gateway selection,
checkout order of operations, existing refund/cancel/adjust flows, API keys, any other view.

---

## 4. Payment architecture after implementation

```
                        ┌──────────────────────────────┐
  browser checkout ────►│ POST /verify-payment         │──┐
  (retry+timeout)       │ order-first, cart-independent │  │
                        └──────────────────────────────┘  │
                                                          │
  Razorpay ────────────►┌──────────────────────────────┐  │      ┌──────────────────────────┐
  payment.captured      │ POST /webhooks/razorpay      │──┼─────►│ utils/payment-           │
  order.paid            │ raw body + HMAC + amount     │  │      │ confirmation.js          │
  payment.failed        └──────────────────────────────┘  │      │ • verify captured/amount │
                                                          │      │ • confirmOrderWithInventory
  every 2 min ─────────►┌──────────────────────────────┐  │      │ • one paid transition    │
  server.js             │ utils/payment-              │──┘      │ • vendor notify (after DB)│
                        │ reconciliation.js           │         │ • late capture/refund     │
                        │ orders.fetchPayments        │         └──────────┬───────────────┘
                        └──────────┬───────────────────┘                    │
                                   │ hold ids                               ▼
  every 10 min ─────────►┌──────────▼───────────────────┐      MongoDB Order (authoritative)
  expiry sweep          │ expireStalePendingPayment-   │      status / refundStatus /
                        │ Orders({skipOrderIds})       │      paymentRecovery /
                        └──────────────────────────────┘      paymentReconciliation
```

Design rules:

- The database is the only source of truth; Socket.IO/FCM are notifications, never state.
- Every channel verifies the **captured** amount in integer paise against `Order.total` and
  the Razorpay order id; a mismatch is never fulfilled and is recorded for review.
- Idempotency is the atomic status precondition in `confirmOrderWithInventory` (plus
  `webhookEventId` for delivery-level dedupe and `refundStatus` claims for refunds).
- Nothing creates a second order to recover a payment.

---

## 5. Updated sequence diagram

```mermaid
sequenceDiagram
    autonumber
    actor S as Student (iPhone, slow link)
    participant C as Cart page
    participant API as Express
    participant DB as MongoDB
    participant RZC as Razorpay Checkout
    participant RZA as Razorpay API
    participant WH as POST /webhooks/razorpay
    participant REC as Reconciliation sweep (2 min)
    participant EXP as Expiry sweep (10 min)
    participant VP as Vendor Portal

    S->>C: Pay
    C->>API: POST /create-razorpay-order
    API->>RZA: orders.create(paise)
    API->>DB: Order(status=pending_payment, razorpayOrderId)
    API-->>C: key_id, amount, rzp order id
    C->>RZC: open()
    RZC->>RZA: Paytm ₹88
    RZA-->>RZC: success (captured)
    RZC->>C: handler(response)
    C->>API: POST /verify-payment (attempt 1, 12 s timeout)
    Note over C,API: network drops — request lost (the incident)
    C->>API: attempt 2 (backoff 1 s, 2 s, 4 s)
    API->>RZA: payments.fetch
    RZA-->>API: captured, amount matches
    API->>DB: confirmOrderWithInventory → paid (atomic)
    API->>VP: emitPendingCount + FCM (after commit)
    API-->>C: { success, orderId }
    C->>S: /orders/:id (Paid – waiting for canteen)

    alt browser never returns
        RZA->>WH: payment.captured (signed)
        WH->>DB: shared confirmation → paid → vendor notified
    end

    alt neither browser nor webhook delivered
        REC->>RZA: orders.fetchPayments(rzp order)
        RZA-->>REC: captured
        REC->>DB: shared confirmation → paid → vendor notified
    end

    alt capture arrives after the order expired
        RZA->>WH: payment.captured for cancelled order
        WH->>DB: reopen → re-reserve pickup slot → confirm (stock re-validated)
        alt stock or pickup unavailable
            WH->>RZA: payments.refund(amountChargedPaise)
            WH->>DB: refundStatus=completed + refundId + paymentRecovery=refunded
        end
    end

    EXP->>RZA: check every about-to-expire pending order
    alt confirmed or gateway unreachable
        EXP-->>EXP: hold — do not cancel
    else no captured payment
        EXP->>DB: cancel + release slot
    end
```

---

## 6. Webhook implementation details

- **Mount:** `server.js` mounts `webhooksRouter` before `express.json()`; the route applies
  `express.raw({ type: "application/json" })`, so the bytes verified are the bytes delivered.
- **Secret:** `config/razorpay.js#resolveWebhookSecret(shop)` — a shop with its own Razorpay
  credentials must use its own `paymentSettings.razorpay.webhookSecret`; a platform shop uses
  `process.env.RAZORPAY_WEBHOOK_SECRET`. Missing/blank ⇒ **503 fail closed**, never an empty HMAC
  key. The webhook secret is **not** the API key secret.
- **Signature:** constant-time comparison (`utils/webhook-signature.js`); invalid ⇒ 400.
- **Order resolution:** `payload.payment.entity.order_id` (falls back to
  `payload.order.entity.id`), unique sparse index on `Order.razorpayOrderId`. Unknown order ⇒
  200 `ignored` (no retries, nothing trusted).
- **Events:**
  - `payment.captured` — primary capture event → shared confirmation.
  - `order.paid` — handled **only** when its payment entity is `captured`; otherwise
    acknowledged and ignored (manual capture fires this on authorization).
  - `payment.failed` — cancels only a `pending_payment` order and releases its slot; a paid
    order is never downgraded.
  - `payment.authorized`, anything else — acknowledged, no state change.
- **Payload verification:** `verifyRazorpayCapturedPayment` checks `status === "captured"`,
  `order_id` equality, `currency === "INR"` and exact paise equality with `Order.total`.
- **Idempotency:** `x-razorpay-event-id` compared with `Order.webhookEventId` (200
  `duplicate`), plus the atomic status precondition in `confirmOrderWithInventory`, plus the
  `refundStatus` claim for refunds.
- **Vendor notification:** only after `changed === true` from the database (never before, never
  twice).
- **Failure:** unexpected errors return 500 so Razorpay retries; processing is safe to retry.

---

## 7. Frontend recovery behaviour

`views/cart/index.ejs` (Razorpay block):

| Concern | Implementation |
|---|---|
| Request timeout | `AbortController` + `setTimeout(12 000 ms)` |
| Retry | 4 attempts; backoff 1 s / 2 s / 4 s; only `/verify-payment` is retried (never order creation, never payment) |
| Retryable | network error, abort, 5xx, `GATEWAY_UNAVAILABLE`, `PAYMENT_PENDING`, `CONFIRMATION_PENDING` |
| Terminal | `AMOUNT_MISMATCH`/`PAYMENT_NOT_VERIFIED`, `INVALID_SIGNATURE`, `PAYMENT_REFUNDED`, `ORDER_NOT_CONFIRMABLE` |
| Double click / repeated callback | button disabled, `paymentAttempted`/`paymentFinalized` guards, server is idempotent regardless |
| Malformed response | `json()` failure ⇒ treated as transient, retried |
| Unknown outcome | never "pay again": status panel + "Check payment status" button; polls `GET /api/payments/razorpay/status/:rzpOrderId` 4 times (5 s / 10 s / 20 s) |
| Returning after losing connectivity | Razorpay order id kept in `sessionStorage` (`ff_pending_razorpay_order`); on cart load the recovery button is offered |
| Modal dismissed | before paying ⇒ button restored; after a payment attempt ⇒ recovery path with "do not pay again" |
| `payment.failed` | `rzp.on("payment.failed")` shows the bank's description and re-enables the button |
| UI states | verifying ("Verifying your payment…"), pending ("Payment received. Confirming with the bank…"), confirmed ("Order confirmed. Opening your order…"), plus refund/manual-review/payment-failed messages |

The browser can never set `paid`: it only redirects to `/orders/:id`, which renders the database
state.

---

## 8. Reconciliation architecture

`utils/payment-reconciliation.js`:

- **Sweep:** every 2 minutes from `server.js` (`.unref()`), plus a guard run inside the 10-minute
  expiry sweep.
- **Eligibility:** `status = pending_payment`, non-empty `razorpayOrderId`, `createdAt ≤ now − 60 s`;
  oldest first, max 25 per sweep.
- **Query:** `razorpay.orders.fetchPayments(rzpOrderId)` through `utils/razorpay-gateway.js`.
- **Decision:** any captured payment ⇒ shared confirmation; any `authorized/created/pending`
  ⇒ hold (capture may still arrive); only failed/empty ⇒ `no_capture` (safe to expire);
  exception ⇒ `gateway_error` + hold.
- **Bounded retries:** per-order `attempts` + `nextAttemptAt` persisted; backoff
  30 s → 1 m → 2 m → 4 m → 8 m → 10 m, max 8 attempts; 24 h unresolved ⇒ `manual_review`
  escalation (documented exception rather than blocking a pickup slot forever).
- **Concurrency:** module-level single-flight lock, plus atomic claims and the shared service's
  idempotency.
- **Refunds:** orders left with `refundStatus = pending` are retried after a 2-minute cooldown, at
  most 10 per sweep; `amount_refunded` is read before every refund so a dashboard/earlier refund
  is detected and never duplicated.
- **Late-capture scan:** recently expired orders (`payment_expired`, `refundStatus none`, ≤ 24 h
  old, not yet checked) receive one authoritative `fetchPayments` check; a capture is recovered
  or refunded, otherwise the order is marked `cancelled_no_capture` so abandoned checkouts are
  never polled forever (max 10 per sweep).
- **Errors never crash the server:** every path is wrapped; failures are logged and returned as
  a summary.

Cost: at most ~25 + 10 gateway reads per 2 minutes, and only for orders the browser/webhook did
not resolve.

---

## 9. Late-payment recovery behaviour

When a verified captured payment arrives for an order that is not `pending_payment`:

1. Already `paid`/`accepted`/`ready_for_pickup`/`completed` ⇒ backfill the payment id, no state change.
2. Already `refunded`/`refund_pending` ⇒ no-op (idempotent).
3. Cancellation reason is `payment_expired` / `payment_initiation_failed` / `pending` **and**
   the pickup time is at most 30 minutes in the past ⇒ atomically reopen to `pending_payment`,
   re-reserve the pickup slot (capacity/lead-time rules), then confirm through the normal path.
   If stock is unavailable or the slot no longer accepts the pickup time ⇒ cancel + refund.
4. Pickup window gone ⇒ refund `amountChargedPaise`, guarded once, `refundId` and
   `refundProcessedAt` persisted, `paymentRecovery.state = refunded`.
5. Any other cancellation (vendor cancel, out-of-stock cancel) ⇒
   `paymentRecovery.state = manual_review`, no automatic refund, structured alert log.

A cancelled order is never blindly flipped back to `paid`: recovery is a reopen → re-validate →
confirm sequence, and every step is atomic.

---

## 10. Vendor order-delivery behaviour

- Unchanged architecture: vendor reads `GET /vendor/orders/pending.json` every 5 s and Socket.IO
  pushes a count. Confirmed/recovered orders match the existing filter
  (`paid | accepted | ready_for_pickup`) automatically.
- Notification (`emitPendingCount` + `dispatchNewOrderNotification`) fires only after the DB
  confirmation, wrapped so a Socket.IO/FCM failure can never reverse a payment.
- Duplicate events cannot produce duplicate notifications: `changed === true` is required, and
  the FCM payload carries an order-derived tag that collapses repeats.
- A vendor refresh always finds the order because the list is a database query, not a cache.

---

## 11. Test results

Command: `node --test tests/unit/payment-reliability.test.js` → **34 tests, 34 pass, 0 fail**.

Full detail (scenario, expected, actual, pass/fail) is in
`Build/Reports/FLASHFOODS_PAYMENT_RELIABILITY_TEST_MATRIX.md`.

The suite uses an in-memory MongoDB and a fake Razorpay gateway
(`setRazorpayGatewayForTests`). No real payment, refund or network call was made.

## 12. Existing test-suite results

| Command | Result |
|---|---|
| `npm test` (46 files) | **633 pass, 0 fail** (`duration ≈ 34.7 s`) |
| `node --test tests/unit/webhook-signature.test.js tests/unit/payment-verification.test.js tests/unit/inventory.test.js tests/unit/order-cancel.test.js tests/unit/order-adjust.test.js tests/unit/notification-dispatch.test.js` | 59 pass, 0 fail |
| `node --test tests/unit/stage1-comprehensive.test.js` | 10 pass, 0 fail |
| `node --test tests/unit/payment-reliability.test.js tests/unit/stage1-comprehensive.test.js` (after the final view edit) | 44 pass, 0 fail |
| `node --check` on all changed server modules | clean |
| EJS compile of `views/cart/index.ejs`, `views/orders/show.ejs` | clean |

**Not run:** Playwright E2E (the default config mutates a real database — see
`.AI/Status.md` §5), and any browser checkout against a live Razorpay account.

---

## 13. Security and compatibility assessment

**Security**

- No secret is logged anywhere in the new code; `utils/payment-log.js` serialises an allowlist of
  fields. The pre-existing `RAZORPAY CRED DEBUG` block (key id + partial secret) is **deleted**.
- Webhook verification remains fail-closed (503 without a secret), constant-time, raw-body based.
- Webhook and browser paths verify the **captured amount** and currency, not just the signature.
- Reconciliation can only confirm or refund an existing order — it cannot create one.
- New endpoints are student-only (`requireAuth` + `requireStudent`) and enforce
  `order.customer` ownership; an unknown/foreign id yields 404, never data.
- A payment whose amount/currency/order id does not match the order is never fulfilled; it is
  recorded for human review instead of being silently refunded or accepted.

**Compatibility**

- No new dependency; the Razorpay SDK, Checkout script and existing routes are unchanged in
  contract. `/verify-payment` still accepts the same body and still returns `success` +
  `orderId` on success.
- Schema changes are additive and default-valued; existing documents need no migration and old
  order pages keep working (`paymentState` is derived, absent fields read as defaults).
- Easebuzz, PhonePe and mock checkout paths are untouched.
- Vendor/admin/refund/adjust flows are untouched except that every confirmation now goes through
  the shared service.

---

## 14. Environment-variable requirements

Names only — values are never documented or logged.

| Variable | Purpose | Required |
|---|---|---|
| `RAZORPAY_KEY_ID` | Platform Razorpay key id | already in use |
| `RAZORPAY_KEY_SECRET` | Platform Razorpay key secret (browser verification + refunds) | already in use |
| `RAZORPAY_WEBHOOK_SECRET` | **Separate** webhook signing secret for platform-account shops | required before registering the webhook |
| `Shop.paymentSettings.razorpay.webhookSecret` | Webhook secret for a vendor-owned Razorpay account | required for such shops (vendor portal already stores it) |

`config/razorpay.js#resolveWebhookSecret` decides which secret applies; a vendor-owned shop
never falls back to the platform secret.

**No variable was read, printed or changed during this task.**

---

## 15. Exact webhook registration instructions

The endpoint is already implemented and mounted at the application root:

- Route: `POST /webhooks/razorpay` (`routes/webhooks.js`)
- Mount: `app.use(webhooksRouter)` in `server.js`, before `express.json()`
- Production URL (from `APP_URL` / deployment domain): **`https://flashfoods.in/webhooks/razorpay`**
- Secret variable: **`RAZORPAY_WEBHOOK_SECRET`** (platform account) — a dashboard-generated
  **webhook secret**, not the API key secret.

Sequence (the endpoint must be live before the dashboard is configured):

1. **Render → Environment:** add `RAZORPAY_WEBHOOK_SECRET` with the value generated in step 3
   (do not paste it into chat, logs, tickets or docs). Keep `RAZORPAY_KEY_ID`/`RAZORPAY_KEY_SECRET`
   unchanged.
2. **Deploy** this build and confirm `GET /version.json` reports the new revision.
3. **Razorpay Dashboard → Settings → Webhooks → Add new webhook**
   - URL: `https://flashfoods.in/webhooks/razorpay`
   - Secret: generate one; store it in Render as `RAZORPAY_WEBHOOK_SECRET`
   - Active events: `payment.captured`, `payment.failed`, `order.paid`
     (`payment.authorized` is optional and intentionally not acted on)
4. **Deploy/restart** so the new secret is loaded (Render restarts on env change).
5. **Test the endpoint** with the dashboard's test delivery (or a signed `curl`): expect **HTTP
   200** with `{"received":true,…}`. A 503 means the secret is missing; 400 means a signature
   mismatch (wrong secret).
6. **Inspect logs:** a processed delivery emits one line such as
   `[payment] {"event":"webhook_processed","source":"webhook","orderId":…,"razorpayPaymentId":…,"outcome":"confirmed",…}`.
   `[payment] {"event":"webhook_ignored",…}` for an unknown order is normal.
7. **Prove idempotency:** resend the same event from the dashboard → the second response is
   `{"received":true,"duplicate":true}` and the order/inventory do not change.
8. **Keep browser verification enabled** — it stays the fastest path and is unchanged except for
   retries; webhook and reconciliation are the safety nets.

Until steps 1–7 are completed, protection is **not** active in production and must not be
described as active.

---

## 16. Deployment checklist

- [ ] Review the diff for the files listed in §3 (`git diff`), and confirm no unrelated change.
- [ ] `npm test` green locally (633/633 at the time of writing).
- [ ] `node --check` on changed server modules; EJS compiles.
- [ ] Confirm no migration is needed (fields are additive); verify a MongoDB Atlas connection and
      that the `razorpayOrderId` unique sparse index is untouched.
- [ ] Confirm `RAZORPAY_WEBHOOK_SECRET` is set (or intentionally deferred — the system still
      works, but only with browser + reconciliation).
- [ ] Deploy to Render; watch boot logs for `[payment]` errors and for the new 2-minute sweep
      (it logs only when it confirms/refunds something).
- [ ] Send a Razorpay test webhook; expect 200 and a `webhook_processed` log line.
- [ ] Place one low-value live order and confirm: order `paid`, vendor sees it within 5 s,
      `paymentConfirmedVia` is set, no duplicate order.
- [ ] Watch 15 minutes of `[payment]` logs for `gateway_error`, `manual_review` or
      `reconciliation_sweep_failed`.
- [ ] Confirm the student order page shows the correct state and stops polling for
      completed/cancelled orders.

## 17. Rollback procedure

The change is additive and safe to revert as a unit:

1. `git revert` (or redeploy the previous revision `9e120e6`). No schema rollback is needed:
   the new `Order` fields are ignored by the old code and no data was rewritten.
2. If the webhook was registered, disable it in the Razorpay Dashboard (or remove the events) —
   old code still accepts `payment.captured`, but keep the endpoint consistent with the code you
   run.
3. Existing orders keep their `paymentRecovery`/`paymentReconciliation` values as inert audit
   data; nothing depends on them in old code.
4. Verify after rollback: `GET /version.json`, one test webhook (if registered), and a normal
   checkout.

## 18. Known limitations and remaining risks

1. **Dashboard registration is still an operator step.** Until the webhook is registered and a
   test delivery returns 200, browser verification + reconciliation are the only channels. The
   code is ready; production protection is not proven.
2. **No admin alert channel exists** in FlashFoods (no admin email list, no admin FCM tokens).
   Manual-review cases are durable `Order.paymentRecovery` records plus `[payment]` error logs;
   nobody is paged. A real alert destination is a product decision.
3. **Reconciliation assumes capture, not authorisation.** If the Razorpay account is set to
   manual capture, a payment can sit `authorized` indefinitely; the order is held (not
   cancelled) but never captured automatically — capture remains an operator action. Enable
   auto-capture on the account.
4. **Pickup-slot capacity on recovery** is re-validated; an order whose slot is now full or whose
   pickup time is too close is refunded rather than forced in.
5. **Late captures for a vendor-cancelled order are not auto-refunded** (manual review), because
   a vendor cancel may already have produced its own refund.
6. **The 24-hour escalation** of an order whose gateway stays unreachable allows expiry to
   proceed with `paymentRecovery.state = manual_review`. This is a deliberate bound; the money
   state is still tracked.
7. **Browser behaviour is not exercised end to end** — no live checkout was performed. The
   structural tests and server tests cover the contract, not iOS Safari reality.
8. **In-memory session store** remains a standing risk (a restart loses carts); the new
   verification path no longer depends on the cart, which removes the worst consequence for
   payments.
