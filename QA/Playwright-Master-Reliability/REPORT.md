# FlashFoods — Playwright Master Reliability QA Report

Date: 2026-12-08
Branch: `main` (uncommitted implementation preserved; no commit, push or deploy)
Verifier: automated browser QA against an isolated in-memory application instance

---

## 1. Verdict

**PASS.** The Master Reliability behaviour was reproduced in real Chromium and verified
against persisted database state, not only UI text. Final suite: **17/17 tests passed**
in 3.3 minutes (`artifacts/full-run.log`). No application defect was found, so no
application code was changed. Only QA-only files were added.

An independent review of the first evidence round found test-only weaknesses (page
diagnostics not covering secondary pages, a vacuous shop-deletion menu assertion, a
vacuous inventory check, and several narrowed claims). All were fixed by strengthening
the tests and this report; the full suite was re-run and passed. See §14.

No production data, settings, environment variables, payments, SMS/OTP providers,
email, push or storage were contacted. Nothing was committed or pushed.

## 2. Environment and isolation

- Real `server.js` and real Express/Socket.IO stack, real EJS templates, real client JS.
- Database: `mongodb-memory-server-core` in-memory MongoDB (random `127.0.0.1` port,
  `test` database). `MONGO_URI`/`MONGODB_URI` are overwritten before `server.js` loads,
  so the configured database can never be used.
- All external integrations are blanked before load: FCM (service account + web keys),
  Resend, Gemini, Google OAuth, Cloudinary, AWS, Razorpay (live/test),
  Easebuzz, PhonePe. Server log confirms `FCM disabled`,
  `GEMINI_API_KEY: MISSING`, `RESEND_API_KEY: MISSING`.
- `NODE_ENV` is forced to `test`, so an inherited production value cannot make session
  cookies `secure` over local HTTP.
- Billing storage is redirected to `QA/Playwright-Master-Reliability/artifacts/`.
- Port `3135` only; the harness is started and stopped by the Playwright `webServer`.
  The harness also handles `SIGTERM`/`SIGINT` by disconnecting Mongoose and stopping
  the in-memory Mongo before exit.
- Playwright `@playwright/test` 1.60.0, Chromium (`Desktop Chrome`), `workers: 1`,
  `fullyParallel: false`, no retries, trace retained on failure.
- No `.env`, production config, tracked asset, or application source was modified by
  the QA work. `git status` shows only the pre-existing implementation changes plus the
  new untracked `QA/` directory.

## 3. Scope and requirement mapping

| Requirement | Where proven | Result |
| --- | --- | --- |
| Auto-ready setting: default OFF, unsaved/saved/reloaded | A1 | PASS |
| Legacy document without the setting resolves safely OFF | A1 (raw insert) | PASS |
| Eligibility badge comes from the order snapshot | A2 | PASS |
| Accepting an order without pickup time snapshots OFF | A2 | PASS |
| Full auto-ready workflow: accept → sweep → ready → student view → complete | A3 | PASS |
| Exactly-once transition across a second sweep | A3 | PASS |
| Scheduler restart/catch-up | boot sweep log + R1 | PASS |
| Pending hierarchy: Complete Order primary, verification collapsed | B1 | PASS |
| OTP verification, wrong OTP, cross-shop denial, replay | B2 | PASS |
| QR scanner: collapsed, camera denial, mocked success, wrong-shop, invalid/replay, track stop | B3 | PASS |
| Manual completion + duplicate completion, stock not re-deducted/restored | B4, A3 | PASS |
| Details page on mobile, no-JS completion | B5 | PASS |
| 5s polling preserves disclosure, typed OTP, focus, scanner | B6 | PASS |
| Vendor availability matrix (open/hours-closed/no-hours/inactive/legacy) | C1 | PASS |
| Scheduled closing propagates without touching `isOpen`, hours or `updatedAt` | C2 | PASS |
| Manual toggle vs. hours (outside hours cannot be forced open) | C3 | PASS |
| Closed shop rejects cart/add and order initiation; inactive shop hidden; existing order still completable | C4 | PASS |
| Socket.IO public/vendor room separation, live propagation, reconnect snapshot | C5 | PASS |
| Menu item deletion, admin menu reset, shop-deletion menu clear + tombstone | C6 | PASS |
| DB persistence verified independently of UI messages | stateful tests | PASS |
| No page errors, console errors or 5xx on every opened page | `afterEach` guard | PASS |
| Six-viewport responsive matrix | V1 | PASS |
| Scheduler dispatch skip logged once per transition, roles, all three pickup methods | R1 | PASS |
| Invoice issuance | R1 (`no_active_template`) | UNVERIFIED |

## 4. Method and harness

`harness/qa-master-reliability-server.mjs` boots the in-memory Mongo, seeds dedicated
vendors/shops/menus/orders, writes `artifacts/fixture.json` (base URL, Mongo URI, ids,
QR tokens, log path), mirrors server stdout/stderr to `artifacts/server.log`, then
imports the real `server.js`.

`playwright.config.js` runs only this spec with one worker, headless Chromium, a
180-second per-test timeout, and a `webServer` that starts the harness and waits on
`/login`. `master-reliability.spec.js` connects Mongoose directly to the same in-memory
database and asserts persisted state (`status`, `readyAt`, `pickupMethod`, `isOpen`,
`orderAutomation`, inventory, deleted documents) after every browser action.

Every test installs diagnostics collectors on **every page it opens**, including pages
created through `browser.newPage()` and `context.newPage()`: page exceptions, console
errors, and any HTTP response ≥ 500. `afterEach` fails the test if any tracked page has
a page error, meaningful console error, or 5xx. Selectors are role/text based or stable
`data-*` attributes; no sleeps except deliberate poll/sweep windows.

## 5. Fixtures

- `qa-master` — open 00:00–23:59, automation ON, inventory item (8 units).
- `qa-hours` — definitively outside its scheduled window, one ready order.
- `qa-nohours` — no opening/closing hours, automation OFF.
- `qa-inactive` — `isActive: false`.
- `qa-manual-closed` — `isOpen: false` and outside hours.
- `qa-closing` — open, closing time moved to the next clock minute for C2.
- `qa-delete` — shop with two items: one deleted individually, one survivor used
  to prove the shop-deletion `menu:reset`.
- `qa-legacy` — raw Mongo insert with no `orderAutomation` field.
- Vendor, admin, student and other-student accounts, bcrypt-hashed password.
- Due/future/ineligible/paid/ready orders; camera, QR, OTP, manual, no-JS, polling
  and cross-shop orders; QR tokens minted with the real `createPickupQr`. The manual
  completion fixture carries a persisted `inventoryDeduction` so the stock assertion
  is meaningful.

## 6. Auto-ready automation (A1–A3)

- A1 (3.4s): toggle starts OFF with persisted "OFF", shows "Not saved yet" after a
  real label click, saves, reloads as ON, and the mobile layout has no overflow.
  The legacy raw shop renders unchecked/OFF, proving the missing-field path.
- A2 (2.3s): snapshot-true orders show `AUTO-READY AT PICKUP`; snapshot-false shows
  `MANUAL READY ONLY`; accepting a paid order with no pickup time persists
  `autoReadyAtPickupTime: false` even while the shop setting is ON. Turning the shop
  setting OFF leaves the accepted snapshot true. DB asserted both times.
- A3 (55.8s): a due paid order accepts with snapshot `true`, then the **real 30-second
  scheduler sweep** moves it to `ready_for_pickup` and stamps `readyAt`. Waiting a
  second sweep proves exactly-once (`readyAt` unchanged) and ineligible/future orders
  are untouched. R1 asserts exactly two notification-dispatch attempts (boot catch-up
  + this transition), so the skipped sweep does not re-notify. The student page shows
  "Ready for pickup" with the OTP. Manual completion sets `pickupMethod: manual`; a
  duplicate completion returns 409 and inventory is unchanged.
- Restart behaviour: the harness log records a boot-time catch-up sweep
  (`scanned: 1, ready: 1`) that moved the seeded due order before any browser action,
  i.e. a fresh process performs the same catch-up as a restart.

## 7. Pending Orders and fulfilment (B1–B6)

- B1 (1.9s): ready cards show `Complete Order`; the per-card `details` disclosure and
  the global verification panel are closed and their OTP input/button are hidden at
  desktop and 390×844 with no horizontal overflow.
- B2 (3.3s): another vendor's OTP request is rejected (403/404) and the order stays
  ready. A wrong OTP shows an inline error and changes nothing. The correct OTP
  completes via `pickupMethod: otp`; replay returns 409. The pending JSON payload does
  not contain `pickupOtp` or the OTP value.
- B3 (3.5s): a valid shopA token presented by shopB's vendor is rejected (404,
  wrong-shop) and the order stays ready. Camera denial triggers the "Camera
  unavailable" alert and leaves the order ready. A controlled
  `BarcodeDetector`/`getUserMedia` scan through the real client path completes via
  `pickupMethod: qr`, hides the video and stops the media track. A malformed token
  returns 400 and a replay returns 409.
- B4 (1.0s): manual completion of an order with a persisted stock deduction sets
  `completed`, `pickupMethod: manual`, `collectedAt`, leaves the deduction intact and
  the stock exactly unchanged (no re-deduct, no restore); a duplicate call returns 409.
- B5 (2.2s): details page at 390×844 keeps completion primary and verification
  collapsed; it completes manually. With JavaScript disabled, the same button still
  completes the order (server-rendered form path).
- B6 (7.8s): while the QR video is live the 5-second poll intentionally defers
  rendering; after one poll cycle the open disclosure, typed `12`, focused OTP input
  and live scanner are all preserved. Closing the scanner flushes the deferred render
  and the newly created order appears.

## 8. Effective availability and student restrictions (C1–C4)

- C1 (4.6s): vendor headers match the matrix — open shop available, outside-hours
  shop closed with "outside scheduled hours", no-hours shop open, inactive shop closed
  and the control disabled, legacy shop open. Screenshots per state.
- C2 (1.4m): with `closingTime` set to the next minute, the open vendor page, the
  student `/shops` listing and the student menu all flip to closed via the scheduled
  sync. DB confirms `isOpen` stayed `true`, `closingTime` was not rewritten and the
  document's `updatedAt` is untouched, so the derived availability is read-only.
- C3 (2.8s): manual close/open persists `isOpen`; for an outside-hours shop, turning
  the manual preference on persists `isOpen: true` but the effective state stays
  closed, proving hours still win.
- C4 (3.9s): a closed shop shows "Closed" and no add-to-cart form; `/cart/add` is
  rejected server-side and `/cart` explains the closure; `create-razorpay-order`
  returns 400 "currently closed" before any gateway work. An inactive shop is absent
  from the student listing and its direct URL redirects back to `/shops`. A ready
  order in the closed shop is still completable, so closure blocks new orders only.

## 9. Socket.IO propagation and isolation (C5)

- Student listing/model receives live `shop-availability` events carrying `updatedAt`
  and `evaluatedAt`; a vendor toggle immediately marks the shop "Closed" on the
  student badge (a manually closed shop stays listed; the client only hides
  `reason === "inactive"` shops).
- The public student socket is instrumented for `shop-availability`, `shop-status` and
  `pending-count`. After creating and accepting a paid order in the vendor room, the
  student receives **none** of the vendor-only events — public/vendor room separation
  is proven at the client, not just in unit tests.
- Disconnect → vendor change → reconnect: the student receives a fresh
  `shop-availability` snapshot for that shop with `available: true`, proving reconnect
  reconciliation. (The listing joins several shop rooms, so the assertion filters by
  `shopId`.)

## 10. Menu and shop lifecycle (C6)

- Item deletion through the vendor API removes the `tr[data-item-id]` from the open
  student menu live and deletes the `MenuItem` document, while a seeded survivor row
  stays visible.
- Admin menu reset (`POST /admin/vendors/:id/menu/reset`) removes all rows live and
  leaves zero menu items for that shop.
- Shop deletion removes the shop and clears its menu live — the survivor row
  disappears, so the shop-deletion `menu:reset` is genuinely exercised — and the
  student receives a **tombstone** `shop-availability` payload
  (`{ shopId, deleted: true, available: false }`). A fresh `/shops` listing no longer
  shows the deleted shop, while an unrelated no-hours shop and its item remain.

## 11. Persisted-state verification

Mongoose assertions in the test process (same in-memory DB) confirmed, independently
of toast/flash text, for every stateful scenario:

- `orderAutomation.autoReadyAtPickupTime` for snapshot and accepted orders.
- `status`, `readyAt` (unchanged across a second sweep), `pickupMethod`, `collectedAt`.
- `inventoryStock` before/after manual completion of a deducted order and after
  duplicate requests.
- `Shop.isOpen`, `closingTime`, `updatedAt` (untouched by the scheduled sync), and
  shop/menu deletion.
- `MenuItem` count and specific document removal after item delete/reset.

## 12. Console and network diagnostics

## 12. Console and network diagnostics

Every page opened by every test (including pages created via
`browser.newPage()`/`context.newPage()`) is guarded: the test fails on any uncaught
page error, meaningful console error, or HTTP ≥ 500 on that page. The final run
reported none. Expected negative responses were asserted explicitly: 403/404
cross-shop OTP, 404 wrong-shop QR, 400 malformed QR, 409 duplicate
completion/verification/replay, 400 closed-shop order initiation, and 302/303 HTML
redirects for admin actions. There were no unexplained failed requests. The suite's
only repeatable server messages are intentional: `FCM disabled`,
`[billing] invoice not issued: no_active_template`, and the scheduler/availability
sync lines.

## 13. Responsive and visual evidence

59 screenshots under `screenshots/`:

- `01-automation-settings` — disabled, unsaved, saved, reloaded, mobile, legacy.
- `02-automation-eligibility` — badges, auto-ready result, student ready view.
- `03-pending-orders` — desktop/mobile default, polling preserved.
- `04-otp-verification` — expanded and success.
- `05-qr-scanner` — expanded and success.
- `06-order-details` — mobile ready and no-JS result.
- `07-vendor-availability` — five shop states, manual reopen, outside-hours manual-on,
  scheduled close.
- `08-student-availability` — closed menu, live close, deletion/reset/tombstone states.
- `09-mobile-layout` — vendor pending/details and student listing/menu at
  320×720, 375×812, 390×844, 768×1024, 1280×800, 1440×900.
- `10-regression` — pending list after manual completion.

V1 asserts `documentElement.scrollWidth <= innerWidth + 1` at all six widths for four
key screens, so the screenshots are backed by a programmatic no-overflow check.

## 14. Limitations, independent review, and items not browser-proven

An independent reviewer audited the harness, spec, log and screenshots (read-only)
and returned **PASS WITH CONCERNS**. Every concern was a QA-side issue; none was an
application defect. All were addressed and the full suite re-run:

- Diagnostics only covered the default page → now every opened page is tracked and
  asserted in `afterEach`.
- C6's "shop deletion clears the menu" was vacuous (only item already deleted) →
  a survivor item now proves the shop-deletion `menu:reset`.
- The inventory "unchanged" check was trivially true → the manual-completion fixture
  now carries a persisted stock deduction, so neither restore nor re-deduct can hide.
- R1 accepted any subset of pickup methods → now asserts exactly `{manual, otp, qr}`,
  and exactly two notification-dispatch attempts (no re-notify on the skipped sweep).
- C2 now also asserts `updatedAt` is untouched; C4 now proves the inactive shop is
  hidden from students; B3 now proves wrong-shop QR rejection.
- The harness now forces `NODE_ENV=test`, blanks every external provider key found in
  the codebase, and shuts the in-memory Mongo down on SIGTERM/SIGINT.
- Report wording corrected (manually closed shops are marked Closed, not hidden;
  invoice issuance labelled UNVERIFIED).

Remaining limitations:

- **Firefox/WebKit smoke:** not run (optional in the brief). Chromium only.
- **Stale-event ordering:** the client ignores out-of-order `shop-availability`
  payloads, but that branch is covered by unit tests only. A browser cannot inject a
  synthetic socket event without changing application code, so this is **BLOCKED** at
  the browser layer and not claimed as browser-verified.
- **Cross-instance Socket.IO fan-out:** the harness is a single process; propagation
  lag of up to one 30-second sweep across instances is not reproduced. This is a known
  architectural limit, covered by design/unit tests rather than this browser pass.
- **Real camera, FCM, email, payments, invoices:** intentionally mocked or disabled.
  Invoice issuance is **UNVERIFIED** here (`no_active_template`; route must not 5xx);
  full invoice generation is covered by the existing isolated billing suite.
- **Scheduler restart:** represented by the boot-time catch-up sweep (fresh process),
  not a mid-run process kill/restart. The same code path is exercised.
- The suite is serial and shares one seeded fixture; individual tests cannot be run in
  isolation without the seed. This matches the one-shot verification goal.
- Earlier QA test defects found and fixed during the pass: Playwright checkbox/label
  interaction, expected redirect target, OTP error copy, camera dialog timing,
  sequential-shop snapshot selection, tombstone capture, and per-test independence in
  R1. No application defect was found; no application code was changed to make a test
  pass.

## 15. Reproduction and safety record

```bash
npx playwright test --config QA/Playwright-Master-Reliability/playwright.config.js
```

- Result: `17 passed (3.3m)`, exit code 0; log at `artifacts/full-run.log`.
- Fixture and server log: `artifacts/fixture.json`, `artifacts/server.log`.
- Screenshots: `screenshots/` (59 files).
- Harness: `harness/qa-master-reliability-server.mjs`; config: `playwright.config.js`;
  spec: `master-reliability.spec.js`.
- Safety: in-memory DB only, all external integrations disabled, no `.env` writes, no
  tracked file edits by the QA code, no process left on port 3135, no deploy/commit/
  push, and `QA/Order-Fulfilment-Diagnosis/` was left untouched.
