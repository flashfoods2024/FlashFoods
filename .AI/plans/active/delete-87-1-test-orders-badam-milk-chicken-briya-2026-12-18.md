# Implementation plan: Delete 87 ₹1 test orders (Badam Milk / Chicken Briyani confi

- Plan id: `delete-87-1-test-orders-badam-milk-chicken-briya-2026-12-18`
- Created: 2026-12-18T13:43:03.789Z
- Status: planned

## Requirement

Delete 87 ₹1 test orders (Badam Milk / Chicken Briyani confirmed test items) with backup and verification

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
