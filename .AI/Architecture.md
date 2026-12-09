# Architecture

> Verified against source on **2026-12-08** at revision `e681f46` plus the master reliability
> work. If this file and the source disagree, the source wins — correct
> this file in the same task.

## 1. Shape

FlashFoods (`package.json` name `smart-college-canteen`) is a **server-rendered Express 5
monolith**. EJS renders every page on the server; client JavaScript is plain scripts in
`public/js/` with no bundler and no framework. MongoDB is the only datastore.

```
Browser (EJS HTML + vanilla JS + Socket.IO client + service worker)
        │ HTTP / WebSocket
Express 5  ── middleware chain ── routers (routes/*)
        │                          │
        │                          ├── utils/*  (business services)
        │                          ├── models/* (Mongoose)
        │                          └── views/*  (EJS)
        │
MongoDB Atlas / mongodb-memory-server · Cloudinary · Razorpay/PhonePe/Easebuzz · FCM · Resend · Gemini
```

There is **no controllers layer and no repository layer**. Route modules are the
controllers and query Mongoose directly; `utils/` holds reusable domain logic.

## 2. Technology

| Layer | Technology | Entry |
|---|---|---|
| Runtime | Node.js, ES modules (`"type": "module"`) | `server.js` |
| HTTP | Express 5, `helmet`, `connect-flash`, `express-session` | `server.js` |
| Data | MongoDB + Mongoose 8 | `config/db.js` |
| Views | EJS 5 SSR | `views/` |
| Realtime | Socket.IO 4 | `socket/index.js` |
| Auth | session cookie + `bcryptjs` (password); Google OAuth 2.0 + `google-auth-library` (ID token) | `models/User.js`, `middleware/auth.js`, `utils/google-auth.js` |
| Uploads | `multer` + Cloudinary (menu images), memory storage (invoice PDFs) | `middleware/upload.js`, `middleware/billingUpload.js` |
| Payments | Razorpay, PhonePe, Easebuzz | `config/{razorpay,phonepe,easebuzz}.js` |
| Push | `firebase-admin` (FCM) | `config/firebase-admin.js`, `utils/notification-dispatch.js` |
| Email | Resend (password reset + registration OTP) | `utils/email.js` |
| Menu import | Google Gemini vision | `menu-import/vision.js` |
| PDF | `pdf-lib` + `@pdf-lib/fontkit` + vendored `pdfjs-dist` | `utils/invoice/` |
| Tests | `node --test` + Playwright | `tests/` |

## 3. Startup order (`server.js`) — do not reshuffle

1. `dotenv.config()`; `unhandledRejection` / `uncaughtException` handlers (log, do not exit).
2. `app.set("trust proxy", 1)`; `helmet({ contentSecurityPolicy: false })`.
   **No rate limiting — explicit product policy (comment in file).**
3. PWA endpoints: `GET /sw.js`, `GET /firebase-messaging-sw.js` (inject Firebase web
   config placeholders, `no-cache`), `GET /version.json`.
4. `express.static("public")`.
5. **`webhooksRouter` mounted before `express.json()`** — the Razorpay route uses
   `express.raw()` and needs the unparsed body for signature verification.
6. `express.urlencoded` → `express.json` → `csrfOriginProtection`.
7. `express-session` (MongoDB store via `connect-mongo`, seven-day rolling cookie; exits in
   production without `SESSION_SECRET`) → `flash()` → `attachUser`.
8. `res.locals`: `currentPath`, `currentUser`, `vendorShop`, `cartCount`, `flash`,
   `env.RAZORPAY_KEY_ID`, `firebaseConfig`, `appVersion`, `assetVersion`, time helpers.
9. Routers (table below) → global error handler (JSON for `/api/*`, else flash + redirect).
10. `connectDb()` (exit on failure) → `listen` → `initSocket(server)` →
     effective shop-availability synchronization and `sweepDueAutomaticReadyOrders()` at boot
     and every 30 s, `pruneStaleTokens()` at boot and every 24 h. All timers are `unref`ed.

## 4. Route mounts

| Mount | Router | Guard model |
|---|---|---|
| `/` | `routes/auth.js` | public; `requireDb` on writes; Google sign-in at `/auth/google/*`, Google-only registration at `/signup/phone`, `/signup/verify` |
| `/api/auth` | `routes/api/authMe.js` | none (returns null user) |
| `/` | `routes/shops.js` | `requireDb` |
| `/` | `routes/cart.js` | `requireDb, requireAuth, requireStudent` |
| `/` | `routes/orders.js` | student guards; invoice download enforces `order.customer` |
| `/` | `routes/menu.js` | `requireDb, requireAuth, requireVendor` |
| `/` | `routes/vendor.js` | `requireDb, requireAuth, requireVendor[, requireVendorShop]` |
| `/` | `routes/vendor-inventory.js` | `requireDb, requireAuth, requireVendor, requireVendorShop` |
| `/` | `routes/billing.js` | `requireVendor, requireVendorShop` |
| `/` | `routes/vendor-profile.js` | vendor guards |
| `/` | `routes/profile.js` | student guards |
| `/api/fcm` | `routes/api/fcm.js` | vendor and student token routes |
| `/admin` | `routes/admin.js` | `adminRouter.use(requireDb, requireAuth, requireAdmin)` |
| `/` | `routes/webhooks.js` | `express.raw` + `requireDb` (no session) |

`routes/webhooks.js` is mounted before body parsers; everything else after session.

## 5. Directory map

| Path | Responsibility |
|---|---|
| `server.js` | middleware chain, mounts, boot, `/sw.js` + `/version.json` responses |
| `routes/` | controllers (auth, catalog, cart, orders, vendor, billing, admin, webhooks, api) |
| `models/` | `User`, `OtpChallenge`, `Shop`, `MenuItem`, `Order`, `InventoryReset`, `PickupSlotBooking`, `FcmToken`, `Invoice`, `InvoiceCounter`, `InvoiceTemplate` |
| `middleware/` | `auth.js`, `requireDb.js`, `csrfOriginProtection.js`, `csrfConfig.js`, `upload.js`, `billingUpload.js` |
| `utils/` | money/order math, inventory, inventory reset (daily stock), pickup slots, prep-time precedence, shop hours + effective-availability synchronization, QR/OTP, order readiness (manual/automatic accepted → ready), Google OAuth + ID-token verification, email delivery, cancel/adjust, payment verification, webhook signatures, shared payment confirmation (`payment-confirmation.js`), payment reconciliation (`payment-reconciliation.js`), Razorpay gateway seam (`razorpay-gateway.js`), structured payment logging (`payment-log.js`), notifications, analytics, menu reset |
| `utils/invoice/` | template service, mapping, data/snapshot, numbering, renderer, storage, header measurement |
| `views/` | `admin/`, `vendor/`, `auth/`, `shops/`, `cart/`, `orders/`, `profile/`, `partials/` |
| `public/` | `js/`, `styles.css`, `icons/`, `manifest.json`, `sw.template.js`, `firebase-messaging-sw.js`, vendored pdf.js/liquid-gl |
| `menu-import/` | upload → split → Gemini vision → preview → confirm |
| `config/` | db, payment gateways, Cloudinary, firebase-admin |
| `socket/` | Socket.IO init, vendor pending counts, student menu joins/snapshots and availability broadcasts |
| `build-scripts/` | version/SW generation, pdf.js and liquid-gl vendoring |
| `tests/` | `unit/` (node:test), `e2e/`, `mobile/`, `instrumentation/` |

## 6. Request lifecycle

```
request
 → helmet → static → (webhooks bypass) → urlencoded/json → csrfOriginProtection
 → session → flash → attachUser
 → res.locals builder
 → router → requireDb → requireAuth → requireRole → [requireVendorShop]
 → handler: validate → query/write models → service call
 → res.render(EJS) | res.redirect+flash | res.json
 → global error handler
```

Ownership is enforced inside handlers (e.g. `String(order.shop) !== req.vendorShopIdStr`),
not by a generic policy layer.

## 7. Frontend

- Layout: `views/partials/header.ejs` (loads `page-background.ejs`, `vendor-nav.ejs`,
  and globally `public/js/firebase-client.js`, `notification-manager.js`,
  `update-manager.js`), `views/partials/footer.ejs` (`student-glass.ejs`,
  `update-banner.ejs`), `views/partials/student-bottomnav.ejs`.
- Admin layout: `views/admin/partials/layout-start.ejs` / `layout-end.ejs` / `sidebar.ejs`.
- Shared menu UI: `views/partials/menu-manager.ejs` + `menu-table.ejs` (vendor and admin),
  client filtering in `public/js/menu-table.js`.
- Invoice editor: `public/js/billing-template-editor.js` (~1.9k lines) ↔ `routes/billing.js`
  ↔ `utils/invoice/{mapping,template-service,header-measure}.js`.
- Cache busting: `assetVersion` query suffix; PWA version via `/version.json`.

## 8. Realtime, push, PWA

- `initSocket(server)`; client emits `vendor:join(shopId)` → room `shop:<id>`;
  server emits `pending-count` = count of `status: "paid"` orders and a `shop-status`
  snapshot containing manual `isOpen` plus derived effective availability. Vendor toggles,
  hours writes, and admin shop settings publish changed snapshots to that room.
- Students emit `shop-availability:join(shopId)` → a separate public
  `shop-availability:<id>` room and receive public status only; they never join the vendor
  pending-count room for this data. Each app instance synchronizes effective status at startup
  and every 30 seconds; each emits to its local clients. Reconnect/PWA resume re-joins for a
  fresh versioned snapshot (`updatedAt` + `evaluatedAt`); clients ignore stale messages and a
  terminal deletion tombstone cannot be overwritten by an older live status. The derived
  status is never persisted and scheduled boundaries never mutate the manual `Shop.isOpen`
  preference.
- Student menu pages emit `menu:join(shopId)` → room `menu:<id>`; the server sends a
  snapshot on join/reconnect and broadcasts `menu:availability` after vendor inventory or
  manual availability changes and after confirmed-order direct stock deductions/restores. Vendor
  toggle paint follows effective availability only; midnight expiry is calculation-level
  (`manualOverrideAt` IST-day check), never a scheduler write.
  Vendor/admin menu deletion emits `menu:item-deleted`; admin menu reset and shop deletion
  emit `menu:reset`, so an open student menu removes stale rows and reapplies its current
  filters.
- Emit sites: `routes/orders.js` (4), `routes/vendor.js` (3), `routes/webhooks.js` (1),
  and direct inventory deductions/restores through `utils/inventory.js`.
- FCM: vendor "new order" per order id; student "order ready" only after the atomic
  `accepted → ready_for_pickup` transition, whether the vendor marks it ready or the durable
  automatic sweep does; stale tokens pruned.
- Service worker: generated from `public/sw.template.js` by
  `build-scripts/generate-version.js`; asset caching; navigation network-first;
  background FCM `showNotification`/`notificationclick`.

## 9. Known structural constraints

1. Large route files: `routes/admin.js` (~2.3k lines), `routes/vendor.js` (~1.6k),
   `routes/orders.js` (~1.3k) mix validation, business logic and rendering.
2. `utils/menu-reset.js` uses an in-process lock Map. Automatic order readiness is
   cross-instance safe: its schedule is persisted on the order and transition is atomic.
   Availability change tracking is process-local; every instance runs its own read-only sweep
   and publishes to its own Socket.IO clients, while join/reconnect snapshots resynchronize.
3. Inventory correctness depends on deployment topology: transactions only on replica
   sets (`supportsMongoTransactions`), otherwise atomic conditional updates + compensation.
4. Socket.IO has no authentication; any client can join a menu room. Student menu
   availability is realtime through Socket.IO; FCM remains limited to order-ready pushes.
5. Invoice PDFs live on local disk (`BILLING_STORAGE_DIR`); `putFile/getFile/fileExists/`
   `fileStatus` in `utils/invoice/storage.js` is the seam for object storage.
6. Gateway enum (`paytm`, `bharatpe`) is wider than the implemented flows.

See `.AI/Security.md` for protections and `.AI/Testing.md` for verification.
