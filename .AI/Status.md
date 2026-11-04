# Status — Current State

> Snapshot: **2026-11-04**. Revision `7ce7d00` plus uncommitted work described below.
> Status answers "what is true now". History answers "what happened and why".

## 1. Runtime state

- Express 5 (ES modules), MongoDB/Mongoose, EJS SSR, Socket.IO, FCM, PWA service worker.
- Unit suite: `npm test` (35 files). E2E: four Playwright configs (see `.AI/Testing.md`).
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
| QR pickup (primary) + OTP (backup) | working | QR/OTP guard suites, replay tests |
| Vendor order console, pending counts | working | vendor E2E, socket emit sites |
| FCM vendor/student notifications | working | dispatch/targeting unit tests |
| Menu import (Gemini), menu edit, reset | working | unit + admin flows |
| Vendor/admin menu item card (availability pill, inventory stepper) | working; isolated browser interaction checks | `views/partials/menu-manager.ejs`, `tests/unit/inventory.test.js` |
| Vendor Inventory page (stock, default stock, prep time, daily reset) | working; isolated backend + browser tests | `views/vendor/inventory.ejs`, `routes/vendor-inventory.js`, `utils/inventory-reset.js`, `tests/unit/vendor-inventory.test.js` |
| Admin shops/vendors/students/orders/analytics | working | admin routes, analytics utils |
| Custom invoice templates + issuance + download | working | billing suites (361 unit at last run) |
| PWA (SW, version, update banner) | working | `public/sw.template.js`, update-manager |
| Graphify knowledge graph | updated 2026-11-04 after the Inventory page/reset work (1,551 nodes, 3,899 links, 102 communities) | `graphify-out/graph.json` |

## 3. Uncommitted work in the tree

- **Vendor Inventory page + daily stock reset — implemented in the working tree, not committed.**
  `defaultStock`/`prepTimeMinutes`, `Shop.inventoryResetTime`/`timezone`, `InventoryReset`,
  `utils/inventory-reset.js`, `routes/vendor-inventory.js`, the new page/partial and the
  focused test file are active uncommitted work. Image upload reuses the existing Cloudinary
  pipeline; no upload was exercised because no Cloudinary credentials are configured locally.
- **Direct-stock inventory migration — implemented in the working tree, not committed.**
  `utils/inventory.js`, the order deduction ledger, payment confirmation paths, vendor/student
  UI and focused tests are active uncommitted work. Legacy reservation fields remain only for
  audit and are not active accounting inputs.
- The compact graph context (`AI_CONTEXT.md`, `AI_CONTEXT_INDEX.md`) was generated in the
  previous session and now lives under `.AI/Graphify/`.
- **Cart quantity stepper — implemented, not committed.** `routes/cart.js` returns
  authoritative JSON cart state for `POST /cart/line`; `views/cart/index.ejs` uses
  debounced single-flight autosave; `tests/unit/cart-line.test.js` covers the endpoint.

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

## 6. Priorities

1. Complete the final Graphify update and review the direct-stock inventory migration.
2. Keep billing safe: production template/activation and storage durability (F13).
3. Decide F09 navigation scope before implementing Phases 2–6.
4. Session store + Socket.IO auth before any multi-instance deployment.
5. Remove the temporary payment debug logging before production.

## 7. Verification status

- Last recorded full runs (2026-11-01): 361 unit tests, billing E2E 2/2, invoice-view 3/3,
  vendor-profile 15/15. These predate the current uncommitted inventory changes.
- Latest local run (2026-11-04): 440 unit tests pass (37 files, in-memory MongoDB), including
  22 direct-stock inventory tests and 18 vendor-inventory tests covering default/current
  separation, scheduled-reset idempotency and catch-up, reset no-clobber, manual reset,
  validation, authorization, order prep snapshots and responsive browser checks.
  The cart stepper remains covered by its isolated in-memory browser harness.
- A read-only audit of the configured remote database found one completed order holding two
  stale legacy reserved units; no production order, menu item or reservation was modified.
- No deployment was performed or verified in this repository session.
