# Implementation plan: Ship self-healing stale push state migration (PUSH_VERSION b

- Plan id: `ship-self-healing-stale-push-state-migration-pus-2026-12-28`
- Created: 2026-12-28T01:49:54.163Z
- Status: planned

## Requirement

Ship self-healing stale push state migration (PUSH_VERSION bump + dedupe + repair button)

## Affected components

- `utils/notification-dispatch.js`
- `routes/api/fcm.js`

## Risks

- Cross-vendor data leak if shop scoping is client-derived — always derive from session.

## Tasks

_No tasks yet — break the requirement down before running._

> Planning only. No application code was modified to produce this plan.
