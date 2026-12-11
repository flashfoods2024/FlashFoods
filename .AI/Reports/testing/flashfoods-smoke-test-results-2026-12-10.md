# Smoke test results — 2026-12-10 (Task T-20261210-03)

## Environment isolation (evidence)

- `.env` `MONGO_URI` host-pattern: Atlas (`mongodb://<user>:<redacted>@ac-…mongo…`).
  Atlas = production-data risk → shared Playwright config (`testDir ./tests`,
  `global-setup` mutates the `testing` shop on `MONGO_URI`) was NOT executed.
- Isolated harness (`playwright.vendor-profile.config.js` + in-memory Mongo)
  imports `server.js:318` — blocked (file absent from disk, user deletion).
- Unit suite uses `mongodb-memory-server-core` with explicit
  `assert.notEqual(memoryUri, process.env.MONGO_URI)` guards → safe, executed.
- No secret values recorded (only host-type + redacted pattern).
- `sales-query/`, `storage/`, `.env` untouched. No app code modified.

## Startup smoke — BLOCKED (P0 environmental)

- `server.js` + `seed.js` absent from working tree (user uncommitted deletions,
  recorded 2026-12-10; `git status` ` D server.js`, ` D seed.js`).
- Static startup audit (HEAD `server.js`, read-only): all 30 imports resolve
  on disk. Tree is coherent; only the entry point is missing.
- No server boot, no endpoint probing, no browser run was possible or attempted.

## Statically verified (no runtime needed)

- Node syntax: all tracked JS/MJS (routes, utils, models, middleware, config,
  socket, scripts, build-scripts, menu-import) — clean.
- EJS: 55/55 compile. Inline vendor-analytics script parses.
- Static assets: 55 views scanned, 0 missing `/js|/styles.css|/icons|/manifest…` refs.
- Secrets scan of tracked files: no credential values (names only, in docs).
- Analytics guards: JSON + CSV endpoints share `VENDOR_GUARDS`
  (`requireDb, requireAuth, requireVendor, requireVendorShop`); shop id is
  session-derived; query shop ids ignored (comment + code agree).

## Endpoint inventory (from mounts + routers; NOT probed — no server)

Public: `/login /signup /auth/google/* /shops /shops/:slug /cart /orders`
(student), `/vendor/*` (vendor guards), `/vendor/profile/analytics*`
(vendor-shop scoped), `/admin/*` (admin guard), `/webhooks/razorpay`
(raw-body, signature-verified), `/api/fcm/*`, `/sw.js /version.json`.
Full map: `.AI/PROJECT_MAP.md`.

## Verdict

Static smoke: PASS. Runtime smoke: BLOCKED on missing `server.js`
(user workspace state — restore the file and re-run; nothing here indicates
an application defect).
