# Regression results — 2026-12-10 (Task T-20261210-03)

## Automated baseline

`npm run test:unit` (full): **784/785 pass, 1 fail, 0 cancelled**.

## The single failure (environmental, not a regression)

- Test: `tests/unit/shop-hours.test.js:905` — "real server boot, 30-second
  boundary sweep and restart resync availability" (~41–98 ms).
- Error: child process `Cannot find module '…/server.js'`, exit code 1.
- Cause: `server.js` is absent from the working tree (user uncommitted
  deletion, ` D server.js`). The test spawns `node server.js`; nothing to spawn.
- Proof it is not a code regression: identical tree scored 785/785 on
  2026-12-10 before the deletion; the failing assertion is the spawn itself,
  no application logic executes.

## Cleanup regression check (nothing required went missing)

- App boot chain: all 30 HEAD-`server.js` imports resolve on disk.
- Test infra: unit runner, memory-server, fixtures, Playwright configs,
  isolated harnesses — all present and (where runnable) green.
- Static assets: 0 missing refs across 55 views. EJS 55/55.
- Orchestrator: `verify` pass; all 9 commands functional.
- Vendor Analytics: analytics suite 40/40, vendor-profile 45/45 (IDOR +
  isolation + 400-validation cases incl.), CSV/analytics endpoints guarded.

## Security negatives (via unit suites + static review)

- Unauthenticated vendor/admin routes → redirect/login (auth-redirect 5/5,
  vendor-profile redirect cases pass).
- Cross-vendor IDOR: query shop ids ignored; each vendor sees own totals;
  restricted profile fields unchangeable via crafted bodies (all pass).
- Webhook: bad/missing secrets, tampered bodies fail closed (pass).
- Invalid ranges/ids/dates → 400s, never throws (pass).
- No credential values in tracked files (static scan).

## Responsive (via in-suite isolated Chromium checks)

Prior runs cover 320/375/390/768/1280/1440 (pickup recovery) and up to
1920 (student portal) with zero console/page errors. No new browser runs were
possible (no server); no view/CSS changed since those runs except the
analytics dashboard additions, whose inline JS parses and whose markup uses
the existing responsive card grid.

## Defects

| ID | Severity | Finding |
|---|---|---|
| QA-01 | P0 (environmental) | `server.js` + `seed.js` deleted from working tree → app cannot boot; 1 unit test + all browser E2E blocked. User workspace state, not an app defect. Restore files to clear. |
| QA-02 | P0 (environmental) | `.env` `MONGO_URI` points at Atlas → shared Playwright config unsafe; not executed. Use isolated configs only. |

No P1–P4 application defects found. No app code was modified during QA.
