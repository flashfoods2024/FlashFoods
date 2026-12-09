# Reference — Database

> Verified 2026-12-08 against `models/*.js` and `config/db.js`.

## 1. Connection

- `config/db.js` connects with Mongoose. It resolves `MONGODB_URI` first, then `MONGO_URI`;
  it reports which variable was selected, warns when both are set and differ, and refuses
  a localhost fallback in production. Startup **exits** on connection failure.
- `middleware/requireDb.js` blocks DB-dependent routes when the connection is down.
- Tests use `mongodb-memory-server-core` (in-memory, isolated).

## 2. Models

### `User` — `models/User.js`
`name`, `email` (unique), `passwordHash` (required unless `googleId` is set), `phone`,
`role: student|vendor|admin`, `shop` → `Shop` (vendors), `isActive`, `disabledAt`,
`resetPasswordToken`, `resetPasswordExpires`, `googleId` (Google `sub`, unique + sparse).
Inactive users cannot authenticate. A Google-registered student has no `passwordHash` and
signs in with Google only; `googleId` is never set on vendor or admin accounts.

### `OtpChallenge` — `models/OtpChallenge.js`
Transient registration challenge, one document per (`purpose`, `email`) under a unique
index: `purpose: student-registration`, `email`, `googleId`, `name`, `phone`, `otpHash`
(HMAC-SHA256 — never plaintext), `attempts`, `sendCount`, `lastSentAt`, `expiresAt`
(TTL index), `consumedAt`. Holds the verified Google identity and entered phone until the
emailed code is verified; the account is created from these server-side values and the
challenge is consumed atomically.

### `Shop` — `models/Shop.js`
`name`, `slug` (unique), `vendor` → `User`, `isActive` (admin), `isOpen` (vendor),
`manualOverrideAt` (IST day of last toggle; previous-day overrides expire),
`openingTime`/`closingTime`, `paymentGateway: razorpay|easebuzz|phonepe|paytm|bharatpe`,
`paymentConfigured`, `paymentSettings.{razorpay,easebuzz,phonepe}` (embedded secrets),
`pickupSlots { enabled, startTime, endTime, durationMinutes, capacity, daysAhead }`,
`discount { enabled, percent }`, `parcelChargeEnabled`, `parcelCharge`,
`orderAutomation { autoReadyAtPickupTime }` (default `false`; new shops get false and legacy
documents read false without a backfill).
`pickupSlots.durationMinutes` is both the slot width and the fallback preparation time;
`MenuItem.prepTimeMinutes` overrides it per item.

### `MenuItem` — `models/MenuItem.js`
`shop` → `Shop`, `name`, `description`, `price`, `foodType`, `category`, `imageUrl`,
`variants [{ label, price }]`, `manualAvailable` (vendor intent), `available` (effective),
`inventoryEnabled`, `inventoryStock` (direct remaining quantity), `prepTimeMinutes`
(1–240 whole minutes or null), deprecated `inventoryReserved`.

### `Order` — `models/Order.js`
`customer` → `User`, `shop` → `Shop`, embedded `items[]` snapshot
(`name`, `price`, `quantity`, `variantId/Name/Price`, `prepTimeMinutes`, `status`, `lineTotal`), `total`,
`orderType`, `parcelCharge`, `status: pending_payment|paid|accepted|ready_for_pickup|completed|cancelled`,
`pickupOtp`, `pickupTime`, `pickupMethod: qr|otp|manual`, `collectedAt`,
`orderAutomation { autoReadyAtPickupTime }` (acceptance-time eligibility snapshot; true only
when the shop setting is on and a valid `pickupTime` Date exists; the order's own `pickupTime`
is the only schedule),
`razorpayOrderId`, `razorpayPaymentId`, `gatewayTxnId`, `webhookEventId` (idempotency),
`amountChargedPaise`, `paymentNote`, `transactionId`, `refundStatus`, `refundId`,
`refundAmountPaise`, adjustment fields (`adjustedAt`, `originalTotal`,
`refundedItems[]`), deprecated `inventoryReservation { status, items[] }`, active
`inventoryDeduction { status, items[], deductedAt, restoredAt }`.

### `PickupSlotBooking` — `models/PickupSlotBooking.js`
`shop` + `slotStart` (unique compound), `booked`. Atomic `$inc` enforces capacity.

### `FcmToken` — `models/FcmToken.js`
`vendorId` xor `customerId`, `token` (unique), `lastSeenAt`, `failCount`,
90-day TTL index.

### `Invoice` — `models/Invoice.js`
`order` (unique), `shop`, `customer`, `number` (unique), `snapshot`, `storageKey`,
`outputSha256`, `events[]`. Hooks reject updates that would alter an issued invoice.

### `InvoiceCounter` — `models/InvoiceCounter.js`
`shop` (unique), `seq`. Atomic `$inc` for shop-scoped numbering.

### `InvoiceTemplate` — `models/InvoiceTemplate.js`
`shop` (unique), `versions[] { versionId, status, mapping, sha256, originalFileKey,
archivedAt }`, `currentVersionId`.

## 3. Relationships

```
User(admin) ──┐
User(vendor) ─┴─► Shop ──► MenuItem
Shop ──► Order ◄── User(student)
Shop ──► PickupSlotBooking
Shop ──► InvoiceCounter
Order ──► Invoice ◄── Shop
User ──► FcmToken
OtpChallenge ──► User(student)
Shop ──► InvoiceTemplate
```

## 4. Rules

- Orders store **snapshots**; menu edits never rewrite history.
- Money fields are integers in paise (`total`, `amountChargedPaise`, `refundAmountPaise`).
- State transitions and counters are atomic conditional updates — never read-then-write.
- The automatic-readiness sweep uses `Order` index
  `{ status: 1, "orderAutomation.autoReadyAtPickupTime": 1, pickupTime: 1 }`; the atomic
  `accepted → ready_for_pickup` update is the claim.
- Deleting a shop deletes its menu items; orders survive with snapshots.
- Issued invoices are immutable; never renumber or overwrite.
- Secrets (`paymentSettings`) are plaintext in the document; never expose or log them.

## 5. Migrations

No migration framework. One-off scripts live in `scripts/` (e.g.
`migrate-menu-prices.js`) and connect through `config/db.js`. They are **not** safe to run
against unverified environments. `seed.js` deletes documents and is destructive.
