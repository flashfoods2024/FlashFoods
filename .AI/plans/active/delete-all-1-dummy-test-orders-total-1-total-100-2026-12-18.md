# Implementation plan: Delete all ₹1 dummy test orders (total:1 / total:100 / amoun

- Plan id: `delete-all-1-dummy-test-orders-total-1-total-100-2026-12-18`
- Created: 2026-12-18T13:39:57.487Z
- Status: planned

## Requirement

Delete all ₹1 dummy test orders (total:1 / total:100 / amountChargedPaise:100) with backup and verification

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
