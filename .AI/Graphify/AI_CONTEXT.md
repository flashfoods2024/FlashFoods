# FlashFoods — AI Context

> Persistent architectural context for AI coding sessions.
> **Generated:** 2026-11-03 · **Revision:** `7ce7d00a284ec5834e2d158561c9bc6201b4c967` (main)
> **Companion graph:** `graphify-out/graph.json` (1551 nodes, 3899 links, 102 communities) · **Index:** [`AI_CONTEXT_INDEX.md`](AI_CONTEXT_INDEX.md)
>
> Every claim below was checked against source at the revision above. Documentation drift is confined to
> `.AI/Reports/Archive/` (historical evidence) — prefer the code (see §15).

---

## 1. Project overview

FlashFoods (`package.json` name `smart-college-canteen`) is a college-canteen pre-ordering web app: students browse canteens, pay online, and collect with a 6-digit OTP or signed QR; vendors manage menu, stock, orders and refunds; admins manage shops, vendors, students, menus, analytics and per-shop payment credentials. A server-rendered monolith — no separate API service, no SPA, no client build step.

## 2. Technology stack

| Layer | Technology |
|---|---|
| Runtime | Node.js, ES Modules (`"type": "module"`) |
| HTTP | Express 5 (`helmet`, `connect-flash`, `express-session`) |
| Data | MongoDB + Mongoose 8 (`config/db.js`) |
| Views | EJS 5, server-side rendering (`views/`) |
| Realtime | Socket.IO 4 (`socket/index.js`) |
| Auth | `express-session` cookie + `bcryptjs` hashes (`models/User.js`) |
| Uploads | `multer` + Cloudinary (`middleware/upload.js`, `config/cloudinary.js`) |
| Payments | Razorpay, PhonePe, Easebuzz (`config/*.js`) |
| Push | Firebase Admin / FCM (`config/firebase-admin.js`, `utils/notification-dispatch.js`) |
| Email | Resend (`utils/email.js`) |
| AI | Google Gemini vision for menu import (`menu-import/vision.js`) |
| PDF | `pdf-lib` + `pdfjs-dist` invoice engine (`utils/invoice/`) |
| Tests | `node --test` (unit) + Playwright (e2e) |

## 3. Architecture overview

Monolith with **no controllers layer**: route modules under `routes/` act as controllers, `utils/` holds business services, `models/` the data layer, `views/` presentation, `middleware/` cross-cutting guards.

`server.js` startup order (order matters — do not reshuffle):

1. `dotenv.config()`, process-level `unhandledRejection` / `uncaughtException` handlers.
2. `app.set("trust proxy", 1)`; `helmet({contentSecurityPolicy:false})` — **no rate limiting by product policy** (explicit comment in `server.js`).
3. PWA endpoints `/sw.js`, `/firebase-messaging-sw.js` (inject Firebase config placeholders, `no-cache`), `/version.json`.
4. `express.static(public)`.
5. **`webhooksRouter` mounted before `express.json()`** so the Razorpay route's `express.raw()` sees unparsed bytes.
6. `urlencoded` → `json` → `csrfOriginProtection` (`middleware/csrfOriginProtection.js`).
7. Session (fatal exit if `SESSION_SECRET` unset in production) → `flash()` → `attachUser`.
8. `res.locals` middleware: `currentPath`, `currentUser`, `vendorShop`, `cartCount`, `flash`, `env.RAZORPAY_KEY_ID`, `firebaseConfig`, `appVersion`, `assetVersion`, time helpers.
9. Routers (§7) → global error handler (JSON for `/api/*`, else flash + redirect).
10. `connectDb()` (exits on failure) → `app.listen` → `initSocket(server)` → `pruneStaleTokens()` at boot and every 24 h (`unref`).

## 4. Directory map

| Path | Contents |
|---|---|
| `server.js` | Entry point: middleware chain, route mounting, socket + DB boot |
| `routes/` | Express routers (controllers). `routes/api/*` = JSON endpoints |
| `models/` | Mongoose schemas (9 models) |
| `middleware/` | `middleware/auth.js` (guards), `middleware/requireDb.js`, `middleware/csrfOriginProtection.js`, `middleware/csrfConfig.js`, `middleware/upload.js`, `middleware/billingUpload.js` |
| `utils/` | Business services: money, inventory, orders, slots, QR/OTP, payments, notifications, analytics |
| `utils/invoice/` | Invoice template engine + PDF rendering/storage (14 modules) |
| `views/` | EJS: `admin/`, `vendor/`, `auth/`, `shops/`, `cart/`, `orders/`, `profile/`, `partials/` |
| `public/` | Served statically: `js/`, `css/`, `icons/`, `manifest.json`, `sw.template.js`, `firebase-messaging-sw.js`, vendored libs |
| `menu-import/` | Gemini menu-import pipeline (upload → split → vision → preview → store) |
| `config/` | `db`, `razorpay`, `phonepe`, `easebuzz`, `cloudinary`, `firebase-admin` |
| `socket/` | `socket/index.js` — Socket.IO init + pending-count helpers |
| `tests/` | `unit/` (node:test, 35 files), `e2e/`, `mobile/`, `instrumentation/` |
| `build-scripts/` | `build-scripts/generate-version.js` (writes `public/version.json` + `public/sw.js` from template), vendoring scripts |
| `seed.js` | Demo data seeding |

## 5. Application entry points

| Entry | File | Notes |
|---|---|---|
| Server | `server.js` | `npm start` / `npm run dev` (nodemon) |
| Seed | `seed.js` | `npm run seed` |
| Version + SW build | `build-scripts/generate-version.js` | runs on `prestart`/`predev`/`postinstall`; writes `public/version.json`, `public/sw.js` |
| Unit tests | `tests/unit/**/*.test.js` | `npm test` |
| E2E | `playwright*.config.js` | `npm run test:e2e[:vendor-profile\|:billing\|:invoice-view]` |

## 6. Database model relationships

| Model / file | Key fields & refs |
|---|---|
| `User` (`models/User.js`) | `role: student\|vendor\|admin`, `shop → Shop`, `isActive`, `disabledAt`, `resetPasswordToken/Expires`, unique `email` |
| `Shop` (`models/Shop.js`) | `slug` unique, `vendor → User`, `paymentGateway: razorpay\|easebuzz\|phonepe\|paytm\|bharatpe`, `paymentConfigured`, embedded `paymentSettings` (razorpay/easebuzz/phonepe), `isOpen`, `openingTime`/`closingTime`, `pickupSlots{enabled,startTime,endTime,durationMinutes,capacity,daysAhead}`, `discount{enabled,percent}`, `parcelChargeEnabled`/`parcelCharge`, `isActive` |
| `MenuItem` (`models/MenuItem.js`) | `shop → Shop`, `price`, `available` (effective) vs `manualAvailable` (vendor intent), `inventoryEnabled`/`inventoryStock` (direct remaining quantity), deprecated `inventoryReserved`, embedded `variants[{label,price}]`, `foodType` |
| `Order` (`models/Order.js`) | `customer → User`, `shop → Shop`, embedded `items[]` (snapshot `name/price/quantity/status/variant*`), `status` enum, `pickupOtp`, `pickupTime`, `pickupMethod: qr\|otp`, `razorpayOrderId`/`razorpayPaymentId`/`gatewayTxnId`, `webhookEventId` (idempotency), `amountChargedPaise`, `refundStatus`/`refundId`, adjustment fields, active `inventoryDeduction{status,items[],deductedAt,restoredAt}`, deprecated `inventoryReservation` |
| `PickupSlotBooking` (`models/PickupSlotBooking.js`) | `shop` + `slotStart` unique; `booked` counter (atomic capacity) |
| `FcmToken` (`models/FcmToken.js`) | `vendorId` **xor** `customerId`, unique `token`, `lastSeenAt`, `failCount`; 90-day TTL index |
| `Invoice` (`models/Invoice.js`) | `order` unique, `shop`, `customer`, `number` unique, `snapshot`, `storageKey`, `outputSha256`, `events[]`; pre-save/update hooks make issued invoices immutable |
| `InvoiceCounter` (`models/InvoiceCounter.js`) | `shop` unique, `seq` — atomic `$inc` numbering |
| `InvoiceTemplate` (`models/InvoiceTemplate.js`) | `shop` unique, `versions[]` (`status: uploaded→configured→previewed→active→superseded→archived`, `mapping`, `sha256`) |

Graph edges: `Order → User/Shop`, `MenuItem → Shop`, `Shop → User`, `Invoice → Order/Shop/User`, `FcmToken → User`.

## 7. Critical API route map

| Mount | Router | Notable endpoints (middleware chain) |
|---|---|---|
| `/` | `routes/auth.js` | `GET/POST /signup`, `/login`, `/forgot-password`, `/reset-password/:token`, `POST /logout` (`requireDb` on writes) |
| `/api/auth` | `routes/api/authMe.js` | `GET /me` (no guard) |
| `/` | `routes/shops.js` | `GET /shops`, `GET /shops/:slug` (`requireDb`) |
| `/` | `routes/cart.js` | `GET /cart`, `POST /cart/add`, `/cart/variant`, `/cart/line`, `/cart/clear` (`requireDb, requireAuth, requireStudent`) |
| `/` | `routes/orders.js` | `POST /create-razorpay-order`, `/verify-payment`, `/easebuzz/initiate`, `/easebuzz/callback`, `/phonepe/initiate`, `ALL /phonepe/callback`, `POST /orders/checkout` (mock), `GET /orders`, `/api/orders/:id/status`, `/orders/:id`, `/orders/:id/invoice` (student guards) |
| `/` | `routes/menu.js` | `PATCH /menu/:id/toggle` (vendor guards) |
| `/` | `routes/vendor.js` | 26 routes: `GET /vendor/menu`, `POST /vendor/menu`, `PATCH /vendor/menu/:id[/inventory]`, `DELETE`, `POST /vendor/shop/{toggle,hours,pickup-slots,discount}`, `GET /vendor/orders/pending[.json]`, `POST /vendor/orders/:id/{accept,ready,cancel,adjust,toggle-parcel,mark-reminder-sent}`, `GET /vendor/{order-details,completed,adjust}`, `POST /vendor/verify`, `/vendor/verify-qr`, `GET|POST /vendor/payment/settings` (`requireDb, requireAuth, requireVendor,[requireVendorShop]`) |
| `/` | `routes/billing.js` | `GET|POST /vendor/menu/billing-template[...]`, `GET /vendor/orders/:id/invoice` (`requireVendor, requireVendorShop`) |
| `/api/fcm` | `routes/api/fcm.js` | `POST /register|/unregister` (vendor), `/student/register|/student/unregister` (student) |
| `/admin` | `routes/admin.js` | 40 routes; `adminRouter.use(requireDb, requireAuth, requireAdmin)`; shops/vendors/students/orders CRUD, `POST /shops/:id/payment-settings`, `/vendors/:vendorId/menu*` (+ `/menu/import`, `/menu/import/confirm`), `GET /analytics`, `/analytics/data` |
| `/` | `routes/vendor-profile.js` | `GET /vendor/profile`, `/vendor/profile/analytics`, `POST /vendor/profile` |
| `/` | `routes/profile.js` | `GET /profile`, `POST /profile/phone` (student) |
| `/` | `routes/webhooks.js` | `POST /webhooks/razorpay` — mounted **before** body parsers; `express.raw` + `requireDb` |

## 8. Business workflow summaries

| # | Workflow | Execution path (files → key exports) |
|---|---|---|
| A | Student auth | `routes/auth.js` (bcrypt hash, session `userId`) → `models/User.js`; reset mail via `utils/email.js#sendPasswordResetEmail`; views `auth/*` |
| B | Vendor authz | login sets session; `middleware/auth.js#requireVendor/requireVendorShop/requireAdmin`; admin links vendor↔shop via `resolveAdminVendorShop` + `syncVendorShopLink` (`routes/admin.js`) |
| C | Browse/menu | `routes/shops.js` → `utils/shop-hours.js#getShopAvailability/isShopAvailable` + `utils/inventory.js#decorateMenuItem` → `views/shops/{index,menu}` + `views/partials/menu-table` + `public/js/menu-table.js` |
| D | Cart → order | `routes/cart.js` (session cart, one shop per cart, qty 1–99, direct-stock pre-check) → `routes/orders.js#buildOrderItemsFromCart` (server-authoritative paise total) → `utils/pickup-slots.js#reservePickupSlot` → `utils/inventory.js#createOrderWithInventory` → `models/Order` (`pending_payment`, no stock mutation) |
| E | Payment initiation/verification | `routes/orders.js`: Razorpay order create → `config/razorpay.js#createRazorpayFromShop`; `/verify-payment` verifies signature + `utils/payment-verification.js#verifyRazorpayCapturedPayment` (amount in paise, fail-closed); Easebuzz initiate/callback (`config/easebuzz.js` hash); PhonePe initiate/callback + `verifyPhonePeCompletedPayment` |
| F | Webhook | `routes/webhooks.js`: raw body → `config/razorpay.js#resolveWebhookSecret` (fail-closed 503) → `utils/webhook-signature.js#verifyRazorpayWebhook` → `payment.captured` ⇒ `confirmOrderWithInventory` (direct stock + deduction ledger) + `emitPendingCount` + `dispatchNewOrderNotification`; `payment.failed` ⇒ failed attempt appended to `Order.paymentAttempts` (order stays `pending_payment`, slot held, still payable) |
| G | Vendor order mgmt | `routes/vendor.js`: `getPendingOrders` aggregation (pickup-time priority) for HTML + JSON polling (5 s client poll); accept/ready atomic `findOneAndUpdate` guarded by prior status |
| H | Status transitions | `pending_payment → paid` (verify/webhook/mock) → `accepted` (vendor accept) → `ready_for_pickup` (vendor ready + student FCM) → `completed` (pickup) ; `paid → cancelled` (refund) ; `pending_payment → cancelled` (failure/timeout) |
| I | Cancel/refund | `utils/order-cancel.js#cancelOrderPaid` (single-flight `refundStatus: none→pending` claim, no auto-retry) and `utils/order-adjust.js#adjustOrderPaid` (partial refund, `adjustedAt` claim) → gateway refunds in `routes/vendor.js` (`refundViaRazorpay`, `refundViaPhonePe`, partial variants) → `releaseSlot` + idempotent direct-stock restore |
| J | Menu import/edit/availability | Admin: `routes/admin.js` `/vendors/:vendorId/menu/import` → `menu-import/upload.js` → `importer.js#stageImport` → `vision.js#extractMenu` (Gemini) → preview → `POST /menu/import/confirm` (`menuMutationLock`, `MenuItem.insertMany`); edits/toggles via `routes/vendor.js` + `routes/menu.js`; reset via `utils/menu-reset.js#resetVendorMenu`; shared UI `views/partials/menu-manager.ejs` |
| K | Inventory | `utils/inventory.js`: `createOrderWithInventory` (pending only), `confirmOrderWithInventory` (atomic direct deduction), `restoreInventoryForOrder`, `releaseRemovedInventoryForOrder`, `completeOrderWithInventory` (pickup state only), `updateMenuItemInventory`, `validateInventoryUpdate`; quantity = `inventoryStock`; effective `available` never overrides `manualAvailable` |
| L | Admin vendor mgmt | `routes/admin.js`: vendors CRUD, `resolveAdminVendorShop`, `syncVendorShopLink`, shop toggle/delete, payment settings, analytics (`utils/vendor-analytics.js`, `utils/admin.js` date buckets) |
| M | Invoices | Pickup success → `routes/vendor.js#issueInvoiceBestEffort` → `utils/invoice/invoice-resolver.js#ensureInvoiceForOrder` (eligibility → template → `utils/invoice/invoice-number.js#allocateInvoiceNumber` → `invoice-generator.js#generateInvoicePdf` → `storage.js#putFile` → `models/Invoice`); download `GET /orders/:id/invoice` |
| N | Notifications | `socket/index.js` pending-count; `utils/notification-dispatch.js#dispatchNewOrderNotification` (vendor tokens) / `#dispatchOrderReadyNotification` (student tokens); token lifecycle `FcmToken` + `pruneStaleTokens`; client `public/js/{notification-manager,firebase-client}.js` |
| O | PWA | `public/manifest.json`; `public/sw.template.js` → `public/sw.js` (build id injected by `build-scripts/generate-version.js`; Firebase config injected per-request by `server.js`); `public/js/update-manager.js` registers SW, offers `SKIP_WAITING` + reload banner |

## 9. Authentication & security architecture

- **Session**: `express-session` with the default in-memory store, cookie `httpOnly`, `sameSite: "lax"`, `secure` in production, `trust proxy 1`. Startup **exits** if `NODE_ENV=production` without `SESSION_SECRET`.
- **Guards** (`middleware/auth.js`): `attachUser` (loads `req.user`, inactive/missing user clears session), `requireAuth`, `requireVendor`, `requireStudent`, `requireAdmin`, `requireVendorShop` (sets `req.vendorShopId`, `req.vendorShopIdStr`), `resolveAdminVendorShop` (admin acting on a vendor's shop). `requireDb` (`middleware/requireDb.js`) redirects when Mongo is down.
- **Authorization is role-middleware based, not object-level**: ownership is enforced inline (e.g. `String(order.shop) !== req.vendorShopIdStr`, `order.customer !== session.userId`).
- **CSRF**: `csrfOriginProtection` — Origin/Referer allowlist for POST/PUT/PATCH/DELETE, configured in `middleware/csrfConfig.js`; payment-gateway postbacks are exempt and authenticity-gated by their own hashes.
- **Webhooks**: signature verified with the shop-specific secret; missing secret ⇒ 503 (fail closed). `utils/payment-verification.js` likewise fails closed on amount/currency/order mismatch.
- **Passwords**: `bcryptjs` hashes in `User.passwordHash`; password reset via Resend email + time-limited token.

## 10. Payment architecture

- **Per-shop credentials** live in `Shop.paymentSettings` (`razorpay.keyId/keySecret/webhookSecret`, `easebuzz.merchantKey/salt/env`, `phonepe.clientId/clientSecret/clientVersion/env`). `config/razorpay.js#createRazorpayFromShop` uses shop credentials when `paymentConfigured`, else falls back to platform env vars.
- **Amounts are integer paise** (`utils/money.js#toPaise/fromPaise`), computed server-side in `routes/orders.js#buildOrderItemsFromCart` (food total − discount + parcel). Client amounts are ignored.
- **Webhook idempotency** uses `Order.webhookEventId` inside the atomic status claim; duplicate deliveries ack 200.
- **Refunds** exist for Razorpay (captured payments only) and PhonePe; Easebuzz throws "Refunds not supported". Refund amounts use `amountChargedPaise`, never mutable `total`.
- **Mock checkout** `POST /orders/checkout` is hard-blocked unless `shop.slug === "testing"` (403) and marks orders `paymentNote: "mock"`.

## 11. Frontend architecture

- EJS SSR only; no client framework or bundler. Client code is plain `<script>`/ES modules in `public/js`.
- Layout partials: `views/partials/header.ejs` (includes `views/partials/page-background.ejs` + `views/partials/vendor-nav.ejs`, and globally loads `public/js/firebase-client.js`, `public/js/notification-manager.js`, `public/js/update-manager.js`), `views/partials/footer.ejs` (`views/partials/student-glass.ejs` + `views/partials/update-banner.ejs`), `views/partials/student-bottomnav.ejs`; admin uses `views/admin/partials/layout-start.ejs`/`layout-end.ejs` + `sidebar.ejs`.
- Reused menu UI: `views/partials/menu-manager.ejs` + `views/partials/menu-table.ejs` render the vendor menu (`views/vendor/menu.ejs`) and the admin vendor menu (`views/admin/vendors/menu.ejs`); `public/js/menu-table.js` handles client filtering/search.
- `res.locals` injects user, cart count, flash, Firebase config, `appVersion`/`assetVersion` (cache-busting `?v=`).
- Invoice template editor: `public/js/billing-template-editor.js` (≈1.9k lines), driven by `routes/billing.js`, backed by `utils/invoice/mapping.js` + `utils/invoice/template-service.js`.

## 12. Real-time & notification architecture

- **Socket.IO** (`socket/index.js`): `initSocket(server)`; event `vendor:join(shopId)` joins room `shop:<shopId>` and emits `pending-count`; `emitPendingCount(shopId)` broadcasts to that room; `countPendingOrders` = orders with `status: "paid"`. Student menu pages join `menu:<shopId>`, receive a reconnect snapshot and receive `menu:availability` after vendor inventory/manual availability changes and confirmed-order direct stock deductions/restores. Emit sites: `routes/orders.js` (4), `routes/vendor.js` (3), `routes/webhooks.js` (1), `utils/inventory.js` (dynamic broadcast).
- **Client** (`public/js/notification-manager.js`): connects, emits `vendor:join`, listens `pending-count` → updates tab title and rings `/audio/ringing_sound.mp3` while count > 0.
- **FCM**: vendor tokens get "New Order" (tag per order id, targeted per vendor, never broadcast); student tokens get "Order Ready" (only after the atomic `accepted → ready_for_pickup` transition). Stale tokens are pruned after 3 consecutive permanent failures and 60 days unseen; 90-day TTL index.
- **Service worker** handles background FCM messages (`showNotification`, `notificationclick` focus/navigate) and static-asset caching (navigation and `.css` network-first).

## 13. Important shared utilities

| Utility | Key exports |
|---|---|
| `utils/inventory.js` | `createOrderWithInventory`, `confirmOrderWithInventory`, `restoreInventoryForOrder`, `completeOrderWithInventory`, `releaseRemovedInventoryForOrder`, `updateMenuItemInventory`, `validateInventoryUpdate`, `decorateMenuItem`, `isMenuItemOrderable`, `serializeMenuItem`, `InventoryError` |
| `utils/money.js` / `utils/order-math.js` / `utils/pricing.js` / `utils/discount.js` | `toPaise`/`fromPaise`, `computeParcelTotals`/`computeAdjustedTotals`/`normalizeKeepIndices`, `computeParcelCharge`, `getShopDiscount`/`computeDiscountPaise` |
| `utils/pickup-slots.js` | `reservePickupSlot`, `releaseSlot`, `getSlotAvailability`, `generateSlotInstants`, `validatePickupSlotSettings` |
| `utils/shop-hours.js` | `getShopAvailability`, `isShopAvailable`, `validateOperatingHours` |
| `utils/menu-reset.js` | `resetVendorMenu`, `menuMutationLock`, `withMenuMutationLock`, `supportsMongoTransactions` |
| `utils/order-cancel.js` / `utils/order-adjust.js` | `cancelOrderPaid`, `adjustOrderPaid` |
| `utils/qr-pickup.js` / `utils/otp.js` / `utils/signature.js` | `createPickupQr`, `verifyPickupQr`, `generateOtp`, `signaturesMatch` |
| `utils/payment-verification.js` / `utils/webhook-signature.js` | `verifyRazorpayCapturedPayment`, `verifyPhonePeCompletedPayment`, `verifyRazorpayWebhook` |
| `utils/notification-dispatch.js` | `dispatchNewOrderNotification`, `dispatchOrderReadyNotification`, `pruneStaleTokens`, `buildNewOrderNotification`, `buildOrderReadyNotification` |
| `utils/vendor-analytics.js` / `utils/admin.js` / `utils/time.js` | analytics pipelines, `formatOrderStatus`, IST date bucketing, pickup formatting/urgency |

## 14. Testing

- **Unit:** `npm test` → `node --test "tests/unit/**/*.test.js"` — 37 files covering direct inventory, money, discounts, order math/cancel/adjust, pickup slots, QR/OTP, signatures, webhook verification, payment verification, FCM dispatch/targeting, invoice pipeline, menu reset, shop hours, permissions, vendor analytics (440 tests in the latest run).
- **E2E:** Playwright — `playwright.config.js` (`npm run test:e2e`) plus `playwright.billing.config.js`, `playwright.invoice-view.config.js`, `playwright.vendor-profile.config.js`; specs in `tests/e2e/`, `tests/mobile/`, `tests/instrumentation/`.
- `tests/global-setup.mjs` / `tests/global-teardown.mjs` manage the test Mongo instance; `tests/instrumentation/*` cover FCM/notification lifecycle.

## 15. Known technical constraints

1. **No controller layer** — `routes/admin.js` (2325 lines), `routes/vendor.js` (1601), `routes/orders.js` (1335) mix validation, business logic and rendering. Extract to services before adding large features.
2. **Single-process assumptions** — default in-memory session store; `utils/menu-reset.js` lock is an in-process `Map` (a multi-instance deployment needs a distributed lock).
3. **Inventory depends on deployment topology** — transactions only on replica sets (`supportsMongoTransactions`), otherwise atomic conditional updates + compensation.
4. **Socket.IO has no authentication** — any client can join `shop:<id>` or `menu:<id>`; student menu availability is realtime through Socket.IO, while FCM remains limited to order-ready pushes.
5. **Local-disk invoice PDFs** — `BILLING_STORAGE_DIR` must be persistent and shared; `server.js` only warns when unset.
6. **Gateway coverage is uneven** — `paymentGateway` enum lists `paytm`/`bharatpe`, but only Razorpay/Easebuzz/PhonePe are implemented, and only Razorpay/PhonePe support refunds.
7. **Mock checkout** is restricted to the `testing` shop slug.
8. **Temporary debug logging** in `routes/orders.js` prints Razorpay key id and partial secret fragments — remove before production.
9. **No rate limiting** by explicit product policy (comment in `server.js`) — do not reintroduce silently.
10. **Historic documents are archived, not current** — `.AI/Reports/Archive/` preserves the pre-2026-11-03 `docs/`, `md/` and report material; some of it predates `inventory*`, `pickupSlots`, `discount`, `parcelCharge` and the billing module. Treat it as evidence only, never as current state.
11. **Generated artifacts are gitignored** — `public/sw.js`, `public/version.json`, `storage/`, `graphify-out/`. `npm test` covers unit tests only.

## 16. Critical files to inspect before changing a feature

| Feature | Read first |
|---|---|
| Order creation / totals | `routes/orders.js` (`buildOrderItemsFromCart`), `utils/money.js`, `utils/pricing.js`, `utils/discount.js` |
| Inventory / stock | `utils/inventory.js`, `models/MenuItem.js`, `models/Order.js` (`inventoryDeduction`; legacy `inventoryReservation`), `utils/menu-reset.js`, `tests/unit/inventory.test.js` |
| Payments / webhooks | `routes/orders.js`, `routes/webhooks.js`, `config/{razorpay,easebuzz,phonepe}.js`, `utils/{payment-verification,webhook-signature,signature}.js` |
| Refunds / adjustments | `utils/order-cancel.js`, `utils/order-adjust.js`, `routes/vendor.js` (refund helpers), `utils/order-math.js` |
| Vendor order flow | `routes/vendor.js`, `views/vendor/*`, `socket/index.js`, `utils/notification-dispatch.js` |
| Menu / availability | `routes/vendor.js`, `routes/menu.js`, `routes/admin.js` (import), `menu-import/*`, `views/partials/menu-manager.ejs`, `views/partials/menu-table.ejs` |
| Admin | `routes/admin.js`, `middleware/auth.js` (`resolveAdminVendorShop`), `views/admin/*` |
| Invoices | `utils/invoice/*`, `models/Invoice*.js`, `routes/billing.js`, `routes/orders.js` (invoice download) |
| Auth / security | `server.js` (middleware order), `middleware/auth.js`, `middleware/csrfOriginProtection.js`, `models/User.js` |
| PWA / push | `public/sw.template.js`, `public/js/update-manager.js`, `public/js/firebase-client.js`, `build-scripts/generate-version.js` |
| Realtime | `socket/index.js`, `public/js/notification-manager.js` |

## 17. Navigation shortcuts

- Graph: `graphify-out/graph.json`; human report `graphify-out/GRAPH_REPORT.md`; visual `graphify-out/graph.html`.
- Query without re-scanning the repo: `graphify query "<question>"` (or `graphify explain "<node>"`, `graphify path "A" "B"`), then open only the files it cites.
- After code changes, refresh incrementally: `graphify update`.
