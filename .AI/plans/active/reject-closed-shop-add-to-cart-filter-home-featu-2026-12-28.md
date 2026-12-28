# Implementation plan: Reject closed-shop add-to-cart + filter home featured items 

- Plan id: `reject-closed-shop-add-to-cart-filter-home-featu-2026-12-28`
- Created: 2026-12-28T03:21:24.104Z
- Status: planned

## Requirement

Reject closed-shop add-to-cart + filter home featured items by effective open status + fix Open badge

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
