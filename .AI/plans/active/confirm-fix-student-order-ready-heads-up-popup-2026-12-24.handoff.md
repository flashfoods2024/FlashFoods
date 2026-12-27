# Handoff: Confirm + fix student order_ready heads-up popup

- Plan: `.AI/plans/active/confirm-fix-student-order-ready-heads-up-popup-2026-12-24.md`
- Task: T-20261224-07 (pending → in-progress)
- Started: 2026-12-24T22:49:03.169Z

## For the executing agent

1. Read root `AGENTS.md`, then `.AI/README.md` and the mapped docs.
2. Implement the plan's tasks in order; keep diffs minimal.
3. Run focused tests, then `node scripts/orchestrator.mjs verify --check-only`.
4. Record evidence in this file; do not claim unverified completion.

## Checkpoints

- [ ] task implementation
- [ ] focused tests pass
- [ ] verification recorded

## Evidence (2026-12-25)

- Baseline diagnosis (from captured raw `dumpsys notification --noredact` in `/tmp/opencode/student-brand-dump2.txt`):
  - `NotificationRecord(... pkg=in.flashfoods.app ... importance=3 ...)`
  - `Notification(channel=general_channel_id ...)`
  - `effectiveNotificationChannel=NotificationChannel{mId='general_channel_id', mName=General, mImportance=3, mSound=content://settings/system/notification_sound, ... usage=USAGE_NOTIFICATION}`
  - `flags=0x8` (AUTO_CANCEL only), `flags` has no INSISTENT, `pri=0`, `groupAlertBehavior=0`, `id=-1`, tag `p#https://flashfoods.in/#1order-ready-brand-1798151256740`.
  - Verdict: student order_ready was posted on `general_channel_id` importance 3 (DEFAULT) → heads-up expected NO because Android requires IMPORTANCE_HIGH (4); existing channel importance is immutable, so a new channel id was required.
- Implementation:
  - New `STUDENT_CHANNEL_ID = "flashfoods_student_order_ready_v2"`, name `"Order ready heads-up"`, `IMPORTANCE_HIGH`, default notification sound with `USAGE_NOTIFICATION` attributes (one-shot), vibration enabled, lockscreen visibility public.
  - Student builder: `setPriority(PRIORITY_HIGH)`, `setDefaults(DEFAULT_SOUND | DEFAULT_VIBRATE)`, `setAutoCancel(true)`, `setVisibility(VISIBILITY_PUBLIC)`, `setOnlyAlertOnce(false)`, `setGroupAlertBehavior(GROUP_ALERT_ALL)`, clears `FLAG_INSISTENT` and `FLAG_ONLY_ALERT_ONCE` on built notification.
  - Per-order unique tag already comes from payload `order-ready-<orderId>` (Chrome key includes tag; test `order-ready-notification.test.js` asserts different orders produce different tags). Vendor channel/flags/sound/ring loop untouched. Small/large icon branding unchanged.
- Version bump: `versionCode 8`, `versionName "3.5"`; assembled debug APK verifies `versionCode='8' versionName='3.5'`.
- Focused test: `node --test tests/unit/vendor-notifications.test.js` 7/7 pass (added static assertions for new HIGH channel + no INSISTENT).
- `node scripts/check-goal.mjs`: pass 13 / fail 0 / total 13 (exit 0); full tests 1024, pass 1022, fail 2 (only deferred `inventory.test.js:658`, `shop-hours.test.js:1621`).
- Device blocker: `adb devices` reports no devices attached (vivo serial `1386859398000RZ` no longer enumerated on USB; no emulator/AVD installed). Device runtime verification/screenshots (silhouette status-bar + student heads-up popup + vendor killed ring) could not be captured in this run.
