# FLASHFOODS — Payment Failure Root-Cause Audit

**Incident:** ₹88 Razorpay payment (Paytm via Razorpay Checkout, iPhone, slow connection)
captured successfully on **2026-11-13 ~13:10**, yet the Student Portal kept showing
**"Payment pending"**, the Vendor Portal never received the order, and the administrator had to
refund manually from the Razorpay Dashboard at ~13:16.

**Task type:** READ-ONLY diagnosis. No code, database, environment variable, gateway
configuration, payment or production state was read from production or changed.

**Repository state at audit time:** working tree at `9e120e6` plus the uncommitted work recorded
in `.AI/Status.md`; `git status --porcelain` clean before and after this audit.

**Method:** full read of every module on the payment path — `routes/orders.js`,
`views/cart/index.ejs`, `routes/webhooks.js`, `config/razorpay.js`,
`utils/payment-verification.js`, `utils/webhook-signature.js`, `utils/inventory.js`,
`models/Order.js`, `server.js`, `routes/vendor.js`, `socket/index.js`,
`utils/notification-dispatch.js`, `views/orders/*`, `views/vendor/*`. Line numbers refer to the
files as they exist in this working tree.

---

## 1. Executive summary

**The captured ₹88 payment never produced a `paid` order, and the codebase has exactly one
component that could have done so in the incident's configuration: the browser's
`POST /verify-payment` call.**

1. Checkout persisted the order correctly. `POST /create-razorpay-order` creates the Razorpay
   order, then writes the FlashFoods `Order` with `status: "pending_payment"` and the matching
   `razorpayOrderId` **before** Razorpay Checkout opens
   (`routes/orders.js:329-357`). Amount and currency are computed server-side in integer paise
   (`routes/orders.js:186-200`), so initiation was sound for a ₹88 order.
2. Confirmation is 100 % dependent on the browser. In the incident configuration (no Razorpay
   Dashboard webhook) nothing server-side could observe the capture. The only transition
   `pending_payment → paid` is `confirmOrderWithInventory(...)`, called from the browser-driven
   `POST /verify-payment` (`routes/orders.js:478`) or from the Razorpay webhook
   (`routes/webhooks.js:114`). The webhook existed in code but received nothing because no
   webhook was registered on the Razorpay account.
3. The browser callback is fragile by construction. `views/cart/index.ejs:678-687` performs a
   single `await fetch("/verify-payment")` with **no try/catch, no timeout, no retry, no
   `modal.ondismiss`, no `callback_url`, and no `payment.failed` option**. Any transient failure
   on a slow or suspended iOS connection abandons confirmation silently: no alert, no redirect,
   and the "Pay with Razorpay" button stays disabled on "Processing…".
4. Nothing recovers the payment afterwards. There is no reconciliation job, no gateway status
   poll, no "retry confirmation" control, and the student order page only re-reads the database
   (`routes/orders.js:1318-1341`, `views/orders/show.ejs:128-151`). The only background process
   that touches these orders **cancels** them after 60 minutes
   (`PENDING_PAYMENT_TTL_MS`, `utils/inventory.js:17`; sweep at `utils/inventory.js:875-904`,
   scheduled in `server.js:394-400`).
5. The Vendor Portal's silence is a **downstream consequence**, not an independent fault. The
   pending-orders query deliberately matches only `paid | accepted | ready_for_pickup`
   (`routes/vendor.js:620-625`), and the pending count / socket emission / FCM dispatch all fire
   only after a successful confirmation (`routes/orders.js:555-556`). Since the order never
   became `paid`, there was nothing for the vendor to see or be notified about. Socket.IO and the
   5-second vendor poll were working; they simply had no `paid` order to report.

**Root cause, stated precisely:** for that order the `pending_payment → paid` transition never
executed, because the single configured confirmation channel (the browser `POST /verify-payment`
call) did not complete successfully, and because no webhook was configured and no server-side
reconciliation exists, the system had no second opportunity to learn that Razorpay had captured
the money. **Which** of the possible failure modes ended that one HTTP exchange — request never
issued, request lost in flight, or a server-side rejection — cannot be decided from the
repository: it needs the `[verify-payment]` server logs and the Razorpay event/payment IDs
(§13). The structural defect that made any of those outcomes permanent is fully confirmed.

---

## 2. Existing payment architecture

| Concern | Implementation | Evidence |
|---|---|---|
| Gateways | Razorpay (complete), Easebuzz (hosted, no webhook), PhonePe (callback), Paytm/BharatPe (schema only) | `.AI/Reference/Payments.md` §1 |
| Credentials | Per-shop `Shop.paymentSettings.razorpay.{keyId,keySecret,webhookSecret}`; falls back to `RAZORPAY_KEY_ID`/`RAZORPAY_KEY_SECRET` | `config/razorpay.js:16-45` |
| Webhook secret | Vendor secret when the shop owns credentials; otherwise `RAZORPAY_WEBHOOK_SECRET`; fail-closed | `config/razorpay.js:52-89` |
| Order creation | `POST /create-razorpay-order` → Razorpay order → `Order.create` (`pending_payment`) | `routes/orders.js:240-364` |
| Confirmation #1 | `POST /verify-payment` (browser HMAC + gateway re-fetch) | `routes/orders.js:368-566` |
| Confirmation #2 | `POST /webhooks/razorpay` (`payment.captured`) | `routes/webhooks.js:24-221` |
| State write | `confirmOrderWithInventory()` — atomic conditional `pending_payment → paid` + stock deduction | `utils/inventory.js:593-708` |
| Money | Integer paise end to end | `utils/money.js:8-25` |
| Notifications | `emitPendingCount(shop)` (Socket.IO) + `dispatchNewOrderNotification` (FCM), fire-and-forget | `socket/index.js:66-72`, `utils/notification-dispatch.js:36-78` |
| Expiry | 60-minute sweep cancels stale `pending_payment` orders | `utils/inventory.js:17, 875-904`, `server.js:394-400` |
| Reconciliation | **none** | no such module exists |

The design intent is sound and documented (`.AI/Reference/Payments.md` §4): the signature proves
Razorpay issued a payment for the order, the gateway re-fetch proves capture and exact paise, the
atomic update guarantees single confirmation. The defect is **transport and recovery**, not
verification logic.

---

## 3. Complete payment lifecycle (as implemented) — with failure points

```mermaid
sequenceDiagram
    autonumber
    actor S as Student (iPhone, slow link)
    participant C as Cart page<br/>views/cart/index.ejs
    participant API as Express<br/>routes/orders.js
    participant DB as MongoDB<br/>Order
    participant RZC as Razorpay Checkout<br/>(browser)
    participant RZA as Razorpay API
    participant WH as POST /webhooks/razorpay
    participant SS as Socket.IO
    participant VP as Vendor Portal

    S->>C: Tap "Pay with Razorpay"
    C->>API: POST /create-razorpay-order
    API->>API: validate shop, cart, variants, slot reserve (line 286)
    API->>RZA: orders.create(amount=totalPaise, INR) (line 305)
    RZA-->>API: rzpOrder.id
    API->>DB: Order.create(status="pending_payment", razorpayOrderId) (line 329-357)
    Note over API,DB: order exists BEFORE checkout opens ✔
    API-->>C: { id, amount, currency, key_id } (line 359)
    C->>RZC: new Razorpay(options).open() (line 690)
    RZC->>RZA: Paytm payment ₹88
    RZA-->>RZC: success
    Note over RZC,RZA: Razorpay captures ₹88 (dashboard-confirmed)
    RZC->>C: handler(response) (line 678)
    Note over C,RZC: ✖ F1 line 679 single unguarded fetch — no try/catch, timeout, retry<br/>✖ F2 no modal.ondismiss, no callback_url, no payment.failed
    C--xAPI: POST /verify-payment lost in flight (possible failure)
    C->>API: POST /verify-payment (when it does arrive)
    API->>API: cart must be non-empty (line 382-387) ✖ F3
    API->>API: HMAC with cart-shop key secret (line 402-418) ✖ F4
    API->>RZA: payments.fetch(payment_id) (line 440)
    RZA-->>API: payment object
    API->>API: verifyRazorpayCapturedPayment<br/>captured + exact paise (line 453, utils/payment-verification.js:8-52) ✖ F5
    alt verification failed
        API-->>C: 4xx JSON
        C->>S: alert("Payment verification failed") (line 686) — then nothing
        DB->>DB: order stays pending_payment indefinitely ✖ F6
    else verification passed
        API->>DB: confirmOrderWithInventory → paid (line 478)
        API->>SS: emitPendingCount (line 555)
        API->>VP: FCM new-order (line 556)
        API-->>C: { success, orderId } → /orders/:id (line 684)
        VP->>API: 5s poll /vendor/orders/pending.json → order visible
    end

    RZA--xWH: payment.captured webhook ✖ F7 NOT REGISTERED in dashboard
    Note over WH: handler implemented, mounted before express.json,<br/>fails closed 503 without a secret — but receives nothing
    Note over DB: ✖ F8 after 60 min the sweep sets status="cancelled",<br/>paymentNote="payment_expired" (utils/inventory.js:875-904)<br/>no reconciliation before cancel
    Note over S,DB: Student Portal renders "Payment pending"<br/>(views/orders/index.ejs:27, views/orders/show.ejs:10)<br/>Vendor Portal shows nothing (routes/vendor.js:623)
```

Failure points:

| # | Point | Nature |
|---|---|---|
| F1 | `views/cart/index.ejs:678-687` — unguarded `await fetch` | CONFIRMED code weakness |
| F2 | No `modal.ondismiss` / `callback_url` / `payment.failed` — no fallback channel | CONFIRMED code weakness |
| F3 | `/verify-payment` requires the *session cart* (line 382-387) | CONFIRMED coupling defect |
| F4 | HMAC key resolved from the **cart's** shop, not the order's | CONFIRMED coupling defect |
| F5 | Any verdict failure (incl. `not_captured`) is a terminal 4xx | CONFIRMED design gap |
| F6 | No retry, no poll, no reconcile — permanently pending | CONFIRMED |
| F7 | Webhook not registered on the Razorpay account (per incident report) | CONFIRMED by configuration statement, not by logs |
| F8 | Expiry sweep cancels before checking the gateway | CONFIRMED code weakness |

---

## 4. Relevant frontend files and functions

### 4.1 `views/cart/index.ejs` — `rzpButton` click handler (lines 640-692)

```js
// line 650: create gateway order
var response = await fetch("/create-razorpay-order", { ... });
...
var options = {
  key: data.key_id || "<%= razorpayKeyId || '' %>",
  amount: data.amount,
  currency: data.currency,
  name: "Flash Foods",
  description: "Order Payment",
  order_id: data.id,
  handler: async function(response) {              // line 678
    var verifyResponse = await fetch("/verify-payment", {   // line 679
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...response, pickupTime: pickupTime }),
    });
    var vdata = await verifyResponse.json();
    if (vdata.success) window.location.href = "/orders/" + vdata.orderId;  // line 684
    else alert("Payment verification failed");      // line 686
  },
};
var rzp = new Razorpay(options);
rzp.open();                                          // line 690
```

**Observed behaviour**
- No `try/catch` around the fetch: a network error rejects the `handler` promise. Razorpay has
  already closed its modal; nothing is reported to the student and no navigation happens.
- No timeout: `verifyResponse.json()` never settles if the connection stalls — the student sees
  a stuck page.
- No retry and no re-entry point: the button was disabled at line 648
  (`rzpButton.disabled = true; rzpButton.textContent = "Processing..."`) and is only re-enabled
  on the *create* path (lines 660-667), never on the handler path.
- No `modal: { ondismiss }`: closing the checkout leaves the button disabled forever.
- No `callback_url`: Razorpay Checkout offers a server-redirect fallback that is not used, so the
  browser `handler` is the **single** channel for the success signal.
- No `payment.failed`/`modal.ondismiss` wiring: a failed or abandoned payment leaves the order
  `pending_payment` until the 60-minute sweep.
- The failure branch only shows `alert("Payment verification failed")` and leaves the student on
  the cart with no explanation that money may already have been taken.
- Line 230 renders "Payment is simulated. You will get a pickup code to show at the counter." —
  stale copy that actively misleads a student in exactly this situation.

**Expected behaviour:** the callback must never be a single unretried attempt; a failed
confirmation must (a) tell the student the payment may have succeeded, and (b) be recoverable
server-side.

### 4.2 `views/orders/index.ejs:27` and `views/orders/show.ejs:10, 92-94`

```
index.ejs:27   o.status === "pending_payment" ? "Payment pending" : ...
show.ejs:10    order.status === "pending_payment" ? "Payment pending" : ...
show.ejs:92-94 <% } else if (order.status === "pending_payment") { %>
                 <p class="muted">Complete payment when checkout supports it.</p>
```

**Observed:** the portal's exact label is **"Payment pending"** (the incident description's
"Pending Payment" is a paraphrase of the same state). The order page offers **no** retry, no
"we're confirming your payment", no support path — only a dead-end sentence.

### 4.3 `views/orders/show.ejs:128-151` — status polling

```js
var intervalId = setInterval(async function () {
  var res = await fetch("/api/orders/" + encodeURIComponent(orderId) + "/status", ...);
  if (!res.ok) return;
  var data = await res.json();
  if ((data.status && data.status !== currentStatus) || ...) window.location.reload();
}, 5000);
```

**Observed:** this poll only re-reads the database. It never asks Razorpay, so it can never
discover a capture the backend does not know about. It also stops mattering once the student
leaves the page.

**Contrast:** the vendor pending-orders page *does* poll the server every 5 s
(`views/vendor/pending-orders.ejs:403-404, 945`) — that mechanism was healthy; see §9.

---

## 5. Relevant backend files, routes and controllers

| Route | Handler | Middleware | Purpose |
|---|---|---|---|
| `POST /create-razorpay-order` | `routes/orders.js:240-364` | `requireDb, requireAuth, requireStudent` | reserve slot, create Razorpay order, persist pending `Order` |
| `POST /verify-payment` | `routes/orders.js:368-566` | same | browser signature + gateway verification → `confirmed` |
| `POST /webhooks/razorpay` | `routes/webhooks.js:24-221` | `express.raw`, `requireDb` | server-side capture confirmation |
| `GET /api/orders/:id/status` | `routes/orders.js:1318-1341` | same | read-only status for the student poll |
| `GET /orders`, `GET /orders/:id` | `routes/orders.js:1297, 1343` | same | student portal rendering |
| `GET /vendor/orders/pending(.json)` | `routes/vendor.js:664, 683` | `requireVendor, requireVendorShop` | vendor pending console |

Order of mounting in `server.js:174-181`:

```js
// Razorpay webhooks must be mounted BEFORE express.json() so the route-level
// express.raw() middleware receives the unparsed body for signature checks.
app.use(webhooksRouter);
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(csrfOriginProtection);
```

This is correct: raw bytes are preserved and the webhook is outside CSRF origin protection.

---

## 6. Razorpay integration analysis

### 6.1 Initiation — `POST /create-razorpay-order`

- Cart and shop validated (`routes/orders.js:246-263`).
- Variants validated (`:266-274`).
- Items and totals rebuilt server-side from MongoDB; the client-sent `amount`
  (`views/cart/index.ejs:653`) is ignored (`utils` helper at `routes/orders.js:114-200`).
- Pickup slot reserved **before** the gateway call (`:286-289`) and released if the gateway call
  throws (`:318-322`).
- Razorpay order: `{ amount: totalPaise, currency: "INR", receipt: "receipt_<ts>" }` (`:305-309`).
- `Order` persisted with `status: "pending_payment"`, `razorpayOrderId: rzpOrder.id`,
  `pickupOtp`, `paymentNote: "pending"`, `transactionId: ""` (`:329-357`).

**Answers to §A of the request**

1. **Yes** — the order is persisted before Razorpay Checkout opens.
2. **Yes** — `razorpayOrderId` is stored on the order, with a unique sparse index for lookup
   (`models/Order.js:205`).
3. **Yes** — amount is the server-computed integer paise total, currency `INR`. For this incident
   that is 8800 paise = ₹88.
4. **On a slow network during creation**, the `fetch` at `views/cart/index.ejs:650` may reject
   after the server has already created both the Razorpay order and the pending `Order`. The
   student sees "Failed to create order. Please try again." and may retry, creating a second
   pending order and a second slot reservation.
5. **Yes** — a frontend timeout on the verification leg leaves a paid order permanently pending
   (see §10 and §11).

### 6.2 Verification — `POST /verify-payment` (lines 368-566)

Order of checks, all of which the incident order had to survive:

| Step | Code | Failure result |
|---|---|---|
| Session cart exists | `:382-387` | `400 { message: "Cart is empty" }` |
| Cart shop uses Razorpay | `:392-400` | `400` |
| Credentials resolved from the **cart's** shop | `:402` | wrong secret ⇒ step 3 fails |
| HMAC `order_id|payment_id` constant-time compare | `:404-418` | `400 "Invalid payment signature"` |
| Order by `razorpayOrderId` + ownership | `:420-426` | `404` |
| Order still `pending_payment` | `:430-433` | `200 success` (idempotent replay) |
| Gateway re-fetch | `:438-451` | `502 GATEWAY_UNAVAILABLE` |
| Captured + exact paise + currency + order match | `:453-473` | `400 AMOUNT_MISMATCH` |
| Atomic confirm + stock | `:475-540` | `409 INVENTORY_UNAVAILABLE` (with refund) |
| Notify + respond | `:543-562` | 500 from unexpected error |

**Two structural defects visible here**

- **Cart coupling (F3/F4).** The endpoint authenticates the *cart*, not the order. If the session
  cart is empty (a cleared cart, a MemoryStore restart — a documented limitation, `.AI/Status.md`
  §5.1 — or a second tab) the endpoint returns `400 "Cart is empty"` for an order that exists and
  was paid. It also resolves the HMAC key from the cart's shop; if the cart belongs to another
  shop, verification fails with an invalid signature. Neither happened as a *cause* here (the
  cart was intact — otherwise the student would have needed a cart to reach the Razorpay button),
  but both make the confirmation path fragile and are classified POTENTIAL RISK.
- **`not_captured` is terminal (F5).** `verifyRazorpayCapturedPayment` requires
  `status === "captured"` (`utils/payment-verification.js:17`). Checkout's `handler` can fire
  while the payment is still `authorized` (auto-capture lag, common with wallet/UPI legs such as
  Paytm). The endpoint then returns `400` with reason `not_captured` logged, the student sees
  "Payment verification failed", and the order stays `pending_payment`. Capture completes
  seconds later and **nothing** retries. This is a fully plausible mechanism for this incident and
  is classified POTENTIAL ROOT-CAUSE MECHANISM pending logs (§12, §13).

### 6.3 Refund (context for the manual refund)

Both confirmation paths implement "captured but stock unavailable ⇒ cancel + refund"
(`routes/orders.js:495-534`, `routes/webhooks.js:129-172`). Nothing else can refund. The ₹88 was
refunded by the administrator outside the application, and the order carries no
`refundStatus`/`refundId` for it — so that money movement has no in-app audit trail.

---

## 7. Webhook implementation and configuration audit

### 7.1 What exists (implemented, unit-tested)

`routes/webhooks.js`:

| Requirement | Status | Evidence |
|---|---|---|
| Endpoint exists | ✅ | `POST /webhooks/razorpay`, `:24` |
| Mounted before `express.json()` | ✅ | `server.js:174-176` |
| Raw body preserved | ✅ | `express.raw({ type: "application/json" })`, `:26`; `Buffer` re-parse at `:36-48` |
| Signature verified | ✅ | `verifyRazorpayWebhook` — HMAC-SHA256, constant-time (`utils/webhook-signature.js:16-45`) |
| Missing secret fails closed | ✅ | `resolveWebhookSecret` → `503` (`:73-92`) |
| Secret distinct from key secret | ✅ | `RAZORPAY_WEBHOOK_SECRET` / `paymentSettings.razorpay.webhookSecret` only (`config/razorpay.js:52-89`) |
| `payment.captured` handled | ✅ | `:114-180` → `confirmOrderWithInventory` |
| `payment.failed` handled | ✅ | `:182-215` → `cancelled` + `releaseSlot` |
| `order.paid` handled | ❌ | falls through to the "any other event" ack (`:216`) |
| `payment.authorized` handled | ❌ | not handled at all |
| Updates the existing order | ✅ | lookup by `razorpayOrderId` (`:55-64`) |
| Idempotent | ✅ | `webhookEventId` compare (`:104-112`) and `$ne` precondition on failure path (`:185`) |
| Duplicate events safe | ✅ | duplicate acks `200 { duplicate: true }` |
| Unknown order | ✅ | `200 { ignored: true }` to stop retries (`:64-66`) |
| MongoDB failure visibility | ⚠️ | outer `catch` logs and returns `500` (`:227-230`), so Razorpay retries — correct, but nothing persists the failure |
| Event logging | ❌ | `console.log/warn/error` only; no event store, no `lastWebhookAt`, no admin view |

Tests: `tests/unit/webhook-signature.test.js` (signature, tamper, wrong secret, empty secret,
missing header/body, secret resolution) — 10 cases, all passing per that file. Idempotency tests
exist per `.AI/Status.md` §2.

### 7.2 What is configured

- **In the repository:** nothing registers a webhook with Razorpay. There is no
  `instance.webhooks.create(...)` call anywhere.
- **In the Vendor Portal:** `views/vendor/payment-settings.ejs:55-65` offers a "Webhook Secret"
  field; `routes/vendor.js:1549-1555` stores it into
  `shop.paymentSettings.razorpay.webhookSecret`. Saving it does **not** create or verify a
  Razorpay webhook — it only supplies the key used to validate deliveries. The help text even
  says "Required for live payments: webhooks are rejected until this is set."
- **In the Razorpay Dashboard:** per the incident report, **no webhook existed** at the time.
- **In production:** the route is publicly mounted (`server.js:176`) and would be reachable at
  `<host>/webhooks/razorpay`, but whether the deployed host serves it, and whether
  `RAZORPAY_WEBHOOK_SECRET` or the shop secret is set on Render, **was not verified** — no
  production requests or environment reads were made.

### 7.3 Distinguishing the three states (required by the request)

| Question | Answer |
|---|---|
| Implemented in the codebase? | **Yes** — complete, correct raw-body verification, idempotent, fail-closed. |
| Configured in the Razorpay Dashboard? | **No** for this incident (stated by the operator). Nothing in the repo can create it. |
| Received by the production backend? | **Almost certainly nothing** — no registration means no delivery. Not provable from the repo. |

**Key secret ≠ webhook secret.** The Key Secret signs the checkout callback
(`routes/orders.js:404-411`); the webhook secret signs the `X-Razorpay-Signature` header
(`utils/webhook-signature.js:33-37`). Having live Razorpay keys, as in this incident, says
nothing about webhook configuration.

---

## 8. MongoDB order-state transition analysis

### 8.1 Model

`models/Order.js`:

- `status` enum `pending_payment | paid | accepted | ready_for_pickup | completed | cancelled`
  (`:105-119`), default `pending_payment`.
- `razorpayOrderId` (`:128`), `razorpayPaymentId` (`:129`), `webhookEventId` (`:133`),
  `transactionId`, `paymentNote`, `amountChargedPaise` (`:157`), `refundStatus`/`refundId`
  (`:139-150`).
- Indexes: `{ shop, status }` (`:191`), `{ customer, createdAt }` (`:193`),
  unique sparse `{ razorpayOrderId }` (`:205`).

### 8.2 Transition

Only `confirmOrderWithInventory` performs `pending_payment → paid`
(`utils/inventory.js:607, 634-643, 683-697`). It is a genuine atomic conditional update in the
standalone fallback (two `findOneAndUpdate` claims, plus compensation) and a transaction when the
deployment supports them. This part is **not** the defect: a concurrent webhook and browser call
cannot double-confirm (proved by `tests/unit/inventory.test.js`, and by the `changed` flag
contract used at `routes/orders.js:544-552` and `routes/webhooks.js:174-180`).

**Where the state machine is wrong for this incident:**

1. **No path from `cancelled` back to `paid`.** If the 60-minute sweep cancels a paid-but-
   unconfirmed order (`utils/inventory.js:889-897`, `paymentNote: "payment_expired"`), a later
   `payment.captured` webhook reaches `confirmOrderWithInventory`, which finds no
   `pending_payment` order, returns `{ changed: false, reason: "conflict" }`, and the handler only
   records `webhookEventId` (`routes/webhooks.js:174-180`). **Money captured, order cancelled, no
   refund, no alert.**
2. **`/verify-payment` reports success for any non-pending order** (`routes/orders.js:430-433`),
   including `cancelled`. A student retrying confirmation for a swept order is redirected to an
   order page that says "Cancelled", with no refund and no explanation.
3. **The sweep never asks the gateway.** `expireStalePendingPaymentOrders` cancels purely on
   `createdAt` age (`utils/inventory.js:881`). For a gateway whose confirmation can arrive late,
   this is a data-loss race by design.
4. **No payment/order coupling field for the incident path.** `razorpayPaymentId` is only written
   on confirmation, so a captured-but-unconfirmed payment leaves **no** trace in MongoDB — which
   is precisely why the incident cannot be reconstructed from the database afterwards.
5. **Race correctness is fine** (atomic claim + `webhookEventId`), so races are NOT a cause here.

---

## 9. Vendor Portal order visibility analysis

- `getPendingOrders(shopId)` (`routes/vendor.js:617-663`) matches
  `status ∈ { paid, accepted, ready_for_pickup }` (`:620-625`). `pending_payment` orders are
  excluded **by design**; there is no other vendor list (the only other reads are the completed
  list `:1381-1400` and specific-order pages).
- `vendor/pending-orders.ejs` renders that query (`routes/vendor.js:664-679`) and polls
  `/vendor/orders/pending.json` every 5 s (`views/vendor/pending-orders.ejs:403-404, 945`), so
  visibility does not depend on Socket.IO.
- `countPendingOrders` counts `status: "paid"` only (`socket/index.js:12-15`); `emitPendingCount`
  broadcasts that number (`:66-72`); FCM dispatch is called only after a successful confirmation
  (`routes/orders.js:555-556`). All error paths are caught and logged
  (`socket/index.js:70-72`, `utils/notification-dispatch.js:75-77`), so a notification failure
  cannot break the order — and equally cannot mask a missing one.

**Conclusion:** the vendor console was healthy. It received no order because no order ever
reached `paid`. Nothing was persisted-then-lost; the database never held a `paid` version of this
order. This is **not** a Socket.IO failure, **not** a rendering failure, and **not** a
vendor-ownership filtering failure.

---

## 10. Network failure / recovery analysis

| Scenario | Actual behaviour (code-verified) |
|---|---|
| Payment captured, but the connection drops before `handler` runs | No request, no confirmation, order stays `pending_payment`. Nothing detects it. |
| `handler` runs, `fetch` fails in flight | The `await` rejects, unhandled. No alert, no redirect, button stuck on "Processing…". Order stays pending. |
| `handler` runs, request arrives, response is lost | Server confirms; the student sees nothing and stays on the cart. The order *would* become `paid` and reach the vendor (this contradicts the incident, so the request was not successfully processed). |
| Verification request times out client-side | Same as in-flight failure; no client timeout is configured, so the page may hang indefinitely. |
| Backend receives it but rejects (signature, amount, `not_captured`, gateway `fetch` error) | Documented `4xx/5xx`; order unchanged; only an `alert` on the client. |
| Checkout closed / abandoned (`modal.ondismiss`) | No handler is registered; button disabled forever; order pending until the sweep. |
| Webhook before browser verification | Would confirm first; the browser call then returns the idempotent `success` (`routes/orders.js:430-433`). Correct. |
| Webhook after browser verification | Duplicate ack via `webhookEventId` (`routes/webhooks.js:104-112`). Correct. |
| Duplicate webhook events | Handled (`:104-112`, `:185`). Correct. |

**Recovery mechanisms present:** none for payments.

| Capability | Present? | Evidence |
|---|---|---|
| Automatic reconciliation | ❌ | no module; only the expiry sweep |
| Pending-payment recovery | ❌ | `views/orders/show.ejs:92-94` is a dead end |
| Payment status polling against the gateway | ❌ | `/api/orders/:id/status` reads MongoDB only (`routes/orders.js:1318-1341`) |
| Server-side status verification of an existing order | ❌ | only via a fresh browser POST |
| Retry of a failed verification | ❌ | `views/cart/index.ejs:678-687` |
| Stale pending detection | ⚠️ only to **cancel** | `utils/inventory.js:875-904` |
| Admin visibility of stuck payments | ❌ | no such view; `routes/admin.js` shows orders by status only |

---

## 11. Production logs and observability

What the code would have emitted for this incident, and where:

| Event | Log marker | Where |
|---|---|---|
| Razorpay order creation | `RAZORPAY CRED DEBUG:` — includes `keyId`, secret length, **first/last 5 chars of the key secret** | `routes/orders.js:297-312` (known issue `.AI/Status.md` §5.9 — must be removed) |
| Verification: gateway fetch failed | `[verify-payment] Razorpay payment fetch failed:` | `routes/orders.js:441-445` |
| Verification: rejected | `[verify-payment] rejected payment:` + `reason`, `actualPaise`, `expectedPaise` | `routes/orders.js:460-467` |
| Verification: unexpected error | raw `console.error(err)` + generic 500 | `routes/orders.js:562-566` |
| Webhook rejected/accepted | `[razorpay-webhook] …` variants | `routes/webhooks.js:39, 75, 94, 105` |
| Slot released / order expired | expiry sweep logs **only failures** (`[Inventory] expiry sweep failed:`), never a success | `server.js:394-400` |
| Notification | `[FCM] order=… vendor=… sent=… failed=…` | `utils/notification-dispatch.js:67-72` |

**What is missing**

- No structured payment-lifecycle log with a correlation id tying `order._id`,
  `razorpayOrderId`, `razorpayPaymentId` and the request outcome.
- No persisted record of verification attempts, and no record of webhook deliveries (only
  `webhookEventId` on the order, overwritten per event).
- No order status-change audit trail (`status` is mutated in place; `timestamps` only).
- The student-facing "Payment verification failed" alert carries no code, so the operator cannot
  map what the student saw to a server log line.

**Honest statement:** this audit had **no access to Render logs, the Razorpay Dashboard's payment
or event log, or the database of the production cluster**. The incident **cannot be conclusively
reconstructed** from repository inspection alone. The structural root cause is proven by the code;
the exact failing operation is not.

---

## 12. Root cause classification

### 12.1 CONFIRMED ROOT CAUSE

> **The order's `pending_payment → paid` transition never executed, and the only two components
> that can perform it were not both in play: the browser callback (`POST /verify-payment`) did not
> complete successfully, and the webhook path (`POST /webhooks/razorpay`) was not configured on
> the Razorpay account, so nothing server-side ever learned that ₹88 had been captured.**

Supporting facts (all verified in the working tree):

1. Order persisted before checkout with `razorpayOrderId` — `routes/orders.js:329-357`.
2. `paid` is written only by `confirmOrderWithInventory` from two callers —
   `routes/orders.js:478` and `routes/webhooks.js:114-127`.
3. The webhook was not registered; the repository contains no mechanism that registers one, and
   the Vendor Portal field only stores a signing secret (`routes/vendor.js:1549-1555`).
4. Consequently the browser call was the sole confirmation channel, and it failed (a successful
   processing would have produced `paid`, which the Vendor Portal would have shown within 5 s via
   `routes/vendor.js:683-719`).
5. No recovery exists, so the failure was permanent: after 60 minutes the order was cancelled by
   the sweep (`utils/inventory.js:875-904`).

### 12.2 CONTRIBUTING FACTORS

| # | Factor | Evidence | Classification |
|---|---|---|---|
| C1 | Browser confirmation is a single unguarded, unretried, un-timed `fetch`; a slow iOS connection turns a captured payment into an abandoned request | `views/cart/index.ejs:678-687` | CONTRIBUTING FACTOR (confirmed code weakness; unproven as this event's trigger) |
| C2 | No secondary client channel: no `callback_url`, no `modal.ondismiss`, no `payment.failed`, no `retry` configuration — so if the handler is not reached there is no other signal | same block, `:671-690` | CONTRIBUTING FACTOR |
| C3 | No webhook registered on the Razorpay account, and no in-app registration or readiness check | Razorpay Dashboard (operator statement); `views/vendor/payment-settings.ejs:55-65`; `config/razorpay.js:52-89` | CONTRIBUTING FACTOR (turns any client failure into a loss) |
| C4 | A mere `authorized` status is rejected as a hard 4xx with no retry, even though capture typically follows within seconds | `utils/payment-verification.js:17`, `routes/orders.js:453-473` | CONTRIBUTING FACTOR (plausible trigger for this event) |
| C5 | No reconciliation, retry or recovery anywhere; the only background action is cancellation | `utils/inventory.js:875-904`, `server.js:394-400`, `views/orders/show.ejs:92-94` | CONTRIBUTING FACTOR |
| C6 | Expiry sweep cancels on age alone without asking the gateway | `utils/inventory.js:881-897` | CONTRIBUTING FACTOR (guaranteed loss window for late confirmations) |
| C7 | Vendor Portal hides `pending_payment` orders by design, so a stuck payment is invisible to the canteen too | `routes/vendor.js:620-625` | CONTRIBUTING FACTOR (reduces the chance of human rescue) |
| C8 | No observability: a stuck payment leaves no trace in MongoDB, and the only evidence is unstructured console output | §11 | CONTRIBUTING FACTOR |
| C9 | Student-facing copy says "Payment is simulated" and "Complete payment when checkout supports it" — it neither informs nor offers a path | `views/cart/index.ejs:230`, `views/orders/show.ejs:92-94` | CONTRIBUTING FACTOR |

### 12.3 POTENTIAL RISK (present in the code, not implicated here)

| # | Risk | Evidence |
|---|---|---|
| R1 | Verification depends on the **session cart**, not the order — an empty/expired cart (MemoryStore restart, second tab, cleared cart) makes a paid order unverifiable (`400 "Cart is empty"`) | `routes/orders.js:382-387` |
| R2 | HMAC key and gateway credentials resolved from the cart's shop, not the order's shop | `routes/orders.js:392-402` |
| R3 | `/verify-payment` returns `success: true` for **any** non-pending status, including `cancelled`, masking the real state | `routes/orders.js:430-433` |
| R4 | A `payment.captured` arriving after the sweep is silently swallowed: no `paid`, no refund, no alert — **money kept without an order** | `routes/webhooks.js:174-180`, `utils/inventory.js:875-904` |
| R5 | `order.paid` and `payment.authorized` are not handled; with manual capture enabled on the account, nothing ever confirms | `routes/webhooks.js:114-216` |
| R6 | Client-side timeout on `/create-razorpay-order` leaves an orphan pending order plus a second slot reservation on retry | `views/cart/index.ejs:650-668`, `routes/orders.js:286-357` |
| R7 | Debug logging prints `keyId` and the first/last five characters of the live key secret | `routes/orders.js:297-312` |
| R8 | Manual refunds performed in the Razorpay Dashboard are invisible to the app (`refundStatus` unchanged) | `models/Order.js:139-150`; both refund paths are the only writers |
| R9 | No automated test covers `POST /verify-payment` at all (only the pure helper and the webhook signature are tested) | `tests/unit/payment-verification.test.js`, `tests/unit/webhook-signature.test.js` |

### 12.4 NOT RESPONSIBLE FOR THIS INCIDENT

| Candidate | Why not |
|---|---|
| Socket.IO delivery / vendor real-time channel | Vendor page polls the API every 5 s independently; no `paid` order existed to deliver (`views/vendor/pending-orders.ejs:403, 945`) |
| Vendor ownership/authorization filtering | The order belongs to the same shop; filtering never ran because status was `pending_payment` |
| Amount computation, discounts, parcel charge, paise conversion | Server-authoritative integer paise, validated for ₹88 = 8800 (`routes/orders.js:186-200`, `utils/money.js`) |
| Signature verification logic | Constant-time HMAC, covered by tests; a mismatch would have been a *rejection*, not a silent pass |
| Duplicate webhook / double-confirm races | Handled atomically; and no webhook was delivered |
| Wrong-order updates | Lookup is by unique `razorpayOrderId` with an ownership check (`routes/orders.js:420-426`) |

### 12.5 INSUFFICIENT EVIDENCE

| Question | Why unknown | Evidence required |
|---|---|---|
| Did `POST /verify-payment` reach the server at 13:10? | No logs available | Render log window ±10 min around the capture |
| If it reached, which branch rejected it? | Same | `[verify-payment]` lines (`:441`, `:460`) or absence thereof |
| Was the payment `authorized` when the fetch ran? | Gateway state history unavailable | Razorpay Dashboard payment timeline for the payment id |
| Was `RAZORPAY_WEBHOOK_SECRET` / the shop webhook secret set on the deployed host? | `.env` not readable | Render environment listing (names/presence only) |
| Is `/webhooks/razorpay` reachable on the deployed host? | No production request made | Razorpay "Test webhook" delivery result |
| Did the order get swept to `cancelled` at ~14:10? | No DB access | Order document by id / `paymentNote: "payment_expired"` |
| Which order/payment ids? | Not provided | `razorpayOrderId`, `razorpayPaymentId`, `Order._id` |
| Did `confirmOrderWithInventory` throw (e.g. a MongoDB write error) after a successful verification? | Such a failure would be logged at `routes/orders.js:562-566` but leaves the same pending state, and no log was available | the same log window; `Order.inventoryDeduction.status` on the order (`none` = never claimed) |

---

## 13. Evidence supporting each conclusion (index)

| Conclusion | Primary evidence |
|---|---|
| Order exists before checkout | `routes/orders.js:305-357` |
| Single browser confirmation channel | `views/cart/index.ejs:678-690`; no `callback_url` in `options` |
| No client resilience | same block — no try/catch, retry, timeout, `ondismiss`, `payment.failed` |
| Verification is cart-coupled | `routes/orders.js:384-402` |
| Capture requirement is strict | `utils/payment-verification.js:13-22` |
| Webhook implemented correctly | `routes/webhooks.js:24-112`, `utils/webhook-signature.js`, `tests/unit/webhook-signature.test.js` |
| Webhook not configured by the app | no `webhooks.create` call in repo; `routes/vendor.js:1549-1555` stores only a secret |
| Late capture is swallowed | `routes/webhooks.js:174-180` + `utils/inventory.js:635-651` (`conflict`) |
| 60-minute cancel window | `utils/inventory.js:17, 875-904`; `server.js:394-400` |
| Vendor filter excludes pending | `routes/vendor.js:620-625` |
| Vendor polling independent of Socket.IO | `views/vendor/pending-orders.ejs:403-404, 945`; `routes/vendor.js:683-719` |
| Student portal label | `views/orders/index.ejs:27`; `views/orders/show.ejs:10` |
| No recovery UI | `views/orders/show.ejs:92-94, 128-151` |
| Partial secret logging | `routes/orders.js:297-312` |

---

## 14. Prioritised recommendations (NOT implemented)

### P0 — Restore a server-side confirmation channel (closes the loss window)

1. Register a Razorpay Dashboard webhook to `https://<host>/webhooks/razorpay` for
   `payment.captured`, `payment.failed`, `order.paid`; set `RAZORPAY_WEBHOOK_SECRET` on Render
   (platform account) or the shop's webhook secret in the Vendor Portal (vendor account). Then
   send a Razorpay test event and confirm `200` in the dashboard. **This is configuration, not
   code** — but it alone is not sufficient (see §7.2 and recommendation 2).
2. Harden the handler for late captures (`routes/webhooks.js:174-180`): if the order is
   `cancelled`/already terminal and the event is `payment.captured`, either reverse to `paid`
   (when the pickup window is still valid) or **initiate an automatic refund and record
   `refundStatus`**, and alert the operator. Also handle `order.paid` and, if manual capture may
   ever be enabled, `payment.authorized`.

### P1 — Reconcile before giving up

3. Add a reconciliation step that runs **before** `expireStalePendingPaymentOrders` cancels:
   for each `pending_payment` order older than N minutes, call
   `instance.orders.fetchPayments(razorpayOrderId)` / `payments.fetch`; confirm when captured,
   cancel only when the gateway reports failure/absence. Reuse `confirmOrderWithInventory` so
   idempotency is preserved.
4. Add an admin "stuck payments" view listing `pending_payment` orders with age, shop and
   `razorpayOrderId`, with an explicit "verify with gateway" action — the manual refund in this
   incident happened because no such view existed.

### P1 — Make the browser leg non-fragile

5. `views/cart/index.ejs:678-687`: wrap in `try/catch`, retry with backoff (2–3 attempts), add a
   request timeout, add `modal: { ondismiss }` to restore the button, and on final failure route
   the student to the order page with "Your payment may have succeeded — we are confirming it"
   instead of a silent alert.
6. Add `callback_url` in the Razorpay options as a second browser-independent return path
   (endpoint verifies signature, then confirms or defers to the webhook).
7. Decouple `POST /verify-payment` from the session cart: resolve shop credentials from the
   **order** (`order.shop`), and allow verification for a `cancelled` order to recover it rather
   than returning `success: true`.

### P2 — Correctness and observability

8. Structured payment logging with a correlation id: order id, `razorpayOrderId`,
   `razorpayPaymentId`, attempt, outcome, reason. Replace the `RAZORPAY CRED DEBUG` block
   (`routes/orders.js:297-312`) immediately — it leaks half of a live key secret.
9. Persist webhook deliveries (event id, type, order id, outcome) so duplicate/late events are
   auditable instead of a single overwritten `webhookEventId`.
10. Fix student copy: remove "Payment is simulated" (`views/cart/index.ejs:230`); replace
    "Complete payment when checkout supports it" with a real state message
    (`views/orders/show.ejs:92-94`).
11. Tests that currently do not exist: `POST /verify-payment` happy path, `not_captured`,
    amount mismatch, empty cart, cancelled order; webhook `payment.captured` against a
    `cancelled` order.

### P3 — Process

12. Add a pre-launch checklist item: "webhook registered and a test event returns 200" as a
    release gate for any shop taking live payments.

---

## 15. Proposed remediation architecture (design only — do not implement yet)

Principle: **the gateway is the source of truth for money; the browser is only a convenience
accelerator; the database is the source of truth for order state; every transition is idempotent
and every eventual outcome is reachable without a browser.**

```mermaid
sequenceDiagram
    autonumber
    participant S as Student
    participant C as Cart page
    participant API as Express
    participant DB as MongoDB
    participant RZA as Razorpay
    participant WH as Webhook
    participant JOB as Reconciler (every N min)
    participant V as Vendor Portal

    C->>API: POST /create-razorpay-order
    API->>RZA: orders.create(paise, INR)
    API->>DB: Order(pending_payment, razorpayOrderId)
    C->>S: Razorpay Checkout
    S->>RZA: pay ₹88
    RZA-->>WH: payment.captured (signed)  ← PRIMARY channel
    WH->>DB: atomic pending_payment→paid (idempotent, event-logged)
    WH->>V: emit + FCM
    C->>API: POST /verify-payment (best effort, retried)
    alt browser leg fails
        API->>DB: unchanged
        JOB->>RZA: orders.fetchPayments(razorpayOrderId)   ← SAFETY NET
        JOB->>DB: confirmed by gateway → paid (or auto-refund if terminal)
    end
    C->>S: redirect to order page (never a silent alert)
```

Supporting rules:

- One state machine (`utils/order-state.js`-style helper) owns every transition; both the webhook
  and the reconciler call it, so `paid` is reachable from `pending_payment` only, and
  `cancelled← paid` is reachable via an explicit, refund-linked recovery path.
- Expiry becomes: `pending_payment` + age > TTL → **gateway check** → `cancelled` (no capture) or
  `paid` (captured) or `cancelled + refund` (captured but unfulfillable).
- Webhook events persist in a small collection; `webhookEventId` stays as the cheap fast path.
- Every payment-affecting decision writes one structured log line with a correlation id.

---

## Appendix — Reproduction prerequisites for a sandbox test (not executed)

The failure is fully reproducible in isolation with the existing stack: create a pending order via
`POST /create-razorpay-order`, simulate a capture (mock Razorpay `payments.fetch` returning
`status: "captured"`), and (a) block the `/verify-payment` request to prove the order stays
`pending_payment` and invisible to the vendor, (b) post a signed `payment.captured` webhook to
prove the webhook alone is sufficient, and (c) let the sweep run to prove the order is then
cancelled with the capture unrecovered. No test was added, per the read-only constraint.
