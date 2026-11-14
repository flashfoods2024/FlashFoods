# FLASHFOODS — Razorpay `payment.failed` retry fix

**Date:** 2026-11-14 · **Scope:** `payment.failed` webhook semantics and payment-attempt history ·
**Deploy:** none · **Dashboard/webhook registration:** none · **Real payments/refunds:** none

---

## 1. Root cause

`routes/webhooks.js` treated a **payment-attempt event as an order-lifecycle event**. On any
`payment.failed` delivery it did a single atomic update:

```js
{ status: "cancelled", paymentNote: <failed payment id>, cancellationActor: "system" }
```

and released the pickup slot.

That is wrong for Razorpay's model. A `payment.failed` event describes **one attempt** on a
Razorpay order. The customer (or their UPI app) can retry against the *same* Razorpay order id,
and Razorpay then emits `payment.captured` for that same `order_id`. Because the FlashFoods
order was already `cancelled`, the capture went down the late-capture path, whose recoverable
reasons were only `payment_expired`, `payment_initiation_failed` and `pending` — the cancelled
order's `paymentNote` was the failed payment id, so it matched nothing and the capture was
parked as `paymentRecovery.state = "manual_review"`.

Two secondary defects came from the same write:

1. **The canonical payment state was overwritten by an attempt's state.** `paymentNote` stopped
   meaning "how this order's money ended" and started meaning "the last attempt's id".
2. **`routes/admin.js:351` renders any non-`mock` `paymentNote` as "Captured"**, so a failed
   attempt made an unpaid, now-cancelled order look captured to an administrator.

No payment was ever lost (the late-capture path kept the money traceable), but a customer whose
second UPI attempt succeeded did not get their order, and a vendor never saw it.

---

## 2. Previous behaviour

| Event | Result before |
|---|---|
| `payment.failed` for a `pending_payment` order | order → `cancelled`; `paymentNote` = failed payment id; `cancellationActor = system`; pickup slot released; no attempt history |
| `payment.failed` for a `paid` order | no status change, but the failed id was written into `paymentNote` (history overwritten) |
| `payment.captured` for the same Razorpay order afterwards | arrived at a `cancelled` order → reason not in the recoverable set → `manual_review` (no vendor order, no automatic refund) |
| Admin order list | showed "Captured" for a failed attempt, because `paymentNote` was non-empty and not `mock` |
| Retry attempts | invisible — no record of which payment ids failed or why |

---

## 3. New behaviour

**`payment.failed` no longer changes the order's state at all.** It records the attempt:

- `Order.paymentAttempts[]` — `paymentId`, `status: "failed"`, `at` (the event's `created_at`),
  `errorCode`, `errorDescription` (truncated, safe text only), `source: "webhook"`, `eventId`.
  A `$push` with `$slice: -10` keeps the 10 most recent attempts.
- Idempotency at two levels: the existing `webhookEventId` fast-path (same delivery → 200
  `duplicate`), and a `paymentAttempts.eventId: { $ne: eventId }` guard on the atomic update,
  so concurrent duplicate deliveries cannot append twice.
- The order stays `pending_payment`; `paymentNote` is untouched; the pickup slot stays
  reserved; no stock is touched (pending orders never held stock).
- A `paid`/`accepted`/`ready_for_pickup`/`completed` order is never downgraded — a delayed
  failure is only appended to its history.
- The response is `200 { outcome: "attempt_recorded", orderStatus, orderStillPayable }`, so the
  outcome is observable without reading the database.
- `payment.captured` on the same Razorpay order id now goes through the existing
  `confirmCapturedRazorpayPayment()` → `confirmOrderWithInventory()` path: the order becomes
  `paid`, stock is deducted once, and `emitPendingCount` + `dispatchNewOrderNotification` run
  only after the database commit, so the vendor sees it.

**Late-capture recovery learned about legacy rows.** `utils/payment-confirmation.js` now uses
`isRecoverableCancellation(order)` instead of a raw reason-set lookup: in addition to
`payment_expired | payment_initiation_failed | pending`, an order cancelled by the file's own
system actor (`cancellationActor: "system"`) with `paymentNote` equal to `failed` or a
`pay_…` id is recoverable. Orders stranded by the old handler can therefore still be healed by
a capture (reopen → re-reserve the slot → confirm, or refund when the pickup window is gone),
instead of being parked in `manual_review`.

Unchanged on purpose: signature verification, the dedicated webhook secret and its fail-closed
503, payload amount/currency verification, the captured-only rule for `payment.captured` /
`order.paid`, `payment.authorized` being ignored, the 2-minute reconciliation sweep, the
60-minute expiry with its hold guard, refund guards, pricing, and every student/vendor feature.

---

## 4. Files modified

| File | Change |
|---|---|
| `routes/webhooks.js` | `payment.failed` branch rewritten: attempt history instead of cancellation; `releaseSlot` import and the cancel path removed; `cancellationActor` added to the order projection; `truncate`/`eventTimestamp` helpers |
| `models/Order.js` | additive `paymentAttempts[]` subdocument (CRLF preserved, no migration; absent arrays read as empty) |
| `utils/payment-confirmation.js` | `isRecoverableCancellation()` — reason set plus legacy `system`-cancelled `pay_…`/`failed` reasons |
| `utils/payment-reconciliation.js` | `cancellationActor` added to `ORDER_SELECT` so reconciliation-driven recovery sees the same data as the webhook |
| `tests/unit/payment-reliability.test.js` | old "payment.failed cancels" test removed; 7 new scenario tests; helpers extended (`failedEvent`, `failedGatewayPayment`, slot + vendor-query helpers, error fields on `captureEvent`) |

No other file was modified in this task. `.AI` memory and the reports under `Build/Reports/`
were updated as documentation.

---

## 5. Event sequence diagram

```mermaid
sequenceDiagram
    autonumber
    actor S as Student
    participant C as Cart page
    participant RZ as Razorpay
    participant WH as POST /webhooks/razorpay
    participant DB as Order (MongoDB)
    participant VP as Vendor Portal

    Note over S,RZ: Scenario A — failed attempt, then a successful retry
    S->>RZ: Pay ₹88 (attempt 1: insufficient funds)
    RZ-->>S: attempt fails
    RZ->>WH: payment.failed (pay_1, error_code)
    WH->>DB: $push paymentAttempts[pay_1] + webhookEventId
    Note over DB: status stays pending_payment<br/>pickup slot still held<br/>paymentNote untouched
    WH-->>RZ: 200 attempt_recorded
    S->>RZ: retry on the SAME Razorpay order
    RZ->>WH: payment.captured (pay_2, captured, amount verified)
    WH->>DB: confirmCapturedRazorpayPayment → paid (atomic) + stock deducted once
    WH->>VP: emitPendingCount + FCM (after commit)
    WH-->>RZ: 200 confirmed
    VP->>DB: GET /vendor/orders/pending.json → order visible

    Note over S,DB: Scenario B — capture, then a delayed failure
    RZ->>WH: payment.captured → paid
    RZ->>WH: payment.failed (delayed, pay_3)
    WH->>DB: append attempt only (status unchanged)
    Note over DB: order stays paid, no refund, no downgrade

    Note over RZ,DB: Scenario C — several failed attempts
    RZ->>WH: payment.failed (pay_4)
    RZ->>WH: payment.failed (pay_5)
    WH->>DB: append each (keeps last 10), one order, slot still held
    RZ->>WH: payment.captured (pay_6) → confirmed

    Note over DB: Scenario D — no success at all
    loop every 2 minutes
        WH-->>DB: reconciliation (orders.fetchPayments)
    end
    Note over DB: gateway proves no capture → 60-minute expiry may cancel<br/>gateway unreachable/ambiguous → order held, not cancelled

    Note over RZ,WH: Scenario E — duplicate delivery
    RZ->>WH: payment.failed (same x-razorpay-event-id)
    WH-->>RZ: 200 { duplicate: true } — nothing appended, nothing changed
```

---

## 6. Test results

`tests/unit/payment-reliability.test.js` — **40 tests, 40 pass, 0 fail** (was 34; the single
`payment.failed` test replaced by 7).

New/changed coverage:

| Scenario | Test | Asserted |
|---|---|---|
| A (first half) | a failed payment attempt keeps the order payable and its pickup slot reserved | `200 attempt_recorded`, status `pending_payment`, `paymentNote` still `pending`, attempt row with id/status/error/timestamp/event id, slot `booked: 1`, stock untouched, no gateway call |
| A (retry) | a failed attempt followed by a capture confirms the same order once | capture → `confirmed`, replay → `already_confirmed`, `paid`, one deduction, stock 9, exactly one order, vendor pending query returns it |
| B | a delayed payment.failed never downgrades a paid order | status stays `paid`, `refundStatus none`, 0 refund calls, attempt recorded as history |
| C | several failed attempts keep one payable order and its slot | 3 attempts recorded in order, still `pending_payment`, one order, slot held, then capture → `paid`, still one order |
| E | a duplicate payment.failed delivery records one attempt | second delivery `duplicate: true`, exactly 1 attempt, still `pending_payment` |
| D | failed attempts do not block expiry once the gateway proves no capture | gateway returns only the failed payment → no holds → expiry cancels one order, attempt history preserved |
| legacy | a capture recovers an order the old handler cancelled on a failed attempt | `recovered`, `paid`, capture payment id stored, stock deducted once |

Full regression:

| Command | Result |
|---|---|
| `node --check` on `routes/webhooks.js`, `models/Order.js`, `utils/payment-confirmation.js`, `utils/payment-reconciliation.js`, the test file | clean |
| `npm test` (46 files) | **639 pass, 0 fail** |
| Focused: `inventory`, `order-cancel`, `order-adjust`, `notification-dispatch`, `webhook-signature`, `payment-verification` | **59 pass, 0 fail** |
| Playwright E2E | not run (default config mutates a real database) |
| Live Razorpay checkout / real webhook delivery | not exercised |

**Vendor-notification caveat:** the suite proves "exactly one confirmation" (one `paid`
transition, one deduction, no duplicate order) and that the order satisfies the Vendor Portal's
own pending-list query. It does not count FCM pushes — `dispatchNewOrderNotification` is invoked
only when the database reports `changed === true`, and the existing notification-dispatch suite
(unchanged, passing) covers delivery.

---

## 7. Remaining risks

1. **A failed attempt now holds its pickup slot until expiry.** The order stays payable for the
   full 60-minute `pending_payment` window, so a genuinely abandoned checkout occupies a slot
   longer than before. That is the intended trade-off (the alternative was cancelling a
   recoverable order); capacity is still capped by `PickupSlotBooking`.
2. **No customer-facing "your last attempt failed, try again" message.** `payment.failed`
   reaches the browser through Razorpay Checkout's own `rzp.on("payment.failed")` handler, so
   the student sees the bank's message; the order page shows `awaiting_payment`. A dedicated
   order-page retry action is not part of this fix.
3. **A retry must reuse the same Razorpay order id.** Confirmation works for
   `payment.captured` on the same `order_id`. If the customer abandons and checks out again, a
   *new* FlashFoods order is created (existing behaviour) and the first one expires normally.
4. **Attempt history is capped at 10.** Older attempts are dropped from the document; the
   structured `[payment]` logs retain the event ids for deeper forensics.
5. **Legacy cancelled orders are only recovered while the pickup time is ≤30 minutes past.**
   Beyond that they are refunded under the existing late-capture rules — correct, but it means
   a very old stranded order still needs a human eye.
6. **`routes/admin.js` still labels any non-`mock` `paymentNote` as "Captured".** New failures
   no longer write it, so the misleading case disappears; pre-fix rows keep their old
   `paymentNote` and will still display that way. Changing the admin label was out of scope.
7. **No admin alert channel exists.** A manual-review case is a durable order record plus a
   structured error log; nobody is paged (unchanged from the previous work).
8. **Not verified against a live Razorpay account.** Fake-gateway and fixture tests cover the
   logic; a real UPI retry flow has not been executed.
9. **Deployment is required for this to take effect**, and the webhook must be registered in the
   Razorpay Dashboard for the async channel to run at all — neither was done here.
