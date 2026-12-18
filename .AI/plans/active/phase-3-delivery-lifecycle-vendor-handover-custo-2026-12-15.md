# Implementation plan: Phase 3 — delivery lifecycle, vendor handover, customer view, recovery, cancel guard

- Plan id: `phase-3-delivery-lifecycle-vendor-handover-custo-2026-12-15`
- Task: `T-20261215-03`
- Created: 2026-12-15T11:28:43.145Z
- Status: planned

## Requirement

Phase 3: delivery lifecycle, vendor handover, customer view, recovery, cancel guard.
Satisfy `.AI/DELIVERY_ACCEPTANCE.json` criteria C7–C11 while keeping C1–C6, C12, C13 green.

## Locked decisions applied

- `out_for_delivery` added to `Order.status` enum.
- Delivery lifecycle: `paid → accepted → out_for_delivery → completed`; no direct
  `accepted → completed` for delivery.
- `pickupOtp` unchanged (already required and generated for delivery orders).
- Three handover methods for delivery: manual Complete Order, OTP via `/vendor/verify`,
  QR via `/vendor/verify-qr` (reuse existing validation paths).
- Cancel/refund blocked at `out_for_delivery`; allowed in `paid` and `accepted` for delivery
  (full order total incl. delivery fee; pickup behaviour unchanged).
- View Location URL: `https://maps.google.com/?q=lat,lng`.
- Completed delivery cards keep address + View Location.

## Tasks

- [x] T1 (C7) `models/Order.js`: add `out_for_delivery` to status enum.
- [x] T2 (C7) `utils/inventory.js`: extend atomic completion filter to allow
      `out_for_delivery` + `fulfillmentType: "delivery"`; pickup `ready_for_pickup` unchanged.
- [x] T3 (C7) `utils/order-readiness.js` + `/vendor/orders/:id/ready`: delivery orders cannot
      be moved to `ready_for_pickup`; pickup path unchanged.
- [x] T4 (C7/C8) `routes/vendor.js`: add atomic `POST /vendor/orders/:id/out-for-delivery`
      (`accepted` + delivery → `out_for_delivery`); include `out_for_delivery` in pending
      query + JSON payload (delivery fields, address, fee); reject direct completion of
      `accepted` delivery.
- [x] T5 (C8) `views/vendor/pending-orders.ejs` + `views/vendor/order-details.ejs`:
      delivery card/status rendering; accepted delivery shows "Out for Delivery"; address +
      View Location; out_for_delivery shows manual Complete Order, OTP form, QR scan entry;
      pending.json card builder mirrors it.
- [x] T6 (C9) `views/orders/show.ejs`: "Out for Delivery" label and delivery status message;
      delivery QR/OTP section for out_for_delivery; keep pickup flow untouched.
- [x] T7 (C10) `views/vendor/completed-orders.ejs` + `order-details.ejs`: retain delivery
      address + View Location on completed delivery cards.
- [x] T8 (C11) `routes/vendor.js` + `utils/order-cancel.js`: reject delivery orders in
      `out_for_delivery` for cancel/retry-refund with clear error; allow delivery `paid` and
      `accepted` full refund of order total (incl. delivery fee); pickup behaviour unchanged.
- [x] T9 Tests: create `tests/unit/delivery-lifecycle.test.js`,
      `tests/unit/delivery-vendor-handover.test.js`, `tests/unit/delivery-customer-view.test.js`,
      `tests/unit/delivery-cancel-guard.test.js`.
- [x] T10 Run `node scripts/check-goal.mjs`, then `verify --full` (expect fail 2 = the two
      deferred Category Timings tests only), report, history, two commits.

## Status audit (every status list found; how `out_for_delivery` is handled)

| Location | Status list | Handling |
| --- | --- | --- |
| `models/Order.js` enum | add `out_for_delivery` | Changed: enum includes it |
| `routes/vendor.js` `getPendingOrders` | pending `$in` | Changed: include `out_for_delivery` |
| `routes/vendor.js` pending.json | payload | Changed: include delivery fields, status, address |
| `routes/vendor.js` `/ready` + `utils/order-readiness.js` | `accepted → ready_for_pickup` | Delivery excluded (`fulfillmentType != delivery`); pickup unchanged |
| `routes/vendor.js` `/vendor/verify` daily number | `ready_for_pickup` only | Unchanged: delivery has no daily number |
| `routes/vendor.js` `/vendor/verify` OTP | `ready_for_pickup` only | Changed: also match delivery `out_for_delivery` |
| `routes/vendor.js` `/vendor/verify-qr` + `utils/inventory.js` | `ready_for_pickup → completed` | Changed: atomic filter also allows delivery `out_for_delivery`; pickup unchanged |
| `routes/vendor.js` cancel/retry-refund + `utils/order-cancel.js` | `paid` cancellable | Changed: reject delivery `out_for_delivery`; allow delivery `paid`/`accepted`; pickup `paid` unchanged |
| `routes/vendor.js` accept | `paid → accepted` | Unchanged (delivery accepts the same way) |
| `routes/vendor.js` adjust + `utils/order-adjust.js` | `paid`/`accepted` | Unchanged; `out_for_delivery` not adjustable |
| `routes/vendor.js` completed list | `completed` / vendor-cancelled | Unchanged; completed delivery retains address via template |
| `views/vendor/pending-orders.ejs` | paid/accepted/ready branches | Changed: delivery-specific labels/buttons/address/handover |
| `views/vendor/order-details.ejs` | statusLabels/actions | Changed: `out_for_delivery` label/actions/address |
| `views/vendor/completed-orders.ejs` | completed/cancelled cards | Changed: delivery address + View Location |
| `views/orders/show.ejs` | status labels/steps | Changed: "Out for Delivery" label + delivery handover code |
| `routes/orders.js` verified replay / payability | confirmed statuses | Not changed: includes `paid`..`completed`; `out_for_delivery` is post-payment and not payable (`order.status !== pending_payment`) |
| `routes/orders.js` idempotency lookup | active statuses | Not changed: creation-time lookup; `out_for_delivery` order already paid with attempt key; no new order created |
| `utils/payment-confirmation.js` CONFIRMED_STATUSES | late-capture guard | Documented gap: `out_for_delivery` is post-payment; late capture path not part of Phase 3 scope |
| `server.js` home activeOrder | active statuses | Not changed (out of scope): home card omits `out_for_delivery`; customer order page still shows status |
| `routes/admin.js` filters/labels | admin pending lists | Not changed (no admin delivery UI in v1; admin status label falls back to raw status) |
| `utils/admin.js` formatOrderStatus | labels | Not changed (admin out of scope) |
| `utils/qr-pickup.js`, `utils/otp.js` comments | doc comments | Comments only; no code change |

## Verification

- `node scripts/check-goal.mjs` → 13 pass / 0 fail / 0 not-implemented, exit 0.
- `node scripts/orchestrator.mjs verify --full` → `fail 2`, only the two deferred tests.
