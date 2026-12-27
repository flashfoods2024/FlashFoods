# Handoff: Silhouette large icon + white-outline small icon for notific

- Plan: `.AI/plans/active/silhouette-large-icon-white-outline-small-icon-f-2026-12-24.md`
- Task: T-20261224-10 (pending → in-progress)
- Started: 2026-12-24T23:35:30.375Z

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

- Source inspected: `/home/shubham/Music/flashfoods_silhouette_icons/public/icons/icon-512.png` 512x512 sRGBA, alpha_mean=0.958442, centre orange (255,107,0,1), black line-art, transparent corners. Folder also contains silhouette `icon-192.png`, maskable icons, original-colour copy, and Android adaptive/round launcher assets.
- White-outline small icon generated from black line-art only using PIL: ink coverage = 1 - max(r,g,b), noise-clipped, source alpha applied, then mild `MaxFilter` dilation radius 4px at 512 to thicken strokes; output pure white RGB with alpha-only (`graya`), transparent background, no fills/background:
  - `android/flashfoods-twa/app/src/main/res/drawable/ic_flashfoods_small.png` 96x96 graya (alpha_mean 0.225231; corner alpha 0)
  - `public/icons/badge-72.png` 72x72 graya (alpha_mean 0.225693)
  - `ic_notification_icon.png` densities 24/36/48/72/96 updated to same outline.
  - Previews checked at 24px/48px/72px on dark and orange; cup+bag+utensils+steam remains readable (r=4 keeps gaps, no blob).
- Notification large icon: `res/drawable/flashfoods_logo.png` = exact copy of silhouette `icon-512.png` (sha256 `98e77a46a982f0aff412...`).
- Web notification large icon: added `public/icons/icon-notification-192.png` (copy of silhouette `public/icons/icon-192.png`, sha `18e49ec1ca2f...`); updated `icon` fallback paths in `public/sw.template.js`, `public/firebase-messaging-sw.js`, `utils/notification-dispatch.js`, `public/js/firebase-client.js` to `/icons/icon-notification-192.png`; badge stays `/icons/badge-72.png`. PWA manifest/icon files left intact.
- Launcher icons: current mipmaps were previous full-colour artwork (hashes differed from silhouette folder); copied silhouette variant from folder:
  - `res/mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher.png` & `ic_launcher_round.png`
  - `res/mipmap-anydpi-v26/ic_launcher.xml` & `ic_launcher_round.xml`
  - `res/drawable-nodpi/ic_launcher_background.png` & `ic_launcher_foreground.png`
  - `AndroidManifest.xml` `<queries>` untouched; no channel/sound/flag changes.
- Version bump: `versionCode 10`, `versionName "3.7"`; built APK badging confirms `versionCode='10' versionName='3.7'`; APK includes new silhouette resources.
- Gates: `orchestrator verify --full` completed; `node scripts/check-goal.mjs` 13/13 pass exit 0, tests 1024, pass 1022, fail 2 (only deferred `tests/unit/inventory.test.js:658`, `tests/unit/shop-hours.test.js:1621`).
- Pending: commit/push, Render deploy poll, adb install/device verification.

## Device + live verification (2026-12-25)

- Commit `cf0722cd3f45776f2d09a61aa6877319c2d1e782` pushed to `ansh-work`; Render live matched commit (`buildId=cf0722c-2026-12-24T23-40-30-260Z`).
- Live checks:
  - `https://flashfoods.in/icons/icon-notification-192.png` 200 image/png 13707 sha=18e49ec1ca2f (matches silhouette `public/icons/icon-192.png`)
  - `https://flashfoods.in/icons/badge-72.png` 200 image/png 2081 sha=faa8150d9b78 (new white outline)
  - live `/sw.js` shows `icon: "/icons/icon-notification-192.png"`, `badge: "/icons/badge-72.png"`.
- Installed debug APK vc10/3.7 (`adb install -r` Success). Chrome restarted (no data cleared) then TWA launched; DelegationService bound and channels present with importance=4 (student default sound; vendor raw ringtone).
- APK resources: `drawable/flashfoods_logo` = hash `98e77a46a982...` exact silhouette icon-512; `drawable/ic_flashfoods_small` id `0x7f080074` = hash `5b4413383945...` white outline.
- Launcher icon on vivo app drawer shows silhouette orange circle with black line art (adaptive icon `mipmap-anydpi-v26` + foreground/background applied).
- Student push (vc10): successCount=1; NotificationRecord pkg=in.flashfoods.app, channel `flashfoods_student_order_ready_v2` importance=4, flags=0x10 (AUTO_CANCEL only, no INSISTENT/ONLY_ALERT_ONCE), color=0xffff6b00, icon=RESOURCE id 0x7f080074, largeIcon BITMAP 512x512; one-shot sound ~05:11:06.858→05:11:07.671 (~0.8s); heads-up popup captured (`student-vc10-headsup.png`, `student-vc10-card.png`).
- Expanded notification card large icon is exact orange-bg black-line-art silhouette; status bar with shade closed shows white-outline FlashFoods icon between system icons (`student-vc10-after.png` crop).
- Vendor push (vc10): successCount=1; NotificationRecord pkg=in.flashfoods.app, channel `flashfoods_vendor_new_order_v2` importance=4, flags=0x14 (INSISTENT|AUTO_CANCEL), color=0xffff6b00, icon=RESOURCE 0x7f080074, largeIcon 512x512; ring MediaPlayer piid 3471 started 05:12:46.471 and still active at 05:12:52.380; direct tap on heads-up (540,260) opened TWA, `mSoundNotificationKey=null`, MediaPlayer stopped 05:13:27.220 (test piid 3479). Captures: `vendor-vc10-card.png`, `vendor-vc10-taptest-headsup.png`.
