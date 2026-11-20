# FlashFoods — Pending-Payment Root-Cause Fix

> **Superseded in part (2026-11-20):** the cart panel's Retry/Return controls described below
> were replaced by the definitive-failure refresh flow in
> `Build/Reports/FLASHFOODS_PAYMENT_FAILURE_REFRESH_RETRY_FIX.md`.

**Date:** 2026-11-20 · **Incident:** `order_U2KzSMM6WzMqDS` (₹167, no payment attempt)
**Input:** `Build/Reports/FLASHFOODS_PENDING_PAYMENT_INCIDENT_NOV20.md`
**Status:** implemented, locally verified, committed and pushed to `main` as
`aab0c13b934f3f53062bf0566050ce90ff66e4ec` (10 files, 550 insertions, 36 deletions).
**Production has not rebuilt yet:** `https://flashfoods.in/version.json` still reported
`fedf811` on repeated checks ~12 minutes after the push, so the release needs a manual
deploy / auto-deploy check in Render (§9).
No production MongoDB record, Razorpay credential, webhook configuration, price, discount,
payment or refund was touched. No schema change and no migration.

---

## 1. Result in one paragraph

An abandoned Razorpay checkout used to become a permanent `pending_payment` order: after eight
empty payment-list answers the reconciler held the record as "unverified", so the expiry sweep
could never release it, the customer saw "confirming / do not pay again", and the order could
not be paid or closed. It also appeared in My Orders and could be opened as an order. Now a
gateway-confirmed non-payment is released to the normal 60-minute expiry, `pending_payment`
records are internal checkout reservations that are never shown as placed orders (My Orders,
Home, order details, vendor views), and a definitive payment failure shows a dedicated
**Payment Unsuccessful** panel with **Retry Payment** (same Razorpay order, server-gated) and
**Return to Cart**. Unknown outcomes stay uncertain, keep server-side reconciliation, and can
never trigger a second charge.

---

## 2. Confirmed root cause

Three independent facts from the diagnostic (unchanged here):

1. **No payment ever existed.** Eight `GET /v1/orders/{id}/payments` calls succeeded and returned
   empty collections. A wrong key/unknown order/network failure would have thrown and been
   recorded as `gateway_error` (SDK maps every non-2xx to a throw,
   `razorpay@2.9.6/dist/api.js:38-44`). `no_capture` therefore means "authenticated, order found,
   zero attempts".
2. **The order stayed open because of one branch.**
   `utils/payment-reconciliation.js:111-131` returned
   `{ outcome: "attempts_exhausted", held: true }` regardless of `lastResult`, while the backoff
   branch on the next line already applied the correct rule (`held: !EXPIRY_SAFE_RESULTS.has(lastResult)`).
   Eight attempts are spent by ~37–50 min, always before the 60-minute TTL, so **every** abandoned
   `no_capture` checkout reached the permanent hold. `paymentRecovery.state` stayed `none`, so
   support had no case either.
3. **`paymentNote: "paid"` is not produced by this application** (no writer in any of the 199
   commits for a Razorpay order) — it was an out-of-band manual edit, like the manual status and
   `pickupTime` edits. It is now also impossible for a free-text note to be presented as captured
   money (§5.4).

---

## 3. Exact reconciliation correction

`utils/payment-reconciliation.js`, exhaustion branch only:

```js
// before
paymentLog("reconciliation_attempts_exhausted", { ...logBase, attempt: attempts });
return { outcome: "attempts_exhausted", held: true };

// after
paymentLog("reconciliation_attempts_exhausted", { ...logBase, attempt: attempts });
return {
  outcome: "attempts_exhausted",
  held: !EXPIRY_SAFE_RESULTS.has(lastResult),
};
```

`EXPIRY_SAFE_RESULTS` already existed (`{ "no_capture", "payment_failed" }`, `:44`) and already
governed the backoff branch (`:134`); the fix removes the contradiction rather than inventing a
policy. Resulting behaviour:

| `lastResult` at exhaustion | `held` | Consequence |
|---|---|---|
| `no_capture` | false | released; expiry sweep cancels at the 60-minute TTL (`payment_expired`) |
| `payment_failed` | false | same (a real attempt failed, no money captured) |
| `gateway_error` | **true** | unchanged: never cancelled on an unproven state |
| `awaiting_capture` | **true** | unchanged: capture may still land |
| `checking` / unknown | **true** | unchanged: an interrupted claim is unproven |
| > 24 h old | false + `manual_review` | unchanged escalation (existing branch above) |

Safety is preserved end to end: `payment_expired` is a recoverable cancellation
(`utils/payment-confirmation.js:33-38`), so a capture that arrives after the release is recovered
into the same order while pickup is ≤ 30 min past, otherwise refunded by the late-capture scan
(`utils/payment-reconciliation.js:282-320`). Captured payments are still confirmed only through
the shared `confirmCapturedRazorpayPayment` service (browser, webhook, reconciliation), so the
atomic `pending_payment → paid` transition and stock deduction are unchanged.

---

## 4. Student-facing UX correction

### 4.1 Definitive unsuccessful payment → dedicated experience

Shown for exactly three triggers:

| Trigger | Where | Why it is definitive |
|---|---|---|
| Razorpay `payment.failed` checkout event | `views/cart/index.ejs` checkout callback | the gateway rejected that attempt |
| Checkout closed before anything was submitted | `modal.ondismiss` with no attempt made | nothing reached the gateway |
| Server says `payment_unsuccessful` | `/api/payments/razorpay/status/:rzpId`, `/api/orders/:id/status` | the last payment-list read succeeded and contained no capture and no live attempt (`lastResult` = `no_capture` or `payment_failed`) |

The panel (`#payment-unsuccessful`, inside the cart page so there is exactly one checkout
implementation) shows:

- Heading **Payment Unsuccessful**
- Copy: **"Your payment could not be completed. Please check your internet connection and try again."**
- **Retry Payment** → `POST /api/payments/razorpay/retry` with the **same Razorpay order id**
  (`data-rzp-order-id`) → opens checkout for that same order. The server re-checks ownership,
  the payment window, and the gateway's payment list before allowing it, so retry can never
  create a second order, slot or charge.
- **Return to Cart** → dismisses the panel, clears only the *browser* reference
  (`sessionStorage`), and restores "Pay with Razorpay". The internal `pending_payment` record is
  kept for reconciliation/expiry and is **not** deleted.

No redirect to an order detail page is involved: the customer stays on the cart, and My Orders
never lists the record.

### 4.2 Successfully captured payment (unchanged)

`/verify-payment` → shared confirmation service → atomic `pending_payment → paid`, stock
deducted once, pickup slot kept, vendor socket count + push fired, redirect to `/orders/:id`.
Only then does the order exist for the customer and the vendor.

### 4.3 Unknown outcome (unchanged, now explicitly not "failed")

Gateway unreachable, an authorized/processing payment, or an interrupted check keeps the honest
temporary message ("Payment received. Confirming with the bank…" / "…do not pay again") and the
server-side reconciliation continues. `describePaymentState` returns `confirming` for
`gateway_error`, `awaiting_capture`, `checking` and empty results — **never**
`payment_unsuccessful`. Retry stays blocked server-side (`502 GATEWAY_UNAVAILABLE`,
`409 PAYMENT_PENDING`), and an unknown outcome that later resolves to a capture is confirmed or
refunded, never duplicated.

### 4.4 States now emitted

`awaiting_payment | confirming | payment_unsuccessful | paid | refund_pending | refunded |
refund_failed | manual_review | payment_expired | cancelled`

The new state is derived only from the database (`utils/payment-confirmation.js:649-663`);
`manual_review` still outranks it.

---

## 5. Internal order visibility rules

A `pending_payment` document remains in MongoDB (pickup slot, retry, reconciliation, late-capture
recovery) but is no longer customer-facing or vendor-facing:

| Surface | Rule | File |
|---|---|---|
| Student Order History `GET /orders` | query now `status: { $ne: "pending_payment" }` | `routes/orders.js:1271-1281` |
| Student order detail `GET /orders/:id` | `pending_payment` → flash + redirect `/cart` (after the existing ownership check) | `routes/orders.js:1581-1590` |
| Student Home active-order strip | only `paid / accepted / ready_for_pickup` | `server.js:308-314` |
| Vendor pending lists (HTML + JSON) | already only `paid / accepted / ready_for_pickup` (unchanged) | `routes/vendor.js:621-626` |
| Vendor order detail `GET /vendor/orders/:id` | `pending_payment` → flash + redirect to Pending Orders (blocks direct-URL bypass) | `routes/vendor.js:1449-1457` |
| Admin capture label / transaction reference | never derived from free text: requires `amountChargedPaise > 0` or a `pay_…` reference | `utils/admin.js:98-125` |

Cancelled/expired unpaid records are unchanged: they are still visible in history as "Cancelled"
with the existing `payment_expired` explanation, and remain eligible for late-capture recovery.
The incident order itself was not modified.

---

## 6. Files changed

| File | Change |
|---|---|
| `utils/payment-reconciliation.js` | exhaustion branch honours `EXPIRY_SAFE_RESULTS`; comments explain the rule |
| `utils/payment-confirmation.js` | `describePaymentState` adds `payment_unsuccessful` for `no_capture` / `payment_failed` only |
| `routes/orders.js` | history excludes `pending_payment`; unpaid detail redirects to `/cart` |
| `routes/vendor.js` | vendor order detail refuses `pending_payment` |
| `server.js` | Home active-order strip excludes `pending_payment` |
| `utils/admin.js` | capture label/reference no longer trust `paymentNote` alone |
| `views/cart/index.ejs` | Payment Unsuccessful panel + styles, definitive-failure routing, retry/return actions, panel hidden on any submitted payment |
| `tests/unit/payment-reliability.test.js` | 14 new tests + tightened cart structural test; harness renders student pages |
| `.AI/Reference/Payments.md` | reconciliation rule, new payment state, visibility contract |
| `.AI/Status.md` | working-tree entry for this change |

Unrelated pre-existing working-tree changes (`public/icon.png`, `public/icons/icon-192x192.png`,
`public/styles.css`, `Build/Goal.md`, `Build/Test Plan.md`) were left untouched, as were the
earlier reports in `Build/Reports/`.

---

## 7. Test results (run in this session)

| Check | Command | Result |
|---|---|---|
| Focused payment suite | `node --test tests/unit/payment-reliability.test.js` | **64 pass / 0 fail** (2.2 s) |
| Complete existing suite | `npm test` | **685 pass / 0 fail** (36 s) — baseline before this task was 671 |
| EJS compile | `ejs.compile` on `views/cart/index.ejs`, `views/orders/index.ejs`, `views/orders/show.ejs`, `views/vendor/order-details.ejs` | all OK |
| Changed server modules | `node --check` on `routes/orders.js`, `routes/vendor.js`, `server.js`, `utils/admin.js`, `utils/payment-confirmation.js`, `utils/payment-reconciliation.js` | all OK |
| Rendered client JS | rendered the cart page with realistic locals, extracted the inline checkout script, `node --check` | parses; panel markup and exact copy present in output |

### 7.1 Requirement → test map

| # | Requirement | Test(s) |
|---|---|---|
| 1 | Eight `no_capture` attempts do not permanently hold | “eight no_capture attempts release the order instead of holding it” |
| 2 | `no_capture` safely expired after the window | “a released no_capture order is expired by the sweep after the window” |
| 3 | `gateway_error` never causes unsafe cancellation | “an exhausted gateway error still protects the order from cancellation” (+ existing outage test) |
| 4 | `awaiting_capture` protected | “an exhausted awaiting_capture still protects the order” (+ existing authorized test) |
| 5 | No unpaid record in Student Order History | “an unpaid record never appears in the student order history” |
| 6 | Unpaid details cannot be opened as a placed order | “an unpaid record cannot be opened as a placed order” |
| 7 | Definitive failure shows Payment Unsuccessful | “the payment unsuccessful experience offers retry and return to cart” + “only a gateway-confirmed non-payment reports payment_unsuccessful” |
| 8 | Same-order retry still possible in window | “an exhausted no_capture order can still be retried inside its window” (+ existing retry suite) |
| 9 | Captured payment confirms exactly once | “a captured payment confirms exactly one order across all channels” (+ existing duplicate-submit race) |
| 10 | Unknown outcome never unsafe second charge | “an unknown outcome is never called a failed payment or charged twice” (+ existing retry refusal tests) |
| 11 | Paid orders / vendor workflows unchanged | **full suite 685/685**, paid order detail renders (test 6), vendor structural + `vendor-*` suites |
| 12 | Late-capture recovery continues | “a capture that arrives after the release is still recovered” (+ three existing late-capture tests) |

Extra: “a free-text payment note alone never proves a capture” covers the incident's manual
`paymentNote: "paid"`.

---

## 8. Remaining limitations

1. **No live browser/gateway test.** No Razorpay credentials or payments were used. The client
   flow is verified structurally (rendered EJS + parsed JS + state assertions), not clicked
   through against the real checkout; the server-side states it depends on are fully tested.
2. **A dismissed checkout is classified client-side.** "Closed before submitting" is a browser
   fact, not a gateway answer. The server independently re-checks the payment list before the
   same-order retry is allowed, and the reconciler confirms `no_capture` afterwards — so the
   classification can be conservative, never a double charge.
3. **`payment_unsuccessful` is not a permanent verdict.** A capture that arrives after it is still
   recovered (or refunded) by the existing late-capture path; the panel offers retry, not a
   conclusion about money.
4. **The Razorpay webhook is still not registered in production** (pre-existing, out of scope).
   Browser verification + reconciliation remain the confirmation channels. No webhook code or
   configuration changed.
5. **`payment_failed` treated as a definitive non-payment.** It means "a real attempt failed and
   nothing is captured"; retry is offered on the same order because Razorpay can capture a later
   attempt. If a retry is authorized-but-uncaptured the state reports `confirming`, not failure.
6. **Admin label change affects legacy rows**: an order whose `paymentNote` is free text (e.g. a
   cancellation reason) will display "Paid / Not available" instead of being labelled from that
   note. This is intentional; real captures (stored amount or `pay_…` id) are unchanged.
7. **The incident order is untouched.** No data correction, refund, or status change was made.
8. Graphify was not rebuilt (no structural change requiring it in this task).

---

## 9. Deployment instructions (no database steps)

**Current state (2026-11-20):** the fix is committed as
`aab0c13b934f3f53062bf0566050ce90ff66e4ec` and pushed to `origin/main`
(`fedf811..aab0c13`). **Production is still running the previous build `fedf811`** — no deploy
was triggered by the push and no deploy was performed. Remaining step:

0. **Trigger the deploy.** The push did not start a Render build within ~12 minutes, which means
   auto-deploy is off for this service (or it is not wired to this repository/branch). In the
   **Render Dashboard → the FlashFoods service → Manual Deploy → Deploy latest commit**.
1. **Ship the code** (done). Commit and push to the branch the production host tracks.
2. **Wait for "Live"**, then open `https://flashfoods.in/version.json` and confirm `commit`
   starts with `aab0c13`. The site keeps serving the previous version until the deploy finishes.
3. **Nothing else to do.** No migration, no environment variable, no Razorpay dashboard change, no
   credential rotation, no restart of anything else.
4. **Watch the first hour** (read-only):
   - Render logs: `[payment]` lines with `event: "reconciliation_attempts_exhausted"` should now be
     followed by an expiry cancellation (`payment_expired`) instead of silence.
   - Place one unpaid test checkout: the cart must show **Payment Unsuccessful**, My Orders must not
     list it, and opening its old order URL must land on the cart.
   - Pay once successfully: exactly one order, visible to the vendor, one stock deduction.

### Rollback

- **Fastest:** Render Dashboard → the service → **Deploys** → the previous successful deploy →
  **Rollback**. No data rollback is needed.
- **By revert:** revert the commit and push; Render redeploys the prior code.
- **Data impact:** none. The fix adds no fields and rewrites no document. Orders that were
  released and expired by the new rule are genuinely unpaid and keep their `payment_expired`
  audit value; rolling back only stops *new* exhausted orders from being released (the old
  behaviour returns) — it cannot corrupt or double-charge anything.

---

## 10. Acceptance criteria check

| Criterion | Status |
|---|---|
| An unsuccessful payment must not produce a placed order or permanent Payment Pending experience | Met: definitive failure → dedicated panel with Retry/Return; record hidden from history, Home, details, vendor; `no_capture` now expires at the normal window. Verified by tests 1, 2, 5, 6, 7. |
| A successful captured payment must always be recoverable into exactly one valid order | Met: shared confirmation service unchanged; three channels tested to converge on one paid order, one stock deduction. Verified by test 9 and existing late-capture tests. |
| An uncertain payment must never be treated as a definitive failure or trigger a duplicate charge | Met: `gateway_error`/`awaiting_capture` stay held and `confirming`; retry is server-gated by the live payment list. Verified by tests 3, 4, 10, 11. |
