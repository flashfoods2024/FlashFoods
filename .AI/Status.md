# Status — Current State

> Snapshot: **2026-11-05**. Revision `63234d1` plus the uncommitted food-type
> classification (Veg / Egg / Non-Veg / Both) and menu-import “Import All” changes below. Status answers "what is true now". History
> answers "what happened and why".

## 1. Runtime state

- Express 5 (ES modules), MongoDB/Mongoose, EJS SSR, Socket.IO, FCM, PWA service worker.
- Unit suite: `npm test` (40 files, 497 tests at the latest run). E2E: four Playwright
  configs (see `.AI/Testing.md`).
- CI: `.github/workflows/playwright.yml`.
- No rate limiting by product policy. No SPA, no bundler, no build step for client JS.

## 2. Implemented and verified

| Area | State | Evidence |
|---|---|---|
| Auth (signup/login/logout/password reset) | working | `routes/auth.js`, `tests/unit/auth*.test.js` |
| Student profile, vendor profile + analytics | working | vendor-profile unit + E2E |
| Shop hours, pickup slots, discounts, parcel | working | unit suites (hours, slots, discount, pricing) |
| Cart → checkout → order lifecycle | working | `stage1-comprehensive`, order-math suites |
| Cart quantity stepper + autosave | working; isolated browser checks | `views/cart/index.ejs`, `routes/cart.js`, `tests/unit/cart-line.test.js` |
| Razorpay, Easebuzz, PhonePe payment paths | working | verify/callback/webhook unit tests |
| Razorpay webhook (signature, idempotency) | working | webhook signature + idempotency tests |
| Cancel / partial adjustment / refunds | working for Razorpay + PhonePe | cancel/adjust suites |
| QR pickup (primary) + OTP (backup) | working; verification UI lives on Pending Orders, legacy `GET /vendor/verify` page removed (404) | QR/OTP guard suites, replay tests |
| Vendor order console, pending counts | working | vendor E2E, socket emit sites |
| FCM vendor/student notifications | working | dispatch/targeting unit tests |
| Menu import (Gemini), menu edit, reset | working | unit + admin flows |
| Vendor/admin menu item card (availability pill, inventory stepper, food type) | working; isolated browser interaction checks | `views/partials/menu-manager.ejs`, `tests/unit/menu-food-type.test.js` |
| Menu food-type classification (Veg / Egg / Non-Veg / Both) | working; vendor + admin forms persist the canonical `MenuItem.foodType`; chips filter on it by exact value, so Both stays distinct | `utils/food-type.js`, `routes/vendor.js`, `routes/admin.js`, `tests/unit/menu-food-type.test.js` |
| Admin menu import — Import All | working; `importMode=all` imports every submitted row, stores unpriced rows unavailable, reports a server-computed summary, and is single-flight per staged session | `routes/admin.js`, `menu-import/store.js`, `views/admin/vendors/menu-import-result.ejs`, `tests/unit/menu-import-all.test.js` |
| Vendor Inventory page (stock, default stock, prep time, daily reset) | working; isolated backend + browser tests | `views/vendor/inventory.ejs`, `routes/vendor-inventory.js`, `utils/inventory-reset.js`, `tests/unit/vendor-inventory.test.js` |
| Vendor Discount + Parcel Packaging cards | working; compact shared `.shop-settings-card` UI, header toggles, responsive 320–1280, save behaviour unchanged | `views/partials/menu-manager.ejs`, `tests/unit/discount.test.js` |
| Admin shops/vendors/students/orders/analytics | working | admin routes, analytics utils |
| Custom invoice templates + issuance + download | working | billing suites |
| PWA (SW, version, update banner) | working | `public/sw.template.js`, update-manager |
| Graphify knowledge graph | updated 2026-11-05 after the food-type work | `graphify-out/graph.json` |

## 3. Working tree

- Committed at `63234d1` (previous session): vendor inventory page + daily stock reset,
  direct-stock inventory accounting, vendor/student order card rework, cart quantity
  stepper, student order search.
- **Uncommitted:** menu food-type classification on the vendor/admin menu forms, including
  the `both` (Veg & Non-Veg) value and its filter chip — `utils/food-type.js`, the vendor/admin
  create/edit handlers, `menu-manager.ejs`, `menu-table.ejs`, `menu-table.js`,
  `serializeMenuItem`, and `tests/unit/menu-food-type.test.js`. No migration was run; existing
  items keep their stored value, and records without one stay `unknown`.
- **Uncommitted:** menu-import “Import All” — the `importMode=all` confirm path, session claim
  helpers, the result summary view, the secondary toolbar action and its confirmation, plus
  `tests/unit/menu-import-all.test.js`. Import Ready is unchanged.
- **Uncommitted:** legacy dedicated Verify Pickup page removed — `GET /vendor/verify` route
  and `views/vendor/verify.ejs` deleted, vendor nav/home link removed, OTP/QR HTML fallbacks
  redirect to `/vendor/orders/pending`. Backend `POST /vendor/verify` and
  `/vendor/verify-qr` unchanged.

## 4. In-flight features

| Feature | State |
|---|---|
| F09 native-feel student navigation | Phase 1 (baseline) complete; Phases 2–6 pending. No persistent shell implemented. Plan archived at `.AI/Reports/Archive/ai/goal.md` + `roadmap.md`. |
| Inventory availability/stock | direct-stock model locally verified; one completed remote order still has legacy reservation metadata and needs operator-confirmed reconciliation only if physical stock must be changed |
| F17 invoice table/column builder | investigation complete; implementation **not** started |
| F13 production invoice root cause | local hardening done; production diagnosis blocked on access |

## 5. Known issues (open)

1. Session store is in-memory (MemoryStore) — lost on restart, not multi-instance safe.
2. Easebuzz refunds unimplemented (recorded as pending, manual processing).
3. `paytm` and `bharatpe` are selectable in the schema but unimplemented.
4. No admin audit logging.
5. Password reset does not invalidate existing sessions.
6. Socket.IO has no authentication.
7. Cart is session-only; lost on restart.
8. Invoice PDFs depend on `BILLING_STORAGE_DIR` being persistent and shared.
9. Temporary debug logging in `routes/orders.js` prints partial Razorpay credentials.
10. Default Playwright config mutates a real database if `MONGO_URI` points at one.
11. Statements in `.AI/Reports/Archive/` about "one E2E test"/"no unit tests" are obsolete — ignore.
12. The Inventory page's own "add item" form does not offer a food type; items created
    there are `unknown` until edited from the vendor menu.

## 6. Priorities

1. Review and commit the food-type classification change together with the current tree.
2. Keep billing safe: production template/activation and storage durability (F13).
3. Decide F09 navigation scope before implementing Phases 2–6.
4. Session store + Socket.IO auth before any multi-instance deployment.
5. Remove the temporary payment debug logging before production.

## 7. Verification status

- Latest local run (2026-11-05): **497 unit tests pass** (40 files, in-memory MongoDB),
  including 22 menu food-type tests (add/edit persistence, form preselection, four filter
  chips with Both independent of Veg/Non-Veg, search composition, legacy unclassified
  records, invalid input, cross-shop denial, and the full add → edit → reclassify →
  storefront-chip browser flow) and 11 menu-import tests (Import Ready unchanged, Import All
  coverage, unavailable unpriced rows, duplicate handling, idempotency, retry skipping,
  authorization, session isolation, and the Playwright confirm/cancel flow).
- `node --check` on every changed server module, EJS compilation of the touched views and
  `git diff --check` were clean in the same session.
- No deployment was performed or verified in this repository session.
