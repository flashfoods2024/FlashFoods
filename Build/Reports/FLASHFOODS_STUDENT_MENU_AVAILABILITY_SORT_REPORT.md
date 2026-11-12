# FlashFoods — Student Menu: Available Items First

> Implementation and verification report, 2026-11-13 (working tree at `ea01b19` plus all
> pre-existing uncommitted work). Availability ordering only: no inventory, vendor, admin,
> ordering, cart, payment or schema change. No commit, push or deployment was performed.

---

## 1. Files inspected

| File | Why |
|---|---|
| `routes/shops.js` | The only student menu route: fetch, sort, decorate, render |
| `views/shops/menu.ejs` | Shop page, search bar, socket-driven `menu:availability` handler |
| `views/partials/menu-table.ejs` | Student rows, availability badge, `data-available` |
| `public/js/menu-table.js` | Client-side search / food-type / category filtering |
| `utils/inventory.js` | `decorateMenuItem`, `isMenuItemOrderable`, `isOutOfStock` — availability truth |
| `models/MenuItem.js` | `available`, `manualAvailable`, inventory fields |
| `socket/index.js` | `menu:availability` snapshot/broadcast payload |
| `routes/menu.js`, `routes/vendor-inventory.js`, `routes/vendor.js`, `routes/admin.js` | Confirmed vendor/admin menu ordering is separate and untouched |
| `tests/unit/inventory.test.js`, `item-prep-time.test.js`, `menu-food-type.test.js`, `shop-hours.test.js`, `stage1-comprehensive.test.js` | Existing student-menu coverage and test harness |

## 2. Files modified

| File | Change |
|---|---|
| `utils/menu-sort.js` | **new** — stable availability partition, reusing `isMenuItemOrderable` |
| `routes/shops.js` | applies the partition after the existing `name: 1` sort, before render |
| `public/js/menu-table.js` | adds `window.__menuTable.sortByAvailability()` for live updates |
| `views/shops/menu.ejs` | calls it after the existing socket `menu:availability` handler |
| `tests/unit/menu-availability-sort.test.js` | **new** — 9 focused tests |
| `.AI/Business Rules.md`, `.AI/Status.md` | document the ordering rule and the working-tree change |

No other file was touched. Vendor menu/inventory, admin, cart, checkout, payments, prep-time,
pricing, images and descriptions are unchanged, and no dependency or migration was added.

## 3. Availability field used

Authoritative value: **`MenuItem.available`** as produced by `decorateMenuItem()` in
`utils/inventory.js`, i.e. `isMenuItemOrderable(item)`:

```
available = manualAvailable && (inventoryEnabled !== true || inventoryStock > 0)
```

The same decoration sets `outOfStock`, which the template already used for the badge and
disabled action. The sort calls `isMenuItemOrderable` directly, so grouping and badge cannot
disagree; no second availability field or duplicated rule was introduced. `manualAvailable`
remains the vendor's intent, and out-of-stock tracked items stay unavailable.

## 4. Sorting implementation

**Server (authoritative, initial render).** `routes/shops.js` keeps its existing query order
(`.sort({ name: 1 })`), decorates the items, then passes them through:

```js
sortMenuItemsByAvailability(items)   // utils/menu-sort.js
```

The helper does a two-array stable partition (orderable first, unavailable second, concat) and
returns a **new** array; it never calls `sort()` on the caller's data and never mutates items.
Because the input is already in name order, each group keeps that order — the effective
priority is `Availability → existing menu ordering`.

**Client (live updates).** When the existing socket event `menu:availability` fires,
`renderAvailability` updates each row's `data-available` and badge as before, then
`window.__menuTable.sortByAvailability()` re-appends the existing `<tr>` nodes: available
rows first, unavailable after. The secondary key is the server-rendered `data-index`, so an
item keeps its original menu position inside a group and returns to its exact original place
when it becomes available again. Re-appending existing nodes cannot duplicate or omit a row.
Vendor/import tables have no `data-available` rows and are left untouched.

**Search and category filters.** Filtering is visibility-only (`is-hidden` toggling) over the
already ordered DOM, so a filtered result set keeps availability priority without any
re-sorting. No category sections exist on the student menu; if grouping is ever added, the
same partition must run inside each section.

**Real-time.** No polling, no extra request, no new socket event. The existing refresh
(snapshot on reconnect, or a vendor availability broadcast) updates the data and triggers the
same ordering. A normal page refresh re-runs the server sort.

## 5. Tests executed and results

| Command | Result |
|---|---|
| `node --test tests/unit/menu-availability-sort.test.js` | **9/9 pass**, exit 0 |
| `node --test item-prep-time inventory menu-food-type shop-hours stage1-comprehensive` | **104/104 pass**, exit 0 |
| `npm test` (full suite) | **581/591 pass**, exit 1 — 10 pre-existing failures |
| `node --check` on `routes/shops.js`, `utils/menu-sort.js`, `public/js/menu-table.js` | clean |
| EJS compile of `views/shops/menu.ejs` | clean |
| `git diff --check` | clean |

The new suite covers, in order: mixed availability ordering; all-available menu order
retained; all-unavailable order retained; out-of-stock treated as unavailable; input array
and items not mutated (frozen input); no duplication/omission and idempotent re-sort;
server-rendered page order and row counts; browser search (`"roll"` → Paneer Roll before Egg
Roll) and Veg filter (unavailable veg items last); browser live-update reorder with no
duplication, and restoration to the original position when the item becomes available again.

The full-suite failures are the same 10 documented in `.AI/Status.md` §5.14 and are unrelated
to this change: 2 in `tests/unit/student-vendor-contact.test.js` ("contact target is 22px",
mobile overflow) and 8 vendor order-search/card checks in
`tests/unit/vendor-completed-orders.test.js`. The vendor files were not modified.

## 6. Known limitations

1. **Filtered views reorder only on the next sort trigger.** If a live update arrives while a
   search/category filter is active, hidden rows are reordered silently too; visible order is
   correct and no refresh is needed. There is no visual transition.
2. **Live reordering depends on `data-index`.** It is always rendered on student rows; if a
   future student table omits it, the function falls back to current DOM order (still a stable
   partition, but a flipped-back row would not return to its original slot).
3. **Vendor intent vs stock:** an item the vendor left available but with zero tracked stock
   is shown as unavailable and sorted into the unavailable group, matching the existing badge
   and disabled ordering.
4. **No live E2E against a real vendor device.** The socket path was exercised at the DOM
   level (attribute flip + the same function the handler calls), not through two browsers.
5. The 10 pre-existing failures above remain; they were not addressed.

## 7. Acceptance check

- Every available item appears before every unavailable item on `/shops/:slug` — verified by
  route test and browser test.
- Mixed, all-available and all-unavailable menus — verified.
- Search and category filtering keep the priority — verified in Chromium.
- Availability change moves the item after the existing refresh path — verified (DOM reorder,
  no duplication, returns on re-availability).
- No item duplicated or omitted; original order preserved within groups; input not mutated —
  verified.
- Vendor/admin/ordering/cart/payment code and schema untouched — verified by diff and by
  104/104 related tests.
