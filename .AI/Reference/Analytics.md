# Analytics — business logic and data contracts

> Verified against source 2026-12-10. Canonical implementation:
> `utils/vendor-analytics.js`, `routes/vendor-profile.js`, `views/vendor/profile.ejs`.
> Admin counterpart (all-shops view): `routes/admin.js` (§analytics) + `views/admin/analytics.ejs`.

## What counts as a sale

- Only `status: "completed"` orders. Cancellation is possible only from `paid`
  (`utils/order-cancel.js`), so completed orders are never cancelled; nothing
  else (`pending_payment`, `paid`, `accepted`, `ready_for_pickup`) counts.
- Revenue = `SUM(total)` in rupees. Adjustments mutate `total` down at
  adjustment time (`utils/order-adjust.js` writes `total = updatedTotal` and
  records `refundAmount`), so refunded adjustments are already reflected —
  analytics must NOT subtract `refundAmount` again.
- Items = `SUM(items.quantity)` over lines with `items.status != "removed"`.
- `paymentAttempts[]` is retry history on the same order id, never extra orders.
- AOV = revenue / completed orders; 0 when there are no orders.
- Previous period = the equivalent-duration window ending 1ms before the
  current window starts; change % is null (displayed as "No prior period")
  when the baseline is 0 — never Infinity, never 0%.

## Ranges and buckets (all Asia/Kolkata)

- `today` / `week` (Mon–today) / `month` (1st–today) / `custom` (inclusive whole
  IST days, ≤366 days). All boundaries via `startOfIstDay/Week/Month`.
- Graph granularity: ≤2 days → hourly (24+ buckets); ≤62 days → daily;
  longer → weekly. Buckets come from `$dateTrunc` with `Asia/Kolkata`
  (weeks start Monday) and are zero-filled in JS — gaps are shown, not hidden.
- Insights need traffic: peak hour from any non-empty range; best/worst
  weekday only with ≥7 completed orders, otherwise null (no fabricated claims).

## Security and privacy

- Shop id is derived server-side from the session (`requireVendorShop`);
  query-supplied shop/vendor ids are ignored. JSON + CSV endpoints share the
  same guard chain.
- CSV carries aggregates only (period, summary, daily breakdown, top 5,
  insights). No customer names, phones, addresses, order or payment ids.
- Read-only: analytics never writes orders, payments or stock.

## Performance

- Six parallel aggregates per dashboard load (summary, best sellers, periods,
  previous summary, series, insights); no order documents cross to the browser.
- Covered by existing indexes (`{status, createdAt}`, `{shop, status}`) —
  no new index added (vendor-scale gated scans; revisit if a shop exceeds
  ~100k completed orders).
- Admin `/analytics/data` caches 60s per filter key; vendor payload is
  per-shop and uncached (correctness over sharing; shop isolation forbids
  cross-vendor cache keys).
