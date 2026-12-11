# Handoff: Fix refund error serialization to expose Razorpay rejection text

- Plan: `.AI/plans/active/fix-refund-error-serialization-to-expose-razorpa-2026-12-11.md`
- Task: T-20261211-09 (in-progress)
- Started: 2026-12-11T13:25:00.000Z

## For the executing agent

Razorpay's SDK throws a **plain object** `{ statusCode, error: { code, description,
reason? } }` with **no `.message`** (verified in `node_modules/razorpay/dist/api.js`
`normalizeError`). The prior `err?.message || err` therefore fell back to the object
itself, and `String(object)` rendered `[object Object]` on the dashboard and in logs.

## Checkpoints

- [x] task implementation (describeError extraction + JSON logging)
- [x] focused tests pass (order-cancel 10/10, incl. Razorpay-shaped error)
- [x] verification recorded (`verify --full` → **847/847 pass**)

## Changes

1. `utils/order-cancel.js`
   - Added and exported `describeError(err)` — returns `err.message` (plain Error),
     else `err.error.description` / `err.error.reason` / `err.error.code` (Razorpay SDK
     shape), else `JSON.stringify(err)`. Always a string.
   - The failure catch now persists `paymentRecovery.lastError = truncate(describeError(err))`.

2. `routes/vendor.js`
   - Imports `describeError` and, in both the cancel and retry `refund_failed` branches,
     logs the readable string **and** the full object:
     `console.error("REFUND ERROR:", describeError(result.error));`
     `console.error(JSON.stringify(result.error, null, 2));`

3. `views/vendor/pending-orders.ejs` — no change required: it already renders
   `paymentRecovery.lastError` through `<%= %>` (server) and `esc()` (client). The string
   now flows from the DB already parsed.

4. `tests/unit/order-cancel.test.js` — new test: a Razorpay-shaped throw
   (`{ statusCode, error: { code, description } }`, no `.message`) persists
   `"Payment not found"`, not `[object Object]`.

## Verification

- `node --test tests/unit/order-cancel.test.js` → 10/10.
- `node scripts/orchestrator.mjs verify --full` → `npm test` **847/847 pass**, `git diff --check` clean.
