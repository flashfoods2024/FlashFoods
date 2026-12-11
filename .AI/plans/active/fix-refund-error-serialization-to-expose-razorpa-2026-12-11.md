# Implementation plan: Fix refund error serialization to expose Razorpay rejection 

- Plan id: `fix-refund-error-serialization-to-expose-razorpa-2026-12-11`
- Created: 2026-12-11T13:30:14.148Z
- Status: planned

## Requirement

Fix refund error serialization to expose Razorpay rejection text

## Affected components

- `routes/webhooks.js`
- `routes/orders.js`
- `utils/payment-confirmation.js`
- `utils/payment-reconciliation.js`

## Risks

- Cross-vendor data leak if shop scoping is client-derived — always derive from session.

## Tasks

_No tasks yet — break the requirement down before running._

> Planning only. No application code was modified to produce this plan.
