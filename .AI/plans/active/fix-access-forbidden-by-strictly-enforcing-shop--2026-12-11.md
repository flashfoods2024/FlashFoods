# Implementation plan: Fix Access Forbidden by strictly enforcing shop Razorpay cre

- Plan id: `fix-access-forbidden-by-strictly-enforcing-shop--2026-12-11`
- Created: 2026-12-11T13:58:47.004Z
- Status: planned

## Requirement

Fix Access Forbidden by strictly enforcing shop Razorpay credentials

## Affected components

- `routes/webhooks.js`
- `routes/orders.js`
- `utils/payment-confirmation.js`
- `utils/payment-reconciliation.js`
- `utils/shop-hours.js`
- `utils/shop-availability.js`
- `models/Shop.js`

## Risks

- Cross-vendor data leak if shop scoping is client-derived — always derive from session.

## Tasks

_No tasks yet — break the requirement down before running._

> Planning only. No application code was modified to produce this plan.
