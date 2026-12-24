# Status — Current State

> Snapshot: **2026-12-08**. Revision `e681f46` plus the uncommitted master reliability fix.
> Status answers "what is true now". History answers "what happened and why".

## 1. Runtime state

- Express 5 (ES modules), MongoDB/Mongoose, EJS SSR, Socket.IO, FCM, PWA service worker.
- Unit suite: `npm test` (Node test-runner concurrency capped at four; 54 files, 901 tests:
  **901 pass, 0 fail**; isolated Mongo + Chromium checks inside unit files). E2E: four Playwright
  configs.
- CI: `.github/workflows/playwright.yml`.
- No rate limiting by product policy. No SPA, no bundler, no build step for client JS.

## 2. Implemented and verified

| Area | State | Evidence |
|---|---|---|
| Auth — email/password login, logout, password reset | working, unchanged | `routes/auth.js`, `tests/unit/auth-redirect.test.js` |
| Auth — Google sign-in (students) + Google-only registration with emailed OTP | implemented and unit-tested; live Google/Resend round-trip **not** verified. Deployed (`ea01b19`); both OAuth start routes now send `redirect_uri=https://flashfoods.in/auth/google/callback` and Google's own validator **accepts** that exact request (§5.13, §7) | `routes/auth.js`, `utils/google-auth.js`, `models/OtpChallenge.js`, `tests/unit/google-auth.test.js` |
| Student profile, vendor profile + analytics | working | vendor-profile unit + E2E |
| Shop hours, pickup slots, discounts, parcel | working; effective availability is now synchronized at IST hour boundaries without mutating manual `isOpen`; vendor toggle paint and `aria-pressed` follow effective availability only; manual overrides expire at midnight IST (`Shop.manualOverrideAt`) and fall back to schedule | `utils/shop-hours.js`, `utils/shop-availability.js`, `socket/index.js`, `views/partials/shop-status-toggle.ejs`, `public/js/shop-status.js`, `tests/unit/shop-hours.test.js` |
| Cart → checkout → order lifecycle | working | `stage1-comprehensive`, order-math suites |
| Cart quantity stepper + autosave | working; isolated browser checks | `views/cart/index.ejs`, `routes/cart.js`, `tests/unit/cart-line.test.js` |
| Razorpay, Easebuzz, PhonePe payment paths | working | verify/callback/webhook unit tests |
| Razorpay webhook (signature, idempotency) | hardened 2026-11-14: `payment.captured`, `order.paid` (captured only), `payment.failed`; payload amount/currency verified; shared confirmation service; no dashboard registration yet (operator step) | `routes/webhooks.js`, `tests/unit/payment-reliability.test.js` |
| Razorpay payment recovery | implemented 2026-11-14: browser retry/timeout/recovery UI, independent reconciliation sweep, expiry guard (no cancellation on unverified payment), late-capture recovery or refund, tracked `paymentRecovery`/`paymentReconciliation` ledger, structured `[payment]` logs | `utils/payment-confirmation.js`, `utils/payment-reconciliation.js`, `server.js`, `views/cart/index.ejs`, `tests/unit/payment-reliability.test.js` |
| Cancel / partial adjustment / refunds | working for Razorpay + PhonePe | cancel/adjust suites |
| QR + OTP pickup verification | working; Complete Order retained on ready cards, one always-visible global OTP/QR panel above cards; OTP server-only and absent from pending JSON; legacy `GET /vendor/verify` remains 404 | `tests/unit/f07-pickup.test.js`, `f07-qr-guard.test.js`, browser checks in `shop-hours.test.js` |
| Vendor manual completion | working; primary on ready cards and details, atomic/owning-shop-only, records `pickupMethod: "manual"`, reuses inventory + invoice issuance | `tests/unit/vendor-manual-complete.test.js`, `billing-access.test.js`, browser checks |
| Automatic order readiness | working; visible saved state and per-order eligibility; acceptance snapshot true only when enabled + valid pickup Date; unchanged atomic boot/30 s sweep; structured non-idle logs | `utils/order-readiness.js`, `server.js`, `tests/unit/order-automation.test.js` |
| Vendor order console, pending counts | working; polling preserves typed global OTP and defers during verification/scans; status uses derived availability | `views/vendor/pending-orders.ejs`, `public/js/shop-status.js`, `socket/index.js` |
| Vendor new-order alert (global) | working; `socket/index.js` emits `new_order` to `shop:<id>` on every new pending order (Razorpay/PhonePe/Easebuzz/mock confirmation paths); `NotificationManager` is created on every vendor page from `header.ejs`, rings from `pending-count`, and redirects any `/vendor/*` page other than `/vendor/orders/pending` to the pending queue. Students never redirect | `socket/index.js`, `public/js/notification-manager.js`, `views/partials/header.ejs`, `routes/orders.js`, `utils/payment-confirmation.js`, `tests/unit/fcm.test.js` |
| FCM vendor/student notifications | working; vendor TWA Pending Orders prompt enables permission + registers immediately; vendor click opens `/vendor/orders/:id`; multicast data-only high priority with `ttl: 3600`, absolute `webpush.fcmOptions.link`, SDK-default VAPID + one-time stale-subscription migration, first-gesture vendor audio unlock + visible Enable sound fallback. TWA `DelegationService` overrides vendor `new_order` with HIGH channel `flashfoods_vendor_new_order_v2` + `R.raw.ringing_sound.mp3` + `FLAG_INSISTENT` (loops while killed/background; clears `FLAG_ONLY_ALERT_ONCE`; dedups same tag/id); student `order_ready` stays default one-shot. SW skips duplicate display when FCM SDK already shows `payload.notification`. Logout forms unregister the device token before logout; student registration migrates a stale vendor-bound token on shared devices. | `utils/notification-dispatch.js`, `routes/api/fcm.js`, `public/js/firebase-client.js`, `public/js/vendor-notifications-prompt.js`, `views/partials/header.ejs`, `views/partials/vendor-notifications-prompt.ejs`, `views/vendor/pending-orders.ejs`, `public/sw.template.js`, `public/firebase-messaging-sw.js`, `android/flashfoods-twa/app/src/main/java/in/flashfoods/app/DelegationService.java`, `android/flashfoods-twa/app/src/main/res/raw/ringing_sound.mp3`, `tests/unit/fcm.test.js`, `fcm-client.test.js`, `notification-dispatch.test.js`, `order-ready-notification.test.js`, `vendor-notifications.test.js` |
| Menu import (Gemini), menu edit, reset | working | unit + admin flows |
| Vendor/admin menu item card (availability pill, inventory stepper, food type) | working; isolated browser interaction checks | `views/partials/menu-manager.ejs`, `tests/unit/menu-food-type.test.js` |
| Menu food-type classification (Veg / Egg / Non-Veg / Both) | working; vendor + admin forms persist the canonical `MenuItem.foodType`; chips filter on it by exact value, so Both stays distinct | `utils/food-type.js`, `routes/vendor.js`, `routes/admin.js`, `tests/unit/menu-food-type.test.js` |
| Admin menu import — Import All | working; `importMode=all` imports every submitted row, stores unpriced rows unavailable, reports a server-computed summary, and is single-flight per staged session | `routes/admin.js`, `menu-import/store.js`, `views/admin/vendors/menu-import-result.ejs`, `tests/unit/menu-import-all.test.js` |
| Per-shop category timings (2026-12-11) | working; `Shop.categoryTimings` holds `{ category, startTime, endTime }` (IST `HH:MM`) and the Shop settings page adds/edits/removes rows. `/shops/:slug` decorates every item with its category window before sorting, so an out-of-window item is `Unavailable` (stock untouched) and the existing price / best-seller / availability sorts still apply. `POST /cart/add` rejects a timed-out item (403 JSON / flash + redirect) and `buildOrderItemsFromCart` refuses one already in the cart, so the window cannot be bypassed by a direct request | `models/Shop.js`, `utils/category-timings.js`, `utils/inventory.js`, `routes/shops.js`, `routes/vendor.js`, `views/partials/menu-manager.ejs`, `views/partials/menu-table.ejs`, `tests/unit/category-timings.test.js` |
| Admin promotional carousel (2026-12-11) | working; admin-only `Promotion` rows with a Cloudinary banner (`fast-food/promotions`, 1200×600), optional IST start/end window, link + button label, display order and active toggle. The student home page loads live slides (`activePromotionQuery`) into a scroll-snap carousel with dots; `GET /promotions/:id/click` re-checks liveness, increments `clicks` atomically and redirects only to a validated path or http(s) URL | `models/Promotion.js`, `utils/promotions.js`, `config/cloudinary.js`, `middleware/upload.js`, `routes/admin.js`, `routes/promotions.js`, `views/admin/promotions/`, `views/partials/promo-carousel.ejs`, `public/js/promo-carousel.js`, `tests/unit/promotion.test.js` |
| Vendor Inventory page (stock, default stock, prep time, daily reset) | working; isolated backend + browser tests. The add form also offers the food type (Veg / Egg / Non-Veg / Both) and `POST /vendor/inventory/items` saves it through `parseFoodType`; a blank choice stores `unknown` | `views/vendor/inventory.ejs`, `views/partials/inventory-manager.ejs`, `routes/vendor-inventory.js`, `utils/menu-item-create.js`, `utils/inventory-reset.js`, `tests/unit/vendor-inventory.test.js`, `tests/unit/menu-food-type.test.js` |
| Item prep priority + student descriptions | working; effective prep = item ?? shop global, order lead = MAX across DB lines, enforced for slot and free-form checkout; menu renders stored descriptions and omits blanks | `utils/prep-time.js`, `utils/pickup-slots.js`, `routes/orders.js`, `routes/cart.js`, `views/partials/menu-table.ejs`, `tests/unit/item-prep-time.test.js` |
| Vendor Discount + Parcel Packaging cards | working; compact shared `.shop-settings-card` UI, header toggles, responsive 320–1280. Order Automation shows persisted/unsaved state and warns before leaving dirty | `views/partials/menu-manager.ejs`, `tests/unit/discount.test.js`, browser check |
| Vendor "Manage menu" page = shop settings only (2026-12-11) | working; `/vendor/menu` renders only shop settings (open/close, operating hours, pickup slots, order automation, discount, parcel packaging, billing template). No item list, no add-item form, no inventory toggles. The shared partial renders items only when `menuItems` + `createAction` are passed, so the admin vendor menu and Inventory page are unchanged. Menu item create route `POST /vendor/menu` removed (create now happens on `/vendor/inventory`, whose add form also offers the food type); the nav link to this page reads "Shop Settings" | `views/vendor/menu.ejs`, `views/partials/menu-manager.ejs`, `routes/vendor.js`, `tests/unit/menu-food-type.test.js`, `tests/unit/inventory.test.js` |
| Student Home layout | working; the approved mobile presentation is the only presentation at every width **and now fills the viewport** — no fixed 766px canvas. Scoped to `body.student-mobile-shell` (set in `header.ejs` for student routes `/`, `/shops`, `/shops/*`, `/orders`, `/orders/*`, `/cart`, `/profile`). Above 766px: full-width shell with `clamp(16px, 4vw, 40px)` gutters, fluid card grids (dish 3→5 columns, canteen/order/menu card grids), scaled headings, profile cards paired from 1025px, and a bottom nav that spans the portal width with equal 220px-max items. Other roles' pages never receive the class | `views/partials/header.ejs`, `public/styles.css`, `public/js/student-glass.js`, `views/shops/index.ejs`, `views/shops/menu.ejs`, `views/cart/index.ejs`, `views/orders/index.ejs`, `views/profile/index.ejs` |
| Admin shops/vendors/students/orders/analytics | working | admin routes, analytics utils |
| Custom invoice templates + issuance + download | working; vendor-only generation from expanded Completed Orders + completed order details; student download is read-only; pickup auto-issuance covers QR, OTP and manual completion | `tests/unit/billing-access.test.js`, `vendor-completed-orders`, invoice-view E2E |
| Vendor analytics dashboard (profile) | verified 2026-12-10: KPIs + prior-period deltas, Chart.js sales graph (revenue/orders/items), top-5 by qty/revenue, peak-hour + weekday + trend insights, CSV export; shop-scoped, IST, zero-filled buckets. Full suite 785/785 | `utils/vendor-analytics.js`, `routes/vendor-profile.js`, `views/vendor/profile.ejs`, `tests/unit/vendor-analytics.test.js` (40) |
| PWA (SW, version, update banner) | working | `public/sw.template.js`, update-manager |
| Graphify knowledge graph | refreshed once after the 2026-12-08 code/documentation changes; code-only update omits EJS nodes | `graphify-out/graph.json` |

## 3. Working tree

- **Staged cleanup (2026-12-10, uncommitted):** 3 proven-junk tracked files
  removed (`fix_docs.py`, `~/fix_docs.py`, `billing-template-editor.js.backup`);
  `.gitignore` sectioned + deduped. Full audit:
  `.AI/reports/audits/repository-cleanup-report.md`. Post-cleanup `test:unit`
  785/785 (×2 consecutive; one transient flake in first run).

- **Uncommitted (2026-12-08): master order-fulfilment + availability reliability + pickup UI recovery.** The
  existing atomic auto-ready scheduler and order lifecycle remain unchanged. The settings card
  distinguishes persisted/dirty state; acceptance only snapshots eligibility when a real pickup
  Date exists; order cards show the persisted snapshot; non-idle scheduler logs include time,
  PID, duration and outcome counts. Complete Order remains on ready cards. One always-visible
  global Pickup Verification panel above the cards now contains the ready count, six-digit OTP
  input and Scan QR/Verify OTP actions; the duplicate per-card disclosure is removed. OTP uses
  only the authenticated shop-scoped server endpoint and pending JSON never contains it. The
  shared scanner retains signed server verification, in-flight/deferred polling safeguards and
  camera cleanup, with explicit close/reopen. Details support Complete Order and secondary OTP.
  Effective shop availability derives from the existing IST helper, never writes the manual
  `isOpen` field, publishes on settings writes and each instance's 30-second sweep, and is
  delivered to vendor controls plus the separate public student status room. Menu deletes,
  admin resets and shop deletion update connected student menus. New order-initiation guards
  are unchanged; existing paid/accepted orders remain manageable and auto-ready.
  Full `npm test`: **762/762**; browser coverage includes 320/375/390/768/1280/1440,
  polling and in-flight verification preservation, OTP no-JS fallback, fake-camera QR
  close/reopen/scan, zero console/page errors, public status socket/PWA resume, shop boundary
  rules, and two process-local availability sweeps. No production database, migration, payment,
  deployment or environment setting was changed.

- **Uncommitted (2026-11-16): vendor-controlled bill generation.** `GET /orders/:id/invoice`
  now calls `ensureInvoiceForOrder(..., { allowCreate: false })` and can never create an
  invoice; `invoice_not_issued` is the friendly pre-issuance response. Vendors get a
  completed-only `<details>` action in `views/vendor/completed-orders.ejs` and a direct action
  on the completed branch of `views/vendor/order-details.ejs`; both reuse
  `GET /vendor/orders/:id/invoice?download=1`. `routes/billing.js` honours `?download=1`.
  Automatic pickup issuance is unchanged. New `tests/unit/billing-access.test.js` (12) and
  expanded completed-order render/browser tests (20); invoice-view E2E is 4/4. Full unit suite
  664/664. No model, schema, dependency, PDF-engine or template-editor change.
- **Uncommitted (2026-11-16): GST-inclusive invoice breakdown.** `buildTax` in
  `utils/invoice/invoice-data.js` now applies a fixed 5% inclusive GST (CGST 2.5% + SGST 2.5%)
  whenever the template maps CGST and/or SGST. Integer paise: `taxable = round(total / 1.05)`,
  `totalGST = total − taxable`, `CGST = round(totalGST / 2)`, `SGST = totalGST − CGST`, so the
  breakdown always reconciles to the unchanged order total. `utils/invoice/invoice-generator.js`
  renders the mapped Subtotal as the taxable value when tax applies; templates without tax
  fields are unchanged. New GST tests in `tests/unit/invoice-data.test.js` and
  `tests/unit/invoice-render.test.js`; full `npm test` 671/671. No snapshot, schema, numbering
  or historical invoice was rewritten.
- Tree is clean at `a82c340` (parcel/discount UI). The food-type classification, menu-import
  “Import All”, vendor inventory and verify-pickup removal described in earlier snapshots are
  committed; the stale “uncommitted” labels are gone with them. No migration was run for
  food type, and records without a value still read `unknown`.
- **Uncommitted (2026-11-05):** Student Home layout — `views/partials/header.ejs` adds a
  `student-home-page` body class for the student `/` route only; `public/styles.css` caps Home
  in a centred 760px column at ≥768px, hides the desktop header link row, restores the portal
  photographic backdrop, glass cards, floating four-item bottom nav and nav spacer; and
  `public/js/student-glass.js` boots the existing lens for that body class at any width. No
  other student page, route, model or business rule changed.
- **Student Portal fluid width (2026-11-05):** the ≥767px block in `public/styles.css` no longer
  caps `.page-content` at 766px; the shell, page gutters, fixed backdrop, update banner and
  bottom nav are full-bleed/fluid. Card grids, type scale and the profile two-column layout
  were added so wide screens gain columns and card width instead of stretching single cards.
  The glass material default moved to blur 30px / alpha 0.74 / saturate 140% (`paintFrostVars`
  plus the `--nav-frost-*` fallbacks) so content behind the bar reads as frost, not colour noise.
  Only `public/styles.css` and `public/js/student-glass.js` changed; no template, route, model
  or test was touched.
- **Uncommitted (2026-11-10):** production OAuth redirect-origin guard. `utils/google-auth.js`
  adds `googleRedirectUriProblem`; `routes/auth.js` refuses to start OAuth in production when the
  configured callback is not HTTPS on the `APP_URL` origin, logging the reason and flashing the
  existing "not configured" message. Development keeps the localhost callback. `.env.example`
  documents both callbacks; `tests/unit/google-auth.test.js` gains four tests (43/43 pass).
- **Uncommitted (2026-11-13):** vendor inventory card redesign. `views/partials/inventory-manager.ejs`
  now renders the Manage Menu-style compact card (64px thumbnail, name, availability pill,
  price/category/stock badge, description, three-dot storefront menu) with a
  `Prep time [clock] [−] N [+] min` stepper beside a `Default stock [−] N [+]` stepper, then
  the Track Inventory checkbox + stock stepper and edit/delete icon actions on one 390px row
  (38×44 action buttons, 13px label, 20px mobile page gutter, wrap below 380px). Both steppers
  autosave (300 ms typing debounce, immediate on buttons/blur) through the existing PATCH,
  with no Save buttons; newest-value tracking prevents stale responses, duplicate sends are
  suppressed, and failed saves keep the typed value for retry. Edit Product now also reuses
  Manage Menu's four-option `foodType` pill selector and the same `PATCH /vendor/menu/:id`
  multipart field; legacy `unknown` items stay unselected. The existing
  `PATCH /vendor/inventory/:id` field updates, daily reset, availability toggle, search,
  filters, add, edit and delete are unchanged; no route, model, schema or dependency changed.
  `tests/unit/vendor-inventory.test.js` gains four tests (22/22 pass) covering prep and
  default-stock steppers, rapid clicks/stale replies, validation, failed-save retry,
  overflow menu, track toggle, availability, the 390px single-row measurement, nine
  320–1440px widths, and food-type rendering/saves through Inventory, Manage Menu and the
  student filter. Reports: `Build/Reports/FLASHFOODS_INVENTORY_STEPPER_LAYOUT_REFINEMENT_REPORT.md`
  and `Build/Reports/FLASHFOODS_INVENTORY_EDIT_FOOD_TYPE_REPORT.md`.
- **Uncommitted (2026-11-13):** student menu availability ordering. New
  `utils/menu-sort.js` stable-partitions decorated items with `isMenuItemOrderable`;
  `routes/shops.js` assigns a pre-partition `menuOrder`; `views/partials/menu-table.ejs`
  renders it as `data-menu-order`; `public/js/menu-table.js` re-applies the same grouping
  using that stable key on live updates, called from `views/shops/menu.ejs`. New
  `tests/unit/menu-availability-sort.test.js` (10 tests, including restock/disable of two
  middle-of-the-alphabet items and refresh parity). No vendor, admin, cart, order or schema
  change.
- **Uncommitted (2026-11-13):** manual email/password student registration added beside
  Google. `models/OtpChallenge.js` gains a second purpose plus conditional
  `googleId`/`passwordHash`; `routes/auth.js` parameterises the shared phone/verify/resend/
  cancel handlers and adds `POST /signup/manual`; `views/auth/{signup,signup-phone,
  signup-verify,login}.ejs` updated. New `tests/unit/manual-signup.test.js` (17 tests).
  Google suite 44/44, redirect 5/5, full `npm test` 572/582 — the 10 failures are the same
  pre-existing UI checks recorded below, not auth. No migration; no existing document
  rewritten.
- **Committed in `ea01b19` (2026-11-07):** Google authentication + Google-only student registration.
  New `utils/google-auth.js`, `models/OtpChallenge.js`, `views/auth/signup-phone.ejs`,
  `views/auth/signup-verify.ejs`, `tests/unit/google-auth.test.js`; modified `routes/auth.js`,
  `models/User.js`, `utils/email.js`, `utils/otp.js` (comment only), `views/auth/{login,signup}.ejs`,
  `public/styles.css` (appended auth rules only), `tests/login.spec.js`, `.env.example`
  (Google/OTP variable names), and `package.json` (`google-auth-library` is now a direct
  dependency; already installed transitively).
  No migration was run and no existing user document was rewritten.
- **Committed in `ea01b19` (2026-11-07):** item-level preparation time + global fallback and student
  menu descriptions. New `utils/prep-time.js` and `tests/unit/item-prep-time.test.js`;
  modified `utils/pickup-slots.js`, `routes/cart.js`, `routes/orders.js`,
  `views/cart/index.ejs`, `views/partials/menu-table.ejs`, `views/partials/menu-manager.ejs`.
  No schema change or migration.

- **Uncommitted (2026-11-14):** payment reliability remediation. New
  `utils/payment-confirmation.js` (one idempotent `pending_payment → paid` service used by the
  browser route, the webhook and reconciliation, plus late-capture recovery/refund),
  `utils/payment-reconciliation.js` (bounded sweep every 2 minutes, per-order backoff, expiry
  hold guard), `utils/razorpay-gateway.js` (single SDK seam) and `utils/payment-log.js`
  (allowlisted structured logs). `routes/webhooks.js` hardened (`order.paid`,
  captured-only rule, payload amount/currency verification, `payment.failed` cannot downgrade a
  paid order). `routes/orders.js`: `/verify-payment` no longer depends on the session cart,
  resolves credentials from the order's shop, classifies pending vs terminal outcomes, adds
  `GET /api/payments/razorpay/status/:razorpayOrderId`, and the existing status endpoint now
  reports `paymentState` and can trigger a bounded recovery check; the plaintext
  `RAZORPAY CRED DEBUG` block is removed. `utils/inventory.js` expiry accepts
  `skipOrderIds`; `server.js` reconciles before expiring. `models/Order.js` adds
  `paymentConfirmedVia`, `paymentRecovery`, `paymentReconciliation` (no migration; old
  documents read defaults). `views/cart/index.ejs` adds timeout/AbortController/backoff
  retries, `modal.ondismiss`, `payment.failed`, three payment states and session-storage
  recovery; `views/orders/show.ejs` renders payment/refund states and stops polling terminal
  orders. New `tests/unit/payment-reliability.test.js` (34 tests). No price, discount, gateway
  or credential change; no production data touched. Reports:
  `Build/Reports/FLASHFOODS_PAYMENT_RELIABILITY_IMPLEMENTATION.md` and
  `Build/Reports/FLASHFOODS_PAYMENT_RELIABILITY_TEST_MATRIX.md`.
- **Uncommitted (2026-11-14, follow-up):** `payment.failed` no longer cancels the order. The
  handler appends the attempt to `Order.paymentAttempts` (payment id, status, event timestamp,
  error code/description, webhook event id; last 10 kept) and leaves the order
  `pending_payment` with its pickup slot reserved, because Razorpay can capture after a failed
  attempt on the same Razorpay order id. A `paid` order is never downgraded. Late-capture
  recovery now also recognises orders the previous handler cancelled with a failed payment id
  in `paymentNote` (`cancellationActor: "system"`), so pre-fix orders can still be recovered.
  Owner-notification still fires only after the database confirms `paid`. Report:
  `Build/Reports/FLASHFOODS_RAZORPAY_PAYMENT_RETRY_FIX.md`.
- **Uncommitted (2026-11-14, checkout recovery):** the cart page stores the Razorpay order id
  the moment `/create-razorpay-order` succeeds and keeps it through `payment.failed` and
  checkout dismissal; a new `POST /api/payments/razorpay/retry` authorises a same-order retry
  (ownership, payability, gateway payment list, shop keys) and never creates an order, slot or
  inventory hold; `payment.failed` now offers **Retry payment** instead of forgetting the
  reference, and an unknown outcome still offers **Check payment status**. Legacy failed notes
  are no longer labelled "Captured" in admin (`utils/admin.js#paymentStatusLabel`) and a
  cancelled vendor order reads "Not Paid". Report:
  `Build/Reports/FLASHFOODS_CHECKOUT_RECOVERY_HARDENING.md`.

## 4. In-flight features

| Feature | State |
|---|---|
| F09 native-feel student navigation | Phase 1 (baseline) complete; Phases 2–6 pending. No persistent shell implemented. Plan archived at `.AI/Reports/Archive/ai/goal.md` + `roadmap.md`. |
| Inventory availability/stock | direct-stock model locally verified; one completed remote order still has legacy reservation metadata and needs operator-confirmed reconciliation only if physical stock must be changed |
| F17 invoice table/column builder | shipped (Git `93fff74`); earlier "not started" note was stale — mapping v3, editor and renderer all use it |
| F13 production invoice root cause | local hardening done; production diagnosis blocked on access |

## 5. Known issues (open)

1. Easebuzz refunds unimplemented (recorded as pending, manual processing).
2. `paytm` and `bharatpe` are selectable in the schema but unimplemented.
3. No admin audit logging.
4. Password reset does not invalidate existing sessions.
5. Socket.IO has no authentication.
6. Cart is session-only; lost after seven days idle, on logout, or when the cookie is cleared.
7. Invoice PDFs depend on `BILLING_STORAGE_DIR` being persistent and shared.
8. The Razorpay webhook is implemented and hardened but **not registered** in the production
   Razorpay Dashboard. Until it is, browser verification plus reconciliation are the only
   confirmation channels (and the reconciliation late-capture scan covers post-expiry
   captures). Registration steps are in the payment reliability report.
9. Default Playwright config mutates a real database if `MONGO_URI` points at one.
10. Statements in `.AI/Reports/Archive/` about "one E2E test"/"no unit tests" are obsolete — ignore.
11. Both links to `/vendor/menu` read "Shop Settings" (nav + home page, 2026-12-11). The URL
    itself is unchanged because other pages link to it.
12. Google sign-in on the live deployment: the localhost callback reported on 2026-11-10 is
    **resolved**. A full live registration has since succeeded (authorization → consent → callback
    → phone → OTP → account), which proves the callback URI, client and consent screen are all
    accepted by Google. A `redirect_uri_mismatch` on a later **login** is therefore not a request
    defect: `/auth/google/login` and `/auth/google/register` are the same `beginGoogleFlow(intent)`
    factory (`routes/auth.js`), `intent` only selects the session intent and the failure redirect,
    and the two live `Location` headers are byte-identical once `state`/`code_challenge` are masked
    (9 params, 395 query bytes, `cmp` clean) — both accepted by Google 17/17 probes. The only
    variable between the failed login and the successful registration is *when* each ran: Google
    documents that client changes “may take 5 minutes to a few hours” to take effect, so a retry
    inside that window fails exactly like a missing entry. `tests/unit/google-auth.test.js` now
    pins the parity so the two entry points cannot drift. Still unverified: the consent leg in
    this environment, `GOOGLE_CLIENT_SECRET`/`OTP_SECRET`/`RESEND_API_KEY` on Render, and OTP
    delivery (all exercised only by the operator's live registration, not by this repo).

## 6. Priorities

1. Review and commit the food-type classification change together with the current tree.
2. Keep billing safe: production template/activation and storage durability (F13).
3. Decide F09 navigation scope before implementing Phases 2–6.
4. Socket.IO auth before any multi-instance deployment (sessions now persist in MongoDB).
5. Register the production Razorpay webhook (URL `https://flashfoods.in/webhooks/razorpay`,
   events `payment.captured`, `payment.failed`, `order.paid`) with a dashboard-generated
   secret stored as `RAZORPAY_WEBHOOK_SECRET`, then send a test delivery and confirm 200.

## 7. Verification status

- **Admin promotional carousel (2026-12-11):** orchestrator `verify --full` → **PASS**
  (`npm test` 901/901, 0 fail). `promotion.test.js` 18/18 covers input validation, IST parsing,
  link guards, liveness, admin CRUD (list, form, edit, reject, toggle, delete, student 403),
  click counting and 404s for scheduled-off rows, the carousel partial markup, and the home
  liveness query. Image upload itself needs Cloudinary credentials, so only its unconfigured
  failure path is tested.

- **Category timings cart enforcement (2026-12-11):** orchestrator `verify --full` → **PASS**
  (`npm test` 883/883, 0 fail). `category-timings.test.js` 14/14: the three new cases cover a
  direct out-of-window `POST /cart/add` (403), an in-window add that still redirects (302), and
  `buildOrderItemsFromCart` refusing a timed-out item then accepting it inside the window.

- **Category timings (2026-12-11):** orchestrator `verify --full` → **PASS** (`npm test` 880/880,
  0 fail; syntax checks clean). Focused run: `category-timings.test.js` 11/11 — pure window and
  validation cases plus live saves, rejection, remove-by-checkbox, and a student menu render
  where an out-of-window cheaper item stays unavailable after a price sort.

- **Inventory add-form food type + nav rename (2026-12-11):** orchestrator `verify --full` →
  **PASS** (`npm test` 869/869, 0 fail; syntax checks clean). Focused run:
  `menu-food-type.test.js` 26/26 (four new cases: add-form radios, create with `both`, create
  without a type, invalid type rejected). The nav label "Shop Settings" has no test assertion,
  so the rename could not break a test.

- **Vendor menu page settings only (2026-12-11):** orchestrator `verify --full` → **PASS**
  (`npm test` 865/865, 0 fail; syntax checks clean). Focused runs: `menu-food-type.test.js` 22/22,
  `vendor-inventory.test.js` 23/23, `inventory.test.js` 21/21. Two tests that drove the removed
  vendor-page inventory panel were replaced: the mobile/desktop overflow check now covers the
  settings cards, and the panel stepper autosave test was dropped because that UI no longer exists
  (Inventory's own steppers are covered in `vendor-inventory.test.js`).

- **Global vendor new-order redirect (2026-12-11):** orchestrator `verify --full` → **PASS**
  (`npm test` 866/866, 0 fail; syntax checks clean). Focused reruns: `fcm.test.js` 17/17,
  vendor order-page render suite 63/63. The prior `shop-hours` browser timeout did not recur.
  Committed on `main` and pushed to `origin`.

- **Pickup UI recovery (2026-12-08):** focused F07/QR guard **36/36**, related regression set
  **190/190**, and clean full `npm test` **760/760**. Toggle effective-state sync and midnight
  override expiry added two tests after that run; latest full `npm test` is **762/762**. Isolated Chromium checks cover
  320/375/390/768/1280/1440, global panel hierarchy and visibility, responsive action layout,
  polling while typing and during verification, QR close/reopen/track cleanup, native OTP/manual
  fallback, and zero console/page errors. Screenshots: `QA/Pickup-Verification-Recovery/`.
  The first full run had three unrelated browser timeouts; those files passed **52/52**
  sequentially before the clean rerun. `git diff --check` clean. No live service or production
  database was touched.
- **Order fulfilment (2026-12-04):** `npm test` → **730/730 pass** (51 files).
  Focused: `order-automation` 19/19 (defaults, exact-true validation, snapshots, due/missing
  dates, early ready, repeated/concurrent sweeps, two fresh processes with one winner, SIGKILL
  restart catch-up), `vendor-manual-complete` 19/19 (JSON/HTML, illegal states, replay,
  authorization, manual↔QR/OTP races, unchanged stock), `billing-access` 13/13 (manual
  completion issues one invoice and reuses it), `f07-pickup` and `discount` green after their
  stale prohibition/count assertions were updated without weakening OTP/QR checks.
  Isolated Chromium QA: **71/71** at 320/375/390/768/1280/1440 (no overflow, primary vs
  outline action styles, default-OFF toggle, manual completion handover, persisted setting).
  `node --check` and `git diff --check` clean. No live FCM, gateway, deploy or configured
  database was touched.

- **Google auth run (2026-11-07):** `node --test tests/unit/google-auth.test.js` → 39/39 pass
  (including student/vendor/admin password login, Google failures with missing OAuth
  credentials, manual-registration closure, OTP expiry/attempts/cooldown/hash, session
  rotation and role assignment); `node --test tests/unit/auth-redirect.test.js` → 5/5 pass;
  full `npm test` → 530/540 pass.
  The 10 failures are the pre-existing browser checks confirmed by running the same two
  suites in a clean `git worktree` at `5b220db` (identical 10 failures). Live Google OAuth,
  Resend delivery and the browser OAuth round-trip were **not** exercised. `node --check` on
  every changed server module and EJS compilation of the four auth views were clean.
- Latest local run (2026-11-05): **501 unit tests pass** (40 files, in-memory MongoDB),
  including 22 menu food-type tests (add/edit persistence, form preselection, four filter
  chips with Both independent of Veg/Non-Veg, search composition, legacy unclassified
  records, invalid input, cross-shop denial, and the full add → edit → reclassify →
  storefront-chip browser flow) and 11 menu-import tests (Import Ready unchanged, Import All
  coverage, unavailable unpriced rows, duplicate handling, idempotency, retry skipping,
  authorization, session isolation, and the Playwright confirm/cancel flow).
- Student Home layout run (2026-11-05): 221 isolated browser assertions pass at
  320/375/390/414/766/1024/1280/1440/1920 — identical layout signature at every width,
  no overflow, 2-column cards, centred floating nav, glass material, backdrop, nav clearance,
  add-to-cart badge `1`, all three other nav destinations resolve and stay outside the
  Home scope, and the notification control still reports state. No console errors or failed
  page requests.
- **Student Portal fluid width (2026-11-05):** 1045 isolated browser checks pass at
  320/375/393/430/600/766/767/820/1024/1280/1440/1648/1920 across `/`, `/shops`, `/shops/main-canteen`,
  `/orders`, `/orders/:id`, `/cart`, `/profile` — no horizontal overflow anywhere, ≤766px keeps the
  approved two-up grid and single-column canteen list, ≥767px fills the viewport (gutter ≤ 40px),
  dish grid 3→5 columns, canteen 1→4, orders 2→4, menu card grid, nav spans the portal width
  with equal items, page end clears the nav, vendor + admin pages have no student shell/nav and
  no overflow, nav destinations + active state, cart stepper and home add-to-cart all verified.
  {"pass": 1045, "fail": 0}.
- `node --check` on every changed server module, EJS compilation of the touched views and
  `git diff --check` were clean in the same session.
- **OAuth redirect-origin guard (2026-11-10):** `node --test tests/unit/google-auth.test.js` →
  43/43 pass (39 existing + 4 new: guard classification, production refusal of a localhost
  callback, production acceptance of the `APP_URL` callback, development localhost preserved);
  `node --test tests/unit/auth-redirect.test.js` → 5/5 pass; full `npm test` → 554/564 with the
  same 10 pre-existing browser failures listed in §5.14 (no new failures). `node --check` clean
  on `utils/google-auth.js`, `routes/auth.js` and the test file. Live Render checks were read-only
  HTTP requests (`/login`, `/auth/google/login`, `/version.json`); no credentials, authorization
  codes, tokens or session cookies were recorded. A live Google/Resend round-trip was **not** run.
- **Production readiness audit (2026-11-10, read-only):** `/version.json` → `ea01b19…ceee6`
  (matches local `HEAD` and `origin/main`); `/login` 200 with one `auth/google` link and
  `connect.sid` (`HttpOnly; Secure; SameSite=Lax`); `/signup` 200 with the Google link;
  `/auth/google/{login,register}` 302 to `accounts.google.com` with
  `redirect_uri=http://localhost:3000/auth/google/callback` and S256 PKCE; callback with a bogus
  state → 302 `/login` (route live, one-shot state enforced); `/api/auth/me` 401; `/shops` 200
  (Atlas reachable). No secrets, codes, tokens or cookie values recorded. Local
  `tests/unit/google-auth.test.js` re-run: 43/43.
- **OAuth redirect_uri mismatch investigation (2026-11-10, read-only, no config changed):**
  both start routes decoded → exactly one `redirect_uri`, `https://flashfoods.in/auth/google/callback`
  (42 bytes, plain ASCII), one `client_id`, one `state` (64 hex), one S256 `code_challenge` (43),
  `scope="openid email profile"`; 10 requests per route → one identical `client_id|redirect_uri`
  fingerprint, `cf-cache-status: DYNAMIC`, no stale instance. Handing Google the literal emitted
  URL (state + PKCE included) → **ACCEPTED** 6/6 (`/v3/signin/identifier`, `app_domain=https://flashfoods.in`).
  Controls with the same client → `redirect_uri_mismatch` for `//auth/google/callback`,
  `/auth/google/callback/`, `/Auth/google/callback`, `/auth/google/callback?x=1`, `http://`, `www.`;
  `https://flashfoods.in:443/…` accepted. Bogus `client_id` → error page (validation is
  client-specific). `www.` and `http://` 301 to the apex before any OAuth start. Repo contains
  one OAuth client (local `.env` agrees). No browser session, cookie or consent was used; the
  browser-visible error URL was not available for comparison.
- **Login-only `redirect_uri_mismatch` follow-up (2026-11-10, read-only + one test):** registration
  succeeded live, then login failed. Both start routes re-measured in the same minute: identical
  9-param request, `cmp` byte-identical after masking `state`/`code_challenge`; Google accepted
  the live login URL 17/17 (one transient `/signin/oauth/error` in an early burst, not
  reproducible at 3s spacing or in later bursts). No `authError` artifact exists locally
  (`authError` appears nowhere in the repo), so the recorded browser URL could not be decoded;
  current output contains no parameter that could produce the mismatch. Added the parity test
  “login and register emit the same Google authorization request”: `tests/unit/google-auth.test.js`
  44/44.
- **Payment reliability (2026-11-14):** full `npm test` → **649/649 pass** (46 files,
  including `payment-reliability` 50/50 after the `payment.failed` and same-order-retry work). Focused regression set
  (`webhook-signature`, `payment-verification`, `inventory`, `order-cancel`, `order-adjust`,
  `notification-dispatch`) 59/59; `stage1-comprehensive` 10/10; re-run of
  `payment-reliability` + `stage1-comprehensive` after the final view edit 44/44.
  `node --check` on every changed server module, EJS compile of `views/cart/index.ejs` and
  `views/orders/show.ejs`. No real payment, refund, deploy or dashboard change was made;
  browser-level checkout behaviour remains unexercised because it needs a live gateway.
- **Regression remediation (2026-11-13):** R1–R5 fixed and verified. `vendor-completed-orders`
  17/17, `student-vendor-contact` 9/9, `menu-availability-sort` 10/10, related inventory/menu/
  prep/cart suites 90/90, full `npm test` **599/599**. R1 hidden rules, R2 44px contact targets,
  R3 `minmax(min(100%,300px),1fr)`, R4 `data-menu-order`, R5 order-card/contact/toolbar CSS
  restored without reverting the student portal rewrite. The student search failure was a
  harness `currentUser` bug, corrected in the test only. `node --check`, 54-view EJS compile and
  `git diff --check` pass. Default Playwright E2E was not run (destructive). No commit/deploy.
- No deployment was performed or verified in this repository session.
