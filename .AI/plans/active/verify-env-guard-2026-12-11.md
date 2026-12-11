# Implementation plan: Verify env-guard

- Plan id: `verify-env-guard-2026-12-11`
- Created: 2026-12-11T14:29:42.918Z
- Status: planned

## Requirement

Verify env-guard.js blocking localhost refunds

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
