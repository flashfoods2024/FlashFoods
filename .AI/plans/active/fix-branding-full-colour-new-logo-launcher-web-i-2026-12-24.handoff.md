# Handoff: Fix branding: full-colour new logo launcher/web icons; keep 

- Plan: `.AI/plans/active/fix-branding-full-colour-new-logo-launcher-web-i-2026-12-24.md`
- Task: T-20261224-11 (pending → in-progress)
- Started: 2026-12-24T23:47:22.331Z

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

- Source audit: `/home/shubham/Music/icon.png` = 1080x900 sRGBA, orange rounded-square new logo (red cup, cream bag, black fork/spoon/steam), content bbox 909x822+77+27, transparent outside rounded square; `icon_transparent.png` does not exist. Previous `public/icon.png` (hash 6eb08fae...) was the earlier transparent-corner new logo, not the old burger. Header logo comes from `public/styles.css` `.brand::before { background: url("/icon.png") }`; favicon `/icon.png`; apple-touch `/icons/icon-192x192.png` (manifest references same + `/icon.png`). Notification assets already correct: `flashfoods_logo.png` SHA `98e77a46...` (silhouette large icon), `ic_flashfoods_small.png` + `badge-72.png` white outline; left untouched.
- Flattened full-colour master generated: trimmed source, centered on square `#FF6B00` background, 1024x1024 opaque sRGB (mean alpha 1; corners `255,107,0`); preserves artwork, no transparent corners.
- Web/PWA: replaced `public/icon.png` (512, PNG24 opaque), `public/icons/icon-192.png` (192), `public/icons/icon-192x192.png` (192), `public/icons/icon-512.png` (512) with flattened full-colour logo; manifest paths unchanged. Kept `badge-72.png`, `icon-notification-192.png` untouched.
- TWA launcher: replaced `mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher.png` and `ic_launcher_round.png` (48/72/96/144/192, opaque PNG24 flattened logo); adaptive `drawable-nodpi/ic_launcher_background.png` = solid `#FF6B00` 432x432, `ic_launcher_foreground.png` = flattened logo scaled to 264x264 (66/108*432 safe zone) centered on transparent 432x432; adaptive XML unchanged; manifest icon `@mipmap/ic_launcher`; `twa-manifest.json` iconUrl still `/icon.png`.
- Version bump: `versionCode 11`, `versionName "3.8"`; APK built with badging `versionCode='11' versionName='3.8'`; APK contains updated adaptive/legacy launcher resources and unchanged notification silhouette resources.
- Gates: `orchestrator verify --full` tests 1024 pass 1022 fail 2 (only deferred `inventory.test.js:658`, `shop-hours.test.js:1621`); `node scripts/check-goal.mjs` 13/13 pass exit 0.
- Device: `adb devices -l` empty at commit time; install/device verification pending device reconnect.

## Commit / Render live (2026-12-25)

- Commit `ab8df1176c94d08c2c7530ee7f1173f5c00bf288` pushed to `ansh-work`.
- Render live matched commit `ab8df11` (`buildId=ab8df11-2026-12-24T23-53-47-960Z`).
- Live curl hashes: `/icon.png` 200 151257 sha=d63ff16bb8fd068d; `/icons/icon-192.png` & `/icons/icon-192x192.png` 200 25599 sha=39dfc033824c742b; `/icons/icon-512.png` 200 151257 sha=d63ff16bb8fd068d; `/icons/badge-72.png` 200 2081 sha=faa8150d9b78bb70 (unchanged); `/icons/icon-notification-192.png` 200 13707 sha=18e49ec1ca2f2825 (unchanged).
- Device blocker: `adb devices -l` empty (vivo not enumerated) at final check; `adb install` / launcher/task-switcher/header screenshots / notification rerun could not be performed.
