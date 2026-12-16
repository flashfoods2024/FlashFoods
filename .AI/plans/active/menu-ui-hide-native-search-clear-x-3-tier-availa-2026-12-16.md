# Implementation plan: Menu UI: hide native search clear X + 3-tier availability or

- Plan id: `menu-ui-hide-native-search-clear-x-3-tier-availa-2026-12-16`
- Created: 2026-12-16T13:00:20.366Z
- Status: planned

## Requirement

Menu UI: hide native search clear X + 3-tier availability ordering under search/filter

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
