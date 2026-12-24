# Implementation plan: Vendor killed-state continuous ringing via notification delegation

- Plan id: `vendor-killed-state-continuous-ringing-via-notif-2026-12-24`
- Created: 2026-12-24T19:05:50.677Z
- Status: in-progress

## Requirement

Vendor killed-state continuous ringing via notification delegation (or native FCM fallback), student one-shot.

## Affected components

- `android/flashfoods-twa/app/src/main/java/in/flashfoods/app/DelegationService.java`
- `android/flashfoods-twa/app/src/main/res/raw/ringing_sound.mp3`
- `android/flashfoods-twa/app/build.gradle`, `android/flashfoods-twa/twa-manifest.json`
- `public/sw.template.js`, `public/firebase-messaging-sw.js`
- `tests/unit/vendor-notifications.test.js`

## Decision

DelegationService override is used instead of native FCM: it can set a custom raw-sound
NotificationChannel + `FLAG_INSISTENT` while preserving Chrome's content/delete intents.
`onPanelRevealed`/cancel stops the sound per Android platform behavior.

## Tasks

- [x] Enable/verify TWA notification delegation (already `enableNotifications: true`; keep `<queries>`).
- [x] Add `res/raw/ringing_sound.mp3` from `public/audio/ringing_sound.mp3`.
- [x] Override `onNotifyNotificationWithChannel`: vendor `new_order` uses HIGH raw-sound channel
  (`USAGE_NOTIFICATION_RINGTONE`) + `FLAG_INSISTENT` + `FLAG_AUTO_CANCEL`, clears
  `FLAG_ONLY_ALERT_ONCE`, dedups an already-active same tag/id; student falls through to default one-shot.
- [x] Remove duplicate FCM SDK auto-display + SW `onBackgroundMessage` notification path.
- [x] Bump debug versionCode 4; rebuild debug APK and install on vivo.
- [x] Device verify killed-state loop, stop/open pending, student one-shot; focused tests.
- [x] `check-goal` 13/13; `verify --full` exactly 2 documented deferred failures.
