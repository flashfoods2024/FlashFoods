# Reference — Direct inventory

> Verified 2026-11-04 against `utils/inventory.js`, `models/MenuItem.js`,
> `models/Order.js`, `tests/unit/inventory.test.js` and the read-only audit.

## 1. Source of truth

| Document | Active fields |
|---|---|
| `MenuItem` | `inventoryEnabled`, `inventoryStock` (current remaining purchasable quantity), `manualAvailable` and derived `available` |
| `Order` | `inventoryDeduction { status, items[], deductedAt, restoredAt }` for confirmed stock changes |

`inventoryReserved` and `inventoryReservation` are deprecated historical fields. They remain readable for audit, but are never subtracted from stock, used to block checkout, used to block menu edits/deletes, or changed by new order flows.

For tracked items:

```text
available quantity = inventoryStock
orderable = manualAvailable && inventoryStock > 0
```

Inventory-disabled items retain unlimited-stock behavior. Manual unavailability always blocks ordering, including when stock is positive.

## 2. Public API (`utils/inventory.js`)

| Export | Purpose |
|---|---|
| `createOrderWithInventory(input)` | Create a pending order without changing stock or creating a reservation |
| `confirmOrderWithInventory(input)` | Atomically deduct direct stock and transition `pending_payment → paid` once |
| `restoreInventoryForOrder(input)` | Restore a confirmed order's direct deduction once after eligible cancellation |
| `releaseRemovedInventoryForOrder(input)` | Restore only quantities removed by a paid-order adjustment |
| `completeOrderWithInventory(input)` | Complete pickup; stock has already been deducted and is not changed here |
| `cancelPendingPaymentOrder(input)` | Cancel an unconfirmed order without touching stock |
| `expireStalePendingPaymentOrders(input)` | Cancel abandoned pending orders and release pickup slots; no inventory release is needed |
| `updateMenuItemInventory(input)` | Vendor/admin stock edits, validated and serialized |
| `validateInventoryUpdate(input)` | Input validation for non-negative integer quantities |
| `decorateMenuItem(input)` | Adds direct quantity and effective availability for views/APIs |
| `isMenuItemOrderable(input)` | Cart/checkout gate |
| `serializeMenuItem(input)` | Client response shape |
| `InventoryError` | Stable typed inventory failures |

The old `releaseInventoryForOrder` and reservation helper exports remain no-op compatibility shims for older callers. They must not be used to implement new behavior.

## 3. Lifecycle rules

1. **Initiation:** cart checks are advisory UX validation. Gateway initiation and pending-order creation do not deduct stock and do not create reservations.
2. **Confirmation:** verified Razorpay payment, verified Easebuzz/PhonePe callback, and the testing-shop mock checkout call `confirmOrderWithInventory`. Each tracked line is atomically guarded by `inventoryStock >= quantity` and decremented once.
3. **Failure:** failed/pending payments never deduct stock. A captured payment that loses the stock race is cancelled rather than marked paid; Razorpay/PhonePe attempt an automatic refund, while Easebuzz is recorded for manual reconciliation because its refund flow is unsupported.
4. **Cancellation:** only a cancelled confirmed order with an `inventoryDeduction.status: "deducted"` ledger can restore stock. The restore claim is idempotent. Completed/collected orders cannot be restored through the vendor cancellation path.
5. **Adjustment:** removed lines restore their already-deducted quantities exactly once; the remaining ledger stays attached to the order.
6. **Pickup:** QR/OTP only changes `ready_for_pickup → completed`; it never deducts stock a second time.
7. **Expiry:** stale `pending_payment` orders are cancelled after 60 minutes and their pickup slots are released. No inventory is held during the window.

## 4. Concurrency and idempotency

- Replica sets use `supportsMongoTransactions()` so the order ledger and stock mutation commit together.
- Standalone/single-node deployments use the shop mutation lock, an order confirmation claim, conditional `$inc`/`$gte` stock guards and compensation for multi-item failures.
- A second confirmation sees the already-paid order and performs no deduction. Concurrent confirmations cannot make stock negative.
- Cancellation and adjustment use the order's deduction ledger as the single restore claim. Historical reservation counters never participate in these guards.
- Server-side order lines, totals, payment signatures, gateway status and authorization remain authoritative.

## 5. Interaction with other flows

- **Cart/student menu:** `inventory.quantity` is the current `inventoryStock`; cart quantities are revalidated on each server request and confirmation revalidates again.
- **Vendor/admin UI:** `views/partials/menu-manager.ejs` uses the compact card, orange Track Inventory checkbox, `[−] [quantity] [+]` stepper, edit/delete actions and no inventory Save button. Autosave serializes/coalesces updates, displays saving/saved/error states, reconciles authoritative responses and retries transient failures.
- **Student menu:** joins the Socket.IO `menu:<shopId>` room. Inventory deductions, vendor edits and manual availability changes broadcast the direct quantity and effective state; joining/reconnecting receives a fresh snapshot.
- **Menu reset/delete:** deprecated reservation metadata does not block the operation. Orders and financial records remain separate from menu item deletion.

## 6. Legacy reservation handling

`inventoryReserved` and `inventoryReservation` are retained for auditability. New code does not create reservation snapshots or mutate the counter. A legacy item whose `available:false` was caused only by stale reservation exhaustion is allowed to use positive configured stock; a persisted `manualAvailable:false` still wins.

`scripts/audit-inventory-reservations.mjs` remains read-only. It may report old counter/order drift, but no production record is changed by this feature. The known Badam Milk record and its completed OTP order require an operator-confirmed reconciliation decision if the physical stock is to be changed; development does not execute that operation.

## 7. What must not regress

- Vendor stock 50, 20, 2 or 1 means exactly that many purchasable units; zero is out of stock.
- No pending/failed payment reduces stock.
- Successful confirmation deducts exactly once; duplicate webhooks and retries do not double-deduct.
- Cancellation/adjustment restores only eligible deducted quantities and never completed/collected orders.
- Inventory-disabled items remain unlimited, manual availability remains distinct from stock exhaustion, and stock never becomes negative.
- No per-variant stock, warehouse/lot tracking, supplier records or automatic restock.

## 8. Verification

- Focused: `node --test tests/unit/inventory.test.js` — 22/22.
- Full unit suite: `npm test` — 422/422.
- Syntax and whitespace: `node --check` on changed server modules and `git diff --check`.
