# Implementation plan: Delivery timings — daily delivery window

- Plan id: `delivery-timings-daily-delivery-window-on-shop-d-2026-12-16`
- Task: T-20261216-02
- Created: 2026-12-16
- Status: planned (awaiting approval — do not run)

## Requirement

Add an optional daily delivery window (start/end time, IST) to the Shop
Delivery settings card. Enforce it in the cart UI and server-side on delivery
order creation. Pickup behaviour stays unchanged.

## Design defaults — confirmed against source

1. **Shop schema convention confirmed.** `models/Shop.js` stores shop hours as
   top-level `openingTime` / `closingTime` Strings, default `""`, trimmed, in
   24-hour "HH:MM" IST (`normalizeTime` in `utils/shop-hours.js` pads to
   canonical "HH:MM"). Add additive top-level fields `deliveryStartTime` and
   `deliveryEndTime` with the same shape (String, default `""`, trim). Empty
   pair = no restriction. No nested object, no migration.
2. **Delivery card form.** Add two `<input type="time">` fields
   (`name="deliveryStartTime"`, `name="deliveryEndTime"`) in the existing
   Delivery form in `views/partials/menu-manager.ejs`; reuse the existing
   `.shop-settings-field` / `.shop-settings-input` layout. Defaults render
   `shop.deliveryStartTime || ""` and `shop.deliveryEndTime || ""`.
   `views/vendor/menu.ejs` needs no change (it already passes `shop` and
   `deliveryAction`).
3. **Window matching (IST), same semantics as category timings.** Do not
   touch `utils/category-timings.js` or `utils/shop-hours.js` logic. Add
   delivery-window helpers in `utils/delivery.js` that import
   `normalizeTime`, `parseTimeToMinutes`, `istMinutesOfDay`, `formatTimeLabel`
   from `utils/shop-hours.js`:
   - `validateDeliveryWindow(start, end)` mirrors `validateOperatingHours`:
     both blank -> `{ ok: true, deliveryStartTime: "", deliveryEndTime: "" }`;
     exactly one filled -> `{ ok: false, error: "Set both delivery start and end time, or leave both blank." }`;
     invalid start/end -> clear "must be a valid time (HH:MM)" error;
     identical start and end -> "Delivery start and end time cannot be the same.";
     valid pair -> canonical `HH:MM` via `normalizeTime`.
   - `getDeliveryWindow(shop)` returns `null` unless both times parse and differ
     (malformed/partial stored data = no restriction, never blocks delivery).
   - `isWithinDeliveryWindow(shop, now = new Date())`: same-day window when
     `start < end`: `minutes >= start && minutes < end` (inclusive start,
     exclusive end); past-midnight window when `start > end`:
     `minutes >= start || minutes < end`. Uses `istMinutesOfDay(now)` (UTC+05:30),
     same as `isWithinCategoryWindow` / `isWithinOperatingHours`.
   - `getDeliveryWindowSummary(shop, now = new Date())` returns
     `{ configured, active, label }` where `label` is
     `${formatTimeLabel(start)} – ${formatTimeLabel(end)}` (e.g.
     "6:00 PM – 10:00 PM"). `configured: false` => always allowed when
     `deliveryEnabled`.
4. **Cart UI.** Server-rendered, not client-clock-dependent:
   - `routes/cart.js` GET `/cart`: import `getDeliveryWindowSummary` and
     `isWithinDeliveryWindow` from `../utils/delivery.js`; compute at one
     `now = new Date()`:
     `deliveryEnabled = shop?.deliveryEnabled === true`,
     `deliveryWindow = getDeliveryWindowSummary(shop, now)`,
     `deliveryAvailable = deliveryEnabled && deliveryWindow.active`, and pass
     `deliveryAvailable`, `deliveryWindow` (label/configured) to the view.
   - `views/cart/index.ejs`: show the Delivery radio/label and the
     `#delivery-address-section` only when `deliveryAvailable` is true.
     Fulfillment hint text: if `deliveryAvailable` -> existing fee hint; else
     if `deliveryEnabled && !deliveryWindow.active` -> "Delivery available
     <%= deliveryWindow.label %>." ; else existing "Pickup at the canteen
     counter." Keep Pickup radio and pickup time section exactly as today.
   - Add `deliveryAvailable` to the `cart-initial-state` JSON (keep the
     existing `deliveryEnabled`/`deliveryFeePaise` keys for minimal diff) and
     gate `getFulfillmentType()`, the delivery click handler, and
     `showDeliveryMap()` on `deliveryAvailable` instead of `deliveryEnabled`.
     When not available, fulfillment stays "pickup", so fee/total math is
     unchanged.
   - Closed-shop behaviour is unchanged: this change only hides Delivery for
     the window; `isShopAvailable` / `isOpen` / shop-hours logic is untouched.
5. **Server enforcement.** Extend `validateDeliveryRequest({ shop,
   fulfillmentType, deliveryAddress, now = new Date() })` in
   `utils/delivery.js`: after the existing `deliveryEnabled` check, if
   `getDeliveryWindow(shop)` exists and `!isWithinDeliveryWindow(shop, now)`,
   return `{ ok: false, error: `Delivery is available only ${label} (IST).` }`.
   Pickup path returns before this check, so pickup is unchanged. All four
   checkout entry points already call `validateDeliveryRequest` with the
   persisted shop and return 400 / flash + redirect:
   `routes/orders.js` Razorpay (~line 302), Easebuzz (~line 655), PhonePe
   (~line 962) and mock checkout (~line 1368). No route signature change
   needed; a direct POST with `fulfillmentType=delivery` outside the window is
   rejected with a clear error. `routes/cart.js` POST handlers are unchanged.
6. **Vendor card / customer views.** No changes to vendor order cards or
   customer order views. Existing orders are not re-validated; only new
   delivery orders are gated. `models/Shop.js` gets only the two additive
   fields.
7. **Pickup invariant.** No edits to pickup flows, pickup invoices/refunds,
   `utils/shop-hours.js` logic, `utils/category-timings.js`, or shop
   open/close semantics.

## Step-by-step tasks

1. `models/Shop.js` — add `deliveryStartTime` and `deliveryEndTime` (String,
   default `""`, trim) next to `deliveryEnabled` / `deliveryFeePaise`, with a
   short comment: "HH:MM" in IST; both empty = no delivery time restriction.
2. `utils/delivery.js` — add `validateDeliveryWindow`,
   `getDeliveryWindow`, `isWithinDeliveryWindow`,
   `getDeliveryWindowSummary` (imports from `utils/shop-hours.js`), and add the
   window check to `validateDeliveryRequest` with optional `now`.
3. `routes/vendor.js` — in existing `POST /vendor/menu/delivery`: call
   `validateDeliveryWindow(req.body?.deliveryStartTime, req.body?.deliveryEndTime)`
   **before** mutating the shop. If `!result.ok`, `req.flash("error",
   result.error)` and redirect `/vendor/menu` without saving toggle/fee/window.
   Otherwise save `deliveryEnabled`, fee (existing `toPaise` rule), and both
   window fields, then flash "Delivery settings saved." (same as today). Import
   `validateDeliveryWindow` from `../utils/delivery.js`.
4. `routes/cart.js` — in `GET /cart`, compute `deliveryWindow` +
   `deliveryAvailable` at one `now`; pass both to `cart/index`. Keep
   `deliveryEnabled` and `deliveryFeePaise`.
5. `views/partials/menu-manager.ejs` — add "Delivery from"
   (`#shop-delivery-start`, `name="deliveryStartTime"`) and "Delivery until"
   (`#shop-delivery-end`, `name="deliveryEndTime"`) `<input type="time">`
   fields with current values, plus short helper text: leave both blank for
   delivery at any time. No other card changes.
6. `views/cart/index.ejs` — use `deliveryAvailable` for the radio, address
   section, JS gating and initial-state key; add the outside-window hint
   "Delivery available <%= deliveryWindow.label %>."; leave pickup markup and
   pickup logic unchanged.

## Tests to add / extend (do not weaken existing assertions)

- `tests/unit/delivery-settings.test.js`
  - Extend schema-default test: `deliveryStartTime === ""`, `deliveryEndTime === ""`.
  - Extend render test: delivery form includes `name="deliveryStartTime"` and
    `name="deliveryEndTime"` and renders stored values.
  - New save tests: save valid same-day window (canonicalized "18:00"/"22:00"),
    save past-midnight window ("22:00"/"02:00"), clear both to blank, reject
    one-filled-without-other with error flash and no field saved (fee/toggle
    unchanged), reject invalid time, reject identical start/end.
  - Existing fee/ownership tests remain unchanged and must still pass.
- `tests/unit/delivery-checkout.test.js`
  - Pure helper tests with fixed `now`: same-day inside/at start/before
    start/at end (exclusive), past-midnight inside before/after midnight and
    outside, no window = allowed, invalid/partial stored window = allowed,
    pickup still allowed outside window.
  - `validateDeliveryRequest` rejects delivery outside window with the clear
    window error; accepts inside; pickup unaffected.
  - Integration: with a DB window that excludes current IST time, direct
    mock/JSON checkout returns 400 with the window error; with a window that
    includes current IST time, the existing delivery order flow passes. Use
    dynamic windows computed from current IST time (or helper with fixed now)
    so tests are time-independent.
- `tests/unit/delivery-browser-flow.test.js`
  - Existing flows use a shop with no configured window, so they must pass
    unchanged (default = unrestricted).
  - New browser test(s): with a window excluding now, cart hides the Delivery
    option/address section and shows "Delivery available <label>."; Pickup
    remains selectable and orderable. With a window including now, Delivery
    option shows and existing map/pin/geolocation assertions still pass.
- No changes to Category Timings tests.

## Conflicts / risks

- All existing delivery tests seed shops with `deliveryEnabled: true` and no
  window fields. Default `""` means "no restriction", so they keep passing;
  the plan must keep malformed/partial stored windows as "no restriction" so a
  bad field never blocks delivery.
- `utils/shop-hours.js` already owns IST time parsing/formatting. Reusing its
  exported helpers avoids a new timezone library and matches category-timings
  exactly; do not change `isWithinOperatingHours` or `validateOperatingHours`.
- The vendor delivery form currently saves toggle and fee before any window
  validation exists; validation must run first so a rejected window does not
  partially save other delivery settings.
- Browser tests run against real `new Date()`; use dynamically computed
  in-window/out-of-window times (IST) in tests to avoid flakiness near
  midnight.
- Shop closed (`isShopAvailable` false) behavior in cart is unchanged; only
  the delivery window can hide Delivery when the shop is open.
- The 2 deferred Category Timings overflow failures
  (`tests/unit/inventory.test.js:658`, `tests/unit/shop-hours.test.js:1621`)
  stay untouched; `verify --full` is expected to show exactly those 2.
