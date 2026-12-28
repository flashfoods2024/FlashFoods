# Release APK QA — 2026-12-27

- Device: vivo I2018, Android 13 / SDK 33, serial `1386859398000RZ` (USB connected throughout).
- Snapshot file: `/tmp/qa_snapshot_20261227-185828.txt` (taken before any QA settings change).
- Installed APK at snapshot/final: `in.flashfoods.app` versionCode `11`, versionName `3.8`, upload cert `A2:49:11:F6:E2:CD:6B:76:B4:1E:40:85:B4:97:0B:D3:0F:02:F5:85:20:30:DC:4C:2D:C3:1B:C8:15:10:83:18`, `lastUpdateTime=2026-12-27 18:44:27`.
- No app source changes, no rebuilds, no commits, no uninstalls/reinstalls during this QA.

## Snapshot / Revert comparison

| Setting / state | Snapshot before QA | During QA | Final after revert | Match |
|---|---|---|---|---|
| `global zen_mode` (DND) | `0` | `0` | `0` | YES |
| `secure notification_badging` | `2` | `2` | `2` | YES |
| `global heads_up_notifications_enabled` | `1` | `1` | `1` | YES |
| `POST_NOTIFICATIONS` | `granted=true` | `granted=true` | `granted=true` | YES |
| AppOps `POST_NOTIFICATION` | default allow (no override) | default allow | default allow | YES |
| `dumpsys deviceidle whitelist` for `in.flashfoods.app` | not listed | `user,in.flashfoods.app,10630` added | `NOT WHITELISTED` | YES (reverted) |
| App links `in.flashfoods.app` / `flashfoods.in` | `verified` / `VERIFIED[4]` | `verified` / `VERIFIED[4]` | `verified` / `VERIFIED[4]` | YES |
| WebAPK packages | `org.chromium.webapk.a488fd6610c85947a_v2` (bykemania.com), `org.chromium.webapk.ab02e934e181c0a12_v2` (satmix.in), both `enabled=0`; no flashfoods WebAPK | unchanged | unchanged | YES |
| Disabled packages (`pm list packages -d`) | 13 packages | unchanged | 13 packages, exact match to snapshot | YES |
| Chrome/TWA login state | vendor logged in | logged out vendor → logged in student (`6a2b17397b476d8b83079811`) via QA login path | student remains logged in (QA action; not a settings revert target) | N/A |
| Notification channels | `flashfoods_vendor_new_order_v2` present; student channel not yet created | student channel created on first Order Ready | both present | expected app runtime state |
| Active notification tray | none from Flash Foods | Order Ready notification left in tray | still present | incidental, left as-is |

### Settings change log

| Setting key | Snapshot | Command | During-test | Revert command | After-revert | Revert match |
|---|---|---|---|---|---|---|
| deviceidle whitelist (`in.flashfoods.app`) | absent | `adb shell cmd deviceidle whitelist +in.flashfoods.app` → `Added: in.flashfoods.app` | `user,in.flashfoods.app,10630` | `adb shell cmd deviceidle whitelist -in.flashfoods.app` → `Removed: in.flashfoods.app` | `NOT WHITELISTED` | YES |

- No other settings keys were changed with `settings put`, `pm grant/revoke`, `appops set`, `pm disable-user`, or `cmd package set-app-links-*`.
- Owner manual taps needed during automated QA: **0**.
- Settings already correct (not changed): `zen_mode=0`, `notification_badging=2`, `heads_up_notifications_enabled=1`, `POST_NOTIFICATIONS granted=true`, app links verified, no flashfoods WebAPK shadowing.
- Vivo OEM Floating/Heads-up per-app: no documented adb setter found; global `heads_up_notifications_enabled=1` was already enabled, so no owner manual toggle was required.
- Chrome personal data untouched: no `pm clear`, no `/data` or `/sdcard` writes, no site-data/cookie clearing; only app session login switch via QA path.
- Preview/order state: test orders left in place as instructed.

## QA test results

| Test | Result | Raw evidence summary |
|---|---|---|
| 1. TWA verified / no URL bar | PASS | `cmd package get-app-links`: `flashfoods.in: verified`; `get-app-link-owners`: `VERIFIED[4]: in.flashfoods.app`; top activity `com.android.chrome/org.chromium.chrome.browser.customtabs.TranslucentCustomTabActivity`; UI screenshot no URL bar; earlier uiautomator `url_bar occurrences: 0`. |
| 2. Branding | PASS | App drawer screenshot shows full-colour orange tile Flash Foods icon; in-app header screenshot shows new full-colour logo; TWA splash/recents show new logo. |
| 3. Vendor active ring | PASS | Mock order `6b311bfc2b4d0b884f5605ab`, shop `testing`, total `1`, `amountChargedPaise=100`, `status=paid`, `paymentNote=mock`. Server FCM: `[FCM] order=6b311bfc2b4d0b884f5605ab vendor=69f94f3740d1612eddf0d00c tokens=2 sent=2 failed=0`. Device NotificationRecord channel `flashfoods_vendor_new_order_v2`, `importance=4`, `flags=0x14`, `color=0xffff6b00`, icon `0x7f080074`, large icon `512x512`; audio player `piid:21199` `usage=USAGE_NOTIFICATION_RINGTONE` started `19:39:02.683`, stopped after notification tap `19:39:22.575` (~19.9s continuous). Top activity remained TWA. |
| 4. Vendor killed-state ring | PASS (note) | TWA swiped from recents (not force-stopped); top activity `com.android.launcher3/.Launcher`; recents had no Flash Foods/Chrome task. Mock order `6b311c412b4d0b884f5605bf`, `status=paid`, total `1`; FCM `tokens=2 sent=2 failed=0`. Heads-up screenshot shows `New Order / ₹1.00 — 1 item(s)` with orange silhouette large icon; active NotificationRecord channel `flashfoods_vendor_new_order_v2`, `importance=4`, `flags=0x14`, `color=0xffff6b00`, icon `0x7f080074`, large icon `512x512`, `android.title=New Order`. Audio `piid:21215` used `USAGE_NOTIFICATION_RINGTONE`, started `19:40:11.102`, looped (`state:device` at `19:40:17.075`, `19:40:22.701`, `19:40:28.340`), stopped after tap `19:40:28.899` (~17.8s). Tap launched TWA Order `#003` detail page (`Accept Order` visible), no URL bar; note click_action opens the new order detail rather than the pending list. |
| 5. Stale-token no vendor ring | PASS | Vendor logout via DOM form triggered client token unregister (`fcm_token:69f94f...` present then removed); DB after logout: vendor tokens only desktop `6b2d7111...`, no Android token. Logged in as student A `6a2b17397b476d8b83079811`; DB then showed student A Android token `6b311c9eef79fdb1ec1f35c1`, `failCount=0`; no vendor Android token. Mock order `6b311cb02b4d0b884f5605d3` from student B `6b30ffe0716bd4eb1398e4e5`; FCM `vendor tokens=1 sent=1` (desktop only). Vivo showed no active Flash Foods NotificationRecord, no ringtone player, top activity stayed TWA. |
| 6. Student Order Ready heads-up | PASS | Student A mock order `6b311cc72b4d0b884f5605e7`, shop `testing`, `status=paid`, `total=1`; vendor accept + ready → DB `status=ready_for_pickup`. TWA was swiped from recents; top activity Launcher. FCM `order-ready order=6b311cc72b4d0b884f5605e7 student=6a2b17397b476d8b83079811 tokens=1 sent=1 failed=0`. Device NotificationRecord: channel `flashfoods_student_order_ready_v2`, `importance=4`, `flags=0x10` (AUTO_CANCEL only, no INSISTENT), `color=0xffff6b00`, icon `0x7f080074`, large icon `512x512`, title `Order Ready`, text `Your order from testing is ready for pickup.`; heads-up screenshot confirms popup. Audio `piid:21231` `USAGE_NOTIFICATION` started `19:42:40.760`, stopped `19:42:41.495` (~0.735s one-shot), no loop. |
| 7. UPI chooser + return | VERIFIED ON IDENTICAL-SOURCE PRIOR BUILD — not re-run | Current Android source `git diff ab8df11..HEAD -- android/flashfoods-twa` is empty; release vc11/3.8 APK has UPI `<queries>` (`upi`, `phonepe`, `tez`, `gpay`, `paytmmp`, `bhim`, `credpay`, `intent`, `https`) verified in prior diagnosis. Recommend owner manual GPay/PhonePe re-test after QA. |

## Test order IDs (left in place)

- Auxiliary order created before FCM-capable harness: `6b311bd9dd3a6fe8ddddb103` (student B, testing shop, paid, ₹1) — left.
- Vendor active ring order: `6b311bfc2b4d0b884f5605ab` (student B, paid, ₹1) — left.
- Vendor killed-state ring order: `6b311c412b4d0b884f5605bf` (student B, paid, ₹1) — left.
- Stale-token order from student B while vivo is student A: `6b311cb02b4d0b884f5605d3` (student B, paid, ₹1) — left.
- Student heads-up order: `6b311cc72b4d0b884f5605e7` (student A, ready_for_pickup, ₹1) — left.

## Method note

Mock checkout and vendor ready transitions were executed through the app's existing route handlers (`/cart/add`, `/orders/checkout`, `/vendor/orders/:id/accept`, `/vendor/orders/:id/ready`) using a temporary host-only harness connected to the same MongoDB and FCM service account; no repository code was modified. Temporary QA sessions were deleted after tests except the device's active student session.

## Verdict

**RELEASE APK QA COMPLETE — 6/6 executed tests PASS, 1 UPI test verified on identical-source prior build (not re-run), 0 FAIL; device settings reverted to snapshot with all checked keys matching; 0 settings needed owner manual tap; zero personal data touched; zero other-app changes.**
