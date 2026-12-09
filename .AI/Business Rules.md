# Business Rules

> Behaviour the application actually implements, verified against source on 2026-12-08
> (revision `e681f46` plus the master reliability work). Planned work is marked
> **Planned**; unimplemented gateway options are marked **Not implemented** and must never be
> described as working.

## 1. Roles

| Role | Created by | Scope |
|---|---|---|
| `student` | Google sign-in or email/password signup, both with emailed-code verification | own cart, own orders, own profile |
| `vendor` | self-signup | one shop, its menu, its orders, its payment settings, its invoices |
| `admin` | seeded only | all shops, vendors, students, orders, menus, analytics |

Role is fixed at signup. Inactive accounts (`isActive: false`) cannot authenticate and
existing sessions are cleared by `attachUser`.

## 2. Authentication

- **Student login** has two options: Google sign-in and the existing email/password form.
  Both rotate the session id before authenticating. Password login never creates or modifies
  an account, and existing hashes are never rebuilt.
- **Student registration has two entry points:** Google, or manual email + password. Google
  verifies the identity; the manual form validates the address and a password of at least 6
  characters (stored only as a bcrypt hash). Both then require a 10-digit mobile number and
  a 6-digit code emailed to the registered address, and the account is created only after
  that code is verified. The role is always assigned server-side as `student`; no request
  field can set it. A manual signup collects no name, so the account starts with the email
  local part.
- The emailed code proves control of the **email**, not the mobile number; `User.phone` stays
  an unverified contact number. No SMS or phone-verification mechanism exists.
- **Account linking:** a first Google sign-in links `User.googleId` (Google's stable `sub`)
  to an existing student with the same verified email, using an atomic conditional update.
  Name, phone, role, password hash, cart, orders and every other field are untouched. If the
  account already has a different Google identity, the link is never replaced; the user is
  told to use email/password. Google sign-in never creates an account.
- **Vendor and admin authentication is unchanged:** Google sign-in refuses those accounts
  (no linking, no role change), and password login/reset behave as before.
- Codes are stored only as a keyed hash, expire in 10 minutes, allow 5 attempts and 5 sends,
  with a 60-second resend cooldown; a verified code is consumed and cannot be replayed.
- Passwords hashed with `bcryptjs` (10 rounds) in `User.passwordHash`.
- Login creates a session (`req.session.userId`); logout destroys it. Temporary OAuth and
  registration state is cleared on completion or cancellation.
- Password reset: email via Resend, SHA-256-hashed token stored with expiry
  (`resetPasswordToken`, `resetPasswordExpires`), single use.
  **Known limitation:** resetting a password does not invalidate existing sessions.
- No global rate limiting — product decision. The registration OTP carries its own
  cooldown, send cap and attempt cap.

## 3. Shops

- `Shop.slug` is unique, generated from the name.
- Two independent flags: `isActive` (admin) and `isOpen` (vendor). A disabled shop cannot
  be opened by its vendor and is not browsable. Pending Orders and Manage Menu share the
  same one-click `isOpen` control; closing never changes existing orders.
- Effective availability is `isActive && isOpen && isWithinOperatingHours` from
  `utils/shop-hours.js#getShopAvailability`. `isOpen` is the vendor's persisted manual
  preference; operating-hour boundaries never write it. A manually open shop closes
  effectively at `closingTime` and becomes available at its next `openingTime`. A manually
  closed or inactive shop stays unavailable when hours open. Hours use IST, are recurring
  daily windows, and overnight windows are supported.
- Vendor Pending Orders and Manage Menu display effective status separately from the manual
  preference. A process-local 30-second synchronizer broadcasts only changed public status;
  room joins/reconnects and PWA resume get a fresh server snapshot. Student shop-list and
  menu status are updated through the separate public `shop-availability:<shopId>` room,
  never the vendor room that carries pending counts. New-order routes still validate
  availability server-side. Closing a shop does not cancel, block acceptance of, or stop
  auto-ready for already-paid/accepted orders.
- Pickup slots (`pickupSlots`: enabled, start/end, duration, capacity, legacy `daysAhead`):
  server-side atomic capacity via `PickupSlotBooking` (`shop + slotStart` unique,
  atomic `$inc`). The lead time is the order's maximum effective preparation time; the
  slot window, hours, capacity and today-only rules are unchanged.
- Discount: food-only percentage (`discount.enabled/percent`), server-applied, single
  rounding to paise.
- Parcel charge: optional flat charge (`parcelChargeEnabled`, `parcelCharge`).
- Order automation is a per-shop, owner-editable setting
  (`orderAutomation.autoReadyAtPickupTime`), **OFF by default** for every existing and new
  shop. Accepted orders snapshot the setting; later changes never rewrite that order. See §9.
- Deleting a shop unlinks its vendor and deletes menu items; orders are preserved with
  embedded item snapshots.

## 4. Menu

- A menu item belongs to exactly one shop; `price > 0`; `foodType` ∈
  veg|egg|non-veg|both|unknown (one taxonomy in `utils/food-type.js`).
- `both` (shown as **Both**) is a distinct classification for an item sold in vegetarian and
  non-vegetarian variants. It is never folded into Veg or Non-Veg: the Veg, Egg and Non-Veg
  filters match only their exact value, and Both has its own filter.
- Vendors and admins choose Veg, Egg, Non-Veg or Both when creating or editing an item. The value is
  stored as `foodType`; a blank value keeps the optional legacy behaviour and stores `unknown`,
  and any other submitted value is rejected server-side. Editing without the field leaves the
  stored classification untouched.
- The menu filter chips (All / Veg / Egg / Non-Veg) read `foodType`. A missing or `unknown` value
  is never inferred from an item's name or category, never matches a classification chip, and
  stays visible under All.
- Variants are embedded `[{label, price}]`; index 0 is the default ("Regular").
  Multi-variant items require an explicit variant at checkout.
- Two availability flags: `manualAvailable` (vendor intent) and derived `available`
  (effective). Effective availability never overrides vendor intent.
- Student menu ordering: every orderable item (available and in stock) is shown before
  every unavailable/out-of-stock item. Each group keeps the menu's existing name order
  (`utils/menu-sort.js`, a stable partition using `isMenuItemOrderable`). Search, category
  and food-type filters only hide rows, and live availability updates re-apply the same
  grouping, so the priority survives both without extra requests.
- Vendor/admin deletion removes an item from connected student menus through
  `menu:item-deleted`; an admin menu reset or shop deletion clears the shop's rows through
  `menu:reset`. Historical order item snapshots remain unchanged.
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
- Preparation time is per item (`prepTimeMinutes`, 1–240 whole minutes, nullable) and stays
  optional. Effective item prep is the item value when set, otherwise the shop's Manage Menu
  `pickupSlots.durationMinutes`; an order's prep is the **maximum** effective value across
  its items (never the sum, never the first item). Order lines snapshot the item value, and
  the pickup lead is recomputed by the backend from DB records — client-submitted prep is
  ignored.
- The student menu shows each item's stored `description` when non-blank (no empty
  container), alongside `~N min prep` only when the item has its own prep time.
- Images: max 5 MB, Cloudinary.
- Admin menu import: upload → split → Gemini vision → preview → confirm
  (`POST /admin/vendors/:vendorId/menu/import/confirm`), guarded by `menuMutationLock`.
- The confirm has two modes. **Import Ready** (default) is unchanged: it writes only rows
  with a name and at least one positive price. **Import All** (`importMode=all`) writes every
  submitted row and returns a server-computed summary instead of a flash. In Import All a
  row without a positive price is stored with price 0 and `available`/`manualAvailable` false
  (never a free purchasable item), a missing/unknown/unrecognised food type stays `unknown`,
  duplicate-flagged rows are imported side by side without merging or overwriting, and a row
  that cannot be stored (e.g. missing name) is reported with its reason. A one-shot session
  claim prevents double insertion, a retry skips rows already written, and a staged preview
  can only be confirmed for the shop it was extracted for.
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
                                                                   │ QR / OTP / vendor manual
                                                                   ▼
                                                               completed
```

- Transitions are **atomic conditional updates** on the previous status.
- `completed` is terminal. QR/OTP verification and the vendor's **Complete Order** action are
  the three ways to reach it; manual completion requires `ready_for_pickup` and the owning
  shop, stamps `collectedAt` on the server and records `pickupMethod: "manual"`. It is
  replay-safe and reuses the same inventory completion and invoice issuance as verified
  pickup; the OTP/QR credential stays stored but is no longer usable.
- Automatic readiness never accepts an order: only an already-`accepted` order whose
  acceptance-time snapshot is true and whose persisted `pickupTime` is a BSON Date at or
  before now becomes `ready_for_pickup`. The snapshot is true only when the shop setting was
  on and a valid pickup Date existed at acceptance; a missing/invalid time is manual-only.
  Later shop-setting changes never rewrite existing snapshots. Accepted-order cards show
  `AUTO-READY AT PICKUP` or `MANUAL READY ONLY` from that persisted eligibility snapshot. The
  vendor can always mark an accepted order ready early. The unchanged durable sweep runs at
  boot and every 30 seconds; overdue orders catch up after downtime, and the atomic transition
  is the claim, so concurrent instances produce exactly one transition and one ready dispatch.
  Non-idle sweep logs include timestamp, process id, duration and scanned/ready/conflict/failure
  counts; normal empty sweeps stay quiet.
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
- **A retry pays the existing order.** A failed attempt keeps the FlashFoods order and its
  pickup slot; the customer retries the *same* Razorpay order (new payment id) and a capture
  confirms that same order exactly once. A retry never creates a second order, slot or stock
  hold, and it is refused once a payment is captured or in flight.
- **A failed payment attempt is not a failed order.** `payment.failed` records the attempt
  (payment id, error, event id) and leaves the order `pending_payment` with its pickup slot
  and stock untouched, so a retry on the same Razorpay order id can still confirm it. The order
  leaves `pending_payment` only through a confirmed capture or the 60-minute expiry sweep.
- **A captured payment is never lost.** It must end in a confirmed order visible to the
  vendor, or in a tracked refund/recovery record. Browser verification, webhook and
  reconciliation all share one confirmation service and are idempotent together.
- Late capture on an order cancelled as `payment_expired`: the order is recovered when the
  pickup time is at most **30 minutes** past and stock/pickup capacity still allow it;
  otherwise the captured amount is refunded and the refund reference persisted. Any other
  cancellation (e.g. vendor) is a tracked manual-review case, never an automatic refund.
- An unpaid order is only cancelled by the 60-minute expiry sweep after the gateway confirms
  there is no captured payment; an unreachable/ambiguous gateway holds the order instead.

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

- **Complete Order** is the primary vendor action for a `ready_for_pickup` order. It is
  scoped to the owning shop, atomic and server-stamped (`pickupMethod: "manual"`), and never
  bypasses the `ready_for_pickup` precondition or a cancellation.
- Optional alternatives are **Verify OTP** (`utils/otp.js`, `POST /vendor/verify`) and
  **Scan QR** (`utils/qr-pickup.js`, `POST /vendor/verify-qr`). One always-visible global
  Pickup Verification panel above the pending cards contains the ready count, six-digit OTP
  input and both actions; cards do not duplicate those controls. OTP remains server-authoritative
  and is not included in the pending-order polling payload. The details page retains the same
  primary Complete Order action with OTP as a secondary option.
- Verification UI lives on **Pending Orders** and ready-order details; there is no dedicated
  Verify Pickup page, and `GET /vendor/verify` returns 404.
- Neither QR nor OTP expires by time; credential validity is the order status. Completion
  invalidates both.
- Forbidden: extra pickup states, student-scans-vendor, bypassing `ready_for_pickup`.

## 10. Notifications

- Socket.IO `pending-count` to the vendor's shop room; count = orders with `status: "paid"`.
- Vendor FCM on new paid order; student FCM on `ready_for_pickup` only, from the one atomic
  transition that reached it (manual vendor action or automatic sweep).
- Service-worker notification click focuses/opens the order.
- Email is used for password reset and registration verification codes.

## 11. Invoices

- Custom invoice exists only when the shop has an **active, usable** template version.
- **Vendors generate bills.** The vendor action on Completed Orders (and the completed order
  details page) calls `GET /vendor/orders/:id/invoice`: it generates if missing and reuses an
  existing invoice. Students have no generation control.
- Issuance also happens automatically on pickup completion (best effort, after the completion
  write): eligibility → template → atomic shop-scoped number → PDF render → private storage →
  `Invoice` document. This covers QR, OTP and vendor manual completion alike. Automatic
  issuance is still vendor-triggered (the vendor performs pickup or confirms collection).
- Eligibility for generation is not merely `completed`: `collectedAt` must exist, payment
  evidence must exist (`amountChargedPaise > 0` or `paymentNote === "mock"`), the persisted
  total must be positive, and the shop's template must be active and usable.
- **Student access is read-only.** `GET /orders/:id/invoice` serves an already-issued invoice
  for the student's own order only; it never creates one. Without an invoice the student sees
  "Your invoice is not available yet. Please contact the canteen."
- Vendor generation is scoped to the vendor's shop; another shop's order is treated as not
  found. One invoice per order (unique `order`), idempotent on retry.
- Issued invoices are immutable; `?download=1` serves identical bytes as an attachment on both
  the student and vendor routes.
- Shops without a usable template keep the default order bill in `views/orders/show.ejs`.
- **GST is fixed and inclusive.** The persisted order total is the GST-inclusive payable.
  When the template maps CGST and/or SGST, the invoice shows a 5% breakdown (CGST 2.5% +
  SGST 2.5%): `taxable = round(total / 1.05)`, `totalGST = total − taxable`,
  `CGST = round(totalGST / 2)`, `SGST = totalGST − CGST`. The mapped **Subtotal shows the
  taxable value**, Total stays the order total, and the components always sum to the total to
  the paisa. Templates without tax fields show no tax. Vendor-configured rates are ignored.

## 12. Admin

- Full CRUD over shops, vendors, students, orders and menus.
- Links a vendor to a shop (`resolveAdminVendorShop`, `syncVendorShopLink`).
- Toggles shop active state (disabling closes it), user active state.
- Per-shop payment settings; analytics (revenue, top items, peak hours) via aggregations.
- Menu import for any vendor (Gemini).
- **Not implemented:** audit logging of admin actions.

## 13. Limits and explicit non-goals

- No global rate limiting (product decision), no notification preferences, no health endpoint.
- No SMS, no phone-number verification; student email verification exists through the
  registration flow (Google or email/password), and legacy password accounts remain
  unverified.
- No multi-vendor shops, no multi-shop carts, no guest checkout.
- No client-side framework; pages are server-rendered.
- Cart is not persisted; session store is in-memory.
