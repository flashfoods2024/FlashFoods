# Status — Current State

> Snapshot: **2026-11-07**. Revision `5b220db` plus the uncommitted Google authentication /
> Google-only student registration and item-prep/description changes described below. Status
> answers "what is true now". History answers "what happened and why".

## 1. Runtime state

- Express 5 (ES modules), MongoDB/Mongoose, EJS SSR, Socket.IO, FCM, PWA service worker.
- Unit suite: `npm test` (42 files, 560 tests at the latest run; 550 pass, 10 pre-existing
  browser failures in two vendor suites — `.AI/Testing.md` §9). E2E: four Playwright configs.
- CI: `.github/workflows/playwright.yml`.
- No rate limiting by product policy. No SPA, no bundler, no build step for client JS.

## 2. Implemented and verified

| Area | State | Evidence |
|---|---|---|
| Auth — email/password login, logout, password reset | working, unchanged | `routes/auth.js`, `tests/unit/auth-redirect.test.js` |
| Auth — Google sign-in (students) + Google-only registration with emailed OTP | implemented and unit-tested; live Google/Resend round-trip **not** verified | `routes/auth.js`, `utils/google-auth.js`, `models/OtpChallenge.js`, `tests/unit/google-auth.test.js` |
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
| Item prep priority + student descriptions | working; effective prep = item ?? shop global, order lead = MAX across DB lines, enforced for slot and free-form checkout; menu renders stored descriptions and omits blanks | `utils/prep-time.js`, `utils/pickup-slots.js`, `routes/orders.js`, `routes/cart.js`, `views/partials/menu-table.ejs`, `tests/unit/item-prep-time.test.js` |
| Vendor Discount + Parcel Packaging cards | working; compact shared `.shop-settings-card` UI, header toggles, responsive 320–1280, save behaviour unchanged | `views/partials/menu-manager.ejs`, `tests/unit/discount.test.js` |
| Student Home layout | working; the approved mobile presentation is the only presentation at every width **and now fills the viewport** — no fixed 766px canvas. Scoped to `body.student-mobile-shell` (set in `header.ejs` for student routes `/`, `/shops`, `/shops/*`, `/orders`, `/orders/*`, `/cart`, `/profile`). Above 766px: full-width shell with `clamp(16px, 4vw, 40px)` gutters, fluid card grids (dish 3→5 columns, canteen/order/menu card grids), scaled headings, profile cards paired from 1025px, and a bottom nav that spans the portal width with equal 220px-max items. Other roles' pages never receive the class | `views/partials/header.ejs`, `public/styles.css`, `public/js/student-glass.js`, `views/shops/index.ejs`, `views/shops/menu.ejs`, `views/cart/index.ejs`, `views/orders/index.ejs`, `views/profile/index.ejs` |
| Admin shops/vendors/students/orders/analytics | working | admin routes, analytics utils |
| Custom invoice templates + issuance + download | working | billing suites |
| PWA (SW, version, update banner) | working | `public/sw.template.js`, update-manager |
| Graphify knowledge graph | updated 2026-11-07 after the auth + prep-time/description work | `graphify-out/graph.json` |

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
- **Student Portal fluid width (2026-11-05):** the ≥767px block in `public/styles.css` no longer
  caps `.page-content` at 766px; the shell, page gutters, fixed backdrop, update banner and
  bottom nav are full-bleed/fluid. Card grids, type scale and the profile two-column layout
  were added so wide screens gain columns and card width instead of stretching single cards.
  The glass material default moved to blur 30px / alpha 0.74 / saturate 140% (`paintFrostVars`
  plus the `--nav-frost-*` fallbacks) so content behind the bar reads as frost, not colour noise.
  Only `public/styles.css` and `public/js/student-glass.js` changed; no template, route, model
  or test was touched.
- **Uncommitted (2026-11-07):** Google authentication + Google-only student registration.
  New `utils/google-auth.js`, `models/OtpChallenge.js`, `views/auth/signup-phone.ejs`,
  `views/auth/signup-verify.ejs`, `tests/unit/google-auth.test.js`; modified `routes/auth.js`,
  `models/User.js`, `utils/email.js`, `utils/otp.js` (comment only), `views/auth/{login,signup}.ejs`,
  `public/styles.css` (appended auth rules only), `tests/login.spec.js`, `.env.example`
  (Google/OTP variable names), and `package.json` (`google-auth-library` is now a direct
  dependency; already installed transitively).
  No migration was run and no existing user document was rewritten.
- **Uncommitted (2026-11-07):** item-level preparation time + global fallback and student
  menu descriptions. New `utils/prep-time.js` and `tests/unit/item-prep-time.test.js`;
  modified `utils/pickup-slots.js`, `routes/cart.js`, `routes/orders.js`,
  `views/cart/index.ejs`, `views/partials/menu-table.ejs`, `views/partials/menu-manager.ejs`.
  No schema change or migration.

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
13. Google OAuth and OTP delivery are unverified against live Google/Resend credentials;
    only the flow and verification logic is covered (provider calls stubbed).
14. Ten browser checks in `student-vendor-contact.test.js` (2) and
    `vendor-completed-orders.test.js` (8) fail at `5b220db` **without** the auth change;
    see `.AI/Testing.md` §9. Not caused by the authentication work.

## 6. Priorities

1. Review and commit the food-type classification change together with the current tree.
2. Keep billing safe: production template/activation and storage durability (F13).
3. Decide F09 navigation scope before implementing Phases 2–6.
4. Session store + Socket.IO auth before any multi-instance deployment.
5. Remove the temporary payment debug logging before production.

## 7. Verification status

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
- No deployment was performed or verified in this repository session.
