# Business Rules

> Behaviour the application actually implements, verified against source on 2026-11-04
> (revision `7ce7d00`). Planned work is marked **Planned**; unimplemented gateway options
> are marked **Not implemented** and must never be described as working.

## 1. Roles

| Role | Created by | Scope |
|---|---|---|
| `student` | self-signup | own cart, own orders, own profile |
| `vendor` | self-signup | one shop, its menu, its orders, its payment settings, its invoices |
| `admin` | seeded only | all shops, vendors, students, orders, menus, analytics |

Role is fixed at signup. Inactive accounts (`isActive: false`) cannot authenticate and
existing sessions are cleared by `attachUser`.

## 2. Authentication

- Signup: email + password + role (`student`|`vendor`); `admin` cannot self-register.
- Passwords hashed with `bcryptjs` (10 rounds) in `User.passwordHash`.
- Login creates a session (`req.session.userId`); logout destroys it.
- Password reset: email via Resend, SHA-256-hashed token stored with expiry
  (`resetPasswordToken`, `resetPasswordExpires`), single use.
  **Known limitation:** resetting a password does not invalidate existing sessions.
- No email verification on signup. **Known limitation**, not a bug to fix casually.
- No rate limiting anywhere — product decision.

## 3. Shops

- `Shop.slug` is unique, generated from the name.
- Two independent flags: `isActive` (admin) and `isOpen` (vendor). A disabled shop cannot
  be opened by its vendor and is not browsable.
- Operating hours (`openingTime`/`closingTime`, `utils/shop-hours.js`) determine
  availability; overnight windows are supported.
- Pickup slots (`pickupSlots`: enabled, start/end, duration, capacity, daysAhead):
  server-side atomic capacity via `PickupSlotBooking` (`shop + slotStart` unique,
  atomic `$inc`); preparation-time lead is enforced.
- Discount: food-only percentage (`discount.enabled/percent`), server-applied, single
  rounding to paise.
- Parcel charge: optional flat charge (`parcelChargeEnabled`, `parcelCharge`).
- Deleting a shop unlinks its vendor and deletes menu items; orders are preserved with
  embedded item snapshots.

## 4. Menu

- A menu item belongs to exactly one shop; `price > 0`; `foodType` ∈ veg|non-veg|egg|unknown.
- Variants are embedded `[{label, price}]`; index 0 is the default ("Regular").
  Multi-variant items require an explicit variant at checkout.
- Two availability flags: `manualAvailable` (vendor intent) and derived `available`
  (effective). Effective availability never overrides vendor intent.
- Inventory (opt-in per item): `inventoryEnabled` and `inventoryStock`; configured stock is
  the current purchasable quantity. `inventoryReserved` and `inventoryReservation` are
  deprecated historical audit fields and never affect availability. Stock is deducted only
  when a verified payment/mock confirmation atomically confirms the order, not at cart,
  checkout or payment initiation. See `.AI/Reference/Inventory.md`.
- Default stock vs current stock are separate fields. Vendors edit either independently from
  the Inventory page; only a reset sets current = default. Low stock = tracked item with
  `0 < stock <= 5` (documented threshold, one rule across the UI).
- Daily reset: at `Shop.inventoryResetTime` (default 00:00) in `Shop.timezone`
  (default/fallback `Asia/Kolkata`), current stock is restored to each item's default. The
  scheduled run is idempotent per shop and business date (unique `InventoryReset` claim),
  catches up after downtime, and never overwrites a purchase/edit newer than the run
  (`utils/inventory-reset.js`). Untracked items and items without a default are skipped;
  orders/history are never modified. Vendors can also run the same reset manually after a
  confirmation.
- Preparation time is per item (`prepTimeMinutes`, 1–240 whole minutes, nullable), shown to
  students on the menu and snapshotted into `Order.items[].prepTimeMinutes` at order creation.
- Images: max 5 MB, Cloudinary.
- Admin menu import: upload → split → Gemini vision → preview → confirm
  (`POST /admin/vendors/:vendorId/menu/import/confirm`), guarded by `menuMutationLock`.
- Vendor menu reset (`utils/menu-reset.js#resetVendorMenu`) removes menu items under the
  shop mutation lock; historical orders and deprecated reservation metadata are retained.

## 5. Cart

- Lives in `req.session.cart` only — no database persistence; lost on restart.
- One shop per cart; adding from another shop prompts a clear/switch.
- Quantity 1–99 per line; unavailable/out-of-stock items are rejected server-side.
- Variant-less lines for multi-variant items block checkout.
- Cart clears after an order is created.

## 6. Orders and status

```
pending_payment ──verify/webhook/mock──► paid ──vendor accept──► accepted
      │                                   │                        │
      │ failure/timeout                   │ vendor cancel          │ vendor ready
      ▼                                   ▼                        ▼
  cancelled                            cancelled            ready_for_pickup
                                                                   │ QR / OTP
                                                                   ▼
                                                               completed
```

- Transitions are **atomic conditional updates** on the previous status.
- `completed` is terminal and is reached only through pickup verification.
- Orders store an item snapshot (name, price, quantity, variant, per-line status), so
  later menu edits never rewrite history.

## 7. Payments

- Gateways: Razorpay, Easebuzz, PhonePe. `paytm` and `bharatpe` exist in the schema but are
  **Not implemented** — selecting them has no working flow.
- Per-shop credentials in `Shop.paymentSettings`, falling back to platform env vars.
- All amounts are integer paise computed server-side from the cart; client amounts ignored.
- Razorpay: order create → client checkout → `/verify-payment` (signature + captured
  payment + exact amount) → `paid`. Webhook is the authoritative async path.
- Easebuzz: initiate (hash) → callback (hash verified) → `paid`. No webhook.
- PhonePe: initiate → callback (status + amount verified) → `paid`. No webhook.
- Mock checkout `POST /orders/checkout` is **blocked unless the shop slug is `testing`**
  (403) and stamps `paymentNote: "mock"`. It exists for tests only.
- Webhook: raw body, shop-specific secret, 503 when the secret is missing (fail closed),
  idempotent via `Order.webhookEventId`.

## 8. Refunds and adjustments

- Full refund: vendor cancels a `paid`/`accepted` order (`utils/order-cancel.js`).
- Partial refund: vendor removes lines from a paid/accepted order
  (`utils/order-adjust.js`); at least one line must remain (otherwise cancel).
- Adjustment reason is required (Out of Stock, Preparation Issue, Ingredient Unavailable,
  Kitchen Issue, Other).
- Refunds supported for Razorpay (captured only) and PhonePe; **Easebuzz refunds are not
  implemented** — the refund is recorded as pending for manual processing.
- Single-flight claim on `refundStatus` prevents double refunds; refund amounts use
  `amountChargedPaise`, never the mutable `total`.
- Slot capacity is released on cancellation and when an unpaid checkout passes the 60-minute
  expiry window. Confirmed direct stock is restored exactly once on eligible cancellation
  and removed adjustment lines; completed/collected orders are never restocked.

## 9. Pickup

- Primary: vendor scans the student's signed QR (`utils/qr-pickup.js`,
  `POST /vendor/verify-qr`); replay returns 409.
- Backup: 6-digit OTP (`utils/otp.js`, `POST /vendor/verify`), scoped to the vendor's shop
  and `ready_for_pickup`.
- Neither expires by time; credential validity is the order status. Completion invalidates
  both.
- Forbidden: vendor pickup-confirm buttons, extra pickup states, student-scans-vendor.

## 10. Notifications

- Socket.IO `pending-count` to the vendor's shop room; count = orders with `status: "paid"`.
- Vendor FCM on new paid order; student FCM on `ready_for_pickup` only.
- Service-worker notification click focuses/opens the order.
- Email is used **only** for password reset.

## 11. Invoices

- Custom invoice exists only when the shop has an **active, usable** template version.
- Issuance happens on pickup completion (best effort, after the completion write):
  eligibility → template → atomic shop-scoped number → PDF render → private storage →
  `Invoice` document.
- One invoice per order (unique `order`), idempotent on retry.
- Issued invoices are immutable; `?download=1` serves identical bytes as an attachment.
- Shops without a usable template keep the default order bill in `views/orders/show.ejs`.
- Tax is not computed by default (`taxMode: "none"`); no tax values are fabricated.

## 12. Admin

- Full CRUD over shops, vendors, students, orders and menus.
- Links a vendor to a shop (`resolveAdminVendorShop`, `syncVendorShopLink`).
- Toggles shop active state (disabling closes it), user active state.
- Per-shop payment settings; analytics (revenue, top items, peak hours) via aggregations.
- Menu import for any vendor (Gemini).
- **Not implemented:** audit logging of admin actions.

## 13. Limits and explicit non-goals

- No rate limiting, no email verification, no notification preferences, no health endpoint.
- No multi-vendor shops, no multi-shop carts, no guest checkout.
- No client-side framework; pages are server-rendered.
- Cart is not persisted; session store is in-memory.
