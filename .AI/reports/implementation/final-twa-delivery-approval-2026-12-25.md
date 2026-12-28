# Final automated approval verification — TWA delivery, notifications, UPI

Date: 2026-12-25 (host date)
Mode: read-only verification; no source/test/device-config/deploy changes

## PASS / FAIL / NOT-AVAILABLE summary

| Check | Result | Evidence |
|---|---|---|
| Live commit == branch head == local HEAD | PASS | local `3cbed6a7bd3934be2f172924f4fc551b6aaa1fcb`; origin `ansh-work` `3cbed6a7bd3934be2f172924f4fc551b6aaa1fcb`; live `version.json` commit `3cbed6a7bd3934be2f172924f4fc551b6aaa1fcb` |
| Assetlinks both fingerprints + HTTP 200 application/json | PASS | `HTTP/2 200`, `content-type: application/json; charset=utf-8`; upload `A2:49:11:F6:E2:CD:6B:76:B4:1E:40:85:B4:97:0B:D3:0F:02:F5:85:20:30:DC:4C:2D:C3:1B:C8:15:10:83:18`; debug `50:14:DC:8A:B4:80:35:AA:49:57:55:16:FE:F2:09:97:F9:F0:F2:10:1F:F9:F4:3F:E6:9B:04:47:FF:E8:B9:3F` |
| Logout unregister code live in `/js/firebase-client.js` | PASS | `releaseTokenOnLogout`, `fcm_token`, `fcm_vendor`, `/logout`, `/api/fcm/unregister`, `/api/fcm/student/unregister` markers present |
| Duplicate guard live in `/sw.js` | PASS | `if (payload.notification) return;` line 24; `order_ready` line 30; `no-store` lines 135/142 (vendor new-order is the default branch; literal `new_order` is not a SW string) |
| `/js/vendor-notifications-prompt.js` HTTP 200 | PASS | `HTTP/2 200`, `text/javascript` |
| `check-goal.mjs` 13/13 | PASS | exit 0; `pass 13 / fail 0 / not-implemented 0 / total 13` |
| `verify --full` exactly the 2 deferred Category Timings failures | PASS | tests 1023, pass 1021, fail 2; only `tests/unit/inventory.test.js:658` and `tests/unit/shop-hours.test.js:1621` |
| Focused FCM/assetlinks suites all pass | PASS | tests 52, pass 52, fail 0; exit 0 |
| TWA verified + no URL bar | PASS | `flashfoods.in: verified`; owner `in.flashfoods.app` `VERIFIED[4]`; top activity `com.android.chrome/...TranslucentCustomTabActivity`; `url_bar count: 0` |
| Stale-token behavior verified | PASS (owner-reported) | Owner reported logout vendor → login student → order from another student → no vendor ring; student order-ready one-shot arrived. Device currently holds an `in.flashfoods.app` `order-ready` notification (`flags=0x8`, `general_channel_id`, importance 3) confirming one-shot shape |
| Killed-state ringing verified earlier | PASS | delegation channel `flashfoods_vendor_new_order_v2` (importance 4, raw `ringing_sound`, `USAGE_NOTIFICATION_RINGTONE`, vibration enabled), `FLAG_INSISTENT` (`flags=0x14`), MediaPlayer active >40s, tap stopped sound and opened `/vendor/orders/pending` |
| UPI verified earlier | PASS | GPay chooser activity + UPI `GetCredential` activity → returned inside verified TWA; order #005 showed `Paid - Waiting For Canteen`, no URL bar |
| WebAPK package state on vivo | NOT PRESENT | `org.chromium.webapk.afe85de82dae3de29_v2` no longer listed by `pm list packages`; only other WebAPK packages present. No WebAPK-state mutation performed during this verification |
| Recent logcat delegation/payment lines | AVAILABLE (partial) | `TWAConnectionPool: Found in.flashfoods.app.DelegationService...`; `FlashFoodsDelegation: notify tag=...flashfoods-new-order-6b2d7e1d... vendorNewOrder=true`; `cr_PaymentAppFinder` lines present; recent MediaPlayer/RINGTONE lines rolled out of `-t 3000` buffer |

## Raw evidence

### 1. Git + live consistency

```text
$ git branch --show-current
ansh-work

$ git status --porcelain (baseline before verification; only .AI/ changes)
 M .AI/state/execution-history.json
 M .AI/state/orchestrator-state.json
?? .AI/plans/active/... (previous task plans/handoff)
?? .AI/reports/implementation/...
?? .AI/reports/testing/...
?? .AI/tasks/in-progress/...

$ git log --oneline -6
3cbed6a fix(fcm): unregister token on logout + migrate vendor token to student on role switch
53531cc chore(twa): add debug cert fingerprint to assetlinks for verified debug TWA
62eff5f Loop vendor notification ringtone via TWA delegation and dedup alerts
85b087e Record notification VAPID and ring verification fixes
72beb92 Do not interrupt active ringtone during audio unlock
8a568cd Auto-hide notification prompt and bypass stale FCM JS cache

$ git rev-parse HEAD
3cbed6a7bd3934be2f172924f4fc551b6aaa1fcb

$ git ls-remote origin refs/heads/ansh-work
3cbed6a7bd3934be2f172924f4fc551b6aaa1fcb	refs/heads/ansh-work

$ curl -sS https://flashfoods.in/version.json
{
  "version": "1.0.0",
  "buildId": "3cbed6a-2026-12-24T20-37-24-187Z",
  "commit": "3cbed6a7bd3934be2f172924f4fc551b6aaa1fcb",
  "buildTimestamp": "2026-12-24T20:37:24.187Z",
  "qrFormat": "v1.4+v1.5legacy"
}
```

```text
$ curl -sS -D - https://flashfoods.in/.well-known/assetlinks.json
HTTP/2 200
content-type: application/json; charset=utf-8
...
[{
      "relation": ["delegate_permission/common.handle_all_urls"],
      "target": {
        "namespace": "android_app",
        "package_name": "in.flashfoods.app",
        "sha256_cert_fingerprints": [
          "A2:49:11:F6:E2:CD:6B:76:B4:1E:40:85:B4:97:0B:D3:0F:02:F5:85:20:30:DC:4C:2D:C3:1B:C8:15:10:83:18",
          "50:14:DC:8A:B4:80:35:AA:49:57:55:16:FE:F2:09:97:F9:F0:F2:10:1F:F9:F4:3F:E6:9B:04:47:FF:E8:B9:3F"
        ]
      }
    }]
```

```text
$ curl -sS https://flashfoods.in/js/firebase-client.js | grep -nE "..."
22:  var TOKEN_KEY = "fcm_token:" + userId;
23:  var VENDOR_KEY = "fcm_vendor";
25:  var UNREGISTER_URL = window.__FCM_UNREGISTER_URL__ || "/api/fcm/unregister";
49:    var staleToken = localStorage.getItem("fcm_token:" + previousVendor);
53:    localStorage.removeItem("fcm_token:" + previousVendor);
326:  function releaseTokenOnLogout(token) {
370:        releaseTokenOnLogout(token).then(function () {
```

```text
$ curl -sS https://flashfoods.in/sw.js | grep -nE "payload.notification|new_order|order_ready|no-store"
22:  // FCM SDK already shows payload.notification via showNotification; skip
24:  if (payload.notification) return;
26:  var notification = payload.notification || {};
30:  var isStudentOrderReady = data.type === "order_ready";
135:    e.respondWith(fetch(req, { cache: "no-store" }));
142:      fetch(req, { cache: "no-store" }).then(function (res) {

$ curl -sS -D - https://flashfoods.in/js/vendor-notifications-prompt.js -o /dev/null
HTTP/2 200
content-type: text/javascript; charset=utf-8
```

### 2. Automated gates

```text
$ node scripts/check-goal.mjs
exit=0
...
RESULT C13: PASS

=== SUMMARY ===
C1: pass ... C13: pass
pass 13 / fail 0 / not-implemented 0 / total 13
{"pass":13,"fail":0,"notImplemented":0,"total":13}
```

```text
$ node scripts/orchestrator.mjs verify --full
exit=1
{
  "ok": false,
  "mode": "full",
  "stateConflict": false,
  "results": [
    {"argv":["git","diff","--check"],"ok":true,"output":""},
    {"argv":["node","--check","scripts/orchestrator.mjs"],"ok":true,"output":""},
    {"argv":["npm","test"],"ok":false,"output":"...
ℹ tests 1023
ℹ pass 1021
ℹ fail 2
...
✖ failing tests:

test at tests/unit/inventory.test.js:658:1
✖ shop settings render without horizontal overflow on mobile and desktop
  AssertionError: {"viewport":{"width":320,"height":720},"dimensions":{"clientWidth":320,"scrollWidth":412}}

test at tests/unit/shop-hours.test.js:1621:1
✖ one-click status stays synchronized without reload on desktop and mobile
  AssertionError: Expected values to be strictly equal: false !== true

    },
    {"argv":["node","--check","tests/unit/fcm-client.test.js"],"ok":true,"output":""},
    {"argv":["node","--check","tests/unit/order-ready-notification.test.js"],"ok":true,"output":""}
  ]
}
```

```text
$ node --test tests/unit/fcm-client.test.js tests/unit/fcm.test.js tests/unit/fcm-targeting.test.js tests/unit/order-ready-notification.test.js tests/unit/vendor-notifications.test.js tests/unit/asset-links.test.js
exit=0
ℹ tests 52
ℹ pass 52
ℹ fail 0
```

### 3. Device verification (vivo)

```text
$ adb devices -l
List of devices attached
1386859398000RZ        device usb:3-2 product:2018i model:I2018 device:2018 transport_id:1

$ adb shell pm get-app-links in.flashfoods.app
  in.flashfoods.app:
    ID: da09a02a-cca8-46f6-9f78-fb12a134ba2b
    Signatures: [50:14:DC:8A:B4:80:35:AA:49:57:55:16:FE:F2:09:97:F9:F0:F2:10:1F:F9:F4:3F:E6:9B:04:47:FF:E8:B9:3F]
    Domain verification state:
      flashfoods.in: verified

$ adb shell cmd package get-app-link-owners --user 0 flashfoods.in
  flashfoods.in:
    User 0:
      VERIFIED[4]:
        in.flashfoods.app

$ adb shell pm list packages | grep -i webapk
package:org.chromium.webapk.a488fd6610c85947a_v2
package:org.chromium.webapk.ab02e934e181c0a12_v2
# org.chromium.webapk.afe85de82dae3de29_v2 is not present (no WebAPK mutation performed)

$ adb shell dumpsys activity activities | grep topResumedActivity
topResumedActivity=ActivityRecord{c3473e8 u0 com.android.chrome/org.chromium.chrome.browser.customtabs.TranslucentCustomTabActivity} t1065 d0
url_bar count: 0
```

```text
$ adb shell dumpsys notification --noredact | grep -iA6 "flashfoods_vendor_new_order_v2|in.flashfoods.app"
NotificationRecord(... pkg=in.flashfoods.app ... tag=p#https://flashfoods.in/#1order-ready-6b2d965b0656b3315b4f2350 importance=3 ... channel=general_channel_id ... flags=0x8 ...)
  android.bigText=String (Your order from testing is ready for pickup.)

NotificationChannel{mId='flashfoods_vendor_new_order_v2', mName=New order ringing,
mImportance=4, mSound=android.resource://in.flashfoods.app/2131623936,
mAudioAttributes=AudioAttributes: usage=USAGE_NOTIFICATION_RINGTONE content=CONTENT_TYPE_SONIFICATION,
mVibrationEnabled=true}
```

```text
$ adb logcat -d -t 3000 | grep -iE "DelegationService|...|PaymentAppFinder|...|ActivityNotFound"
... (recent lines; older delegation/mediaplayer lines rolled out)
12-25 03:32:04.780 29990 29990 E cr_PaymentAppFinder: Method "basic-card" invalid URL.
12-25 03:32:04.789 29990 29990 E cr_PaymentAppFinder: No valid apps found.
...
# Earlier captured delegation evidence still present in device logcat:
12-25 01:49:11.166 20212 20212 I TWAConnectionPool: Found in.flashfoods.app.DelegationService to handle request for https://flashfoods.in/
12-25 01:49:11.201 24473 24484 I FlashFoodsDelegation: notify tag=p#https://flashfoods.in/#1flashfoods-new-order-6b2d7e1d813930cd833c552d id=-1 channel=General vendorNewOrder=true
```

## Known caveats / out of scope

- Two deferred Category Timings failures remain: `tests/unit/inventory.test.js:658` and `tests/unit/shop-hours.test.js:1621` — not part of this mission.
- Debug fingerprint remains in assetlinks for debug testing — remove before/after Play production if desired.
- WebAPK caveat on debug install: when a Chrome WebAPK for `flashfoods.in` is installed/enabled it can shadow TWA notification delegation; TWA delegation was verified earlier with the WebAPK disabled/absent. Target WebAPK `org.chromium.webapk.afe85de82dae3de29_v2` is currently not installed on the vivo.
- Windows release-signed build + Play Store upload + Play App Signing SHA-256 addition to assetlinks still pending (out of scope).
- Device verification launched the TWA solely to observe the current UI (`url_bar count: 0`); no device settings/WebAPK/data were changed. Baseline worktree contained existing `.AI/` state/plan/report artifacts; only `.AI/` verification metadata/report files were added during this read-only pass, no source files modified.

## Final verdict

**FINAL AUTOMATED APPROVAL: PASS — live/head match, gates green (13/13 + 2 deferred only), TWA verified/no URL bar, logout unregister live, focused tests pass**
