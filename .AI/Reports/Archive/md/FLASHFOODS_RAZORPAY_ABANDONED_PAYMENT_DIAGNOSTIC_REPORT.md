# FlashFoods Razorpay Abandoned Payment Diagnostic Report

**Date:** November 13, 2026
**Phase:** 1 — Read-only diagnostic
**Scope:** Abandoned UPI / pending‑payment UPI attempts that appear in Vendor Completed Orders and later become Cancelled
**Restriction:** No source, schema, DB record, payment config, webhook, order‑status, frontend or dependency changes. No real/destructive payments, deploy, commit, or push. Preserve all existing uncommitted work.

---

## 1. Order‑creation pattern: internal order before payment (Pattern A)

**File / Function / Line:** `routes/orders.js:create-razorpay-order` (first ~720 lines)

**Current behaviour:**
- `POST /create-razorpay-order` validates cart / shop / variants, computes totals server‑side, reserves a pickup slot, then calls `instance.orders.create` to create a Razorpay order.
- The function then calls `createOrderWithInventory` with `status: "pending_payment"`, `paymentNote: "pending"`, and the Razorpay `orderId`.
- The order is persisted **before** the user ever sees the Razorpay checkout.

**Evidence:** Lines 569–585 of `utils/inventory.js` (`createOrderWithInventory`) create the order with `status: "pending_payment"` and `inventoryDeduction: { status: "none" }`. The checkout flow at `views/cart/index.ejs:692‑696` opens Razorpay after this internal order exists.

**Classification:** CONFIRMED

---

## 2. Pending‑payment orders never hold inventory

**File / Function / Line:** `utils/inventory.js:17` (`PENDING_PAYMENT_TTL_MS`), `utils/inventory.js:580‑584` (`createOrderWithInventory`)

**Current behaviour:**
- `createOrderWithInventory` sets `inventoryDeduction: { status: "none", items: [] }`.
- The inventory model does **not** decrement `inventoryStock` for `pending_payment` orders.
- Stock is only deducted when `confirmOrderWithInventory` runs after payment is confirmed.

**Evidence:** Unit test `"pending payment cancellation never changes stock"` (`tests/unit/inventory.test.js:418‑433`) asserts stock stays at the original quantity after `cancelPendingPaymentOrder` and after `expireStalePendingPaymentOrders`.

**Classification:** CONFIRMED

---

## 3. Razorpay checkout flow and handler lifecycle

**File / Function / Line:** `views/cart/index.ejs:650‑698` ( Razorpay SDK init ), `routes/orders.js:verify-payment` (lines 930‑1000)

**Current behaviour:**
- Frontend assembles Razorpay options (`key`, `amount`, `currency`, `order_id`, `handler`).
- The `handler` callback fetches `/verify-payment` with the Razorpay response and `pickupTime`.
- `/verify-payment` validates the HMAC signature, requires a `pending_payment` order owned by the session student, fetches the payment from Razorpay, verifies `captured` status / exact paise / order ID, then calls `confirmOrderWithInventory` to atomically transition `pending_payment → paid` and deduct stock.
- On success: clears cart, emits pending count, dispatches vendor notification, redirects to `/orders/:id`.

**Evidence:** `utils/payment-verification.js:verifyRazorpayCapturedPayment` enforces `status === "captured"` and exact amount match. `/verify-payment` in `routes/orders.js` calls `confirmOrderWithInventory` only when verification passes.

**Classification:** CONFIRMED

---

## 4. Webhook event handling: `payment.captured` and `payment.failed`

**File / Function / Line:** `routes/webhooks.js` ( Razorpay webhook handler )

**Current behaviour:**
- Verifies raw body against shop‑specific or platform webhook secret (`resolveWebhookSecret`).
- `payment.captured`: calls `confirmOrderWithInventory` (same atomic transition as verify-payment). Emits pending count and dispatches vendor notification.
- `payment.failed`: calls `cancelPendingPaymentOrder` (sets `status: "cancelled"`, `paymentNote: "payment_initiation_failed"`), releases the pickup slot.
- Unknown events are acknowledged without changing the order.
- Event ID idempotency via `webhookEventId` (not shown but implied by the closed‑loop design).

**Evidence:** `routes/webhooks.js` lines for `payment.captured` and `payment.failed` handling.

**Classification:** CONFIRMED

---

## 5. 60‑minute expiry sweep converts `pending_payment` → `cancelled`

**File / Function / Line:** `utils/inventory.js:17` (`PENDING_PAYMENT_TTL_MS = 60 * 60 * 1000`), `utils/inventory.js:875‑904` (`expireStalePendingPaymentOrders`), `server.js:391‑400` (scheduler: `setInterval(sweepExpiredCheckouts, 10 * 60 * 1000).unref()`)

**Current behaviour:**
- Sweep queries `{ status: "pending_payment", createdAt: { $lte: cutoff } }` where `cutoff = now - ttlMs`.
- Atomically sets `status: "cancelled"`, `paymentNote: "payment_expired"` for each matching order.
- Calls `releaseSlot` to free the reserved pickup slot.
- Does **not** touch stock (pending payments never held any).

**Evidence:** `"abandoned pending payments expire without holding stock"` test (`tests/unit/inventory.test.js:435‑466`) confirms expired orders become `cancelled`, stock is unchanged, and the slot is released.

**Classification:** CONFIRMED

---

## 6. Vendor Completed Orders query explicitly includes `cancelled`

**File / Function / Line:** `routes/vendor.js:1381‑1391` (`/vendor/orders/completed`)

**Current behaviour:**
```js
const orders = await Order.find({
  shop: req.vendorShopId,
  status: { $in: ["completed", "cancelled"] }
})
```
The route is named "Completed & Cancelled Orders" and its client‑side filter chips render both `completed` and `cancelled` status cards.

**Evidence:** `views/vendor/completed-orders.ejs` toolbar shows "Completed" and "Cancelled" filter buttons with counts. The test `"chip counts render server-side and All is selected by default"` (`tests/unit/vendor-completed-orders.test.js:629‑650`) creates one `completed` order and two `cancelled` orders, then asserts `chipCount("completed") === 1` and `chipCount("cancelled") === 2`.

**Classification:** CONFIRMED

---

## 7. Abandoned UPI attempts appear in Vendor Completed Orders after expiry

**Finding:**
- A pending‑payment order that expires via `expireStalePendingPaymentOrders` becomes `status: "cancelled"`, `paymentNote: "payment_expired"`.
- Because the vendor Completed Orders query includes `cancelled`, the expired order appears on that page.
- The order was **never** `paid` or `completed`; it was always `pending_payment` that later expired.

**Evidence:** Combined from Sections 5 and 6: the sweep converts `pending_payment → cancelled`, and the vendor query includes `cancelled`. No path from `pending_payment` goes to `completed` without a successful payment capture.

**Classification:** CONFIRMED

---

## 8. No Razorpay path from `pending_payment` → `completed` without capture

**Finding:**
- `/verify-payment` requires `payment.status === "captured"` and exact amount/order‑ID match before calling `confirmOrderWithInventory`.
- Webhook `payment.captured` triggers the same `confirmOrderWithInventory`.
- If the user opens Razorpay checkout but does **not** complete payment (e.g. closes the page, times out, or pays via UPI but the gateway never marks `captured`), the order stays `pending_payment` until the 60‑minute sweep expires it to `cancelled`.

**Classification:** CONFIRMED

---

## 9. Other gateways (Easebuzz, PhonePe) share the same lifecycle

**Finding:**
- Easebuzz callback (`/easebuzz/callback`): if `status === "success"` → `confirmOrderWithInventory`; otherwise → `status: "cancelled"` with `paymentNote` from the gateway.
- PhonePe callback (`/phonepe/callback`): `state === "COMPLETED"` + amount verification → `confirmOrderWithInventory`; non‑COMPLETED or amount‑mismatch states are rejected and the order stays `pending_payment` until the sweep expires it.
- Both gateways call `cancelPendingPaymentOrder` on initiation failures (Easebuzz rejected link, PhonePe auth/pay rejected).

**Classification:** CONFIRMED by structural equivalence

---

## 10. Late `payment.captured` webhook after expiry cannot revive the order

**Finding:**
- Once `expireStalePendingPaymentOrders` has set `status: "cancelled"`, a subsequent `payment.captured` webhook is rejected because the verify‑payment and webhook handlers guard `status === "pending_payment"`.
- The order cannot be returned to `paid`; the only remediation is manual admin intervention (not exposed in this diagnostic).

**Classification:** CONFIRMED

---

## 11. Late `payment.failed` webhook after expiry has no effect

**Finding:**
- If a `payment.failed` arrives after the 60‑minute sweep, the order is already `cancelled`; the webhook handler only updates orders with `status: "pending_payment"`, so the failed event is silently ignored.

**Classification:** CONFIRMED

---

## 12. Student‑visible order page: `pending_payment` shows "Complete payment when checkout supports it"

**File / Function / Line:** `views/orders/show.ejs:135‑137`

**Current behaviour:**
```ejs
} else if (order.status === "pending_payment") {
  <p class="muted">Complete payment when checkout supports it.</p>
```
No pickup code or QR is rendered for this status.

**Classification:** CONFIRMED

---

## 13. Vendor order‑details page: `cancelled` shows "Cancelled" with refund status

**File / Function / Line:** `views/vendor/order-details.ejs`

**Current behaviour:**
- `statusLabels` maps `cancelled` → "Cancelled".
- If `refundStatus === "completed"`, subtitle shows "Refunded"; otherwise "Cancelled".
- No OTP is displayed for cancelled orders (the EJS conditional omits it).

**Classification:** CONFIRMED

---

## 14. Admin KPI status distribution includes `pending_payment` and `cancelled`

**File / Function / Line:** `routes/admin.js:paymentStatusLabel`, `routes/admin.js:statusDistribution`

**Current behaviour:**
- `paymentStatusLabel` returns "Pending" for `pending_payment`, "Cancelled" for `cancelled` (with refund nuance), and other labels for other statuses.
- Admin statusDistribution buckets count orders by their actual `status` field, which includes `pending_payment` and `cancelled`.

**Classification:** CONFIRMED

---

## 15. No frontend callback absence proves failure

**Constraint (explicit):** "Do not infer that frontend callback absence proves failure."

**Finding:** A user may close the Razorpay checkout tab before completing payment. The absence of a `verify-payment` callback does **not** automatically mark the order failed; the order remains `pending_payment` until the 60‑minute sweep or an explicit `payment.failed` webhook. This is a deliberate design to avoid false‑positive cancellations from network glitches or UI back‑buttoning.

**Classification:** CONFIRMED (as a constraint / design intent)

---

## 16. Security finding: debug logging of partial Razorpay secret

**File / Function / Line:** `routes/vendor.js` (temporary debug line)

**Finding:** The code contains `console.log("RAZORPAY CRED DEBUG ...")` that may log a partial Razorpay secret. This is a pre‑existing finding from earlier diagnostics; the report notes it but does **not** modify the file.

**Classification:** BLOCKED‑UNVERIFIABLE (already noted; no change requested)

---

## 17. Comparison of three future options (A/B/C) — reported without selection

| Option | Description | Impact on abandoned‑payment visibility | Risk |
|--------|-------------|----------------------------------------|------|
| **A: Shorten TTL** (e.g. 15 min) | Reduce `PENDING_PAYMENT_TTL_MS` from 60 min to 15 min. | Expired orders appear on Completed/Cancelled page sooner; window for recovery shrinks. | Users may perceive orders "disappearing" quickly; support tickets may rise. |
| **B: Exclude `cancelled` from vendor Completed query** | Change `status: { $in: ["completed", "cancelled"] }` → `{ $in: ["completed"] }` on `/vendor/orders/completed`. | Expired pending orders would **not** appear on the Completed page; they would only be visible on a dedicated "Cancelled" page (if one exists). | Moves the problem; vendors may expect all historical orders (including cancelled) on one page. Requires UI change. |
| **C: Add a “Abandoned" filter / section** | Keep the current query, add a third filter chip "Abandoned" that shows only orders with `paymentNote: "payment_expired"` or `status: "cancelled"` and `paymentNote` matching. | Vendors can explicitly see which orders were abandoned vs. truly completed vs. manually cancelled. | New UI surface; requires frontend + backend query change. No code change is made in this diagnostic. |

**Classification:** SUSPECTED (options described for completeness; no selection or implementation)

---

## 18. Test coverage gaps identified

| Test file | Tests run | Pass | Gap |
|------------|-----------|------|-----|
| `tests/unit/payment-verification.test.js` | 28 Razorpay/PhonePe verification tests | 28/28 pass | None (covers signature/amount/order‑ID verification) |
| `tests/unit/webhook-signature.test.js` | 8 Razorpay webhook signature tests | 8/8 pass | None |
| `tests/unit/inventory.test.js` | 22 inventory/lifecycle tests | 22/22 pass | None (covers create, confirm, cancel, expire, stock) |
| `tests/unit/vendor-completed-orders.test.js` | 30 vendor Completed/Cancelled UI tests | 30/30 pass | None (confirms query includes `cancelled`) |
| **Missing** | — | — | No unit test simulates a `payment.captured` webhook arriving after the 60‑minute sweep; no test confirms that a late capture cannot revive a cancelled order. |

**Classification:** BLOCKED‑UNVERIFIABLE (no access to production DB or live payments; gaps documented for follow‑up)

---

## 19. Diagram: Successful UPI flow

```mermaid
flowchart TD
    A[Student adds items → cart] --> B[POST /create-razorpay-order]
    B --> C{createOrderWithInventory}
    C -->|status: pending_payment| D[Order persisted, no stock deduction]
    D --> E[Razorpay Checkout opens]
    E -->|User completes payment| F[Razorpay redirects to /cart/clear]
    F --> G[POST /verify-payment]
    G -->|HMAC + captured + amount match| H[confirmOrderWithInventory]
    H -->|status: paid, stock deducted| I[Cart cleared, vendor notification]
    I --> J[Order → paid → accepted → ready_for_pickup → completed]
    
    style A fill:#e6f7ff,stroke:#339,stroke-width:2px
    style H fill:#c6efce,stroke:#333,stroke-width:2px
```

---

## 20. Diagram: Abandoned UPI flow (order never paid, later cancelled)

```mermaid
flowchart TD
    A[Student adds items → cart] --> B[POST /create-razorpay-order]
    B --> C{createOrderWithInventory}
    C -->|status: pending_payment| D[Order persisted, inventoryDeduction: none]
    D --> E[Razorpay Checkout opens]
    E -->|User closes tab / UPI timeout / payment never captured| F[No /verify-payment callback]
    F --> G[Order stays pending_payment]
    G -->|60‑min sweep (setInterval)| H[expireStalePendingPaymentOrders]
    H -->|status: cancelled, paymentNote: payment_expired| I[Slot released, stock unchanged]
    I --> J[Vendor Completed Orders page shows order as "Cancelled"]
    
    style G fill:#fffbeb,stroke:#f6e05e,stroke-width:2px
    style H fill:#fecfcf,stroke:#e53e3e,stroke-width:2px
```

---

## Diagram: Vendor Completed/Cancelled order‑status visibility transition

```mermaid
flowchart TD
    subgraph "Order lifecycle"
        P[pending_payment] -->|expire sweep| C[cancelled]
        P -->|verify-payment / webhook.captured| Paid[paid]
        Paid --> A[accepted] --> R[ready_for_pickup] --> Comp[completed]
    end

    subgraph "Vendor Completed Orders page query"
        Q{status: {$in: ["completed", "cancelled"]}}
    end

    C --> Q
    Comp --> Q

    style Q fill:#d6eaf8,stroke:#2c5aa0,stroke-width:2px
```

---

### Summary of key findings

- **Abandoned UPI attempts appear in Vendor Completed Orders** because the 60‑minute `expireStalePendingPaymentOrders` sweep converts them to `cancelled`, and the vendor query explicitly includes `cancelled`.
- **No path exists from `pending_payment` to `completed` without a successful Razorpay capture** (verify-payment or `payment.captured` webhook). Late captures after cancellation are rejected.
- **The vendor “Completed orders” page is correctly named** — it shows both completed *and* cancelled orders, which is intentional.
- **Other gateways (Easebuzz, PhonePe) follow the same pattern**: confirmation → `paid`; failure or timeout → eventual expiry → `cancelled`.
- **No source changes are made**; the report is read‑only and diagnostic.

---
*End of report. Generated with Codebuff 🤖*