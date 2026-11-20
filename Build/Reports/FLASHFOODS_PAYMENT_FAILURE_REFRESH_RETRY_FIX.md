# FlashFoods — Payment Failure: Forget Definite Failures, Verify Uncertain Ones

**Date:** 2026-11-20
**Scope:** Razorpay `payment.failed`, `/cart` refresh behaviour, uncertain-payment verification
**Status:** implemented and locally verified. Not committed, pushed or deployed.
**Live Razorpay verification:** none. Gateway behaviour was exercised through the existing fake
gateway seam and a deterministic Razorpay Checkout stand-in inside Chromium.

## 1. Root cause

The cart page had one browser reference for an unfinished payment,
`ff_pending_razorpay_order`. On load it treated **every** value as an uncertain payment:

```js
var pendingOrderId = readPendingOrder();
if (pendingOrderId) {
  rzpButton.dataset.recoveryOrderId = pendingOrderId;
  setRzpStatus("An earlier payment for this order is unfinished. …", "warn");
  setPayButton("Check payment status", false);
}
```

`payment.failed` wrote the same key, so after a refresh the order was promoted to
`recoveryOrderId`, the normal pay path was hidden and `Check payment status` was rendered.

The backend was not at fault:

- `GET /cart` (`routes/cart.js`) does not query orders and passes no incomplete-payment flag.
- The `payment.failed` webhook (`routes/webhooks.js`) intentionally keeps the order in
  `pending_payment` and records the attempt, because Razorpay can still capture another
  attempt against the same Razorpay order.
- `POST /create-razorpay-order` (`routes/orders.js`) computes the total server-side from the
  cart (`buildOrderItemsFromCart`) and ignores any client-supplied amount.

The defect was the client-side state model: a definitive failure and an unknown outcome were
stored identically.

## 2. Fix

### Definitive failure: text-only screen, nothing remembered

`views/cart/index.ejs` renders:

```html
<section id="payment-unsuccessful" class="payment-unsuccessful" role="alert" aria-live="assertive" hidden>
  <p class="payment-unsuccessful__text">Payment Unsuccessful. Please check your internet connection and manually refresh the page.</p>
</section>
```

No retry, no check-status and no refresh button. The normal pay button and status line are
hidden while the panel is shown.

A definitive failure clears the pending reference at the moment it happens, so a manual refresh
renders the ordinary cart:

```js
rzp.on("payment.failed", function() {
  paymentAttempted = true;
  paymentFailed = true;
  forgetPendingOrder();
  showPaymentUnsuccessful();
});
```

Checkout dismissed before anything was submitted takes the same path. On load, any legacy
definitive-failure markers are deleted immediately:

```js
["ff_razorpay_pending_cart", "ff_razorpay_failed_order", "ff_razorpay_failed_cart"]
  .forEach(function(key) {
    try { window.sessionStorage.removeItem(key); } catch (e) {}
  });
```

### No safe retry

The `retryOrderId` branch, the failure markers, the cart fingerprint and the client call to
`/api/payments/razorpay/retry` are gone. **Pay with Razorpay** always calls
`POST /create-razorpay-order`, which creates a new order and a new Razorpay order for the current
cart. The server recomputes the amount from the cart, so a stale amount can never be charged.

### Uncertain payment: keep the reference and verify

The Razorpay order id is written before checkout opens, so an unexpected browser close still
leaves a trace. It is the only value that survives a refresh, and it is cleared the moment the
server settles the outcome.

On load:

```js
var pendingOrderId = readPendingOrder();
if (pendingOrderId) {
  startUncertainRecovery(pendingOrderId, "An earlier payment may still be processing. …");
}
```

`startUncertainRecovery` polls the existing `GET /api/payments/razorpay/status/:id` endpoint
(bounded, 3 attempts) and then applies the server's answer:

| Server state | Behaviour |
|---|---|
| `paid` | Clear the reference, open `/orders/:id`. |
| `cancelled`, `payment_expired` | The server proved nothing was captured: clear the reference and restore the normal cart. |
| `refund_pending`, `refunded`, `refund_failed`, `manual_review` | Show the state message and keep paying disabled; a refresh starts clean. |
| `awaiting_payment`, `confirming`, `unknown` | Keep the reference, show **Check payment status** and never create another order. |

The same verification runs when checkout closes after a submitted payment, or when the callback
arrives but verification cannot settle the outcome. While the state is unresolved, clicking the
button only re-checks; it never charges.

## 3. Files changed

| File | Change |
|---|---|
| `views/cart/index.ejs` | Text-only failure panel; definitive failures clear the pending reference; legacy failure markers wiped on load; pending reference written before checkout and verified on load; bounded status polling with paid/failed/pending branching; removed same-order retry and cart fingerprint; pay always creates a new order. |
| `tests/unit/payment-reliability.test.js` | Updated the structural test and browser tests for the definitive/uncertain split. |
| `.AI/Status.md` | Current state updated. |
| `Build/Reports/FLASHFOODS_PAYMENT_FAILURE_REFRESH_RETRY_FIX.md` | This report. |

**Inspected and deliberately unchanged:** `routes/cart.js`, `routes/orders.js`,
`routes/webhooks.js`, `utils/payment-confirmation.js`, `utils/payment-reconciliation.js`,
`models/Order.js`. No schema, credential, webhook, pricing or dependency change.

## 4. Test results (this session)

| Command | Result |
|---|---|
| `node --test tests/unit/payment-reliability.test.js` | **56 tests, 56 pass, 0 fail** |
| `node --test tests/unit/payment-verification.test.js` | **13 pass, 0 fail** |
| `node --test tests/unit/webhook-signature.test.js` | **10 pass, 0 fail** |
| `node --test tests/unit/signature.test.js` | **4 pass, 0 fail** |
| `node --test tests/unit/inventory.test.js` | **22 pass, 0 fail** |
| `node --test tests/unit/order-cancel.test.js` | **4 pass, 0 fail** |
| `node --test tests/unit/notification-dispatch.test.js` | **3 pass, 0 fail** |
| `npm test` | **677 tests, 677 pass, 0 fail** (exit 0) |
| EJS render of `views/cart/index.ejs` | pass |
| Inline checkout script parsed with `new Function` | 1 script, pass |
| `git diff --check` | pass |

### Browser regression coverage

The tests render the real `views/cart/index.ejs`, execute its inline checkout script, drive the
same `handler`, `payment.failed` and `modal.ondismiss` events the real widget fires, and call
the real routes against the in-memory database:

1. `definitive failure -> refresh -> clean cart -> a new order, never the old one`
   - fires `payment.failed`, asserts the exact text-only panel, zero buttons and an empty
     pending reference;
   - reloads, asserts the ordinary cart and **Pay with Razorpay**;
   - pays again and asserts `POST /create-razorpay-order`, a new checkout `order_id`, and no
     call to `/api/payments/razorpay/retry`.
2. `closing checkout before submitting shows the text-only failure screen`
   - dismisses with no submission, asserts the panel has no buttons and the reference is cleared,
     then asserts a clean cart after reload.
3. `changing the cart after a failure pays the current cart total`
   - changes the quantity to 2, reloads, asserts the reference is gone and the new order request
     carries the current ₹176 total; no retry call.
4. `an uncertain payment confirmed by the server opens the order`
   - seeds only the pending reference on a paid order, reloads, and asserts the redirect to
     `/orders/:id` with the reference cleared.
5. `an uncertain payment the server proves unpaid restores the clean cart`
   - seeds the reference on a `payment_expired` order, reloads, asserts the reference is removed
     and the pay button is enabled.
6. `an uncertain payment still processing keeps the reference and blocks paying`
   - seeds the reference on a pending order, reloads, asserts **Check payment status** is shown,
     the reference is retained and no failure screen or new order appears.

## 5. Limitations

- No live Razorpay transaction was performed; the widget timing and event order were simulated.
  A Test Mode transaction is still the only end-to-end gateway check.
- A definitive failure (`payment.failed`) clears the browser reference. If a capture somehow
  succeeded despite that event, the webhook/reconciliation path still confirms the original
  order; the cart no longer offers to retry it.
- While an uncertain payment is unresolved the student is blocked from paying again; the server
  resolves it through the status endpoint, the reconciliation sweep and the expiry guard.
- `sessionStorage` is per-tab: closing the tab loses the reference and the cart starts clean,
  while the server still reconciles the pending order.

## 6. Deploy and rollback

### Deploy

1. Run `npm test` (expected 677/677) and the syntax/EJS checks.
2. Deploy `views/cart/index.ejs` with the normal application release; it is server-rendered EJS,
   so no separate client build is needed.
3. Restart the Node process.
4. No environment variable, Razorpay credential, webhook registration, schema or migration change.
5. Smoke test in Test Mode: fail a payment, confirm the text-only screen, refresh `/cart`, confirm
   the clean cart; then interrupt a payment and confirm the status check resolves it.

### Rollback

1. Revert `views/cart/index.ejs` and the test/doc changes.
2. Restart the Node process.
3. No data migration to reverse. Existing `pending_payment` orders remain managed by the
   unchanged reconciliation sweep and expiry guard.
4. The old code reads `ff_pending_razorpay_order`, which this version still writes for uncertain
   payments, so a rollback keeps the previous recovery behaviour.

No commit, push, deploy, credential change, webhook change or production database write was made.
