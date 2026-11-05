# Status — Current State

> Snapshot: **2026-11-05**. Revision `a82c340` plus the uncommitted Student Home
> layout change (mobile presentation at every width) described below. Status answers "what is true now".
> History answers "what happened and why".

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
| Student Home layout | working; the mobile presentation is the only presentation at every width (centred 760px column, portal backdrop, glass cards, floating nav, Liquid Glass lens) scoped to `student-home-page` body class only; **global mobile shell** (`student-mobile-shell`) now carries the same presentation to every student portal route (`/`, `/shops`, `/shops/*`, `/orders`, `/cart`, `/profile`) at every width; other student pages keep their desktop layouts | `views/partials/header.ejs`, `public/styles.css`, `public/js/student-glass.js`, `views/shops/index.ejs`, `views/shops/menu.ejs`, `views/cart/index.ejs`, `views/orders/index.ejs`, `views/profile/index.ejs` |
| Admin shops/vendors/students/orders/analytics | working | admin routes, analytics utils |
| Custom invoice templates + issuance + download | working | billing suites |
| PWA (SW, version, update banner) | working | `public/sw.template.js`, update-manager |
| Graphify knowledge graph | updated 2026-11-05 after the food-type work | `graphify-out/graph.json` |

## 3. Working tree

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
- **Global mobile shell (2026-11-05):** `header.ejs` was extended to add `student-mobile-shell`
  to all student portal routes (`/`, `/shops`, `/shops/*`, `/orders`, `/cart`, `/profile`).
  CSS in `public/styles.css` and JS in `public/js/student-glass.js` were re-scoped from
  `.student-home-page` to `.student-mobile-shell`, so the mobile presentation (stacked hero,
  two-up dish grid, single-column Why cards, 35% glass cards, photographic backdrop, floating
  four-item bottom nav with Liquid Glass, profile avatar header, no desktop nav links) is
  the only presentation at 320→1920 across every student portal page. Verified with 642
  isolated browser assertions across all five routes at 320/375/390/414/766/1024/1280/1440/1920.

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
- **Global mobile shell (2026-11-05):** 642 isolated browser assertions pass at
  320/375/390/414/766/1024/1280/1440/1920 across all student portal routes
  (`/`, `/shops`, `/shops/*`, `/orders`, `/cart`, `/profile`) — identical chrome (nav visible/frosted,
  backdrop present, liquidgl lens, centred 760px column, no overflow, header links hidden,
  glass cards, mobile canteen cards, search visible, stepper, badge) and layout signature
  at every width. No desktop nav, no horizontal overflow, no new dependencies. {"pass": 642, "fail": 0}.
- `node --check` on every changed server module, EJS compilation of the touched views and
  `git diff --check` were clean in the same session.
- No deployment was performed or verified in this repository session.
