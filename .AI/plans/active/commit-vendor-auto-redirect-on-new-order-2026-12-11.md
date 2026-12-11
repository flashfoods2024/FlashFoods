# Implementation plan: Commit vendor auto-redirect on new order

- Plan id: `commit-vendor-auto-redirect-on-new-order-2026-12-11`
- Created: 2026-12-11T20:54:54.263Z
- Status: planned

## Requirement

Commit vendor auto-redirect on new order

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
