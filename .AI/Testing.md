# Testing

> Verified 2026-12-08 (`e681f46` plus master reliability work). Commands
> below are the literal `package.json` scripts unless explicitly marked serialized.
> Never claim a suite passed without running it.

## 1. Frameworks

| Layer | Tool | Location |
|---|---|---|
| Unit / integration | `node --test` + `mongodb-memory-server-core` | `tests/unit/**/*.test.js` (52 files, 762 tests: latest `npm test` 762 pass, 0 fail; browser checks run inside these files on Chromium) |
| Browser E2E | Playwright | `tests/e2e/`, `tests/mobile/`, `tests/instrumentation/` |
| Isolated HTTP harnesses | Node scripts, in-memory Mongo | `scripts/qa-*.mjs` |
| Diagnostics | read-only Node scripts | `scripts/diagnose-*.mjs` |

## 2. Commands

```bash
npm test                      # node --test --test-concurrency=4 "tests/unit/**/*.test.js"
node --test --test-concurrency=1 "tests/unit/**/*.test.js" # serialize on resource-constrained hosts
npm run test:e2e              # default Playwright config — DESTRUCTIVE, see §6
npm run test:e2e:vendor-profile
npm run test:e2e:billing
npm run test:e2e:invoice-view
```

Focused checks:

```bash
node --check <changed-file>.js
node scripts/measure-invoice-render.mjs
node scripts/diagnose-production-billing.mjs <24-hex-order-id>   # read-only
```

## 3. Unit suite

- In-memory MongoDB only; no configured database is touched.
- Groups: inventory, money/order math, discounts, parcel charges, cancel/adjust,
  pickup slots, item prep precedence + menu descriptions (`item-prep-time.test.js`),
  QR/OTP, order automation + manual completion (`order-automation.test.js`,
  `vendor-manual-complete.test.js`), Google authentication + registration OTP (`google-auth.test.js`),
  signatures, webhook verification, payment verification,
  FCM dispatch/targeting, invoice pipeline (data, mapping, numbering, immutability,
  reset, field fitting, header measurement), billing access control (student read-only,
  vendor generation, shop scope, concurrency, pickup issuance), menu reset, menu food-type
  classification, shop hours, permissions, vendor analytics.
- Tests are the executable specification for money and state transitions. A change there
  without a test is incomplete.

## 4. Playwright suites

| Config | Specs | Environment |
|---|---|---|
| `playwright.vendor-profile.config.js` | `tests/e2e/vendor-profile.spec.js` (15) | isolated harness, in-memory Mongo, port 3123 |
| `playwright.billing.config.js` | `tests/e2e/billing-template.spec.js` (2) | isolated billing harness, `testing` shop; currently blocked before billing by a pre-existing editor-update assertion at spec line 458 |
| `playwright.invoice-view.config.js` | `tests/e2e/invoice-view.spec.js` (4) | isolated server, seeded issued invoice; includes vendor bill download |
| `playwright.config.js` | `smoke`, `login`, `permissions`, `student-workflow`, `mobile/*`, `instrumentation/*` | **default config — see §6** |

The isolated pattern (`scripts/qa-vendor-profile-server.mjs`, `scripts/qa-billing-server.mjs`)
overrides `MONGO_URI`/`MONGODB_URI` with an in-memory URI before the app loads and seeds
its own fixtures. New E2E work must follow it.

## 5. Minimum verification by area

| Area touched | Minimum verification |
|---|---|
| Money, totals, discounts, parcel | unit math tests + checkout path |
| Order status transitions | atomic transition tests incl. illegal transition |
| Inventory | direct availability, confirmation deduction, idempotent restoration, concurrency, autosave and live availability (`inventory.test.js`) |
| Inventory page / daily reset / prep time | default-vs-current separation, scheduled idempotency + catch-up, reset no-clobber, manual reset, validation, authorization, order prep snapshot, responsive browser checks (`vendor-inventory.test.js`) |
| Item prep priority / student descriptions | effective item prep = item ?? shop global; order lead = MAX (not sum/first); both slot and free-form paths enforce it from DB records; capacity unchanged; item prep survives price/description/global edits; descriptions render once and blanks are omitted (`item-prep-time.test.js`) |
| Menu food-type classification | add/edit persistence, edit preselection, the four chips (Both independent of Veg/Egg/Non-Veg), search + filter composition, legacy unclassified handling, invalid input rejection, cross-shop denial, browser add → edit → reclassify → storefront flow (`menu-food-type.test.js`) |
| Admin menu import | Import Ready unchanged; Import All includes flagged/unpriced rows, unpriced rows stay unorderable, missing food type stays unclassified, duplicates import separately, same-session resubmit and retry cannot duplicate, non-admin and cross-shop denial, Playwright confirm/cancel (`menu-import-all.test.js`) |
| Payments/webhooks | signature + amount verification, idempotency |
| Pickup (QR/OTP) | success, replay 409, wrong shop/vendor/order |
| Order automation + manual completion | setting default OFF and persistence, dirty/saved state, exact-true validation, acceptance snapshot (setting + valid pickup Date), per-order eligibility, due/overdue dates, early manual ready, one atomic transition and one notification under repeated/concurrent sweeps including two processes, restart catch-up, batch/failure handling, structured log records (`order-automation.test.js`); manual completion success JSON/HTML, every illegal status, replay, cross-shop/anonymous denial, manual↔QR/OTP races, unchanged stock and invoice issuance (`vendor-manual-complete.test.js`, `billing-access.test.js`) |
| Shop availability synchronization | effective availability = active + manual preference + existing IST-hours helper; open-inclusive/close-exclusive, overnight, invalid/legacy behavior, no mutation of `Shop.isOpen`, changed-only callbacks, callback retry, stale observation protection, two independent processes and real server boot/30s/restart, vendor/admin writes, separate public Socket.IO room, versioned snapshots/tombstones, shop listing/menu refresh + item deletion/reset/shop deletion (including reconnect), PWA pageshow, order initiation guards, existing-order fulfilment after close (`shop-availability.test.js`, `shop-hours.test.js`, `shop-status-toggle.test.js`, `order-automation.test.js`) |
| Vendor pickup UI | Complete Order primary at all supported widths; one always-visible global OTP/QR panel above cards; desktop side-by-side/mobile adaptive actions; no OTP in polling JSON or client matching; poll preserves global OTP value/focus and defers during verification; camera close/reopen/track cleanup + Complete Order browser flows; no-JS OTP/manual forms; details-page parity and zero console/page errors (`shop-hours.test.js`, `f07-pickup.test.js`, `f07-qr-guard.test.js`) |
| Invoices | render, numbering, immutability, fallback, GST-inclusive breakdown (₹790, ₹355, 1–500 paise reconciliation, rendered PDF text), student read-only access, vendor generation, cross-shop/non-completed denial, concurrency, pickup auto-issuance (`billing-access.test.js`) |
| Auth/authorization | role blocks + cross-owner access |
| Session persistence | login issues a seven-day cookie; session survives a SIGKILLed Node.js process and a second instance; activity rolls cookie + store expiry forward; expired session redirects to login; logout deletes the document; `saveUninitialized: false` holds (`session-persistence.test.js`, worker `tests/fixtures/session-persistence-worker.mjs`) |
| Google auth / registration OTP | token verification (audience, issuer, expiry, verified email, malformed token), login linking/conflict/vendor refusal, OTP hash/expiry/replay/attempts/cooldown/concurrency, session rotation, password + reset regression (`google-auth.test.js`) |
| Views/CSS | desktop unchanged (min-width 768) when mobile UI changes; order search/filter hidden-state, 44px contact targets, 320px overflow and restored card/toolbar computed styles (`vendor-completed-orders.test.js`, `student-vendor-contact.test.js`) |
| Student menu live ordering | availability-first + pre-partition alphabetical order after enable/disable/restock and refresh (`menu-availability-sort.test.js`) |

## 6. Destructive / blocked surfaces

- **`npm run test:e2e` (default config) must not run against a configured database.**
  `tests/global-setup.mjs` connects with `MONGO_URI` and mutates real shop/user records —
  the mechanism of the 2026-08-19 incident. Run it only in a proven isolated environment.
- `npm run seed` deletes documents. Never run against shared/production data.
- Unit tests make no live gateway, FCM, Cloudinary, Gemini or Resend calls. Do not add one.

## 7. Evidence rules

- Record the exact command and pass/fail counts.
- Report blocked tests with the blocker, never as passes.
- A green unit suite is not a production-readiness claim.
- Never weaken an assertion, skip a test, or suppress an error to get green.

## 8. Historical baselines (evidence only, not current counts)

| Date | Result |
|---|---|
| 2026-09-24 | QA 68/68 live checks PASS; 301 unit tests |
| 2026-10-30 | 332 → 340 unit; billing E2E 1/1; vendor-profile 15/15 |
| 2026-10-31 | F13: 341 unit; invoice-view 3/3 |
| 2026-10-31 | F14: 346 unit; billing 1/1 |
| 2026-11-01 | F15/F16: 361 unit; billing 2/2; invoice-view 3/3; vendor-profile 15/15 |
| 2026-11-14 | Payment reliability: `npm test` 639/639 (new `payment-reliability` 40/40); focused payment/inventory/cancel/adjust/notification/webhook-signature 59/59; `stage1-comprehensive` 10/10 |
| 2026-11-14 | Checkout recovery hardening: `npm test` 649/649 (`payment-reliability` 50/50, incl. same-order retry, reload recovery, duplicate submissions, display labels) |
| 2026-11-16 | Vendor-controlled billing: `npm test` 664/664; focused billing/order set 94/94 (`billing-access` 12/12, `vendor-completed-orders` 20/20); invoice-view E2E 4/4. Billing-template E2E fails at its editor step 458 identically on clean `bd76d43` (pre-existing). |
| 2026-11-16 | GST-inclusive invoices: `npm test` 671/671; focused invoice/billing set 100/100; invoice-view E2E 4/4. Billing-template E2E still stops at its pre-existing editor step 458. |
| 2026-12-02 | Persistent sessions: `npm test` 679/679 (`session-persistence` 8/8); production-shaped boot against in-memory Mongo created the `expires_1` TTL index and served `/`. Stabilized: unread fetch bodies held sockets open (~3s `server.close`), and shutdown raced connect-mongo index creation (`MongoClientClosedError`); fixed with `Connection: close`, `closeAllConnections()` and awaited store readiness. Restart test now SIGKILLs process A and authenticates its cookie in process B. Three consecutive full runs 679/679. |
| 2026-12-04 | Order fulfilment: `npm test` **730/730** (`order-automation` 19/19 incl. SIGKILL restart catch-up and a two-fresh-process winner race; `vendor-manual-complete` 19/19; `billing-access` 13/13 with real manual invoice issuance/reuse; `discount` updated for the third settings card; `f07-pickup` updated for the primary Complete Order action while retaining OTP/QR assertions). Isolated Chromium checks 71/71 across 320/375/390/768/1280/1440: no overflow, primary/secondary action styles, default-OFF toggle, completion handover and persisted setting. No live FCM, payment or production database was touched. |
| 2026-12-08 | Master reliability: `npm test` **752/752** (runner concurrency capped at 4). Added eligibility-without-pickup, closed-shop acceptance/auto-ready, structured sweep logs, shop availability process/IST boundary + real server boot/30 s/restart tests, settings dirty-state browser test, Complete Order/OTP/QR responsive polling checks, versioned public status socket + PWA resume, menu item deletion/admin reset/shop deletion sync, all order initiation guards, and no-JS OTP/manual completion. `npm run build` passed. An earlier uncapped parallel run exceeded this host's MongoMemoryServer/Chromium startup capacity; capping concurrency to 4 stabilized the full suite. No production DB, payment, deployment or environment setting was changed. |
| 2026-12-08 | Pickup UI recovery: focused F07/QR guard **36/36**, related pickup/inventory/billing/automation/availability set **190/190**, full `npm test` **760/760** on clean rerun. Chromium covers 320/375/390/768/1280/1440, global panel ordering and visible OTP, responsive actions, polling during typing and verification, QR close/reopen/track cleanup, OTP/manual no-JS fallback, and zero console/page errors. The first full run had three unrelated browser timeouts; those files passed **52/52** sequentially before the clean full rerun. Screenshots: `QA/Pickup-Verification-Recovery/`. |
| 2026-12-09 | Toggle effective-state sync + midnight override expiry: vendor toggle paint and `aria-pressed` follow effective availability only (manual preference kept for toggle intent); `Shop.manualOverrideAt` stamps each toggle and the availability calculation ignores overrides from a previous IST day. Focused shop suites **62/62**, full `npm test` **762/762** (adds midnight-expiry, override-stamp and `aria-pressed` Chromium assertions at 320/375/390/768/1280). |

### Payment reliability suite (`tests/unit/payment-reliability.test.js`)

In-memory MongoDB + fake gateway via `utils/razorpay-gateway.js`
(`setRazorpayGatewayForTests`); no network, no real payment, no real refund. Covers browser
verification (confirm, replay, invalid signature, amount/currency mismatch, uncaptured,
gateway error, verify↔webhook race), webhook (`payment.captured`, duplicate, invalid
signature, missing secret, `order.paid` captured/authorized, `payment.authorized`,
late-capture recovery, late-capture refund, already-refunded, manual-review), the
`payment.failed` retry lifecycle (failed attempt keeps the order payable and its slot, then a
capture confirms the same order; failed→captured; captured→delayed failed never downgrades;
several failed attempts create no duplicate order; duplicate failed delivery is recorded once;
failed attempts do not block the expiry lifecycle; legacy cancelled-on-failure orders are
recovered), reconciliation (confirm, authorized-not-captured, gateway hold, expiry
guard, authoritative no-capture cancellation, sweep summary, refund retry, late-capture
scan), student status endpoints (ownership, recovery trigger), and structural checks on the
cart/order views. Browser-level checkout behaviour is **not** exercised (requires a real
gateway).

Run the suite rather than trusting these numbers.
