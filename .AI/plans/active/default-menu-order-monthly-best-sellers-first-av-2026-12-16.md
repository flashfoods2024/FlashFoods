# Implementation plan: Default menu order — monthly best-sellers first (available tier)

- Plan id: `default-menu-order-monthly-best-sellers-first-av-2026-12-16`
- Task: `T-20261216-08`
- Status: planned — STOP for approval; no application code changed.

## Requirement

Change the student shop menu **default** order (`GET /shops/:slug` with no `?sort=`) so that inside the available tier, items are ordered by quantity sold in the current **IST calendar month** (completed orders), falling back to the existing deterministic order (name ascending / existing `menuOrder`) for ties and zero-sale items. Keep the 3-tier availability grouping (available → category-closed/unavailable today → permanently unavailable), price sorts, `?sort=bestsellers` (all-time Top 5), pickup-window/category-timing logic, and every other feature unchanged.

## Locked defaults

1. `getShopMonthlyBestSellerMap(shopId, now = new Date())` in `utils/vendor-analytics.js` returns an item-name → quantity-sold map for **completed** orders of that shop whose `createdAt` is inside `[startOfIstMonth(now), now]` (inclusive). Same pipeline rules as existing best sellers: `$unwind: "$items"`, exclude `items.status === "removed"`, group by `items.name`, sum `items.quantity`. No limit (all items), no schema change. Never throws: invalid shop id/aggregation failure → empty map.
2. Default menu order (no `?sort=`): within tier 0 (available), monthly quantity descending; ties → existing deterministic order (base name-ascending index / `menuOrder`). Tiers 1 and 2 stay pinned at bottom in the existing 3-tier order with their existing deterministic order intact.
3. Assign an explicit rank/order used by the client so monthly order survives client sorting and socket repaint. Existing `menuOrder` remains the deterministic base order; emit a monthly rank attribute (`data-monthly-rank`, or equivalent) for tier-0 ordering while tier 1/2 use `menuOrder`.
4. Zero-sales items appear after items with sales, in the existing deterministic order.
5. One monthly aggregation per default menu load, server-side.
6. Price sorts (`?sort=price_asc|price_desc`) and `?sort=bestsellers` unchanged; `?sort=bestsellers` remains all-time Top 5 (unless owner asks to change later — flagged below).

## IST month boundary

- `start = startOfIstMonth(now)` from `utils/admin.js` (fixed +330 IST offset; returns first instant of the IST calendar month, e.g. 2026-12-01 00:00 IST = `2026-11-30T18:30:00.000Z`).
- `end = now` (inclusive `$lte`).
- Orders from the previous IST month (`createdAt < start`) are excluded; orders later today/this month through `now` are included; orders with future timestamps excluded by `$lte: now`.
- Only `status: "completed"` orders count (reuse `completedRangeMatch(shopId, start, end)`), matching existing analytics/best-seller behavior.

## Step-by-step implementation plan

### 1. Monthly aggregation helper in `utils/vendor-analytics.js`
- Factor the shared best-seller match/unwind/removed-exclusion/group stages into an internal helper (e.g. `bestSellerStages(shopId, start, end)`) so `buildBestSellersPipeline` and the new monthly pipeline cannot drift:
  - `buildBestSellersPipeline(shopId, start, end, limit, sort)` keeps current output/behavior (`$sort`, `$limit`, `$project name/quantity/revenue`; Top 5 cap unchanged).
  - Add `export function buildMonthlyBestSellerMapPipeline(shopId, start, end)` (or build inline in helper) using same `$match`/`$unwind`/removed `$match`/`$group` and `$project: { _id: 0, name: "$_id", quantity: 1 }`; no `$limit`/ranking cap.
- Add `export async function getShopMonthlyBestSellerMap(shopId, now = new Date())`:
  - `const start = startOfIstMonth(now);`
  - `const rows = await Order.aggregate(buildMonthlyBestSellerMapPipeline(toShopObjectId(shopId), start, now));`
  - Build `new Map()` keyed by exact `String(row.name)` → `Number(row.quantity) || 0`; skip empty names; wrap in try/catch returning empty `Map` on invalid id/error (same safe contract as `getShopBestSellerNames`).
  - Document name-key fragility in code comment: matching is exact `items.name`; renaming a menu item starts sales at 0 under the new name and old-name history is not attributed (existing pipeline behavior; no fuzzy normalization).

### 2. Default menu route in `routes/shops.js`
- Keep `MenuItem.find({ shop: shop._id }).sort({ name: 1 }).lean()` → `decorateMenuItem(..., { categoryTimings: shop.categoryTimings || [], now })`.
- Keep deterministic base `menuOrder = index` assigned in name order (fallback order for ties/zero sales and unavailable tiers).
- Branch by `sort`:
  - `price_asc` / `price_desc`: unchanged `sortMenuItemsByPrice(nameOrderedItems, direction)` (no monthly aggregation).
  - `bestsellers`: unchanged `getShopBestSellerNames(shop._id, 5)` + `filterMenuItemsByBestSellerRank` (all-time Top 5; no monthly aggregation).
  - Default (`sort === ""`; unknown `?sort=` also normalizes to `""` today): call `getShopMonthlyBestSellerMap(shop._id, now)` once, compute deterministic monthly ranking:
    - Sort a copy of decorated items by `(monthlySales.get(String(item.name).trim()) || 0)` descending, tie by base `menuOrder` ascending (name order); assign `item.monthlyRank = index` (0..n-1) for the client. This gives any live-tier transition a valid monthly rank.
    - `menuItems = sortMenuItemsByAvailability(nameOrderedItems, { monthlySales })` (see step 3) so the server-rendered default order is monthly-ranked within tier 0, then category-closed tier in base name order, then permanently-unavailable tier in base name order.
- Keep `res.render("shops/menu", { ... menuItems, sort })` and all other route behavior unchanged.
- Do not add a new aggregation for price/bestseller loads; one aggregation maximum per default menu request.

### 3. Sort helpers in `utils/menu-sort.js`
- Extend `sortMenuItemsByAvailability(items = [], options = {})`:
  - Partition by `getMenuItemAvailabilityTier(item)` as today (`0`, `1`, `2`).
  - If `options.monthlySales` is provided (a `Map` or plain object): stable-sort tier 0 by `quantity = Number(monthlySales.get ? monthlySales.get(String(item?.name || "").trim()) : monthlySales[String(item?.name || "").trim()]) || 0` descending; ties keep existing input order (base name order). Do not let monthly sort reorder tier 1/2.
  - If no `options.monthlySales` (existing callers/tests), behavior is byte-identical to current stable 3-tier partition (input order inside each tier).
- Keep `sortMenuItemsByPrice` unchanged (tier 0 by price, tiers 1-2 pinned), `filterMenuItemsByBestSellerRank` unchanged, `MENU_SORTS` unchanged.
- Add pure helper if useful (e.g. `sortMenuItemsByMonthlySales` or inline in `sortMenuItemsByAvailability`); keep input array/items unmutated except explicit `monthlyRank` assigned in route on decorated copies.

### 4. Server row attributes + client ordering
- `views/partials/menu-table.ejs` student `<tr>` (near `data-menu-order` / `data-availability-tier`): emit `data-monthly-rank="<%= item.monthlyRank != null ? item.monthlyRank : item.menuOrder %>"` (deterministic fallback when not computed). Keep `data-menu-order`, `data-availability-tier`, `data-available`, category attrs unchanged.
- `public/js/menu-table.js` `window.__menuTable.sortByAvailability`:
  - Keep custom sort no-op rule (`if (isCustomSortActive()) return;`) and tier grouping (`rowTier`).
  - Sort tier 0 rows by `monthlyRank` ascending (new row attr; fallback `menuOrder` when absent) with `menuOrder` tiebreak; sort tiers 1 and 2 by `menuOrder` ascending (existing deterministic order).
  - Preserve stable row handling / no duplicate/drop; append tier 0 + tier 1 + tier 2.
  - Search/chip/category `applyFilters` still only toggles `.is-hidden` and never reorders DOM, so filtered views keep monthly/tier order.
- `views/shops/menu.ejs` live socket `menu:availability` repaint:
  - Keep `data-monthly-rank` untouched on the row (server-rendered attribute remains); `renderAvailability` already updates tier/available/badge/action and then handler calls `sortByAvailability()`. Verify an item transitioning between tiers uses `data-monthly-rank` when it enters tier 0 and `data-menu-order` in tiers 1/2; add browser assertion.
  - `shopavailabilitychange` only changes action button; no reorder needed (custom/default order preserved).

### 5. Tests to extend (do not weaken existing assertions)
- `tests/unit/vendor-analytics.test.js`:
  - Add pipeline test for monthly map pipeline: shop-scoped, `status:"completed"` only, unwind/removed exclusion, group by `items.name`, sum quantity, no `$limit`; start boundary equals `startOfIstMonth(now)` (e.g. 2026-12-01 00:00 IST = `2026-11-30T18:30:00.000Z`), end = `now`.
  - Add `getShopMonthlyBestSellerMap` tests (MongoMemoryServer): include completed order this month, exclude last-month order (before month start), exclude non-completed (`paid`/`pending`), exclude `removed` line, sum multiple completed orders for same name, same-name other shop excluded; invalid id/aggregation failure returns empty Map (no throw).
  - Note existing `NOW = 2026-09-20` month start assertion (`2026-08-31T18:30:00Z`) can be reused for boundary math.
- `tests/unit/menu-availability-sort.test.js`:
  - Existing zero-order alphabetical/default assertions remain valid (all sales 0 → deterministic name fallback); update comments if needed.
  - Add pure `sortMenuItemsByAvailability(items, { monthlySales })` test: monthly quantities descending within tier 0, ties preserve name/input order, zero-sales after sellers, tier 1 (categoryClosed) and tier 2 (manual/out-of-stock) stay pinned after tier 0 in existing order; out-of-stock/manual-off item with high monthly sales stays tier 2.
  - Add/verify `decorateMenuItem` still exposes `categoryClosed`, `availabilityTier` unchanged.
- `tests/unit/menu-sort-dropdown.test.js`:
  - Existing price_asc/price_desc/bestsellers assertions remain unchanged (bestsellers still all-time Top 5; price sort still ignores monthly sales).
  - Add default route monthly-order integration test: seed completed orders in current month for same shop (one item higher qty), load `/shops/:slug` (no sort) → tier-0 row order monthly qty desc, ties name asc, zero-sales last in tier 0, tier 1/2 pinned; add last-month / non-completed orders that must not affect order.
  - Add assertion default order with orders + `?sort=price_asc` still price-sorted and `?sort=bestsellers` still all-time Top 5.
  - Ensure test `beforeEach` cleans `Order` (already does) and creates explicit `createdAt` values using `Order.collection.insertOne` (or verified Mongoose timestamp behavior) for IST boundary tests.
- `tests/unit/category-timings-browser.test.js`:
  - Existing 3-tier browser test with no orders remains valid (fallback name order); add monthly-order browser test or extend with seeded completed orders so available tier renders monthly ranking; assert after search, Veg/Non-Veg chip, category filter, and simulated `menu:availability` socket repaint (including a row transitioning into tier 0) order stays monthly within tier 0 and tier 1/2 stay pinned. Add a zero-sales item tie-check.
  - Keep existing category/pickup/cart assertions untouched and green.
- `tests/unit/delivery-checkout.test.js` must remain 20/20 unchanged.
- Do not edit/weaken assertions; only add/update expected order where new behavior changes fixtures with sales.

## Conflicts / risks to flag

- **Existing tests assuming alphabetical default:** `menu-availability-sort.test.js` (`student menu renders...`, `search/category filters...`, `restocked...`, live reorder), `menu-sort-dropdown.test.js` (`unknown sort falls back...`, `search and veg chips...`), `category-timings-browser.test.js` (3-tier browser test). They have no seeded completed orders, so monthly fallback = existing name order and should stay green; tests that add orders must clean `Order` and set explicit `createdAt`. Must not weaken them; update comments/assertions only where monthly ranking is intentionally expected.
- **Name-keyed matching fragility:** existing `buildBestSellersPipeline` groups by exact `items.name` with no trim/case normalization/id linkage. Renames or case/whitespace edits reset monthly attribution to new name (old sales ignored); fallback 0-sales ordering applies. Document; do not change matching semantics unless requested.
- **Unknown `?sort=` behavior:** current route normalizes unknown sort to `""` (default). Monthly ranking will apply to unknown sort too; confirm acceptable or explicitly keep only absent `sort` monthly (plan assumes same as default).
- **`?sort=bestsellers` decision:** remains all-time Top 5 per locked default; monthly map is not used for that dropdown option. Flag if owner wants monthly bestsellers there (out of scope per current lock).
- **Performance:** one extra `Order.aggregate` on default menu loads (no limit, completed orders in current IST month, shop-scoped; Order has indexes `{shop, createdAt}` and `{status, createdAt}`; existing analytics does similar). Price/bestseller loads skip it. Aggregation failure falls back to empty map → deterministic order, never breaks menu render.
- **Client live repaint:** monthly rank is computed on page load; live `menu:availability` updates preserve the emitted `data-monthly-rank` rather than recomputing sales (next page load refreshes monthly order). A newly available row uses its server-emitted monthly rank; verify in browser test.
- **Tie-break stability:** server monthly sort ties use base name index; client tier-0 sort ties use `monthlyRank` then `menuOrder`; ensure both agree so server render and socket repaint never swap equal-sales rows.

## Out of scope / untouched

- No schema change, no new dependencies, no cron/cache.
- No changes to delivery timings, promo carousel, category timing state machine/pickup slots/checkout validation, manual availability, 3-tier semantics, price/bestsellers dropdown options, payments/refunds/auth/webhooks/order status, or deferred overflow tests (`tests/unit/inventory.test.js:658`, `tests/unit/shop-hours.test.js:1621`).

## Files expected to change (future execution)
- `utils/vendor-analytics.js` (monthly map helper/pipeline)
- `routes/shops.js` (default monthly order + monthlyRank emission)
- `utils/menu-sort.js` (optional monthlySales tiebreak in `sortMenuItemsByAvailability`)
- `views/partials/menu-table.ejs` (`data-monthly-rank` attr)
- `public/js/menu-table.js` (client tier-0 monthly-rank ordering; tiers 1/2 menuOrder)
- Maybe `views/shops/menu.ejs` only if socket repaint needs explicit attr preservation (currently retains row attrs; verify)
- Tests: `tests/unit/vendor-analytics.test.js`, `tests/unit/menu-availability-sort.test.js`, `tests/unit/menu-sort-dropdown.test.js`, `tests/unit/category-timings-browser.test.js`
