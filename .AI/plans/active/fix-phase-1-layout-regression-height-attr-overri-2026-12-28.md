# Implementation plan: Fix Phase 1 layout regression: height attr overriding CSS as

- Plan id: `fix-phase-1-layout-regression-height-attr-overri-2026-12-28`
- Created: 2026-12-28T17:33:41.156Z
- Status: planned

## Requirement

Fix Phase 1 layout regression: height attr overriding CSS aspect-ratio on home featured + check menu/shop/admin cards

## Affected components

- `routes/menu.js`
- `routes/vendor-inventory.js`
- `utils/inventory.js`
- `models/MenuItem.js`
- `utils/shop-hours.js`
- `utils/shop-availability.js`
- `models/Shop.js`
- `routes/admin.js`
- `utils/admin.js`

## Risks

- Cross-vendor data leak if shop scoping is client-derived — always derive from session.

## Tasks

_No tasks yet — break the requirement down before running._

> Planning only. No application code was modified to produce this plan.
