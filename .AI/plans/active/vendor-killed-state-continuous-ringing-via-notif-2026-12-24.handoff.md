# Handoff: Vendor killed-state continuous ringing via notification delegation

- Plan: `.AI/plans/active/vendor-killed-state-continuous-ringing-via-notif-2026-12-24.md`
- Task: T-20261224-01 (in-progress)
- Started: 2026-12-24T19:05:53.443Z

## Implementation

- `DelegationService.java` overrides `onNotifyNotificationWithChannel`:
  vendor `new_order` (tag prefix or title "New Order") posts on channel
  `flashfoods_vendor_new_order_v2` (IMPORTANCE_HIGH, `R.raw.ringing_sound`,
  `USAGE_NOTIFICATION_RINGTONE`) with `FLAG_INSISTENT | FLAG_AUTO_CANCEL` and
  clears `FLAG_ONLY_ALERT_ONCE`; active same tag/id is not replaced.
  Student `order_ready` falls through to parent default one-shot channel.
- `res/raw/ringing_sound.mp3` copied from `public/audio/ringing_sound.mp3` (173871 bytes, 5.43s).
- `public/sw.template.js` and `public/firebase-messaging-sw.js` return early when
  `payload.notification` exists (FCM SDK already displays it) to remove duplicate alerts.
- Debug version bump to versionCode 4 / versionName 3.1; debug APK rebuilt and installed on vivo.

## Device evidence (vivo 1386859398000RZ, Android 13, ringer normal, STREAM_RING 7/7)

- APK contains `res/raw/ringing_sound.mp3`; channel v2 `mSound=android.resource://in.flashfoods.app/2131623936`,
  `mImportance=4`, `USAGE_NOTIFICATION_RINGTONE`, `mVibrationEnabled=true`.
- Killed state (TWA swiped from recents; Chrome bound DelegationService): production-account
  test push `successCount:1`; one active `NotificationRecord` in `in.flashfoods.app`,
  `flags=0x14` (INSISTENT + AUTO_CANCEL), `mSoundNotificationKey` set; MediaPlayer
  `usage=USAGE_NOTIFICATION_RINGTONE` started 00:52:30 and active through 00:52:47
  (>3 loops of 5.43s file), stopped after notification panel/tap.
- Tap opened `https://flashfoods.in/vendor/orders/pending`; active in.flashfoods
  notifications 0.
- Student order_ready test push: channel `general_channel_id`, `flags=0x8` (no INSISTENT),
  MediaPlayer started 00:53:23.368 stopped 00:53:24.108 (one-shot, no loop).
- Temporary test toggles (WebAPK disabled, domain approval, Chrome test flag) were restored:
  WebAPK enabled, domain verification 1024, Chrome flag Default, `/data/local/tmp/chrome-command-line` removed.

## Verification

- Focused notification tests: 53/53 pass.
- `node scripts/check-goal.mjs`: 13/13 pass; `verify --full` 1022 tests, 1020 pass, 2 fail
  (exactly `tests/unit/inventory.test.js:658` and `tests/unit/shop-hours.test.js:1621`).
