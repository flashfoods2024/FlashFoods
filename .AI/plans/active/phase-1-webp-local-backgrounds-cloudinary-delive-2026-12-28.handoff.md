# Handoff: Phase 1: WebP local backgrounds + Cloudinary delivery transf

- Plan: `.AI/plans/active/phase-1-webp-local-backgrounds-cloudinary-delive-2026-12-28.md`
- Task: T-20261228-07 (pending → in-progress)
- Started: 2026-12-28T17:09:31.555Z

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

- Diagnosis: ImageMagick 6.9.12-98 (`convert`) + `sharp` present. PNG inventory: backgrounds `public/background-image.png` 1,603,478 B 1713x918 alpha=False (CSS `/background-image.png` + SW precache); `public/images/student_home_background.png` 1,620,057 B 838x1877 alpha=False (CSS); unreferenced `public/images/canteen-bg.png` 1,262,069 B 1716x917 alpha=False (only SW precache). Icons kept PNG: `public/icon.png` 151,257 B 512x512 (favicon/header/apple/notif/sw), `icons/icon-192.png` 25,599, `icon-192x192.png` 25,599 (manifest/apple/sw), `icon-512.png` 151,257, `icon-notification-192.png` 13,707 alpha=True, `badge-72.png` 2,081 alpha=True.
- Conversion (`convert <png> -quality 82 -define webp:method=6 <webp>`): background-image.webp 71,744 B (1713x918), student_home_background.webp 22,100 B (838x1877); lossless comparison was larger (1,183,490 B / 828,414 B). Old PNGs + canteen-bg deleted via `git rm`; CSS refs -> `.webp`; sw.template PRECACHE -> `/background-image.webp` and canteen-bg removed; regenerated local `public/sw.js` (gitignored generated file).
- Cloudinary audit: no hardcoded `res.cloudinary.com` in views/js/routes/utils; images come from DB `item.image`/`s.image`/`promo.imageUrl`/`shop.image`/`promotion.imageUrl`. Added `utils/cloudinary-url.js` + `res.locals.cloudinaryImageUrl` in `server.js`. All Cloudinary img views wrapped with context widths: home/menu 500, shop 900, promo 1200, admin shop show 900, admin thumbnails 240, promo form preview 640; JS preview writes in menu-manager/inventory-manager updated too. Cloudinary query-string transforms (`?f_auto,q_auto,w_500`) were live-tested and ignored by Cloudinary (JPEG unchanged); refined helper to path-segment transforms `/image/upload/f_auto,q_auto,w_<width>/...`, verified live WebP 15,696 B vs 24,846 B JPEG.
- Lazy/dims: 13 img tags; added loading="lazy" to modal icon, pickup QR, delivery QR, admin shop form preview, admin promo index thumb, admin promo form preview (all 13 now lazy except above-fold admin hero kept eager; promo first slide remains conditional eager); added width/height matching intrinsic source (menu 500x500, shop 900x600, promo 1200x400); promo/modal icon/QR already had dims (4/13) kept untouched.
- Tests: added `tests/unit/cloudinary-url.test.js` 2/2 pass; focused promotion/menu tests pass. `verify --full` earlier at 22:44 IST passed 1049/1051 with exactly 2 deferred; after path-transform refinement (helper + test + two JS preview lines only) full run at 22:55 IST additionally hit pre-existing time-of-day legacy test `tests/unit/item-prep-time.test.js:517` (slotAfter(46)+20min slot > 23:59 IST window); unrelated to image files.
- Live Playwright image byte measurement (logged out home / menu / order redirect): home 1,754,735 -> 223,001 (87.3%); menu 3,561,310 -> 383,199 (89.2%); order/login 3,374,792 -> 245,101 (92.7%); brokenImages=[]; screenshots `/tmp/opencode/phase1-after/home.png`, `/tmp/opencode/phase1-after/menu.png`.
- Live deploy: commits 2a313bd + d92950e pushed to blazing-fast, ansh-work, main; Render buildId `d92950e-2026-12-28T17-26-12-649Z` (commit d92950e84d8d6768b9189f75fbb616f122fefa98). Live WebP headers 200 image/webp (background 71,744 B; student_home_background 22,100 B); live menu HTML has 16 `f_auto,q_auto,w_500` path transforms; sampled Cloudinary URL with Accept image/webp returns content-type image/webp content-length 15,696.
- `phase1-images-prompt.md` deleted after verification.
