# Implementation plan: Delete all orders of the testing shop with backup and per-sh

- Plan id: `delete-all-orders-of-the-testing-shop-with-backu-2026-12-18`
- Created: 2026-12-18T13:26:26.098Z
- Status: planned

## Requirement

Delete all orders of the testing shop with backup and per-shop verification

## Affected components

- `routes/orders.js`
- `routes/cart.js`
- `utils/inventory.js`
- `utils/pickup-slots.js`
- `utils/shop-hours.js`
- `utils/shop-availability.js`
- `models/Shop.js`

## Risks

- Cross-vendor data leak if shop scoping is client-derived — always derive from session.

## Tasks

_No tasks yet — break the requirement down before running._

> Planning only. No application code was modified to produce this plan.
