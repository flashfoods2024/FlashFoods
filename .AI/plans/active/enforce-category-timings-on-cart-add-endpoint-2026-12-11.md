# Implementation plan: Enforce category timings on cart-add endpoint

- Plan id: `enforce-category-timings-on-cart-add-endpoint-2026-12-11`
- Created: 2026-12-11T22:11:18.455Z
- Status: planned

## Requirement

Enforce category timings on cart-add endpoint

## Affected components

- `routes/orders.js`
- `routes/cart.js`
- `utils/inventory.js`
- `utils/pickup-slots.js`

## Risks

- Cross-vendor data leak if shop scoping is client-derived — always derive from session.

## Tasks

_No tasks yet — break the requirement down before running._

> Planning only. No application code was modified to produce this plan.
