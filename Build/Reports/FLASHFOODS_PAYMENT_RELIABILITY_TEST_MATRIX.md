# FLASHFOODS — Payment Reliability Test Matrix

**Suite:** `tests/unit/payment-reliability.test.js`
**Command:** `node --test tests/unit/payment-reliability.test.js`
**Run:** 2026-11-14 · **Result: 34 pass, 0 fail, 0 skipped**
**Environment:** Node `v22.23.1`, in-memory MongoDB (`mongodb-memory-server-core`), Express app
mounting `webhooksRouter` before `express.json()` plus `ordersRouter`.
**Gateway:** fake implementation installed through `utils/razorpay-gateway.js`
(`setRazorpayGatewayForTests`) — no network, no real payment, no real refund.

---

## 1. Browser verification (`POST /verify-payment`)

| # | Test | Expected | Actual | Status |
|---|---|---|---|---|
| 1 | cart-free verification confirms the order and deducts stock once | 200 `success`, order `paid`, `paymentConfirmedVia=browser_verify`, 1 deduction, stock 10→9 | as expected | **PASS** |
| 2 | repeated verification confirms exactly once | both 200, same order id, one deduction, stock 10→9 | as expected | **PASS** |
| 3 | an invalid signature never confirms the order | 400 `INVALID_SIGNATURE`, order pending, gateway never called | as expected | **PASS** |
| 4 | a captured payment with the wrong amount is rejected and tracked | 409 `PAYMENT_NOT_VERIFIED`, order pending, `paymentRecovery.state=manual_review`, `reason=verification_amount_mismatch` | as expected | **PASS** |
| 5 | a captured payment in the wrong currency is rejected | 409, order pending, manual-review record | as expected | **PASS** |
| 6 | an authorized (uncaptured) payment is reported pending, not failed | 409 `PAYMENT_PENDING` with `pending:true`, order pending | as expected | **PASS** |
| 7 | a gateway error is retryable and does not change the order | 502 `GATEWAY_UNAVAILABLE`, order pending | as expected | **PASS** |
| 8 | verification of an already paid order never re-hits the gateway | 200 `success`, gateway call count unchanged | as expected | **PASS** |
| 9 | browser verification and webhook racing confirm the order once | both 200, one `paid` order, one deduction, stock 10→9 | as expected | **PASS** |

Covers brief scenarios: *normal frontend verification*, *slow response retry* (server-side
idempotent replay), *timeout recovery*, *webhook/frontend race*.

## 2. Webhook (`POST /webhooks/razorpay`)

| # | Test | Expected | Actual | Status |
|---|---|---|---|---|
| 10 | `payment.captured` confirms a pending order without the browser | 200 `outcome=confirmed`, `paid`, `paymentConfirmedVia=webhook`, event id stored | as expected | **PASS** |
| 11 | a duplicate webhook delivery is acknowledged without repeating work | first 200, second `{duplicate:true}`, stock deducted once | as expected | **PASS** |
| 12 | an invalid webhook signature is rejected | 400, order still pending | as expected | **PASS** |
| 13 | a vendor-owned shop without a webhook secret fails closed | 503, order still pending (no platform-secret fallback) | as expected | **PASS** |
| 14 | `payment.failed` cancels a pending order but never a paid one | pending → `cancelled`; paid stays `paid` | as expected | **PASS** |
| 15 | `order.paid` confirms only when its payment entity is captured | captured payload → `paid`; `authorized` payload → pending | as expected | **PASS** |
| 16 | `payment.authorized` is acknowledged but never confirms | 200, order pending | as expected | **PASS** |

Covers: *customer loses network / closes browser after capture*, *duplicate webhook*, *invalid
signature*, *out-of-order events cannot downgrade a capture*.

## 3. Late capture after expiry (revised expiry flow)

| # | Test | Expected | Actual | Status |
|---|---|---|---|---|
| 17 | a late capture on an expired order is recovered into a live order | 200 `outcome=recovered`, `paid`, one deduction, `paymentRecovery.state=none` | as expected | **PASS** |
| 18 | a late capture whose pickup window is gone is refunded exactly once | `cancelled`, `refundStatus=completed`, `refundId=rfnd_test_1`, `paymentRecovery.state=refunded`, **one** refund call despite two events | as expected | **PASS** |
| 19 | an already-refunded capture is not refunded again | `outcome=already_refunded`, zero refund calls, `refundStatus=completed` | as expected | **PASS** |
| 20 | a late capture on a vendor-cancelled order becomes a manual review case | `outcome=manual_review`, order stays `cancelled`, zero refunds, `paymentRecovery.state=manual_review` | as expected | **PASS** |

Covers: *late capture after expiry*, *captured payment never silently disappears*, *duplicate
refunds prevented*, *no blind re-opening of cancelled orders*.

## 4. Reconciliation and the expiry guard

| # | Test | Expected | Actual | Status |
|---|---|---|---|---|
| 21 | reconciliation confirms a captured payment the browser never reported | `outcome=confirmed`, `held=false`, `paid`, `paymentConfirmedVia=reconciliation`, ledger `lastResult=confirmed` | as expected | **PASS** |
| 22 | reconciliation never treats an authorized payment as captured | `outcome=awaiting_capture`, `held=true`, order pending | as expected | **PASS** |
| 23 | a gateway outage holds the order instead of cancelling it | `outcome=gateway_error`, `held=true`, pending, `attempts=1`, `lastResult=gateway_error` | as expected | **PASS** |
| 24 | the expiry guard protects orders whose payment state is unverified | hold ids = [order], `expired=[]`, order still pending after expiry attempt | as expected | **PASS** |
| 25 | the expiry sweep still cancels an order the gateway proves unpaid | hold ids = [], expiry cancels the order | as expected | **PASS** |
| 26 | the reconciliation sweep recovers pending orders end to end | summary `ok`, `confirmed=1`, order `paid` | as expected | **PASS** |
| 27 | a pending refund is retried once and reaches completed | one refund call, `refundStatus=completed`, `refundId` set; second sweep makes no further refund | as expected | **PASS** |
| 28 | the late-capture scan refunds a capture that arrived after expiry | `lateCapturesChecked=1`, order `cancelled`, `refundStatus=completed`, one refund | as expected | **PASS** |

Covers: *Razorpay temporarily unavailable ⇒ no unsafe cancellation*, *repeated reconciliation ⇒
no duplicate fulfilment*, *refund retry verification*.

## 5. Student recovery endpoints

| # | Test | Expected | Actual | Status |
|---|---|---|---|---|
| 29 | the order status endpoint reports payment state and enforces ownership | owner 200 with `paymentState=paid`; other student 404 | as expected | **PASS** |
| 30 | a student page refresh triggers recovery of an unresolved payment | 200 `paymentState=paid`, `status=paid` (gateway confirmed on refresh) | as expected | **PASS** |
| 31 | the cart recovery endpoint resolves by Razorpay order id with ownership | owner 200 with `orderId` + `paymentState=confirming`; other student 404; unknown id 404 | as expected | **PASS** |
| 32 | payment state mapping covers the recovery states | `awaiting_payment`, `confirming`, `paid`, `refund_pending`, `refunded`, `payment_expired`, `manual_review` all map correctly | as expected | **PASS** |

Covers: *student refreshes after interruption*, *latest actual status appears*, *no cross-student
data exposure*.

## 6. Frontend contract (structural)

| # | Test | Expected | Actual | Status |
|---|---|---|---|---|
| 33 | the cart view wires timeout, retry, dismissal and status recovery | source contains `AbortController`, timeout constant, max attempts, exponential backoff, `ondismiss`, `payment.failed`, status endpoint, "do not pay again"; stale "Payment is simulated" gone | as expected | **PASS** |
| 34 | the student order view renders payment and refund states | source branches on `refund_pending`, `refunded`, `manual_review` and includes "do not pay again" | as expected | **PASS** |

**Limitation:** these are source-level assertions. The browser flow (iOS Safari, suspended tab,
Razorpay modal) was **not** exercised — that requires a live gateway and was explicitly out of
scope (no real charges). Server-side behaviour is covered behaviourally in §1–§5.

---

## 7. Scenarios from the brief that are covered elsewhere

| Brief scenario | Where verified |
|---|---|
| Cart checkout, inventory reservation, discounts, parcel charges | existing suites: `stage1-comprehensive` 10/10, `order-math`, `discount`, `inventory` (unchanged, all pass) |
| Vendor order controls / completed orders | `vendor-completed-orders`, `vendor-profile` (unchanged, all pass) |
| Refund functionality | `order-cancel`, `order-adjust` (unchanged, all pass) + refund guards above |
| Duplicate webhook / frontend race | tests 2, 9, 11 |
| MongoDB temporarily unavailable | **not simulated.** A DB failure makes `confirmOrderWithInventory` throw; `/verify-payment` returns 500 (`SERVER_ERROR`) and the webhook 500 so Razorpay retries, and the order is untouched. This path is reasoned from the code, not tested. |
| Socket.IO unavailable | notification helpers swallow failures (`notifyVendor` try/catch), so confirmation stands and the vendor poll still shows the order. Reasoned from the code; the notification suite passes unchanged. |
| Vendor refreshes after payment | pending list is a database query (`routes/vendor.js:620-625`), unchanged and covered by existing vendor tests |

## 8. Regression runs

| Command | Result |
|---|---|
| `npm test` | **633 pass, 0 fail** (46 files) |
| Focused: webhook-signature, payment-verification, inventory, order-cancel, order-adjust, notification-dispatch | 59 pass, 0 fail |
| `stage1-comprehensive` | 10 pass, 0 fail |
| Re-run after final view edit: payment-reliability + stage1-comprehensive | 44 pass, 0 fail |
| Playwright E2E | **not run** (default config mutates a real database — `.AI/Status.md` §5) |

## 9. Honest summary

- Every payment-reliability behaviour listed in the brief that can be tested without a live
  gateway is covered by a behavioural test and passes.
- Three areas are reasoned, not executed: a real browser checkout, a live webhook delivery from
  Razorpay, and a MongoDB outage during confirmation. They remain unverified until exercised in
  staging/production.
