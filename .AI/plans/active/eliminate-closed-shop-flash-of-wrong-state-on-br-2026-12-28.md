# Implementation plan: Eliminate closed-shop flash of wrong state on Browse, menu, 

- Plan id: `eliminate-closed-shop-flash-of-wrong-state-on-br-2026-12-28`
- Created: 2026-12-28T03:41:14.716Z
- Status: planned

## Requirement

Eliminate closed-shop flash of wrong state on Browse, menu, post/cart-add with SW and client baseline

## Affected components

- `routes/orders.js`
- `routes/cart.js`
- `utils/inventory.js`
- `utils/pickup-slots.js`
- `routes/menu.js`
- `routes/vendor-inventory.js`
- `models/MenuItem.js`
- `utils/shop-hours.js`
- `utils/shop-availability.js`
- `models/Shop.js`

## Risks

- Cross-vendor data leak if shop scoping is client-derived — always derive from session.

## Tasks

_No tasks yet — break the requirement down before running._

> Planning only. No application code was modified to produce this plan.
