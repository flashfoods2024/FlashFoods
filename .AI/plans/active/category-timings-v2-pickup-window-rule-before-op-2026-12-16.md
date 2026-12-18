# Implementation plan: Category Timings v2 — pickup-window rule (before/open/closed), slot filtering, checkout validation, UI chip + disabled button

- Plan id: `category-timings-v2-pickup-window-rule-before-op-2026-12-16`
- Task: `T-20261216-06`
- Created: 2026-12-16
- Status: planned — STOP for approval; no code changes yet.

## Requirement

Convert timed categories from a hard availability block into a pickup-window rule with three states (`before` / `open` / `closed`) computed from IST on read (automatic next-day recovery, no cron). Reuse existing availability decoration, availability-first bottom-pinning, manual/stock unavailability, and checkout inventory paths.

## Locked defaults

1. `categoryTimingState(timing, now)` → `"before" | "open" | "closed" | "none"`.
2. `decorateMenuItem(item, { categoryTimings, now })`:
   - `before` / `open`: `available` unaffected; expose `categoryPickupWindow` label.
   - `closed`: `available: false`, `categoryClosed: true` (moves to bottom via existing sort/client regroup).
   - Manual/stock unavailability flags and logic unchanged.
3. `POST /cart/add`: reject only `categoryClosed` (403 JSON / error flash), message includes window + "available again tomorrow". `before` adds succeed.
4. `GET /cart` + `POST /cart/line`: filter pickup slots to those fully inside every timed category window in the cart; non-overlapping windows block checkout with `"These items can't share a pickup time — remove one."`; no in-window slots today → inline notice + checkout disabled.
5. Checkout (all 4 paths in `routes/orders.js`): validate chosen `pickupTime` falls inside every timed category window in cart; reject with clear message (400 for API/JSON paths); delivery orders skip pickup slot/time window validation.
6. Menu UI: `before`/`open` → prominent clock chip `"Pickup only HH:MM – HH:MM"` (replaces thin grey hint + green Available badge); `closed` → normal unavailable bottom row, badge `"Unavailable today"` + "back tomorrow" hint, disabled Add to Cart.
7. No schema change (`Shop.categoryTimings` unchanged). No cron; state computed from `now`.
8. Untouched: delivery timings window, delivery fee/address/Leaflet, promo carousel, refunds, payments, auth, webhooks, order status, inventory deduction, manual unavailability/bottom-pinning logic, deferred overflow tests `inventory.test.js:658` and `shop-hours.test.js:1621`.

## Conflicts / risks to flag before execution

- **Past-midnight gap ambiguity (locked examples conflict with naive rule):** for `22:00–02:00`, `03:00` must be `closed` and `21:00` must be `before`, but both lie in the gap `[end=02:00, start=22:00)` where `now < start` alone would say `before`. Proposed deterministic split: divide the gap at its midpoint (`end + (start - end) / 2`; = 12:00 for 22:00–02:00); gap first half → `closed`, gap second half → `before`. Confirm this is the intended cutover.
- **Existing assertions expecting 403 for out-of-window add:** `tests/unit/category-timings.test.js:374` and `tests/unit/category-timings-browser.test.js` currently use "outside window" windows that are `closed`; if kept as `closed` they still 403, but must add explicit `before` test where add succeeds. Existing tests expecting `categoryTimedOut` / `.active` / `"Available HH:MM"` must flip to `categoryClosed`/`categoryPickupWindow`/`state`/chip text.
- **Cart built while open then checked out after close:** `buildOrderItemsFromCart` re-decorates with `now` and existing not-orderable path rejects `closed` items; add regression test. `before`/`open` cart items must pass when chosen `pickupTime` is inside window.
- **Slot boundary vs window end:** proposed rule is full-slot containment under half-open timing windows: a slot `[start,end)` is valid only if `slot.start` is inside a category window and `slot.end <= window end` (slot ending exactly at window end is allowed; slot ending after window end is rejected even if slot start is inside). Non-slot/free-form pickup point validation uses `categoryTimingState(timing, pickupTime) === "open"` (start inclusive, end exclusive). Confirm full-slot containment is desired.
- **Overlapping/non-overlapping windows:** intersection of timed categories present in cart is computed on today's IST minute intervals (past-midnight timings split into `[0,end)` and `[start,1440)`); empty intersection → conflict message + checkout block, no auto-split. Same-category duplicates deduped by category key.
- **Delivery vs closed item:** locked item 5 says "delivery orders: category windows ignored (delivery has no slot)" while also "closed item in cart rejected via existing not-orderable path". Assumption for plan: delivery skips pickup slot/time window validation only; `buildOrderItemsFromCart` still rejects `categoryClosed` items for all fulfillment types (same as current `isMenuItemOrderable` path). Flag for approval if delivery should bypass closed state.
- **Mock `/orders/checkout` status:** existing tests (`tests/unit/delivery-checkout.test.js:630-651`) expect `302` redirect + flash for existing pickup-slot errors on this HTML endpoint even with JSON Accept. Plan preserves that for existing errors; new category-window rejection will return `400 JSON` when `wantsJson` (and flash+redirect for HTML) or use 400 always if owner approves changing mock behavior.
- **Live socket updates:** `views/shops/menu.ejs` student socket handler repaints badges/actions from `available`/`outOfStock` only, which could overwrite the new `Pickup only` chip / `Unavailable today` state. Plan adds row `data-category-state` + `data-category-window` and updates that renderer to preserve category UI.

## Step-by-step implementation plan

### 1. State machine in `utils/category-timings.js`
- Add `export function categoryTimingState(timing, now = new Date())`:
  - Accept timing shape `{ start, end }` (minutes from `findCategoryTiming`) or raw `{ startTime, endTime }` via `parseTimeToMinutes`; invalid/missing or `start === end` → `"none"`.
  - `minutes = istMinutesOfDay(now)`.
  - Same-day (`start < end`): `minutes < start` → `"before"`; `start <= minutes < end` → `"open"`; `minutes >= end` → `"closed"` (start inclusive, end exclusive).
  - Past-midnight (`start > end`): `minutes >= start || minutes < end` → `"open"`; in gap `[end, start)`: split at `end + (start - end) / 2` → `[end, split)` `"closed"`, `[split, start)` `"before"` (satisfies 03:00 closed / 21:00 before for 22:00–02:00).
- Keep `normalizeCategoryTimings`/`findCategoryTiming` semantics unchanged; `isWithinCategoryWindow` remains boundary helper (`categoryTimingState(...) === "open"` could delegate or leave as-is for compatibility; tests retain boundary checks).
- Update `getCategoryWindow(categoryTimings, category, now)` to return `{ category, startTime, endTime, state, label }` (label unchanged `${formatTimeLabel(start)} – ${formatTimeLabel(end)}`); `null` for untimed/invalid. Update `routes/vendor.js:272` and tests from `.active` to `.state`.

### 2. Decoration / orderability in `utils/inventory.js`
- In `decorateMenuItem` (`utils/inventory.js:244-258`):
  - Keep `manualAvailable = getManualAvailability(copy)` and all inventory fields byte-identical.
  - `copy.categoryWindow = options.categoryTimings ? getCategoryWindow(options.categoryTimings, copy.category, options.now) : null;`
  - Replace `categoryTimedOut` with:
    - `copy.categoryClosed = Boolean(copy.categoryWindow && copy.categoryWindow.state === "closed");`
    - `copy.categoryPickupWindow = copy.categoryWindow && (copy.categoryWindow.state === "before" || copy.categoryWindow.state === "open") ? copy.categoryWindow.label : null;`
  - `copy.available = isMenuItemOrderable(copy)` unchanged; `copy.outOfStock = isOutOfStock(copy)` unchanged.
- In `isMenuItemOrderable` (`utils/inventory.js:145-155`):
  - Manual `getManualAvailability` check and inventory quantity check unchanged.
  - Replace `item.categoryTimedOut === true` with `item.categoryClosed === true`.
  - When `options.categoryTimings` present: resolve timing with `findCategoryTiming(options.categoryTimings, item.category)` and reject only when `categoryTimingState(timing, options.now) === "closed"` (before/open/none allowed).
- Leave `applyEffectiveAvailability`, `getStockState`, `isOutOfStock`, `serializeMenuItem`, inventory deduction untouched.

### 3. Cart-add flip (`routes/cart.js:224-240`)
- Keep loading shop + decorating with `{ categoryTimings: shop?.categoryTimings || [], now: new Date() }`.
- Replace `if (item?.categoryTimedOut)` with `if (item?.categoryClosed)`:
  - error string e.g. `${item.name} is available again tomorrow. Pickup only ${item.categoryWindow.label}.` (includes window + "available again tomorrow").
  - keep 403 JSON / flash+redirect branches.
- `before`/`open` items fall through to existing availability/stock checks and add to cart unchanged.

### 4. Slot intersection + filtering (`utils/pickup-slots.js`, `routes/cart.js`, `views/cart/index.ejs`)
- Add pure helpers in `utils/pickup-slots.js` (reusing `istDateParts` / IST math / existing `getSlotAvailability`):
  - `getCategoryTimingIntervals(timing)` → today's IST minute intervals: same-day `[[start,end]]`; past-midnight `[[0,end],[start,1440]]`; none for invalid/untimed.
  - `intersectCategoryPickupWindows(categoryTimings, categories)` (or accepting timing objects) → `{ intervals, conflict }`, deduping categories by `categoryKey`; empty intersection of ≥2 distinct timed categories → `conflict: true`.
  - `filterPickupSlotsByCategoryWindows(slots, categoryTimings, categories)` → `{ slots, conflict, message }`; keep slot only if full slot interval `[startMin,endMin]` is contained (`startMin >= interval.start && endMin <= interval.end`) in an intersected interval; conflict message `"These items can't share a pickup time — remove one."`; no matching slots message `"No pickup slots are available inside this pickup window today."`.
  - `isPickupSlotWithinCategoryWindows(slot, timing)` + `isPickupTimeWithinCategoryWindows(date, timing, now)` for checkout validation; point rule `categoryTimingState(timing, date) === "open"` and slot rule full containment including half-open window end.
- `routes/cart.js` `computeCartState` (`:48-127`): add `category` (and optionally `categoryPickupWindow`/`categoryClosed`) to returned line objects so slot filtering can read categories; keep existing availability/stock fields.
- `routes/cart.js` GET `/cart` (`:125-200`):
  - Keep existing `getSlotAvailability(shop, now, effectivePrepMinutes)` then filter its `slots` with `filterPickupSlotsByCategoryWindows(slotAvailability.slots, shop.categoryTimings, uniqueCartCategories)`.
  - Produce `pickupBlocked` (true when conflict or slots enabled with zero in-window slots, or cart line closed) and `pickupNotice` (conflict / no-slot message); pass to view/initial state. Keep `slotAvailability` shape `{ enabled, capacity, slots }`; optionally include notice fields.
  - Extract shared helper for GET `/cart` and `POST /cart/line` JSON reply so both compute the same filtered slot/pickup block state.
- `routes/cart.js` POST `/cart/line` (`:399-481`): decoration already passes `categoryTimings`+now; keep rejecting `closed` via `isMenuItemOrderable` (existing `409 "That item is no longer available."`), allow before/open; include filtered `pickupBlocked`/`pickupNotice` (and slot info) in JSON reply so client can update disabled state/message.
- `views/cart/index.ejs`:
  - Add inline notice near `#pickup-time-section` (e.g. `<p id="pickup-window-notice" class="muted small" role="alert" hidden>...`) rendered from `pickupNotice`.
  - Disable pay buttons when `pickupBlocked` in server markup + `updatePayButtons` JS (`!allVariantsSelected || !cartOrderable || pickupBlocked`), using existing `.disabled` pattern; include `pickupBlocked`/`pickupNotice` in `#cart-initial-state`.
  - Keep slot select markup; when filtered slots empty the placeholder shows; add inline message instead of silent empty; server still rejects checkout.
  - Optional but recommended: show per-line `Pickup only HH:MM – HH:MM` notice for `categoryPickupWindow` in cart line, no change to manual/stock tags.

### 5. Checkout validation (`routes/orders.js`, `utils/pickup-slots.js`)
- Extend `reservePickupSlot(shop, rawValue, now, prepMinutes, options = {})` (`utils/pickup-slots.js:296-339`) with optional `options.categoryTimings` + `options.categories`:
  - Slot-shop branch: after `resolvePickupSlot`, validate resolved `{start,end}` against every timed category via new intersection/full-slot helper before `reserveSlot`; reject `{ ok:false, error }` with clear message (window label, conflict message for non-overlap, "Pickup time must be within ...").
  - Non-slot free-form branch: after existing `validatePickupTime` + prep lead check, validate `validation.date` against every timed category via point/window rule; reject `{ ok:false, error }` if outside; existing empty-value behavior preserved when no timed categories.
  - Return `code: "CATEGORY_WINDOW"` on this rejection so callers can differentiate.
- In `routes/orders.js`:
  - `reserveOrderPickupSlot(shop, orderItems, pickupTime, categoryTimings, pickupCategories)` (`:86-94`) passes options through to `reservePickupSlot`; update all 4 call sites in `/create-razorpay-order` (`:354`), `/easebuzz/initiate` (`:711`), `/phonepe/initiate` (`:1018`), `/orders/checkout` (`:1410`).
  - `buildOrderItemsFromCart` (`:134-230`): keep decorating with `categoryTimings+now` and rejecting closed via `isMenuItemOrderable` (existing not-orderable path). Collect `pickupCategories` (distinct non-empty `m.category` of built orderItems) and return it alongside `orderItems`; do not change stored order item schema/fields.
  - In each path destructure `pickupCategories` and pass `shop.categoryTimings || []` + `pickupCategories` into `reserveOrderPickupSlot`. Existing API paths already return `400 {error}` on `!pickupReservation.ok`; keep. For `/orders/checkout`: return `400 JSON` when `wantsJson` and `pickupReservation.code === "CATEGORY_WINDOW"`, else preserve existing flash + redirect for HTML and existing non-category errors (keeps `delivery-checkout.test.js` 302 expectations green).
  - Delivery guard: existing `if (delivery.fulfillmentType === "pickup")` surrounds slot reservation; category window pickup validation runs only there. Closed items still rejected earlier by `buildOrderItemsFromCart` per locked assumption (flag above).
  - Do not alter pickup slot booking/refund/release/order-status code.

### 6. Menu UI (`views/partials/menu-table.ejs`, `public/js/menu-table.js`, `views/shops/menu.ejs`, `public/styles.css`)
- `views/partials/menu-table.ejs` availability/action cell (`:776-804`) and inline styles (`:280-347`):
  - Determine UI precedence to keep manual/stock unchanged: `item.outOfStock` → existing Out of Stock badge/action; `item.manualAvailable === false` (manual unavailable) → existing "Unavailable" badge/action; else if `item.categoryClosed` → new "Unavailable today" badge (`avail-badge--closed`, normal unavailable bottom styling via `available:false`/`data-available="false"`) + hint `"Available again tomorrow"` / "back tomorrow" (data attr); action cell renders disabled button (`disabled` attr + `aria-disabled="true"` + `.btn--disabled` / `.action-btn--disabled`, no form, non-clickable) when ordering open.
  - Else if `item.categoryPickupWindow` (before/open) → prominent chip with inline clock SVG + `"Pickup only <%= item.categoryPickupWindow %>"` (`.category-pickup-chip`, stronger contrast background/border, larger text than old `.cell--muted small`); do NOT render contradictory green "Available" badge or old grey `Available HH:MM – HH:MM` line for this item. Normal Add to Cart form stays enabled.
  - Else untimed available → existing green "Available" badge/action byte-identical.
  - Add `data-category-state` + `data-category-window` on `<tr>` for live render.
  - Add new styles in `menu-table.ejs` inline `<style>` and mobile overrides in `public/styles.css:3725/3742` as needed; don't change existing manual/stock classes.
- `public/js/menu-table.js`: bottom-pinning (`:138-174`) already groups by `data-available === "false"`, no change needed; verify close rows sink and recover on next day/reload. If any client regroup touches badges, keep chip markup intact.
- `views/shops/menu.ejs` socket `renderAvailability` (`:60-155`): preserve category state/window from row data so live stock/vendor updates don't downgrade chip/closed badge; re-render chip / "Unavailable today" + disabled action using same precedence.

### 7. Tests to flip / extend
- `tests/unit/category-timings.test.js` (currently 14; update/flip):
  - New pure state-machine tests via injected `now`: same-day `before/open/closed`, boundaries (`start` open inclusive, `end` closed exclusive), past-midnight (`21:00` before, `03:00` closed, inside 22:00–02:00 open, end exclusive), invalid/untimed `none`, next-day recovery via injected day.
  - Update `isWithinCategoryWindow`/`getCategoryWindow` assertions to `state`/`categoryPickupWindow`/`categoryClosed`.
  - `decorateMenuItem` tests: before/open available + label; closed `available:false`, `categoryClosed:true`, inventory quantity untouched; manual unavailable (`manualAvailable:false`) and out-of-stock remain unavailable/flags unchanged; `isMenuItemOrderable` rejects closed only, allows before/open and untimed.
  - Integration flip `:328-462`: student menu closed shows "Unavailable today" + bottom `data-available="false"`; before shows chip "Pickup only ..." and stays available; cart-add closed 403 (message includes window + "available again tomorrow"); cart-add before/open succeeds; checkout building rejects closed but accepts before/open.
- `tests/unit/category-timings-browser.test.js`:
  - Keep dynamic IST window helpers; update saved-timing outside window now treated closed: assert student row "Unavailable today", back-tomorrow hint, disabled Add to Cart (no form submit), direct `/cart/add` 403.
  - Add browser test for `before` window (e.g., window starting after now within today): student menu shows clock chip `"Pickup only HH:MM – HH:MM"`, no green Available badge conflict, Add to Cart works, direct `/cart/add` succeeds.
  - Add cart-page browser assertions: pickup slot list filtered to category window; non-overlapping two timed categories shows conflict message + disabled checkout; no in-window slots today shows inline notice + disabled checkout; closed cart row shows unavailable.
- `tests/unit/pickup-slots.test.js` (extend slot tests):
  - Pure slot intersection: single category window filters out slots before/after; slot starting exactly at window start included; slot ending exactly at window end included (or reject if boundary rule changed); slot overlapping window end rejected; past-midnight window; multiple overlapping windows narrow to intersection; non-overlapping windows conflict message; empty slot day / no in-window slots.
  - `getSlotAvailability`/cart GET with category timings returns filtered slot list and notice.
  - `reservePickupSlot` accepts in-window slot, rejects out-of-window slot with clear error (before reservation so no booking leak), free-form pickup time validation.
- `tests/unit/delivery-checkout.test.js` — must stay 20/20; add nothing or only verify category v2 unaffected delivery paths. Keep existing pickup/delivery checks green.
- `tests/unit/cart-line.test.js` / relevant cart tests: verify `POST /cart/line` rejects closed item 409 and returns pickup blocked state for conflict/no-slot without breaking manual/stock behavior.
- New/extended checkout tests: all 4 paths (`/create-razorpay-order`, `/easebuzz/initiate`, `/phonepe/initiate`, `/orders/checkout`) reject out-of-window `pickupTime` with 400/clear message; closed item in session cart rejected via existing not-orderable path; delivery order ignores category window for pickupTime and still succeeds (subject to flagged closed-item assumption); next-day recovery via injected now.

### 8. Verification after implementation (later turn, not now)
- Run focused: `node --test tests/unit/category-timings.test.js tests/unit/category-timings-browser.test.js tests/unit/pickup-slots.test.js tests/unit/delivery-checkout.test.js tests/unit/cart-line.test.js`.
- Run `node scripts/check-goal.mjs` (13/13) and `node scripts/orchestrator.mjs verify --full`; expected only the two deferred overflow failures (`tests/unit/inventory.test.js:658`, `tests/unit/shop-hours.test.js:1621`).

## Files expected to change (for later execution)
- `utils/category-timings.js`
- `utils/inventory.js`
- `utils/pickup-slots.js`
- `routes/cart.js`
- `routes/orders.js`
- `routes/vendor.js` (only `getCategoryWindow` state field if `.active` removed)
- `views/partials/menu-table.ejs`
- `public/js/menu-table.js` (only if live update/chip preservation needs)
- `views/shops/menu.ejs` (live socket badge/action preservation)
- `public/styles.css` (new chip/disabled styles only; no delivery/promo changes)
- `views/cart/index.ejs`
- Tests: `tests/unit/category-timings.test.js`, `tests/unit/category-timings-browser.test.js`, `tests/unit/pickup-slots.test.js`, tests for cart line/checkout extensions.

## Out of scope (hard)
- No edits in this planning turn.
- No schema changes; no cron/scheduler; no changes to `normalizeCategoryTimings` rules or start-inclusive/end-exclusive boundary.
- No delivery timings/window/fee/address/Leaflet, promo carousel, refunds, payments, auth, webhooks, order-status, inventory deduction, manual availability, or deferred overflow tests.
