# Implementation plan: Add global vendor redirect on new Socket

- Plan id: `add-global-vendor-redirect-on-new-socket-2026-12-11`
- Created: 2026-12-11T19:09:30.370Z
- Status: planned

## Requirement

Add global vendor redirect on new Socket.IO order

## Affected components

- `routes/orders.js`
- `routes/cart.js`
- `utils/inventory.js`
- `utils/pickup-slots.js`
- `socket/index.js`

## Risks

- Cross-vendor data leak if shop scoping is client-derived — always derive from session.

## Tasks

_No tasks yet — break the requirement down before running._

> Planning only. No application code was modified to produce this plan.
