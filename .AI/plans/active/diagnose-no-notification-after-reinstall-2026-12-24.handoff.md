# Handoff: Diagnose no-notification after reinstall

- Plan: `.AI/plans/active/diagnose-no-notification-after-reinstall-2026-12-24.md`
- Task: T-20261224-08 (pending → in-progress)
- Started: 2026-12-24T23:10:57.119Z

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

- Device (vivo I2018 serial 1386859398000RZ): app `in.flashfoods.app` versionCode=8 versionName=3.5; Android POST_NOTIFICATIONS granted=true (flags USER_SET); AppSettings importance=DEFAULT userSet=true.
- Root cause 1 (web push permission): CDP on logged-in student page (`/orders/6b2d...`) showed `Notification.permission = "default"` and `pushManager.getSubscription() = null`; localStorage still held stale `fcm_token:6a2b...`. `firebase-client.js` skips auto-registration unless permission is granted, so no fresh token was registered after reinstall.
  - Fix (no code change): invoked in-page `window.__FCM_RETRY__()` with user gesture; `Notification.permission` changed `default → granted`, push subscription created, token re-registered via `/api/fcm/student/register`.
- Root cause 2 (stale token): pre-fix token `cbeJNOn7...` hash `9793c81e...` was stale; direct vendor FCM send returned `messaging/registration-token-not-registered` (1 failure). After retry, new token hash `65bbf481...` registered; DB `fcmTokens` has 1 student row (`customerId=6a2b17397b476d8b83079811`), current token hash matches, failCount=0, lastSeenAt `2026-12-24T23:07:16.236Z`; old token row removed.
- Root cause 3 (delegation stale after reinstall): first vendor push was posted by `pkg=com.android.chrome` (`channel=web:https://flashfoods.in... importance=3`, no ring). `dumpsys activity services` showed dead stale DelegationService connection bindings to Chrome. Restarted Chrome process (`am force-stop com.android.chrome`, no data cleared) and launched TWA; `DelegationService` started and created vendor channel.
- Vendor-vs-student final verification:
  - Vendor push to current token: successCount=1, posted by `pkg=in.flashfoods.app`, `channel=flashfoods_vendor_new_order_v2` importance=4, raw ringtone `android.resource://in.flashfoods.app/2131623936` + USAGE_NOTIFICATION_RINGTONE, icons orange logo/white silhouette; ring looped from 04:39:54 until tap at 04:40:03 (~9s), then `mSoundNotificationKey=null` and MediaPlayer stopped.
  - Student push to current token: successCount=1, posted by `pkg=in.flashfoods.app`, `channel=flashfoods_student_order_ready_v2` importance=4, flags=0x10 (AUTO_CANCEL only, no INSISTENT, no ONLY_ALERT_ONCE), color=0xffff6b00, largeIcon 512x512, default sound USAGE_NOTIFICATION one-shot 04:40:19.105→19.811 (~0.7s, stopped), heads-up popup banner captured `/tmp/opencode/diag-student-headsup.png`.
- Vivo notification settings observed before categories existed: `All Flash Foods notifications` master ON (switch checked), `Allow count badges` ON. Exact OriginOS floating/smart toggle dump after channels existed not captured (USB device disconnected again at 04:42); heads-up visibly displayed so floating/pop-on-screen is enabled for Flash Foods.
- Channels dump confirmed both exist with importance 4:
  - `flashfoods_student_order_ready_v2`, mName `Order ready heads-up`, mImportance=4, mSound=content://settings/system/notification_sound, AudioAttributes usage=USAGE_NOTIFICATION, mVibrationEnabled=true.
  - `flashfoods_vendor_new_order_v2`, mName `New order ringing`, mImportance=4, mSound=android.resource://in.flashfoods.app/2131623936, AudioAttributes usage=USAGE_NOTIFICATION_RINGTONE, mVibrationEnabled=true.
- No application code changes were made; device permission/token/bootstrap state was repaired.
