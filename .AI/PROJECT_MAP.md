# PROJECT_MAP — where things live (verified 2026-12-10 from source)

> Generated from repository inspection. If this file and the source disagree,
> the source wins. Refresh with `node scripts/orchestrator.mjs scan`.

## Entry points

- `server.js` — middleware chain, router mounts, boot (DB → listen → sockets → sweeps)
- `seed.js` — destructive seed script (never run against shared/prod data)
- `scripts/orchestrator.mjs` — project orchestrator CLI (`node scripts/orchestrator.mjs --help`)
- `build-scripts/` — version/SW generation, pdf.js + liquid-gl vendoring

## Models (`models/`) — Mongoose, MongoDB is the only datastore

`User` `OtpChallenge` `Shop` `MenuItem` `Order` `InventoryReset`
`PickupSlotBooking` `FcmToken` `Invoice` `InvoiceCounter` `InvoiceTemplate`

Key indexes: `Order {shop,status}`, `{status,createdAt}` (analytics scan),
`{status, orderAutomation.autoReadyAtPickupTime, pickupTime}` (auto-ready sweep).

## Routes (`routes/`) — routers are the controllers

| Mount | File | Guards |
|---|---|---|
| `/` | `auth.js` | public; `requireDb` on writes; Google OAuth + OTP registration |
| `/api/auth` | `api/authMe.js` | none (returns null user) |
| `/` | `shops.js` / `menu.js` | catalog; vendor guards for writes |
| `/` | `cart.js` / `orders.js` | student guards; invoice download enforces `order.customer` |
| `/` | `vendor.js` / `vendor-inventory.js` / `billing.js` / `vendor-profile.js` | `requireDb, requireAuth, requireVendor[, requireVendorShop]` |
| `/admin` | `admin.js` (~2.3k lines) | `requireDb, requireAuth, requireAdmin` |
| `/` | `webhooks.js` | `express.raw` + `requireDb`, no session (signature-verified) |
| `/api/fcm` | `api/fcm.js` | vendor + student token routes |

Analytics endpoints: `GET /vendor/profile` (SSR + month snapshot),
`GET /vendor/profile/analytics?range=today|week|month|custom&startDate&endDate` (JSON, shop derived from session).

## Services (`utils/`) — reusable domain logic

Money/math: `money.js` (paise) `order-math.js` `pricing.js` `discount.js` ·
orders: `order-cancel.js` `order-adjust.js` `order-readiness.js` `prep-time.js`
`pickup-slots.js` `qr-pickup.js` `otp.js` · stock: `inventory.js`
`inventory-reset.js` `menu-reset.js` · payments: `razorpay-gateway.js`
`payment-confirmation.js` (idempotent pending→paid) `payment-reconciliation.js`
(sweep) `payment-verification.js` `payment-log.js` `webhook-signature.js` ·
analytics: `vendor-analytics.js` (IST ranges, summary/best-seller/periods
pipelines, profile validation) + `admin.js` (IST helpers) · shops:
`shop-hours.js` `shop-availability.js` · comms: `notification-dispatch.js`
`email.js` · invoices: `invoice/` (mapping, data/snapshot, numbering, renderer,
storage, header-measure).

## Middleware / config / realtime

`middleware/`: `auth.js` (`attachUser requireAuth requireStudent requireVendor
requireVendorShop requireAdmin`) `requireDb.js` `csrfOriginProtection.js`
`csrfConfig.js` `upload.js` (Cloudinary) `billingUpload.js` ·
`config/`: `db.js` `session.js` (Mongo store, 7-day rolling) `razorpay.js`
`phonepe.js` `easebuzz.js` `cloudinary.js` `firebase-admin.js` ·
`socket/index.js`: `shop:<id>` vendor rooms, `shop-availability:<id>` public
rooms, `menu:<id>` snapshots; no socket auth (documented constraint).

## Views / client (`views/`, `public/`)

EJS SSR: `vendor/` (profile, pending/completed orders, inventory, menu,
billing-template, payment-settings) `admin/` `auth/` `shops/` `cart/`
`orders/` `profile/` `partials/` (menu-manager, menu-table, shop-status-toggle).
Client: plain scripts in `public/js/` (no bundler); invoice editor
`billing-template-editor.js`; PWA via `public/sw.template.js`.

## Tests (`tests/`)

`unit/` — `node --test` (52 files; isolated Mongo + Chromium in-file) ·
`e2e/`, `mobile/`, `instrumentation/` — Playwright (4 configs; default config
can touch a real DB if `MONGO_URI` points at one — see `Security.md`).
Master gate: `npm test` / `npm run test:unit`.
