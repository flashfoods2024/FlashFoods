# Implementation plan: Vendor Analytics Dashboard

- Plan id: `vendor-analytics-dashboard-2026-12-10`
- Task ID: `T-20261210-01`
- Created: 2026-12-10T07:37:29.966Z (detailed 2026-12-10)
- Status: in-progress
- Handoff: `vendor-analytics-dashboard-2026-12-10.handoff.md`

## Requirement

Production-ready analytics inside the existing vendor profile dashboard:
previous-period comparison, interactive sales graph (revenue/orders/items),
top-5 ranking by quantity or revenue, data-backed insights (peak hours,
weekday performance, trend), CSV export — all shop-scoped to the session
vendor, all IST boundaries.

## Methodology (verified against source 2026-12-10, not assumed)

- Revenue = `SUM(total)` over `status: "completed"` only. Cancel is only
  possible from `paid` (`utils/order-cancel.js`), so completed orders can never
  be cancelled; `pending_payment`/`paid`/`accepted`/`ready_for_pickup` never
  count. `total` is mutated down by adjustments (`utils/order-adjust.js`
  writes `total = updatedTotal` + `refundAmount`), so refunded adjustments are
  already reflected — no separate subtraction.
- Items = `SUM(items.quantity)` where `items.status != "removed"`.
- `paymentAttempts[]` is history on the same order — never extra orders.
- AOV = revenue / orders, 0 when orders is 0.
- Indexes already cover the scan path (`{status, createdAt}`, `{shop, status}` —
  `models/Order.js`); no new index justified (gated scans, vendor-scale data).

## Affected components

- `utils/vendor-analytics.js` — series/comparison/insights/CSV builders + extended payload
- `routes/vendor-profile.js` — `sort` passthrough + `GET /vendor/profile/analytics/export`
- `views/vendor/profile.ejs` — graph, metric selector, deltas, insights, sort toggle, export
- `tests/unit/vendor-analytics.test.js` — new pure-function tests
- `.AI/Reference/Analytics.md` (new), `Status.md`, `History.md` — docs

## Dependencies

None new. No library, no migration, no schema change. Chart is dependency-free
CSS bars driven by the JSON endpoint.

## Risks

- Cross-vendor leak if shop scoping is client-derived — mitigated: `req.vendorShopId`
  from session only; query `shop` params ignored (existing pattern, kept).
- PII in export — mitigated: aggregates only (no customer fields leave the DB).
- `total` semantics drift if adjustment logic changes — documented in
  `Reference/Analytics.md`; figures reconcile to `SUM(total)` by construction.

## Tasks

1. [ ] Backend: buckets/series pipeline + zero-fill shaping (acceptance: unit test hourly/daily/weekly incl. empty intervals)
2. [ ] Backend: previous-period comparison + insights shaping (acceptance: unit test % change incl. zero baseline, peak hour, best/worst weekday, insufficient-data null)
3. [ ] Backend: best-seller `sort` param + CSV builder (acceptance: unit test sort pipelines, CSV escaping, no customer fields)
4. [ ] Routes: wire `sort`, series/comparison/insights into JSON; add CSV export endpoint (acceptance: existing authz pattern unchanged, manual + test review)
5. [ ] Frontend: graph + metric selector + deltas + insights + sort toggle + export + empty/error states (acceptance: renders from JSON, zero console errors)
6. [ ] Regression: focused analytics suite + full `npm test` + `verify --full` (acceptance: counts recorded)
7. [ ] Docs + orchestrator report (acceptance: `report` generated, History/Status/Reference updated)

> Planning only. No application code was modified to produce this plan.
