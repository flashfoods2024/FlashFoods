# Implementation plan: Phase 1: delivery schema fields + vendor Delivery settings card

- Plan id: `phase-1-delivery-schema-fields-vendor-delivery-s-2026-12-15`
- Created: 2026-12-15T09:51:53.114Z
- Status: planned
- Task: `T-20261215-01`

## Requirement

Phase 1: delivery schema fields + vendor Delivery settings card.
Adds `deliveryEnabled` (Boolean, default false) and `deliveryFeePaise`
(integer paise, default 0, min 0) to `Shop`, and a "Delivery" settings card on
`/vendor/menu` mirroring the Parcel Packaging card, with a POST handler that
saves the two fields for the session's shop only.

Out of scope for Phase 1: cart UI, Leaflet/geolocation, address module, order
creation validation, fee math, `out_for_delivery` status, vendor delivery
cards, customer timeline changes.

## Affected components

1. `models/Shop.js`
   - Add `deliveryEnabled: { type: Boolean, default: false }`.
   - Add `deliveryFeePaise: { type: Number, default: 0, min: 0 }` (integer
     paise; validate integer in the route, mirroring `parcelCharge` guard).
   - Additive only; existing documents read defaults. No index change.

2. `routes/vendor.js`
   - Add `POST /vendor/shop/delivery` guarded by
     `requireDb, requireAuth, requireVendor, requireVendorShop` (same chain as
     `/vendor/shop/discount` and `/vendor/menu/parcel-charge`).
   - Handler: load `Shop.findById(req.vendorShopId)` (session-derived shop id,
     never client input), set `deliveryEnabled = req.body.deliveryEnabled === "true"`,
     parse fee from the form (rupee input converted to integer paise with
     `Math.round(Number(x) * 100)`), reject negative / NaN / non-finite values
     without overwriting the stored value (mirror parcel-charge validation),
     `await shop.save()`, flash success, redirect `/vendor/menu`.
   - `GET /vendor/menu` already renders `shop` (lean document) — no new locals
     required beyond the action URL passed from the view.
   - No changes to payment, webhook, auth, order, or status code.

3. `views/partials/menu-manager.ejs`
   - Add optional local `deliveryAction` (documented in the header comment).
   - When `locals.deliveryAction` is set, render a `shop-settings-card`
     "Delivery" form (toggle `deliveryEnabled` + fee input) mirroring the
     Parcel Packaging card (lines ~727-777), using `shop.deliveryEnabled` and
     `shop.deliveryFeePaise`.
   - No JS needed; plain server-rendered form like Parcel Packaging.

4. `views/vendor/menu.ejs`
   - Pass `deliveryAction: "/vendor/shop/delivery"` into the
     `menu-manager` include; update the page intro sentence to mention
     delivery.

5. Tests
   - New `tests/unit/delivery-settings.test.js` (mirror structure of
     `tests/unit/discount.test.js`): in-memory Mongo + in-process app.
     Cases:
     - Schema defaults on a new Shop: `deliveryEnabled === false`,
       `deliveryFeePaise === 0`.
     - `GET /vendor/menu` renders `<h2>Delivery</h2>`, action
       `/vendor/shop/delivery`, `name="deliveryEnabled"`, fee input, and is
       unchecked/zero by default.
     - `POST /vendor/shop/delivery` with `deliveryEnabled=true` and fee
       `25.50` → 302 to `/vendor/menu`, shop updated to `true` and
       `deliveryFeePaise === 2550`, page reload shows checked + stored fee.
     - Disabling keeps stored fee (`deliveryEnabled=false`,
       `deliveryFeePaise` unchanged).
     - Negative / non-numeric fee is ignored; stored value unchanged.
     - Unauthenticated / student user cannot POST (redirect/403); another
       vendor's shop is not modified (session shop only).
   - Update `tests/unit/discount.test.js` "renders all compact settings cards":
     count changes from 3 to 4 `shop-settings-card` and add Delivery heading
     assertion (existing assertion would otherwise fail).

## Risks / conflicts to flag (not fixed in Phase 1)

- `Order.status` enum currently has `pending_payment`, `paid`, `accepted`,
  `ready_for_pickup`, `completed`, `cancelled` — there is **no** `preparing`
  status in the model (`preparing` exists only as an admin filter grouping
  `paid` + `accepted`). Phase 3's "add `out_for_delivery` between `preparing`
  and `completed`" must define placement in the real enum (likely after
  `ready_for_pickup`/`accepted`), and update cancel/refund guards, invoice
  mapping and pickup-closing optimizations that enumerate statuses.
- `Order.pickupOtp` is `required: true`; Phase 2 delivery order creation must
  decide how to satisfy or relax this without breaking historical orders.
- Money convention conflict: existing `Shop.parcelCharge` stores rupees
  (`Number`, step 0.50); the blueprint requires `deliveryFeePaise` in integer
  paise. The Delivery card UI will show rupees and the route converts to
  integer paise on save. This is a deliberate divergence, not a refactor of
  parcel.
- Invoice immutability: no schema change to `Invoice`; Phase 3 must ensure
  delivery fee appears only in the order totals snapshot and never rewrites
  issued invoices. Phase 1 touches no invoice code.
- `views/admin/vendors/menu.ejs` includes the same partial; the new card only
  renders when `deliveryAction` is provided, so admin is unchanged unless
  later asked.

## Tasks

1. Add `deliveryEnabled` + `deliveryFeePaise` to `models/Shop.js`.
2. Add `POST /vendor/shop/delivery` handler in `routes/vendor.js`.
3. Add Delivery card (guarded by `locals.deliveryAction`) to
   `views/partials/menu-manager.ejs`.
4. Pass `deliveryAction` (and update intro copy) in `views/vendor/menu.ejs`.
5. Add `tests/unit/delivery-settings.test.js` and update card-count assertion
   in `tests/unit/discount.test.js`.
6. Verify: `node --test tests/unit/delivery-settings.test.js
   tests/unit/discount.test.js`, then orchestrator `verify` (smoke).

## Status

Planning only. No application code was modified to produce this plan.
Do not run until the owner approves Phase 1.
