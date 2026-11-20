# FlashFoods — Unpaid Pending Payment Incident (20 Nov 2026)

**Status:** READ-ONLY diagnostic. No production data, order, credential, deployment, code or
`Build/` implementation document was changed. Findings are **not approved for implementation**
yet; §11 is a proposal only.

**Incident order:** `6affee5f29be63dd37ba771c` · **Razorpay order:** `order_U2KzSMM6WzMqDS`
· **Amount:** ₹167 (16 700 paise) · Paneer Fried Rice ₹88 + Mix Sauce Pasta ₹79.
**Customer:** confirmed not paid. **Dashboard:** no ₹167 capture on 20 Nov.
**Owner correction (accepted as fact):** `status: completed` was set **manually**; `pickupTime`
was deleted **manually**; its original value is unknown and is not inferred here.

---

## 1. Verdict

**There is no evidence of a payment. The gateway account shows zero payment attempts for this
Razorpay order, so nothing was ever charged, no capture was lost, and no refund is due.**

Three separate facts must not be merged:

| Question | Answer | Confidence |
|---|---|---|
| Was money captured? | **No.** Eight authenticated `orders.fetchPayments` calls returned an empty collection. Combined with the dashboard check, no attempt ever existed. | High (DB fingerprint + code + SDK behaviour) |
| Why did it stay `pending_payment`? | **Reconciliation exhaustion deadlock** (`MAX_ATTEMPTS = 8` → `attempts_exhausted` → "held" → the expiry guard never cancels it). Deterministic for every abandoned checkout; reproduced in this session. | **Proven** (code + measured simulation + DB fingerprint) |
| Why does `paymentNote` say `paid`? | **No application code path can produce it for a Razorpay order** — in all 199 commits. Only the PhonePe callback writes `"paid"`, and it cannot resolve this order. It is an out-of-band (manual) write. | High; requires operator confirmation, §8 |

This is **not a gateway failure**, **not a lost capture**, and **not a webhook failure**. It is
(a) a checkout that never reached a payment attempt (client side), plus (b) a genuine
**reconciliation lifecycle defect** that turned an abandoned checkout into an indefinitely
stuck, unpayable order, plus (c) a **data-integrity anomaly** from manual editing.

---

## 2. Evidence used, and what was not touched

Read (source is truth): `routes/orders.js`, `routes/webhooks.js`, `routes/vendor.js`,
`routes/admin.js`, `config/razorpay.js`, `utils/payment-reconciliation.js`,
`utils/payment-confirmation.js`, `utils/payment-verification.js`, `utils/razorpay-gateway.js`,
`utils/inventory.js`, `utils/admin.js`, `utils/payment-log.js`, `models/Order.js`,
`models/Shop.js`, `views/cart/index.ejs`, `node_modules/razorpay@2.9.6`.

- **No** connection to production MongoDB, **no** Razorpay API call, **no** dashboard change,
  **no** credential read or change, **no** refund, **no** deploy, **no** order modification.
- Git history searched across **all** revisions (`git rev-list --all`, 199 commits) for every
  writer of `paymentNote`.
- Baseline test run (in-memory Mongo, no network):
  `node --test tests/unit/payment-reliability.test.js` → **50/50 pass** (2.3 s).
- A temporary simulation (not committed; deleted after use) against in-memory Mongo with a
  stubbed gateway reproduced the exact incident state — §7.

---

## 3. What the database evidence identifies

The supplied fields are a **unique fingerprint of one code path**:

| Field | Value | Reading |
|---|---|---|
| `paymentReconciliation.attempts` | `8` | Exactly `MAX_ATTEMPTS` (`utils/payment-reconciliation.js:31`). Only the reconciler writes this counter. |
| `paymentReconciliation.lastResult` | `no_capture` | The empty-payment-list branch (`:206`). Produced only when the gateway call **succeeded** and contained no `captured`, `authorized`, `created`, `pending` or `failed` entry. |
| `paymentRecovery.state` | `none` | Expected in this state, not an anomaly: nothing sets a recovery state until the 24 h escalation (`:112-129`). |
| `razorpayPaymentId`, `webhookEventId`, `paymentConfirmedVia`, `amountChargedPaise` | empty / `null` | Model defaults (`models/Order.js:126-160`). Unwritten because no confirmation channel ever ran. |
| `paymentAttempts` | `[]` | Only the **webhook** appends attempts (`routes/webhooks.js:195-221`); the webhook is not registered in production (`.AI/Status.md` §5.9), so an empty array is expected and proves nothing. |
| `refundStatus` | `none` | Correct: there is nothing to refund. |

**Conclusion:** the reconciler ran at least eight times and each time received a successful,
empty payment list. That excludes, on the evidence alone: a captured payment, an authorized
payment, any failed card/UPI attempt, a gateway outage, a bad credential, and a deleted/lost
capture.

---

## 4. Exact reconciliation execution path

### 4.1 Scheduling

- `server.js:420-430` — `sweepPaymentReconciliation()` runs **once at boot** and then every
  **2 minutes** (`setInterval(..., 2 * 60 * 1000).unref()`).
- `server.js:399-415` — the separate expiry sweep runs at boot and every **10 minutes**; it
  **must** ask the payment guard before cancelling anything.

### 4.2 Sweep query (`utils/payment-reconciliation.js:219`)

```js
Order.find({
  status: "pending_payment",
  razorpayOrderId: { $type: "string", $ne: "" },
  createdAt: { $lte: now - RECONCILIATION_MIN_AGE_MS },   // 60 s
}).sort({ createdAt: 1 }).limit(MAX_ORDERS_PER_SWEEP)      // 25
```

Orders are processed oldest-first, then refund retries, then the late-capture scan
(one authoritative check per `payment_expired` order, marked `cancelled_no_capture`).

### 4.3 Per-order path (`reconcilePendingRazorpayPayment`, `:78`)

1. **Guards** — status must be `pending_payment` (`:96`); `razorpayOrderId` present; at least
   `RECONCILIATION_MIN_AGE_MS` old (`:99-100`); `attempts < 8`; `nextAttemptAt` due; 15 s
   cooldown for student-triggered checks.
2. **Atomic claim** (`:142-156`) — `findOneAndUpdate({ _id, status: "pending_payment" })`
   increments `attempts`, stamps `lastAttemptAt`, sets `nextAttemptAt = now + backoff`
   (30 s · 2^(n−1), capped at 10 min) and writes `lastResult: "checking"`. This is why the
   counter is durable across restarts and cannot double-poll.
3. **Credential resolution** — `Shop.findById(order.shop).select("name vendor paymentGateway
   paymentConfigured paymentSettings pickupSlots timezone")` then
   `createRazorpayFromShop(shop)` (`config/razorpay.js:19`). **Credentials come from the order's
   shop, never from the session cart or client input.**
4. **Gateway call** — `razorpayGateway().fetchOrderPayments(instance, razorpayOrderId)`
   → `instance.orders.fetchPayments(orderId)` → `GET /v1/orders/{id}/payments`
   (`utils/razorpay-gateway.js:14`). A throw records `gateway_error` and **holds** the order
   (`:165-180`).
5. **Classification** (`:177-212`):

| Gateway list content | Result | `held` | Meaning |
|---|---|---|---|
| any `captured` / `captured: true` | `confirmed` / `recovered` / refunded | false | real money; shared confirmation service runs the amount/currency/order check |
| any `authorized` / `created` / `pending` | `awaiting_capture` | **true** | do not cancel; capture may follow |
| any `failed`, none captured | `payment_failed` | false | a real attempt failed |
| **list empty, or no matching status** | **`no_capture`** | false | gateway says: no money, no attempt |
| gateway threw (401/400/404/network) | `gateway_error` | **true** | unproven; never cancel |
| attempts already ≥ 8 | `attempts_exhausted` | **true** ← mismatch, §7 | frozen |

6. **Ledger write** — `recordAttempt` persists `attempts`, `lastAttemptAt`, `nextAttemptAt`,
   `lastResult`, `lastError` (`:64-80`). The reconciler **never** writes `paymentAttempts`, and
   **never** fetches the Razorpay *order* entity — only its payment list.

### 4.4 Expiry guard

`server.js:399-415` → `collectPendingPaymentHoldIds()` (`utils/payment-reconciliation.js:348`)
selects `pending_payment` orders older than `PENDING_PAYMENT_TTL_MS` (**60 min**,
`utils/inventory.js:17`), reconciles each with `trigger: "expiry_guard"`, and returns the ids
whose result is `held`. `expireStalePendingPaymentOrders({ skipOrderIds })`
(`utils/inventory.js:875`) then cancels the rest atomically to
`status: "cancelled"`, `paymentNote: "payment_expired"`, `cancellationActor: "system"` and
releases the pickup slot (`:896-904`). `ok: false` ⇒ nothing is cancelled.

**This whole design is correct for its stated purpose** ("never cancel because of an unverified
assumption"). The defect is one branch that classifies a *verified non-payment* as unverified.

---

## 5. Why this Razorpay order never received a captured payment

### 5.1 What is proven

`order_U2KzSMM6WzMqDS` was created server-side:

- `routes/orders.js:307` — `instance.orders.create({ amount: 16 700, currency: "INR", receipt })`
- `routes/orders.js:327-337` — the DB order is created **before** the customer pays, with
  `status: "pending_payment"`, `paymentNote: "pending"`, `razorpayOrderId: rzpOrder.id`.

The Razorpay id therefore came **directly from the gateway response** — it was never
client-supplied. A Razorpay order id exists only if `orders.create` succeeded with the resolved
key pair, so the id is genuine and belongs to whatever account those keys address.

### 5.2 Why `no_capture` × 8 is conclusive about "no attempt"

`fetchOrderPayments` maps to `GET /v1/orders/{id}/payments` (`razorpay@2.9.6`,
`dist/resources/orders.js:94`). The SDK converts **every non-2xx response** into a throw
(`dist/api.js:38-44`, `normalizeError`). Our caller catches any throw and records
`gateway_error` (`utils/payment-reconciliation.js:172-180`).

Therefore `lastResult: "no_capture"` can only be written when the call returned **2xx**. A
wrong key, a rotated key, an unknown/foreign order id or a network failure would all have
produced `gateway_error`, not `no_capture`. Eight `no_capture` results mean:

- the credentials were accepted (authenticated),
- the order id resolved inside the account those credentials address,
- **and that order's payment list was empty every time.**

Razorpay's order-payment collection lists attempts of *all* statuses. An empty collection means
**no payment was ever initiated** against this order during the eight checks (last check around
minute ~37). A failed UPI/card attempt would appear as `failed` ⇒ `payment_failed`. An
authorized-but-uncaptured payment would appear as `authorized` ⇒ `awaiting_capture`. Neither
happened.

### 5.3 What is therefore ruled out

| Hypothesis | Verdict | Reason |
|---|---|---|
| Money captured, capture lost | **Ruled out** | no captured item in 8 lists + no ₹167 captivity in dashboard |
| Payment authorized, capture pending | **Ruled out** | result would be `awaiting_capture`, not `no_capture` |
| Failed attempt (card/UPI) | **Ruled out** | result would be `payment_failed`; `paymentAttempts` also empty |
| Signature rejected by `/verify-payment` | **Ruled out** | that path requires a `razorpay_payment_id`; the gateway has none |
| Amount mismatch rejected | **Ruled out** | verification never ran (needs a payment entity) |
| Webhook lost / unregistered | **Not the cause** | webhook is unregistered in production (`.AI/Status.md` §5.9); it had nothing to deliver. `webhookEventId: ""` is expected and is **not** evidence of a webhook failure |
| Wrong merchant credentials during reconciliation | **Ruled out for these 8 calls** | wrong key ⇒ 401 throw ⇒ `gateway_error` |
| Razorpay order id invalid / foreign | **Ruled out for these 8 calls** | unknown id ⇒ 4xx throw ⇒ `gateway_error` (validity is also implied by `rzpOrder.id`) |

### 5.4 What remains: the checkout never reached an attempt

The only surviving explanation is that **no payment was submitted at the gateway**. In code
terms, `create-razorpay-order` succeeded (order + Razorpay order exist, one pickup slot held),
but `openRazorpayCheckout()` → `rzp.open()` (`views/cart/index.ejs:817-871`) either never ran,
was blocked (script/network), or the modal was closed before any attempt
(`modal.ondismiss`, `:848-868`). The customer's own statement ("payment was not made") matches.

Which of those three client-side causes it was **cannot be determined from server evidence**:
dismissal is recorded only in `sessionStorage` (`:681-690`); nothing is sent to the server. This
is an observability gap, not a payment defect — and the customer paid nothing, so nothing is
owed.

### 5.5 Razorpay API responses

**Unavailable in this session** — no merchant credentials, no network call, and the task
forbids using them here. Two independent sources agree with the inference above:

- 8 successful empty payment lists (DB + code path);
- the owner's dashboard check for a ₹167 capture on 20 Nov (none).

The exact response to request is in §12.

---

## 6. Merchant credential resolution

`config/razorpay.js:19-42`:

```
useCustom = shop.paymentConfigured && shop.paymentSettings.razorpay.keyId
                                  && shop.paymentSettings.razorpay.keySecret
useCustom ? new Razorpay({ shop keys }) : new Razorpay({ RAZORPAY_KEY_ID / _SECRET })
```

Three properties matter for this incident:

1. **Same rule at every step.** `create-razorpay-order` (shop loaded in full,
   `routes/orders.js:262`), `/verify-payment` (`:414-416`), the retry endpoint
   (`:1409-1411`), the reconciler (`:156-160`) and the late-capture scan (`:299-302`) all call
   `createRazorpayFromShop(shopForThatOrder)`. There is no per-channel credential override, and
   no cart/session dependency.
2. **Webhook secret is separate and fail-closed** (`resolveWebhookSecret`, `:51-88`): a
   shop-owned account must have its own secret or the webhook returns 503. Irrelevant here —
   the webhook is not registered.
3. **Rotation would be visible.** Replacing or removing the key pair between checkout and
   reconciliation makes the order invisible to the new keys ⇒ 4xx ⇒ `gateway_error` (held), not
   `no_capture`. Since all eight results are `no_capture`, the account was stable for that
   window.

**Consequence:** the eight checks used the **same account the order was created in**. That is a
*derived* conclusion (from SDK error semantics), not a recorded one — the code logs no key
identity by design (`utils/payment-log.js` allowlist deliberately excludes key ids). Proof
requires reading `shop.paymentConfigured`, the key **prefix only**, and comparing with the
`key_id` the browser was served at checkout (§12).

Residual risk worth recording: `no_capture` conflates *"empty list"* with *"unparseable
response"* — `gatewayItemList` returns `[]` for any unexpected shape (`:58-62`). A gateway
response-shape change would masquerade as "no attempt". Not the cause here (the SDK shape is
stable and the classification would have been identical for eight calls), but it should be
distinguished (§11.4).

---

## 7. Why the order remained `pending_payment` — proven defect

### 7.1 The deadlock

`utils/payment-reconciliation.js`:

```js
const MAX_ATTEMPTS = 8;                                        // :31
const EXPIRY_SAFE_RESULTS = new Set(["no_capture", "payment_failed"]);  // :44

if (attempts >= MAX_ATTEMPTS) {                                // :111
  if (now - createdAt > 24h) { ...manual_review...; return { held: false }; }  // :112-129
  paymentLog("reconciliation_attempts_exhausted", ...);         // :130
  return { outcome: "attempts_exhausted", held: true };         // :131  ← the bug
}
if (nextAttemptAt > now) {
  return { outcome: "backoff", held: !EXPIRY_SAFE_RESULTS.has(lastResult) };  // :134  ← correct rule
}
```

Line `:134` and line `:131` apply **contradictory rules to the same fact**. While an order is in
backoff, `no_capture` is treated as *"the gateway told us there is no money — safe to expire"*
(`held: false`). One attempt later, the same `no_capture` becomes *"unproven — hold forever"*
(`held: true`), purely because the counter hit 8.

Because the counter is global (`MAX_ATTEMPTS`), and the 2-minute sweep always burns all eight
attempts **before** the 60-minute TTL, **every** abandoned checkout that the gateway reports as
`no_capture` reaches `attempts_exhausted` while still `pending_payment`. The expiry guard then
skips it at every 10-minute sweep. It is not retried (`:111` returns before the claim), not
cancelled, and not escalated until **24 h**, when `:112-129` sets
`paymentRecovery.state: "manual_review"`/`reason: "reconciliation_unresolved"` and lets the
expiry sweep cancel it.

### 7.2 Measured reproduction (this session)

In-memory Mongo, stubbed gateway returning `{ entity: "collection", count: 0, items: [] }`,
one `pending_payment` order created 3 h earlier with
`razorpayOrderId: "order_U2KzSMM6WzMqDS"`, stepping the reconciler minute by minute at the real
backoff:

```
minute 0  attempts 1  no_capture  held=false
minute 1  attempts 2  no_capture  held=false
minute 2  attempts 3  no_capture  held=false
minute 4  attempts 4  no_capture  held=false
minute 8  attempts 5  no_capture  held=false
minute 16 attempts 6  no_capture  held=false
minute 26 attempts 7  no_capture  held=false
minute 36 attempts 8  no_capture  held=false     ← all 8 attempts spent by ~36 min
at T+61min: guardHolds=[<order>]  expired=[]  status="pending_payment"
            attempts=8  lastResult="no_capture"  paymentRecovery="none"
at T+25h : guardHolds=[]  expired=[<order>]  status="cancelled"
            paymentNote="payment_expired"  paymentRecovery="manual_review"
```

The `T+61min` line **is the incident document**: 8 attempts, `lastResult: no_capture`,
`paymentRecovery: none`, still `pending_payment`. In production the first attempt waits for
`RECONCILIATION_MIN_AGE_MS` (60 s) and the ticks are 2 min apart, so the eight calls land at
typically minutes ~1, 2, 3, 5, 9, 17, 27, 37 and at worst around minute 50 once tick
quantisation is added — **in every case before the 60-minute TTL**, i.e. the deadlock is
deterministic, not a race.

### 7.3 Customer-visible consequences of the same state

- `utils/payment-confirmation.js:649-652` — `pending_payment` with `attempts > 0` reports
  `paymentState: "confirming"`. After 8 empty gateway answers the cart still says *"Your payment
  may have been received… do not pay again"* (`views/cart/index.ejs:767`). Verified:
  `describePaymentState({ status: "pending_payment", attempts: 8 })` → `"confirming"`.
- `POST /api/payments/razorpay/retry` refuses after the 60-minute TTL with `ORDER_EXPIRED`
  (`routes/orders.js:1385`) while the order is *still* pending and *still* holds a pickup slot
  and its stock deduction. The customer is locked out of both paying and closing.
- The pickup slot and vendor attention stay consumed for up to 24 h, and `paymentRecovery`
  records nothing, so support cannot see the case.
- Once the order *is* cancelled, a later capture is still safe: `payment_expired` is a
  recoverable cancellation (`utils/payment-confirmation.js:33-38`), recovered while the pickup
  time is ≤ 30 min past, otherwise refunded. **Cancelling stuck `no_capture` orders is
  therefore safe by design** — which is what makes §11.1 the right minimum fix.
- This state is **not covered by any test**: `tests/unit/payment-reliability.test.js` tests
  `gateway_error` holding and `no_capture` expiring at attempt 1, but never exhaustion
  (grep: no test mentions `attempts_exhausted`). That is why the defect shipped.

---

## 8. Origin of `paymentNote: "paid"`

### 8.1 Exhaustive code search (all 199 revisions)

Every writer of `paymentNote` in the repository's entire history, and every assignment of the
literal `"paid"`:

| Writer | Value written | Can it apply to this order? |
|---|---|---|
| `routes/orders.js:1033` — **PhonePe** callback, `state === "COMPLETED"` | `"paid"` | **No.** The handler resolves the order by `gatewayTxnId: merchantOrderId` (`:967`); Razorpay orders created by `/create-razorpay-order` never set `gatewayTxnId` (`:327-337`) |
| `routes/orders.js:1219,1239` — mock checkout | `"mock"` | No (403 unless shop slug is `testing`) |
| `routes/orders.js:737,772` — Easebuzz callback | `payload.easepayid \|\| payload.status` (`"success"`/`"failure"`) | No |
| `routes/orders.js:335,627,898` — order creation | `"pending"` | Only at creation |
| `utils/payment-confirmation.js:231,297,383,426,547` — shared Razorpay confirmation/refund | payment id, or `payment_expired` / `late_capture_refunded` / `payment_recovery` / `inventory_unavailable*` | No `"paid"` |
| `utils/inventory.js:859,898` | `payment_initiation_failed` / `payment_expired` | No |
| Historical `services/payments/razorpay.js` (June 2026, deleted) | `razorpay_payment_id` (its separate `paymentStatus` field held `"paid"`) | No |
| `order.paymentNote = "paid"` assignments in history | **PhonePe callback only** (every revision) | No |

No admin or vendor route accepts a status or payment field from a request body
(`grep 'req.body.status'` → 0 matches). Completing an order is guarded by
`completeOrderWithInventory({ status: "ready_for_pickup" })` (`routes/vendor.js:977-991`), so
the vendor UI **cannot** move `pending_payment → completed` either. No route or script unsets
`pickupTime`.

### 8.2 Conclusion

**`paymentNote: "paid"` was not written by the application.** The two phones of evidence —
(a) the only `"paid"` writer belongs to another gateway and cannot resolve this document, and
(b) the value exists in no revision of the Razorpay path — leave one consistent explanation: an
**out-of-band write** (direct MongoDB/Atlas document edit, a shell/driver script outside this
repository, or an operator tool). It is the same class of intervention as the two edits the
owner already acknowledged (`status: completed`, `pickupTime` removed).

This is **data-tampering evidence, not a payment-flow bug**. Import consequences:

- The Razorpay flow **never trusts or reads** `paymentNote`: authority is `status`,
  `razorpayPaymentId`, `amountChargedPaise`, `paymentConfirmedVia`. A forged note cannot produce
  a paid order, a vendor notification, stock deduction or an invoice's payment proof.
- It **is** displayed as proof in admin: `utils/admin.js:98-110` labels any completed order with
  a non-`mock` note as **"Captured"** (`hasCapturedPaymentReference`), and
  `views/admin/orders/show.ejs:48` falls back to `paymentNote` as the *Transaction ID*. That
  order therefore reads "Captured" with transaction id `paid` — misleading for anyone auditing
  payments. §11.3 addresses this cheaply.
- Provenance cannot be established from the repo. Atlas audit logs / change streams are the only
  possible technical record (and are not available on shared Atlas tiers); no admin audit
  logging exists (`.AI/Status.md` §5.4). Operator confirmation is required (§12.4).

---

## 9. Objective-by-objective answers

| # | Objective | Finding |
|---|---|---|
| 1 | Why no successful captured payment | No payment attempt was ever created at the gateway. Checkout never reached `rzp.open()`/an attempt; customer confirms no payment. |
| 2 | Why 8 × `no_capture` | Empty `GET /v1/orders/{id}/payments` on each 2-min sweep; `MAX_ATTEMPTS = 8` then froze the ledger at 8/`no_capture`. |
| 3 | Does the Razorpay order exist; can payments be retrieved | Yes — id came from `orders.create` (`routes/orders.js:307,337`); the list endpoint returned 2xx eight times. Its payment records are retrievable and were empty. |
| 4 | Correct vendor credentials | Yes for all eight calls (wrong/rotated keys ⇒ `gateway_error`, never `no_capture`). Resolution is per order-shop, identical on every channel. Verify the account in §12. |
| 5 | Id valid / correct merchant account | Id is gateway-issued, never client-supplied. It resolved in the credentials' account 8/8. Exact account still to be confirmed read-only (§12.2). |
| 6 | Gateway state: no payments, failed, authorized, other | **No payments at all.** Fails: `payment_failed`; authorized/created/pending: `awaiting_capture`; captured: `confirmed`. None observed. |
| 7 | Why `paymentNote: paid` without confirmation fields | No app writer; out-of-band write. Display-only in the Razorpay flow, but mislabels the order as "Captured" in admin. |
| 8 | Where `paymentNote` is initialised/modified | Full writer table in §8.1. Initialised `"pending"` at order creation; canonical value is the Razorpay payment id on confirmation. |
| 9 | Does reconciliation distinguish the six cases | **Five of six, yes** (table §4.3). Two gaps: (i) **merchant-credential failure vs unknown order vs network all collapse to `gateway_error`** (only `lastError` text differs, safely held); (ii) an unparseable gateway payload degrades to `no_capture` instead of an explicit `unexpected_payload`. "No attempt" vs "failed attempt" *is* distinguished when the gateway list is readable. |
| 10 | Retry/recovery functioning | Mechanisms work in isolation, but the lifecycle is inconsistent: attempts exhaust at ~37 min, retry dies at 60 min (`ORDER_EXPIRED`), yet the order stays open up to 24 h and the UI says "confirming / do not pay again". Reconciler never records `paymentAttempts`, so attempts are invisible without the webhook. |

---

## 10. Browser, gateway, reconciliation, or another issue?

| Layer | Verdict |
|---|---|
| **Gateway (Razorpay)** | **Not at fault.** Authenticated calls succeeded; the account holds no attempt for this order. No capture to lose. |
| **Browser / checkout** | **Trigger.** The order and Razorpay order were created, then no payment attempt followed (modal never opened, blocked, or closed before an attempt). Which one is unprovable server-side — dismissal is client-only telemetry (§5.4). |
| **Reconciliation** | **Genuine defect, not the trigger.** It classified every call correctly; it then deadlocked the order (`held: true` after exhaustion) so the expiry guard could never release it — deterministic for every abandoned checkout. |
| **Webhook** | Not involved; not registered in production; nothing to deliver. `webhookEventId: ""` is not a failure signal. |
| **Data integrity** | **Separate anomaly.** `paymentNote: "paid"` (and the manual `status`/`pickupTime` edits) did not come from the application; the note now mislabels the order as "Captured" in admin. |

---

## 11. Recommended minimum production fix (proposal — NOT implemented)

No schema change, no migration, no new dependency, no architecture change, no gateway change.

### 11.1 Required — release the exhaustion deadlock (1 expression + 1 test)

In `utils/payment-reconciliation.js:131`, apply the existing, already-trusted rule instead of a
blanket hold:

```js
return { outcome: "attempts_exhausted", held: !EXPIRY_SAFE_RESULTS.has(lastResult) };
```

Why this is the right minimum:

- `EXPIRY_SAFE_RESULTS` already defines exactly "the gateway told us there is no captured money"
  and is already used for backoff (`:134`). The change removes the contradiction, it does not
  invent a policy.
- `gateway_error`, `awaiting_capture`, `shop_missing` and unknown results are **unchanged**:
  still held, still retried by the next sweep, still escalated at 24 h.
- Cancellation stays safe: `payment_expired` is a recoverable cancellation, so a capture
  arriving after the release is either recovered (pickup ≤ 30 min past) or refunded by the
  late-capture scan — the existing guarantee "a captured payment is never silently discarded"
  is preserved.
- Effect: an abandoned `no_capture` checkout closes within one expiry cycle after the 60-minute
  TTL instead of holding a pickup slot for 24 h.

Required regression test (fails before, passes after), in
`tests/unit/payment-reliability.test.js`:

1. order 61 min old, `attempts: 8`, `lastResult: "no_capture"`, gateway returns `[]` ⇒
   `collectPendingPaymentHoldIds()` returns **no** hold and `expireStalePendingPaymentOrders`
   cancels it with `paymentNote: "payment_expired"`;
2. the same order with `lastResult: "gateway_error"` ⇒ still held and **not** cancelled (locks in
   the safety property);
3. order 25 h old, exhausted, unknown result ⇒ `manual_review` + cancelled (current behaviour).

### 11.2 Recommended — stop telling the customer "we may have your money" (3 lines + 1 test)

`utils/payment-confirmation.js:649-652`: when `status === "pending_payment"` and
`paymentReconciliation.lastResult` is in `no_capture`/`payment_failed`, report
`"awaiting_payment"` instead of `"confirming"`. The cart then offers **Retry payment** (which
already exists and is guarded) rather than "do not pay again", which is the honest state after
the gateway has answered eight times with "no payment". No schema change; the field is already
selected by both status endpoints.

### 11.3 Optional — stop a free-text note from reading as captured money (2 lines)

`utils/admin.js#hasCapturedPaymentReference`: require a gateway-shaped reference
(e.g. `pay_…`) or `amountChargedPaise > 0` instead of "any non-empty non-`mock` string". This
makes the incident order read "Paid / reference not available" instead of "Captured / `paid`".
Owner decision: it changes admin labels for legacy rows.

### 11.4 Optional — make the anomaly loggable, not silent

Record `unexpected_payload` (instead of `no_capture`) when `fetchOrderPayments` resolves to
neither an array nor `{ items: [] }`; and write `paymentRecovery.reason`
(`"reconciliation_no_capture"`) at exhaustion so support can query stuck cases. Cheap, but not
needed to stop the bleeding.

**Not recommended now:** changing `MAX_ATTEMPTS`, the TTL, the backoff, the confirmation service,
the webhook, or any credential handling. None of them caused this incident.

---

## 12. Evidence required to validate the fix

All steps are read-only; do not print secrets, do not modify the order.

**12.1 Reproduce the classification (before/after)**

- `node --test tests/unit/payment-reliability.test.js` — new exhaustion tests fail on the
  current tree, pass after §11.1 (record counts).
- Run the temporary simulation again (in-memory Mongo, stubbed gateway, 8 `no_capture` ticks)
  and confirm `T+61min` now reports `expired: [<order>]`, `status: "cancelled"`,
  `paymentNote: "payment_expired"`, and a `gateway_error` twin stays `pending_payment`.

**12.2 Gateway truth for this order (read-only, merchant console or API)**

- `GET /v1/orders/order_U2KzSMM6WzMqDS` with the key pair resolved by
  `createRazorpayFromShop(order.shop)`: expect `amount: 16700`, `amount_paid: 0`,
  `attempts: 0`, `status: "created"`, a `receipt` beginning `receipt_`.
- `GET /v1/orders/order_U2KzSMM6WzMqDS/payments`: expect `{ entity: "collection", count: 0,
  items: [] }`.
- Dashboard: search payments by `order_U2KzSMM6WzMqDS`, and the **Failed** tab, and amount
  `16700` on 20 Nov, in the same account. All three should be empty.
- Identify the account without exposing secrets: `shop.paymentConfigured`,
  `shop.paymentSettings.razorpay.keyId` **prefix/last 4 only**, plus the `key_id` the browser was
  served by `/create-razorpay-order`. This is the only remaining gap in §6.

**12.3 Ledger + logs**

- Read-only Mongo: `createdAt`, `updatedAt`, `paymentReconciliation.lastAttemptAt` /
  `nextAttemptAt`, `transactionId`, `cancellationActor`, `adjustedAt`, `inventoryDeduction`,
  and the shop's key metadata. The timestamps should place attempt 8 in the ~37–50 minute
  window after `createdAt`, and always before the 60-minute TTL.
- Render logs, filtered by `order_U2KzSMM6WzMqDS` / `6affee5f29be63dd37ba771c`:
  `[payment]` JSON lines `reconciliation_no_capture` (attempt 1…8), then
  `reconciliation_attempts_exhausted`. These are printed unconditionally
  (`utils/payment-log.js:46-51`); the sweep *summary* is only printed when something was
  confirmed/refunded (`server.js:420-427`), so absence of a summary line is expected.
- After the fix deploys, verify in production: every `pending_payment` order with
  `paymentReconciliation.attempts >= 8` and `lastResult` in `no_capture`/`payment_failed` leaves
  `pending_payment` within two expiry cycles; no cancelled `payment_expired` order has a
  `razorpayPaymentId`, `refundStatus != "none"` or a captured payment in its gateway list.

**12.4 Provenance of `paymentNote: "paid"`**

- Atlas audit log / change stream / backup-diff for that document, if the plan provides them;
  otherwise the field remains unattributable by technical means.
- Operator statement confirming which fields were edited by hand (status, `pickupTime`,
  `paymentNote`) and with what tool (Compass/Atlas UI, `mongosh`, script). Required before
  deciding whether any data correction is appropriate — and it must not be made in this task.
- Confirm no other `completed` order carries a non-gateway `paymentNote` (query:
  `{ status: { $in: ["paid","accepted","ready_for_pickup","completed"] }, paymentNote: {
  $not: /^pay_/ } }`) to size 11.3.

**12.5 Customer-facing confirmation**

- Cart page for the affected student: after the fix, the order must not display
  "may have been received" once `lastResult` is `no_capture`; and the retry offer must expire
  cleanly at the TTL with the order closed, not left open.

---

## 13. Limitations of this report

- **No production access.** No Mongo read, no Razorpay call, no log access, no dashboard: §12 is
  the missing evidence, not a gap I filled by assumption.
- The credential-identity conclusion (§6) and the "empty list proves no attempt" conclusion
  (§5.2) are **inferences from the vendored SDK's error semantics** (`razorpay@2.9.6`,
  `dist/api.js:38-44`) plus the code's own `catch`, not observed API responses. They are the
  strongest reading available and are falsifiable by §12.2.
- Which client-side event stopped the checkout (modal closed vs script/network failure) is
  **not determinable** from server data; the product records dismissals only in
  `sessionStorage`.
- `paymentNote: "paid"` provenance is a **negative** proof (no application writer in 199
  commits). It establishes what the application did *not* do; it cannot name the tool that did.
- The deadlock is proven by code plus an in-memory simulation of the real backoff; it was not
  observed happening in production. The DB fingerprint (`attempts: 8`, `no_capture`,
  `pending_payment`) matches the simulation's intermediate state exactly.
- Graphify was not updated: no code, model, route or documentation structure changed in this
  read-only task.
- Pre-existing `Build/Goal.md` and `Build/Test Plan.md` belong to an unrelated, completed logo
  task and were left untouched.
