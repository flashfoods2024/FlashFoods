# Implementation plan: Remove menu items from vendor menu page, keep only settings

- Plan id: `remove-menu-items-from-vendor-menu-page-keep-onl-2026-12-11`
- Created: 2026-12-11T21:07:26.772Z
- Status: planned

## Requirement

Remove menu items from vendor menu page, keep only settings

## Affected components

- `routes/menu.js`
- `routes/vendor-inventory.js`
- `utils/inventory.js`
- `models/MenuItem.js`

## Risks

- Cross-vendor data leak if shop scoping is client-derived — always derive from session.

## Tasks

_No tasks yet — break the requirement down before running._

> Planning only. No application code was modified to produce this plan.
