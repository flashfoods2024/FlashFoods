# FlashFoods — Master Reliability Fix

Date: 2026-12-08  
Base: `e681f46bc1d1881df267f017ddd5ce8a12400b19`  
Branch: `main`  
Deployment / commit: **not performed**

## Executive summary

Implemented the three requested improvements while preserving the existing atomic auto-ready
transition, acceptance-time eligibility model, payment confirmation, inventory completion,
invoice issuance, OTP verification and signed QR verification.

- Vendors now see the saved automation setting, an unsaved-change warning, and per-accepted-order
  `AUTO-READY AT PICKUP` / `MANUAL READY ONLY` based on the order snapshot. The setting is never
  silently applied retroactively. A true snapshot is only saved when automation is enabled and a
  valid BSON pickup Date exists at acceptance.
- Complete Order is the primary vendor action. Per-order OTP is progressively disclosed; one
  collapsed shared QR scanner remains. OTP was removed from the pending polling response after
  removing its client-side comparison. The order-details page now supports Complete Order.
- Shop availability remains a derived value from the existing IST-hours helper. `Shop.isOpen`
  stays the manual vendor preference; timed boundaries do not mutate it. A read-only
  per-instance synchronizer updates vendor and student clients over Socket.IO. Menu item
  deletion, admin reset and shop deletion also remove stale rows from open student menus.

No schema change, migration, production data change, new dependency, payment, real order
completion, environment update, deployment, commit or push occurred.

## Root-cause mapping

| Original issue | Confirmed cause | Implemented change | Evidence |
|---|---|---|---|
| Auto-ready appears ineffective | The save route was already correct; the switch provided no dirty/persisted feedback. Eligibility is frozen at accept, and no UI showed the order snapshot. Legacy shops/older accepted orders safely read OFF. | Settings card displays saved state and dirty warning/navigation guard. Pending cards and JSON expose the persisted snapshot. Acceptance records true only when the setting is ON and a valid pickup Date exists. Old orders remain unchanged. | `views/partials/menu-manager.ejs`; `routes/vendor.js` `/order-automation`, `/accept`, `/pending.json`; `views/vendor/pending-orders.ejs`; `tests/unit/order-automation.test.js` |
| Scheduler diagnosis | Scheduler and atomic transition were already correct; only operational summaries were incomplete. | Kept the 30-second boot/repeating sweep and atomic update. Structured non-idle logs carry timestamp, PID, duration and counters; conflicts, errors and skipped overlaps are logged; idle sweeps stay quiet. Per-order errors do not stop later candidates. | `utils/order-readiness.js`; `server.js`; order automation tests |
| Duplicate OTP / QR UI | Complete Order was added without demoting the always-visible global and per-order verification surfaces; SSR and poll rendering duplicated the per-order UI. | Complete Order is primary. OTP is in one per-order `<details>` disclosure; the global panel is collapsed and contains only the shared QR scanner. Removed browser OTP pre-check and `pickupOtp` from pending JSON. Dynamic renders preserve disclosure, value and focus; scanner/completion/verification activity defers replacement. | `views/vendor/pending-orders.ejs`; `routes/vendor.js`; `tests/unit/f07-pickup.test.js`; `tests/unit/f07-qr-guard.test.js`; browser tests in `shop-hours.test.js` |
| Details page parity | Ready-order details had only an OTP form. | Added Complete Order above collapsed OTP. Native POST/redirect fallback and existing server guards remain in force. | `views/vendor/order-details.ejs`; browser test in `shop-hours.test.js` |
| Scheduled shop-close mismatch | Student ordering used effective availability; vendor status displayed only manual `isOpen` and open pages did not refresh at hour boundaries. | A single shared calculation remains authoritative. New per-instance read-only boundary sweep and versioned public availability room update vendor and student UI. Manual preference is preserved; fresh snapshots cover reconnect and PWA resume. All new-order initiation guards remain server-side. | `utils/shop-hours.js`; `utils/shop-availability.js`; `socket/index.js`; `server.js`; `public/js/shop-status.js`; `public/js/shop-availability.js`; shop-hours tests |

## Implementation details

### Automation / persistence

- `Shop` already defines `orderAutomation.autoReadyAtPickupTime` with a false nested default.
  An isolated Mongoose assertion verified fresh and hydrated legacy Shop documents resolve it
  to `false`. The existing exact-string validation and owner-scoped save route remain unchanged.
- No migration/backfill was needed or run.
- The order snapshot remains the only source for each accepted card. The shop setting is not
  consulted by the browser or sweep to retroactively change existing orders.
- Orders without a valid pickup Date now snapshot manual-only, preventing a stored “auto-ready”
  bit that the scheduler could never satisfy.
- `utils/order-readiness.js#markOrderReady`, its eligibility query, atomic accepted→ready claim,
  FCM dispatch, recovery, batch size and 30-second interval were not rewritten.

### Pickup UI / sensitive data

- Pending JSON now exposes the boolean `autoReadyAtPickupTime` and no longer exposes `pickupOtp`.
  The student order page, QR token, OTP verification endpoint and order ownership checks are
  unchanged.
- SSR and `cardHtml()` render the same eligibility and verification hierarchy.
- Polling preserves disclosure state, typed OTP and focus; it defers card replacement while an
  OTP/QR/completion operation is active.
- Per-order Scan QR opens the shared scanner rather than creating a camera per card. Camera
  access is exercised with a simulated `BarcodeDetector`/MediaStream in Chromium; physical
  device permission/hardware behavior was not verified.
- The details page has Complete Order + disclosed OTP and retains the native form fallback.
- Individual item deletion publishes `menu:item-deleted`; admin menu reset and shop deletion
  publish `menu:reset`. Reconnect menu snapshots reconcile rows absent from the current
  snapshot.

### Shop availability / synchronization

- Existing rule is retained: `available = active && manual isOpen && within IST hours`.
- No effective-availability field was added to MongoDB. Timers never write `Shop.isOpen`.
- `utils/shop-availability.js` produces a public allowlisted payload, deduplicates unchanged
  states, rejects stale observations, and lets one failed broadcast retry on a later sweep.
- Every app instance sweeps at boot and every 30 seconds. Updates go to that instance's local
  sockets; no Socket.IO adapter or distributed lock was added. Socket joins use a separate
  public `shop-availability:<id>` room and never join the vendor pending-count room.
- Status payloads carry `updatedAt`, `evaluatedAt`, and a deletion tombstone; clients ignore
  stale snapshots and do not revive a deleted shop.
- Vendor toggle, vendor hours save, admin create/edit/activate/deactivate/vendor-menu toggle,
  and shop deletion publish status. Student listing/menu handle boundary events, delete/reset
  events, reconnect and PWA `pageshow` resync.
- `/cart/add`, Razorpay/Easebuzz/PhonePe initiation and testing-only mock checkout keep their
  current server-side availability checks. Payment callbacks/confirmation and existing paid or
  accepted orders are not checked against current shop availability.

## Files changed

**Application**

- `public/js/shop-availability.js` (new)
- `public/js/shop-status.js`
- `routes/admin.js`
- `routes/vendor.js`
- `server.js`
- `socket/index.js`
- `utils/order-readiness.js`
- `utils/shop-availability.js` (new)
- `views/partials/menu-manager.ejs`
- `views/partials/shop-status-toggle.ejs`
- `views/shops/index.ejs`
- `views/shops/menu.ejs`
- `views/vendor/order-details.ejs`
- `views/vendor/pending-orders.ejs`

**Tests**

- `tests/fixtures/shop-availability-worker.mjs` (new)
- `tests/unit/f07-pickup.test.js`
- `tests/unit/f07-qr-guard.test.js`
- `tests/unit/order-automation.test.js`
- `tests/unit/shop-availability.test.js` (new)
- `tests/unit/shop-hours.test.js`
- `tests/unit/shop-status-toggle.test.js`

**Project docs / workflow**

- `.AI/Architecture.md`
- `.AI/Business Rules.md`
- `.AI/Graphify/AI_CONTEXT.md`
- `.AI/Graphify/README.md`
- `.AI/History.md`
- `.AI/Reference/API.md`
- `.AI/Reference/Database.md`
- `.AI/Reference/Notifications.md`
- `.AI/Reference/Operations.md`
- `.AI/Security.md`
- `.AI/Status.md`
- `.AI/Testing.md`
- `.graphifyignore`
- `package.json` (caps unit test file concurrency at 4 after default parallel startup exceeded local Mongo/Chromium capacity)

No `models/*` file changed. No production migration or data backfill.

## Verification evidence

| Check | Result |
|---|---|
| `npm test` (`node --test --test-concurrency=4 tests/unit/**/*.test.js`) | **752/752 passed** |
| `npm run build` | Passed |
| `git diff --check` | Passed after final code changes |
| `node --check` on changed server/route/socket/service/client files | Passed after final code changes |
| Auto-ready two-process/restart tests | Passed |
| Availability two-process boundary service test | Passed |
| Actual `server.js` boot + 30-second boundary sweep + restart resync | Passed in isolated Mongo/Chromium harness |
| Responsive vendor/student browser checks | 320, 375, 390, 768, 1280, 1440 widths; no horizontal overflow in tested surfaces |
| OTP/QR/manual browser tests | Poll preservation, simulated QR camera completion, no-JS OTP/manual forms, handover and order removal passed |
| Production DB / Render logs / staging | Not accessed; no production claim |
| Default `npm run test:e2e` | Not run; repository documents that its global setup can mutate configured data |
| `graphify update .` | 1,974 nodes · 5,093 edges · 121 communities; changed modules present; no `Build/` or `QA/` nodes |

## Independent review

The independent reviewer identified stale Socket.IO status ordering, missing live menu deletion
updates, an open menu surviving shop deletion, and unlogged skipped auto-ready sweeps. These
were addressed with versioned timestamps and tombstones, `menu:item-deleted` + `menu:reset` +
reconnect reconciliation, a `menu:reset` broadcast after shop deletion, and a log-worthy
`skipped` summary. The follow-up review confirmed the tombstone fix and reported no other
findings after the shop-deletion fix.

## Remaining limitations / release readiness

- **Ready for staging, not yet production-verified.** Production configuration, Render logs,
  service instance count and shop data were not accessed or changed.
- Effective availability is synchronized by a 30-second process-local sweep. If a hosted process
  sleeps, boundary updates wait until the process wakes; new page loads use the current server
  calculation and resume/reconnect gets a fresh snapshot.
- There is no cross-instance Socket.IO adapter. Each instance sweeps the shared DB and updates
  only its local sockets; route updates on another instance may take up to one sweep interval to
  reach this instance's clients.
- QR camera coverage uses a simulated camera/BarcodeDetector; real device permission and hardware
  QA remains a staging/hardware check.
- Existing production snapshots are not modified; previously accepted false/missing snapshots
  remain manual-only by design.
- The order-ready FCM delivery remains one fire-and-forget attempt after the atomic transition;
  no outbox or retry state was added.

## Git / release report

- Branch: `main`
- Base/HEAD investigated: `e681f46bc1d1881df267f017ddd5ce8a12400b19`
- No commit or push.
- No deployment, production migration, production database write, payment, environment or
  deployment-setting change.
- Only the requested implementation, tests, documentation and temporary `Build/` artifacts are
  in scope. Pre-existing `QA/Order-Fulfilment-Diagnosis/` was preserved and excluded from Graphify.
