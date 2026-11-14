# FLASHFOODS — Checkout recovery hardening (same-order retry)

**Date:** 2026-11-14 · **Scope:** cart-page browser recovery + a server-authorised same-order
payment retry · **Deploy:** none · **Webhook registration:** none · **Real payments/refunds:** none

---

## 1. Summary

The backend fix (a `payment.failed` event no longer cancels an order) made an order payable
again after a failed attempt, but the browser still threw away its only pointer to that order:

- the Razorpay order id was stored **inside** the success `handler` only;
- `rzp.on("payment.failed")` called `forgetPendingOrder()`;
- so the next tap built a **second** FlashFoods order (second pickup slot, second pending row),
  and after a reload there was nothing left to recover with.

This change makes the reference durable for the order's whole payable life, and adds
`POST /api/payments/razorpay/retry`: the only route the browser may use to start a second
attempt against the **same** Razorpay order. It is read-only with respect to FlashFoods state —
no order, no pickup slot, no inventory hold — and it refuses to allow a second charge when the
gateway already holds a capture or an in-flight payment.

---

## 2. What was wrong

```js
// handler (success callback only)
paymentAttempted = true;
rememberPendingOrder(data.id);     // too late: only runs on a completed attempt
...
rzp.on("payment.failed", function (failure) {
  paymentAttempted = true;
  forgetPendingOrder();            // the order is still payable, but the pointer is gone
  ...
});

var pendingOrderId = readPendingOrder();   // nothing to find after a failure
```

Consequences:

1. **Duplicate pending orders.** Paying again created a new `Order` with a new Razorpay order
   id, a second pickup-slot reservation and a second `pending_payment` row; the first order sat
   until the 60-minute expiry sweep.
2. **No reload recovery.** The reload banner could only appear if the *success* callback had
   stored the reference — exactly the case that needs recovery least.
3. **Dismissal lost the order too.** Closing the modal after a failed attempt left no reference.
4. **No way to pay the existing order.** Checkout always started from
   `/create-razorpay-order`, which necessarily creates a new FlashFoods order.

---

## 3. What it does now

### 3.1 Browser reference (`views/cart/index.ejs`)

| Moment | Behaviour |
|---|---|
| `/create-razorpay-order` returns 200 | `rememberPendingOrder(data.id)` runs **before** `Razorpay` is constructed |
| `rzp.on("payment.failed")` | reference **kept**; button becomes **Retry payment**; text: "Your order and pickup slot are still held — retry to pay" |
| `ondismiss` before any attempt | reference kept; **Retry payment** offered (no second order is created) |
| `ondismiss` after an attempt | reference kept; **Check payment status** offered (outcome unknown → never a second charge) |
| Reload with a stored reference | recovered into **Check payment status** mode for that Razorpay order |
| Status check says `awaiting_payment` | nothing was captured and the order is still payable → **Retry payment** |
| Status check says `confirming` / unknown | stay on **Check payment status** |
| `paid` | `forgetPendingOrder()` + redirect to the order |
| `payment_expired`, `cancelled`, refund states, `manual_review` | `forgetPendingOrder()` (verified terminal outcome), message explains why |
| `ALREADY_PAID` from the retry endpoint | `forgetPendingOrder()` + redirect to the order |

One `openRazorpayCheckout(config)` function now serves both the first attempt and a retry, so
`handler`, `ondismiss` and `payment.failed` cannot drift between the two paths.

### 3.2 `POST /api/payments/razorpay/retry`

Body: `{ razorpayOrderId }` · middleware: `requireDb`, `requireAuth`, `requireStudent`.

| Check (in order) | Refusal |
|---|---|
| reference format | `400 INVALID_REQUEST` |
| order exists **and belongs to the session student** | `404 ORDER_NOT_FOUND` |
| `status === "pending_payment"` | `409 ALREADY_PAID` (confirmed statuses) / `409 ORDER_NOT_PAYABLE` |
| inside the 60-minute pending window | `409 ORDER_EXPIRED` |
| `paymentRecovery.state !== "manual_review"` | `409 PAYMENT_UNDER_REVIEW` |
| order's shop uses Razorpay | `400 GATEWAY_NOT_CONFIGURED` |
| `orders.fetchPayments` reachable | `502 GATEWAY_UNAVAILABLE` (order untouched, retry stays offered) |
| no captured payment | `409 ALREADY_PAID` — the captured payment is **confirmed through the shared service** instead of charging again |
| no authorized/created/pending payment | `409 PAYMENT_PENDING` (client switches to **Check payment status**) |
| otherwise | `200 { success, key_id, id, order_id, amount, currency, orderId, paymentState }` |

The checkout configuration comes from **the order's shop** (`createRazorpayFromShop`), never the
session cart, so a vendor-owned Razorpay account is charged on its own keys even after a reload
or a lost cart. The response carries only public fields — no secret, no signature, no payload.

### 3.3 Display correctness (requirement 10)

- `utils/admin.js#paymentStatusLabel`: a `paymentNote` that matches a **failed** entry in
  `paymentAttempts` is no longer "Captured" — a paid order reads "Paid", a pending one "Pending",
  a cancelled one "Cancelled"/"Refunded". New helper `paymentReference()` keeps such a note out
  of the "Transaction ID" field ("Not available").
- `views/vendor/order-details.ejs`: a cancelled order now reads **"Not Paid"** instead of
  "Payment Confirmed"; pending still reads "Payment Pending".

### 3.4 Event/state diagram

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Creating: "Pay with Razorpay"
    Creating --> CheckoutOpen: order created +<br/>reference stored
    Creating --> Idle: create failed (nothing stored)
    CheckoutOpen --> Verifying: handler callback
    CheckoutOpen --> RetryReady: payment.failed<br/>(reference kept)
    CheckoutOpen --> Unknown: dismissed after attempt<br/>(reference kept)
    CheckoutOpen --> RetryReady: dismissed before payment
    Verifying --> Paid: server confirms
    Verifying --> Unknown: no answer / timeout
    Unknown --> Checking: "Check payment status"
    Checking --> Paid: state = paid
    Checking --> RetryReady: state = awaiting_payment
    Checking --> Done: terminal (expired / cancelled / refund / review)
    RetryReady --> Retrying: "Retry payment"
    Retrying --> CheckoutOpen: 200 → same Razorpay order id
    Retrying --> Checking: PAYMENT_PENDING / capture found
    Retrying --> Paid: ALREADY_PAID
    Retrying --> Done: ORDER_EXPIRED / NOT_PAYABLE / UNDER_REVIEW
    Retrying --> RetryReady: gateway unavailable (order untouched)
    Paid --> [*]: reference cleared
    Done --> [*]: reference cleared
```

```mermaid
sequenceDiagram
    autonumber
    actor S as Student
    participant C as Cart page
    participant API as FlashFoods
    participant RZ as Razorpay
    participant WH as Webhook
    participant DB as Order

    S->>C: Pay
    C->>API: POST /create-razorpay-order
    API->>DB: Order pending_payment + slot + stock hold
    API-->>C: { id: order_X, amount, key_id }
    C->>C: sessionStorage[order_X] (before checkout opens)
    C->>RZ: open checkout(order_X)
    S->>RZ: attempt 1 (fails)
    RZ-->>C: payment.failed → reference KEPT, "Retry payment"
    RZ->>WH: payment.failed
    WH->>DB: paymentAttempts[pay_1]; status still pending_payment
    S->>C: Retry payment
    C->>API: POST /api/payments/razorpay/retry { order_X }
    API->>RZ: orders.fetchPayments(order_X) → [failed pay_1]
    API->>DB: ownership + payable checks (read-only)
    API-->>C: { id: order_X, amount, key_id } (shop keys)
    C->>RZ: open checkout(order_X) again — same Razorpay order
    S->>RZ: attempt 2 (succeeds)
    RZ-->>C: handler(pay_2) → POST /verify-payment
    API->>DB: atomic pending_payment → paid + one deduction
    API-->>C: { success, orderId }
    C->>C: clear reference, open /orders/<id>
    WH->>DB: (late) payment.captured → already confirmed
```

---

## 4. Files modified

| File | Change |
|---|---|
| `routes/orders.js` | new `POST /api/payments/razorpay/retry` (ownership, payability, TTL, review state, shop keys, gateway payment list, confirm-instead-of-charge, no side effects); imports `PENDING_PAYMENT_TTL_MS`, local `gatewayPaymentList` |
| `views/cart/index.ejs` | reference stored on create, kept on failure/dismissal/reload; shared `openRazorpayCheckout`; `startSameOrderRetry`; Retry/Check-status state machine; `cancelled` message |
| `utils/admin.js` | new `paymentStatusLabel`, `paymentReference`, `hasCapturedPaymentReference` (failed-attempt notes never "Captured") |
| `routes/admin.js` | uses the shared helpers; passes `transactionRef` to the order page |
| `views/admin/orders/show.ejs` | renders `transactionRef` |
| `views/vendor/order-details.ejs` | cancelled orders read "Not Paid" |
| `tests/unit/payment-reliability.test.js` | 10 new tests + extended structural view assertions |

No pricing, payment-math, webhook-signature, reconciliation, expiry or inventory code was
changed in this task. No migration: `paymentAttempts` is additive and absent arrays read as
empty.

---

## 5. Test results

`node --test tests/unit/payment-reliability.test.js` → **50/50 pass** (was 40).
Full `npm test` → **649/649 pass** (46 files, ~35 s). No failures, nothing skipped.

| Required scenario | Test | What is asserted |
|---|---|---|
| Failed attempt → reload → recover original order | `a reload after a failed attempt recovers the same order by Razorpay id` + structural check | the status endpoint resolves the stored Razorpay id to the **same** `_id` with `awaiting_payment`; the retry endpoint returns that same order; still exactly one order. The view stores the reference before checkout opens and keeps it through `payment.failed` (no `forgetPendingOrder` in that handler). |
| Failed attempt → retry same Razorpay order → capture | `a same-order retry that is captured confirms one order and one deduction` | retry 200 → `/verify-payment` → `paid`, `transactionId` = retry payment, one deduction (stock 10 → 9), one order, order appears in the vendor pending query; a later retry is `ALREADY_PAID` |
| Multiple failures → one successful retry | same test (two `payment.failed` events first) + `a failed attempt can retry the same Razorpay order without creating anything` | two attempts recorded, order still `pending_payment`, retry authorisation creates no order/slot/stock movement, then one capture confirms once |
| Captured payment → retry blocked | `a retry is refused when the gateway already holds a capture`, `a retry is refused for orders that are no longer payable`, `a retry is refused while a payment is still authorized` | gateway capture ⇒ `ALREADY_PAID` and the order is confirmed instead; paid ⇒ `ALREADY_PAID`; cancelled ⇒ `ORDER_NOT_PAYABLE`; expired ⇒ `ORDER_EXPIRED`; manual review ⇒ `PAYMENT_UNDER_REVIEW`; authorized ⇒ `PAYMENT_PENDING`; refusals touch no order, slot or stock and no refund is issued |
| Dismissal after an attempt keeps the reference | structural assertions on `ondismiss` | `rememberPendingOrder(rzpOrderId)` runs in both dismissal branches, and `forgetPendingOrder` appears only on confirmed/terminal paths |
| Duplicate submissions → no duplicate order/stock | `duplicate submissions of one retried payment confirm once` | two concurrent `/verify-payment` calls both 200, one `paid` order, one deduction |
| Shop-specific configuration | `a retry returns the original shop's checkout configuration` | vendor-owned shop returns its own `key_id`, never the platform key |
| Ownership / input | `a retry is refused for orders that are no longer payable` | other student ⇒ 404; malformed id ⇒ 400 |
| Gateway outage | `a retry is refused safely when the gateway cannot be reached` | 502, order unchanged, no refund |
| Legacy display | `legacy failed-payment notes are never labelled captured` | `Accepted` + failed note ⇒ "Paid" (not "Captured"); `Pending` order ⇒ "Pending"; cancelled ⇒ "Cancelled"; reference ⇒ "Not available" |

Additional checks run: `node --check` on `routes/orders.js`, `routes/admin.js`,
`utils/admin.js`; the cart view's inline script parses (`node --check` on the EJS-stripped
script); `/cart` still renders inside `stage1-comprehensive`.

**Not exercised:** a real Razorpay modal. The retry endpoint, verification, confirmation and
webhook paths are covered against a fake gateway and in-memory MongoDB, but the browser state
machine is validated structurally (source assertions) rather than by driving Chromium against
Razorpay Checkout — the checkout SDK needs a live key and real payment.

---

## 6. Remaining limitations

1. **The recovery reference is per browser tab.** `sessionStorage` is not shared across tabs and
   disappears when the tab closes. The server-side record (order + attempts + reconciliation)
   remains authoritative, and the order page/status endpoint still recovers server-side, but a
   different tab or device has no retry button — the customer would start a new order, and the
   old one expires.
2. **Retry lives on the cart page only.** There is no "retry this order" action on
   `/orders/:id`; a student who navigates to their order page cannot pay for it again there.
3. **Amount comes from the FlashFoods order**, not a fresh `orders.fetch` of the Razorpay order.
   The values are equal by construction (both derive from `totalPaise` at creation) and pending
   orders cannot be adjusted, but a mismatch would be reported by Razorpay at checkout rather
   than caught server-side.
4. **Only failed/no-attempt payments permit a retry.** Any `authorized`/`created`/`pending`
   payment blocks it — correct, but if Razorpay leaves a stale non-terminal payment forever, the
   customer cannot retry until it resolves or the order expires (60 minutes).
5. **No browser-level proof of the dismiss/payment.failed wiring.** Those paths are asserted by
   source inspection; only the API-level behaviour is executed.
6. **The 60-minute window still applies.** A retry is refused after it even if the expiry sweep
   has not yet cancelled the order (`ORDER_EXPIRED`).
7. **Admin/vendor labels are only as good as the stored data.** Pre-fix rows with a failed
   `paymentNote` but *no* `paymentAttempts` entry (attempt history started with this work) still
   read "Captured"/"Payment Confirmed" in admin/vendor views; ordering the status checks first
   fixed the common cases (pending, cancelled) but did not rewrite history.
8. **Deployment is required**, and the webhook still has to be registered in the Razorpay
   Dashboard for the async channel to contribute; neither was done here.
