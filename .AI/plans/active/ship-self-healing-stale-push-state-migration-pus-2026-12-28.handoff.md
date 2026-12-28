# Handoff: Ship self-healing stale push state migration (PUSH_VERSION b

- Plan: `.AI/plans/active/ship-self-healing-stale-push-state-migration-pus-2026-12-28.md`
- Task: T-20261228-01 (pending → in-progress)
- Started: 2026-12-28T01:52:23.423Z

## For the executing agent

1. Read root `AGENTS.md`, then `.AI/README.md` and the mapped docs.
2. Implement the plan's tasks in order; keep diffs minimal.
3. Run focused tests, then `node scripts/orchestrator.mjs verify --check-only`.
4. Record evidence in this file; do not claim unverified completion.

## Checkpoints

- [ ] task implementation
- [ ] focused tests pass
- [ ] verification recorded

## Implementation evidence (2026-12-28)

- `public/js/firebase-client.js`:
  - Bumped `PUSH_VERSION` `sdk-default-v1` → `sdk-default-v2`.
  - On version mismatch: unsubscribe existing push subscription, delete Firebase IndexedDB databases (messaging/installations/heartbeat + legacy token DBs), clear only FCM localStorage markers (`fcm_token:*`, `fcm_vendor`), get fresh token, register backend, then store new version (idempotent when version matches).
  - Migration failure counter `fcm_migration_failures` caps at 3; logs + sets `window.__FCM_NEEDS_REPAIR__` + shows Repair notifications hint, stops retrying.
  - Missing-object-store / IDBDatabase errors treated as recoverable stale push state.
  - Added `window.__FCM_REPAIR__` shared repair flow + toast/status binding for `[data-repair-notifications]`; permission-blocked returns `"Permission blocked — enable in Settings"`.
- Views: `views/vendor/profile.ejs` replaced old bespoke re-enable script with shared "Repair notifications" card; `views/profile/index.ejs` added same button/status card.
- Cache-bust: `views/partials/header.ejs` loads Firebase compat + `firebase-client.js` with `?v=<assetVersion>-fcm2`; `server.js` serves firebase-client.js and compat scripts with `Cache-Control: no-store`; SW template already had `skipWaiting`, `clientsClaim`, build-id cache version and `fetch(req,{cache:"no-store"})` for FCM scripts.
- Backend `routes/api/fcm.js`: vendor register deletes older tokens for same vendor; student register deletes older tokens for same student; vendor register unsets stale customerId; student register unsets stale vendorId and keeps vendor→student token migration.
- Focused tests: fcm-client + fcm + vendor-notifications 48/48 pass (added migration/idempotency/3-failure guard/repair/permission/view checks and vendor/student duplicate-token dedupe tests).
- Gates: `orchestrator verify --full` 1033 tests / 1031 pass / 2 fail — only deferred `inventory.test.js:658`, `shop-hours.test.js:1621`; `check-goal.mjs` 13/13 pass.

## Live deploy verification (2026-12-28)

- Commit `6d2c83091957a060c75087bed734e13fc5492591` pushed to `origin ansh-work`; Render live matched (`buildId=6d2c830-2026-12-28T02-00-22-474Z`).
- Live `https://flashfoods.in/js/firebase-client.js`: HTTP 200 `cache-control: no-store`; contains `PUSH_VERSION = "sdk-default-v2"`, migration failure guard, `clearStaleFcmMarkers`, `__FCM_REPAIR__`, repair button binding.
- Live Firebase messaging compat JS: HTTP 200 `cache-control: no-store`.
- Live `https://flashfoods.in/sw.js`: HTTP 200 `cache-control: no-cache`; `BUILD_ID = "6d2c830-2026-12-28T02-00-22-474Z"` (new cache version), `skipWaiting`, `clients.claim()`, and `fetch(req, { cache: "no-store" })` for firebase-client.js/compat scripts.
- No device connected (`adb devices -l` empty) → device re-test pending when vivo reconnects (test PUSH_VERSION auto-migration + fresh token + notification/ring).
