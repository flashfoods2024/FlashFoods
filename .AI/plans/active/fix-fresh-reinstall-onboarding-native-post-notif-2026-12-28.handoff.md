# Handoff: Fix fresh-reinstall onboarding: native POST_NOTIFICATIONS re

- Plan: `.AI/plans/active/fix-fresh-reinstall-onboarding-native-post-notif-2026-12-28.md`
- Task: T-20261228-06 (pending → in-progress)
- Started: 2026-12-28T04:23:09.693Z

## For the executing agent

1. Read root `AGENTS.md`, then `.AI/README.md` and the mapped docs.
2. Implement the plan's tasks in order; keep diffs minimal.
3. Run focused tests, then `node scripts/orchestrator.mjs verify --check-only`.
4. Record evidence in this file; do not claim unverified completion.

## Checkpoints

- [ ] task implementation
- [ ] focused tests pass
- [ ] verification recorded

## Implementation evidence (2026-12-28)

- `public/js/notif-enable-modal.js`: removed `hasFcmToken()` from the modal show condition; show now only logged-in vendor/student + `Notification.permission !== "granted"` + not dismissed within 7 days. Kept role copy, Enable gesture/requestPermission/granted hide+`__FCM_RETRY__`, denied instructions, Not now 7-day dismissal, visibility/focus recheck, no polling/auto-click, FCM token registration guards.
- `tests/unit/notif-enable-modal.test.js`: 9/9 pass (added fcm_token marker + default/denied/granted cases).
- `LauncherActivity.java`: native `POST_NOTIFICATIONS` request on API >=33 via `ContextCompat.checkSelfPermission`/`ActivityCompat.requestPermissions` with `REQ_POST_NOTIFICATIONS`; logs result; overrides `shouldLaunchImmediately()` to defer `launchTwa()` until permission result so the system dialog stays foreground (device loop caught Chrome covering the dialog initially); calls `launchTwa()` in `onRequestPermissionsResult`; no request when already granted.
- `AndroidManifest.xml` already declares `android.permission.POST_NOTIFICATIONS` (verified).
- Version bumped: `build.gradle` + `twa-manifest.json` versionCode 12 / versionName 3.9.
- Gates: `verify --full` 1049 tests / 1047 pass / 2 deferred (`inventory.test.js:658`, `shop-hours.test.js:1621`); `check-goal.mjs` 13/13 pass.

## Device verification on vivo I2018 (Android 13, serial 1386859398000RZ)

- APK: `aapt2 dump badging` showed `package: name='in.flashfoods.app' versionCode='12' versionName='3.9'`, `uses-permission: name='android.permission.POST_NOTIFICATIONS'`, launchable `in.flashfoods.app.LauncherActivity`.
- Uninstalled release vc11/3.8, installed debug vc12/3.9; Chrome site data untouched. `dumpsys package` before Allow: `POST_NOTIFICATIONS: granted=false`.
- First cold launch: `am start -W` reported `Activity: .../GrantPermissionsActivity`; focused window `GrantPermissionsActivity`; UI dump showed `text="Allow Flash Foods to send you notifications?"`, `ALLOW`, `DON’T ALLOW` (screenshot `/tmp/opencode/onboard2-native2.png`).
- Tapped ALLOW → `dumpsys package in.flashfoods.app`: `POST_NOTIFICATIONS: granted=true`; app then launched TWA home, existing student session preserved.
- Web modal verifed on device via CDP with existing `fcm_token:6a2b...` marker (len 142) present:
  - Chrome `Notification.permission = granted`: `rootHidden=true` (hidden by design; Chrome permission preserved from prior state, so no modal after native Allow).
  - CDP permission simulation `prompt` (Notification.permission=`default`): `rootHidden=false` with fcm_token marker still present (despite marker) — screenshot `/tmp/opencode/onboard2-web-modal-token.png`.
  - `denied`: `rootHidden=false`, instructions visible, exact text `If the prompt doesn't appear again: Settings → Apps → Flash Foods → Notifications → Allow`; screenshot `/tmp/opencode/onboard2-web-modal-denied-token.png`.
  - Restored `granted`: `rootHidden=true`; `PUSH_VERSION=sdk-default-v2`, exactly one fcm_token marker for current user.
- Role isolation (temporary session/doc switch preserving original student session; temp session removed):
  - Vendor login (`juice vendor` `69f94f...`, testing shop): vendor token registered (`fcm_token:69f94f...`). Mock order `6b31e8b783323eeca3b0fbee` from student B → FCM `tokens=1 sent=1 failed=0`; device NotificationRecord `channel=flashfoods_vendor_new_order_v2`, `flags=0x14`, `color=0xffff6b00`, `usage=USAGE_NOTIFICATION_RINGTONE`, title `New Order`; audio `piid:3167` started loop (`state:device` repeating ~5.4s), screenshot `/tmp/opencode/vendor-ring2.png`; cleared via tray clear-all.
  - Restored student A (`6a2b17397b476d8b83079811`): device student token re-registered (`fcm_token:6a2b...`, vendor token gone). Mock order `6b31e8f6aac43faed3039d35` from another student B → `[FCM] dispatch skipped — no tokens for vendor 69f94f...`; device `in.flashfoods.app` NotificationRecord count 0, no new ringtone player, top activity remained TWA. PASS.
  - Student order-ready: mock order `6b31e902001758116fd4ac70` for student A, `status=ready_for_pickup` via mark-ready; device NotificationRecord `channel=flashfoods_student_order_ready_v2`, `importance=4`, `flags=0x10`, `color=0xffff6b00`, `android.title=Order Ready`, `android.text=Your order from testing is ready for pickup.`; audio `piid:3175` `USAGE_NOTIFICATION` started 10:13:49.600 stopped 10:13:50.360 (~0.76s one-shot, no loop); screenshot `/tmp/opencode/student-heads-up2.png`. PASS.
- Device left restored to student A (`Shubham Kotak`), Chrome permission `granted`, OS POST_NOTIFICATIONS `granted=true`, one student token, no temp sessions.
- Release AAB rebuild on Windows still required for Play Store: existing vc11/3.8 AAB/APK lacks native `POST_NOTIFICATIONS` request; new upload-keystore AAB must be built at versionCode 12 / versionName 3.9.

## Commit / live (2026-12-28)

- Source pushed to `origin ansh-work`: `4383cc275f747084aa27900cfa1d64da714716b8` (web modal fix + native request + version bump) and `bbc8d89` (deferred TWA launch so native prompt stays foreground).
- Render live `version.json` matched `buildId=4383cc2-2026-12-28T04-33-54-062Z` (contains web modal fix); live `/js/notif-enable-modal.js` served `cache-control: no-store`, show condition line 97 `if (dismissedThisSession || isDismissed())` (no `hasFcmToken()` suppression).
- Existing release AAB/APK at vc11/3.8 does NOT include native POST_NOTIFICATIONS request; rebuild release AAB on Windows with upload keystore at versionCode 12 / versionName 3.9 for Play Store.
- Chrome stale-delegation-binding quirk remains out of scope (Chrome-side, reinstall-only; not fixed).
