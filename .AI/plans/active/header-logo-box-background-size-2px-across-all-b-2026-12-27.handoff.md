# Handoff: Header logo box = background-size + 2px across all breakpoin

- Plan: `.AI/plans/active/header-logo-box-background-size-2px-across-all-b-2026-12-27.md`
- Task: T-20261227-02 (pending → in-progress)
- Started: 2026-12-27T12:40:23.325Z

## For the executing agent

1. Read root `AGENTS.md`, then `.AI/README.md` and the mapped docs.
2. Implement the plan's tasks in order; keep diffs minimal.
3. Run focused tests, then `node scripts/orchestrator.mjs verify --check-only`.
4. Record evidence in this file; do not claim unverified completion.

## Checkpoints

- [ ] task implementation
- [ ] focused tests pass
- [ ] verification recorded

## Diagnosis (raw current values before edit, 2026-12-27)

grep selectors: only `.brand::before` draws the logo graphic (4 definitions; no `.brand:before`, `.brand__logo`, or `.header-logo` rules).

| Breakpoint (media) | line | background-size | inherited? | current width/height | proposed width/height (bg + 2) |
|---|---|---|---|---|---|
| base (no media) | 127 | 34px 34px (from `background` shorthand) | own | 44px / 44px | 36px / 36px |
| `@media (max-width: 768px)` | 1619 | 28px 28px | explicit | 38px / 38px | 30px / 30px |
| `@media (max-width: 480px)` | 1683 | 26px 26px | explicit | 34px / 34px | 28px / 28px |
| `@media (min-width: 767px)` `body.student-mobile-shell .brand::before` | 3269 | 28px 28px | explicit | 38px / 38px | 30px / 30px |

- Non-px background-size flags: none — all four are explicit px pairs. No contain/cover/percent/calc rules.
- Applied only width/height in those four rules to bg+2; background-size untouched everywhere, border-radius 8px, shadow, colours, font, spacing, media queries unchanged.
- Cache-bust: stylesheet links in `views/partials/header.ejs` and `views/vendor/billing-template.ejs` changed from `?v=<assetVersion>-logo10` to `?v=<assetVersion>-logobox2` (only line changed in header.ejs; CRLF preserved).
- Gates: `orchestrator verify --full` tests 1024 / pass 1022 / fail 2 — only deferred `tests/unit/inventory.test.js:658` and `tests/unit/shop-hours.test.js:1621`; `scripts/check-goal.mjs` 13/13 pass exit 0.

## Commit / live / Playwright verification (2026-12-27)

- Commit `149d453835bc62b1e70748d8a84980b96623c7cd` (`fix(brand): header logo box = background-size + 2px across all breakpoints`) pushed to `origin ansh-work`; changed paths only `public/styles.css`, `views/partials/header.ejs`, `views/vendor/billing-template.ejs`.
- Render live matched commit `149d453` (`buildId=149d453-2026-12-27T12-44-54-116Z`).
- Live raw `/styles.css`: base `.brand::before` 36x36 / bg 34x34; `@media (max-width:768px)` 30x30 / bg 28x28; `@media (max-width:480px)` 28x28 / bg 26x26; `@media (min-width:767px) body.student-mobile-shell .brand::before` 30x30 / bg 28x28.
- Live HTML stylesheet link `/styles.css?v=149d453-logobox2`; live `/icon.png` 200 151257 bytes sha `d63ff16bb8fd068d` (unchanged). Asset hashes after unchanged for `public/icon.png`, `icons/icon-192*`, `icon-512`, `badge-72`, Android `flashfoods_logo.png`, `ic_flashfoods_small.png`, all mipmap launchers.
- Playwright live `/login` measured widths 320/375/393/480/768/1024/1280: every breakpoint delta width=2 height=2; borderRadius 8px, background-color rgb(255,122,0), text "Flash Foods" unchanged, font/weight/color unchanged, brandClipped=false, pageOverflow=false at all widths. Screenshots `/tmp/opencode/headerbox2/header-393.png`, `header-1280.png`, `brand-393.png`, `brand-1280.png`, `live-*.png`.
- Web-only TWA: no bundled `styles.css` or `icon.png` in `android/flashfoods-twa/app/src/main`; app loads live site, so no APK rebuild needed.
- Device blocker: `adb devices -l` empty (vivo disconnected) at final verification; TWA screenshot on vivo not captured.
- Additional live check with `student-mobile-shell` body class at 768/1024/1280 confirmed pseudo box = background-size + 2 on both axes (768: 30x30 / 28x28; 1024/1280: 36x36 / 34x34), radius 8px.
