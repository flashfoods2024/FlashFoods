# Implementation plan: Phase 2: delivery cart + address module + order creation

- Plan id: `phase-2-delivery-cart-address-module-order-creat-2026-12-15`
- Task: `T-20261215-02`
- Created: 2026-12-15T10:21:26.942Z
- Status: in-progress

## Requirement

Phase 2 of the Delivery Pipeline: customer cart delivery option, address module
(geolocation + Leaflet draggable pin + landmark, text-only fallback), order
creation validation, server-side delivery fee, invoice delivery fee line, and
tests.

## Decisions

- **pickupOtp**: `Order.pickupOtp` stays `required: true`. Delivery orders get a
  generated pickup OTP that is stored but not used for handover. This is the
  least invasive path: no schema validator change, no partial index, no risk to
  historical pickup orders or the existing OTP/QR lookup paths. Pickup orders
  keep the same behaviour.
- **Fulfillment type**: `Order.fulfillmentType` enum `["pickup","delivery"]`,
  default `"pickup"`; absent/invalid client value defaults to pickup only when
  empty — any other value is rejected. Historical orders read as pickup.
- **Delivery fee**: server-side only. `computeDeliveryFeePaise(shop, fulfillmentType)`
  returns `shop.deliveryFeePaise` (integer paise, clamped >= 0) when delivery is
  enabled and delivery is selected; otherwise 0. Client-supplied fee fields are
  ignored. Parcel charge is not applied to delivery orders (fulfillment type
  delivery uses `orderType` as stored, default dinein; delivery fee is separate).
- **Address validation** (`utils/delivery.js`): delivery requires
  `shop.deliveryEnabled === true` and a non-empty `landmark` text. Coordinates
  are optional; when present both `lat` and `lng` must be finite and in range
  (`[-90,90]`, `[-180,180]`). No coordinates -> `source: "text"` (fallback
  text-only address accepted). With coordinates -> source `"pin"` or
  `"geolocation"`. `addressLabel` is optional. Pickup orders store no address
  and zero delivery fee.
- **Pickup slot**: delivery orders skip `reserveOrderPickupSlot` and store
  `pickupTime: null`. Pickup orders keep the existing slot/time validation.
- **Invoice**: delivery fee is added as an invoice line item (`Delivery fee`,
  qty 1) inside `buildLines` and included in `foodSubtotalPaise`, so the
  existing reconciliation (`foodSubtotal - discount + parcel === payable`)
  passes and the PDF reflects the fee. The invoice stays immutable once issued.
- **Cart address module**: Leaflet CSS/JS via CDN is lazy-loaded only when the
  shop has delivery enabled and the customer selects Delivery (the delivery
  module is only rendered when `shop.deliveryEnabled`). Geolocation button uses
  `navigator.geolocation`; drag updates hidden lat/lng inputs and source `pin`;
  manual text-only fallback is always available and clears coordinates.
- Out of scope: `out_for_delivery` status/transitions, vendor delivery cards,
  webhook/auth/refund changes, Category Timings overflow.

## Files

- `models/Order.js`: additive `fulfillmentType`, `deliveryFeePaise`,
  `deliveryAddress { lat, lng, landmark, addressLabel, source }`.
- `utils/delivery.js` (new): fulfillment/address validation + fee math.
- `routes/orders.js`: validate fulfillment on all 4 checkout flows, skip slot
  for delivery, persist new fields, server-side total; JSON 400 for mock
  checkout when called as JSON.
- `routes/cart.js`: pass delivery settings to the cart view.
- `views/cart/index.ejs`: fulfillment selector, delivery address module,
  lazy Leaflet loader, geolocation/pin/fallback JS, fee row, totals, pickup
  validation skip for delivery.
- `utils/invoice/invoice-data.js`: delivery fee line + totals.
- `views/orders/show.ejs`, `views/orders/index.ejs`: show Delivery label and
  delivery fee for delivery orders.
- `tests/unit/delivery-checkout.test.js` (new): render, fee math, invoice,
  rejection paths, pickupOtp for delivery, text-only fallback, no client fee.

## Tasks

1. Add Order schema fields.
2. Add `utils/delivery.js` validation and fee helper.
3. Wire validation, slot skip, persistence and totals in `routes/orders.js`.
4. Pass delivery data to cart view; build selector/address module/JS in
   `views/cart/index.ejs`.
5. Invoice delivery fee line.
6. Order detail/list display.
7. Tests + focused run + `verify --full` + report.

> Planning only. No application code was modified to produce this plan.
