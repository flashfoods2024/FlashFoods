# Reference — Direct inventory

> Verified 2026-11-04 against `utils/inventory.js`, `models/MenuItem.js`,
> `models/Order.js`, `models/InventoryReset.js`, `utils/inventory-reset.js`,
> `routes/vendor-inventory.js`, `tests/unit/inventory.test.js`,
> `tests/unit/vendor-inventory.test.js` and the read-only audit.

## 1. Source of truth

| Document | Active fields |
|---|---|
| `MenuItem` | `inventoryEnabled`, `inventoryStock` (current remaining purchasable quantity), `defaultStock` (daily baseline, never mixed with current), `prepTimeMinutes` (1–240 whole minutes or null), `manualAvailable` and derived `available` |
| `Order` | `inventoryDeduction { status, items[], deductedAt, restoredAt }` for confirmed stock changes; `items[].prepTimeMinutes` snapshot |
| `InventoryReset` | One audit/claim row per reset: `shop`, `businessDate` (shop timezone), `trigger`, `status`, counts, `error` |

`inventoryReserved` and `inventoryReservation` are deprecated historical fields. They remain readable for audit, but are never subtracted from stock, used to block checkout, used to block menu edits/deletes, or changed by new order flows.

For tracked items:

```text
available quantity = inventoryStock
orderable = manualAvailable && inventoryStock > 0
```

Inventory-disabled items retain unlimited-stock behavior. Manual unavailability always blocks ordering, including when stock is positive.

### Default stock, daily reset and preparation time

- `defaultStock` and `inventoryStock` are separate fields. Editing current stock never
  changes the default; editing the default never changes current stock. Only a reset sets
  `inventoryStock = defaultStock`.
- Reset time is `Shop.inventoryResetTime` (HH:MM, default `00:00`) evaluated in
  `Shop.timezone` (IANA, default/fallback `Asia/Kolkata` — never the server timezone).
- A scheduled reset is due when local time has passed the reset time and no completed
  `InventoryReset` exists for that shop and business date. Due-ness is derived from those
  records, so a missed run (downtime, crash) is caught up on the next sweep; each shop's
  `server.js` sweep runs at boot and every 60 seconds.
- Duplicate protection: unique partial index `(shop, businessDate)` on
  `trigger: "scheduled"` plus a stale-claim takeover after 5 minutes. Manual resets are
  recorded but not date-limited.
- No-clobber guard: each item update is conditional on `inventoryStock` still matching the
  value read and `inventoryUpdatedAt` not newer than the run start, under the shop mutation
  lock. A purchase/edit that wins the race is preserved and counted as skipped. Untracked
  items and items without `defaultStock` are skipped, never zeroed. Orders are untouched.
- Low stock has one rule everywhere: a tracked item with `0 < stock <= 5`
  (`LOW_STOCK_THRESHOLD`). "In stock" counts stock > 5; low is a subset of sellable items.
- `prepTimeMinutes` accepts whole minutes 1–240; blank clears it. The order line snapshots
  the value at creation so later menu edits never rewrite history. Student menu shows
  `~N min prep` when set.
- Effective prep = the item's own `prepTimeMinutes` when set, else
  `Shop.pickupSlots.durationMinutes` (default 15). Order prep = MAX across lines
  (`utils/prep-time.js`). Slot generation, slot resolution and free-form pickup validation
  use that order value; the slot width remains `durationMinutes`.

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
| `updateMenuItemInventory(input)` | Field-level vendor/admin update of `enabled`, `quantity`, `defaultStock`, `prepTimeMinutes`; omitted fields are preserved, each validated and serialized |
| `parsePrepTimeMinutes(value)` | Whole minutes 1–240; blank/absent → `null` |
| `getStockState(item)` / `summarizeInventory(items)` | `untracked|out|low|in` and page counters |
| `validateInventoryUpdate(input)` | Input validation for non-negative integer quantities |
| `decorateMenuItem(input)` | Adds direct quantity and effective availability for views/APIs |
| `isMenuItemOrderable(input)` | Cart/checkout gate |
| `serializeMenuItem(input)` | Client response shape |
| `InventoryError` | Stable typed inventory failures |

The old `releaseInventoryForOrder` and reservation helper exports remain no-op compatibility shims for older callers. They must not be used to implement new behavior.

### Vendor Inventory page and reset routes (`routes/vendor-inventory.js`)

| Route | Behaviour |
|---|---|
| `GET /vendor/inventory` | Server-rendered inventory page: metrics, search/filter, item cards, reset card |
| `POST /vendor/inventory/items` | Create an item with initial stock, default stock and preparation time (same image pipeline) |
| `PATCH /vendor/inventory/:id` | Field-level stock/default/prep/tracking update; 4xx includes the stored `item` |
| `POST /vendor/inventory/reset` | Manual reset with the same engine as the scheduler; JSON or redirect |
| `POST /vendor/inventory/reset-time` | Validate and save `Shop.inventoryResetTime` |

All require `requireDb, requireAuth, requireVendor, requireVendorShop`; ownership is
checked per item and a disabled shop is rejected. `utils/inventory-reset.js` owns timezone
date maths (`businessDateFor`, `minutesOfDayFor`), `runInventoryReset` and
`runDueInventoryResets`/`sweepDueInventoryResets`; `models/InventoryReset.js` is the ledger.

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
- **Vendor Inventory page:** `views/vendor/inventory.ejs` + `views/partials/inventory-manager.ejs`. Cards show current stock, default stock, prep time, availability, edit/delete; independent field autosave (`PATCH /vendor/inventory/:id`, 300 ms), search, exclusive stock filters, category filter, add-item form and a confirmed manual reset. Nav entry is **Inventory** (`views/partials/vendor-nav.ejs`).
- **Student menu:** joins the Socket.IO `menu:<shopId>` room. Inventory deductions, vendor edits and manual availability changes broadcast the direct quantity and effective state; joining/reconnecting receives a fresh snapshot.
- **Menu reset/delete:** deprecated reservation metadata does not block the operation. Orders and financial records remain separate from menu item deletion.

## 6. Legacy reservation handling

`inventoryReserved` and `inventoryReservation` are retained for auditability. New code does not create reservation snapshots or mutate the counter. A legacy item whose `available:false` was caused only by stale reservation exhaustion is allowed to use positive configured stock; a persisted `manualAvailable:false` still wins.

`scripts/audit-inventory-reservations.mjs` remains read-only. It may report old counter/order drift, but no production record is changed by this feature. The known Badam Milk record and its completed OTP order require an operator-confirmed reconciliation decision if the physical stock is to be changed; development does not execute that operation.

## 7. What must not regress

- Vendor stock 50, 20, 2 or 1 means exactly that many purchasable units; zero is out of stock.
- Default stock edits never change current stock, and a reset never overwrites a purchase or
  vendor edit that landed after the run started.
- Only one scheduled reset per shop per business date; a second sweep/manual retry is a no-op.
- Preparation time on an existing order never changes when the menu item is edited.
- Item prep overrides the global value; the global value is only the fallback, and a
  multi-item order uses the maximum, never the sum.
- No pending/failed payment reduces stock.
- Successful confirmation deducts exactly once; duplicate webhooks and retries do not double-deduct.
- Cancellation/adjustment restores only eligible deducted quantities and never completed/collected orders.
- Inventory-disabled items remain unlimited, manual availability remains distinct from stock exhaustion, and stock never becomes negative.
- No per-variant stock, warehouse/lot tracking, supplier records or automatic restock.

## 8. Verification

- Focused direct-stock: `node --test tests/unit/inventory.test.js` — 22/22.
- Focused inventory page/reset/prep: `node --test tests/unit/vendor-inventory.test.js` — 18/18.
- Focused effective prep + descriptions: `node --test tests/unit/item-prep-time.test.js` — 20/20.
- Full unit suite: `npm test` — 560 tests, 550 pass, 10 pre-existing browser failures.
- Syntax and whitespace: `node --check` on changed server modules and `git diff --check`.
