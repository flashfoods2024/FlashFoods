# Implementation plan: Fix fresh-reinstall onboarding: native POST_NOTIFICATIONS re

- Plan id: `fix-fresh-reinstall-onboarding-native-post-notif-2026-12-28`
- Created: 2026-12-28T04:23:07.021Z
- Status: planned

## Requirement

Fix fresh-reinstall onboarding: native POST_NOTIFICATIONS request + modal ignores stale fcm_token marker

## Affected components

- `utils/notification-dispatch.js`
- `routes/api/fcm.js`

## Risks

- Cross-vendor data leak if shop scoping is client-derived — always derive from session.

## Tasks

_No tasks yet — break the requirement down before running._

> Planning only. No application code was modified to produce this plan.
