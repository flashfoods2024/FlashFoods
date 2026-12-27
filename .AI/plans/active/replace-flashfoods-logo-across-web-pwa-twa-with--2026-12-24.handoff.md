# Handoff: Replace FlashFoods logo across web/PWA/TWA with new artwork

- Plan: `.AI/plans/active/replace-flashfoods-logo-across-web-pwa-twa-with--2026-12-24.md`
- Task: T-20261224-09 (pending → in-progress)
- Started: 2026-12-24T23:28:04.083Z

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

- Reverted previous silhouette/logo-mark commit `17edd5f` first with revert commit `46d6fea` (`Revert "fix(notifications): use FlashFoods logo mark as white silhouette small icon"`), restoring vc8/3.5 and burger silhouette while keeping `e9d8123` student heads-up work intact.
- Source `/home/shubham/Music/icon.png`: 1080x900 RGBA but fully opaque (alpha=1.0), opaque black background/border, content bbox 909x822; non-square and opaque. Reported to owner; owner chose **Transparent square** normalization.
- Generated master via ImageMagick: flood-filled outer black background to transparency (`-fuzz 3%`), trimmed 909x822, centered on 909x909 transparent square, resized to 1024x1024 (`srgba`, alpha preserved), no distortion. Verified previews on white/dark.
- Replaced/updated logo derivatives:
  - Web/PWA: `public/icon.png` (512x512), `public/icons/icon-192.png` (192x192), `public/icons/icon-192x192.png` (192x192, manifest + apple-touch-icon source), new `public/icons/icon-512.png` (512x512). All `srgba`; `public/icons/badge-72.png` (white silhouette) untouched.
  - TWA: `res/drawable/flashfoods_logo.png` (512x512), `res/mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher.png` (48/72/96/144/192), `res/drawable-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/splash.png` (300/450/600/900/1200), `res/drawable-*/ic_notification_icon.png` replaced with resized white silhouette (24/36/48/72/96) so no old logo derivative remains and no coloured small icon. `res/drawable/ic_flashfoods_small.png` (white silhouette, 96x96 graya) untouched.
  - `public/manifest.json` unchanged (same paths, updated files); no adaptive icon XMLs present; manifest `<queries>` untouched.
- Version bump: `versionCode 9`, `versionName "3.6"` (`build.gradle` + `twa-manifest.json`); debug APK built and badging confirms `versionCode='9' versionName='3.6'`.
- Gates: `orchestrator verify --full`: tests 1024, pass 1022, fail 2 (only deferred `tests/unit/inventory.test.js:658`, `tests/unit/shop-hours.test.js:1621`). `node scripts/check-goal.mjs`: 13/13 pass, exit 0.
- Device: `adb devices -l` currently empty; install/device verification pending device reconnect.
