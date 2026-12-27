# Handoff: Fix header logo to new icon

- Plan: `.AI/plans/active/fix-header-logo-to-new-icon-2026-12-25.md`
- Task: T-20261225-02 (pending → in-progress)
- Started: 2026-12-25T00:05:30.863Z

## For the executing agent

1. Read root `AGENTS.md`, then `.AI/README.md` and the mapped docs.
2. Implement the plan's tasks in order; keep diffs minimal.
3. Run focused tests, then `node scripts/orchestrator.mjs verify --check-only`.
4. Record evidence in this file; do not claim unverified completion.

## Checkpoints

- [ ] task implementation
- [ ] focused tests pass
- [ ] verification recorded

## Diagnosis + fix (2026-12-25)

- Header logo source: `public/styles.css` `.brand::before { background: var(--orange) url(...) center / 24px 24px no-repeat; }`; favicon in `views/partials/header.ejs` `/icon.png`; apple-touch `/icons/icon-192x192.png`; billing template favicon `/icon.png`; manifest icons `/icons/icon-192x192.png` + `/icon.png`; SW PRECACHE `/icon.png` + `/icons/icon-192x192.png`.
- `public/icon.png`: 512x512 srgb opaque flattened new logo, sha256 `d63ff16bb8fd068d...`, corner `(255,107,0)`; already new logo (vs source `/home/shubham/Music/icon.png` transparent 1080x900 hash `08eff3721305009d...`). Live `/icon.png` HTTP 200 content-length 151257 sha `d63ff16bb8fd068d` (new bytes).
- Why old burger showed on vivo TWA: installed TWA vc11/3.8 loaded cached `/icon.png` from Chrome/SW cache: page JS `fetch('/icon.png',{cache:'no-store'})` inside SW returned `iconBytes:26076 iconHash:138fabde00262cc2` (old burger) while live server file was new; SW cache version `ab8df11...` contained stale `/icon.png` because unchanged URL was HTTP-cached during install. Live CSS/HTML still referenced unversioned `/icon.png`.
- Cache-bust fix applied (same paths + `?v=2`): `public/styles.css` `.brand::before` URL, `views/partials/header.ejs` favicon + apple-touch, `views/vendor/billing-template.ejs` favicon, `public/manifest.json` icon srcs, `public/sw.template.js` PRECACHE entries. No layout/size changes; no notification/launcher assets touched.
- Gates: `orchestrator verify --full` 1024 tests / 1022 pass / 2 fail (only deferred `inventory.test.js:658`, `shop-hours.test.js:1621`); `check-goal.mjs` 13/13 pass exit 0.

## Post-deploy device verification (2026-12-25)

- Commit `65176a6aa7783c9feff45e4794105dd433062950` pushed to `ansh-work`; Render live matched (`buildId=65176a6-2026-12-25T00-05-45-579Z`).
- Live refs verified: `/styles.css` `.brand::before` `url("/icon.png?v=2")`; HTML favicon `/icon.png?v=2`, apple-touch `/icons/icon-192x192.png?v=2`; manifest icons `?v=2`; `/sw.js` BUILD_ID `65176a6...` and PRECACHE `/icon.png?v=2` + `/icons/icon-192x192.png?v=2`.
- vivo TWA (vc11/3.8) after Chrome restart + TWA launch: CDP computed `.brand::before` background `url("https://flashfoods.in/icon.png?v=2")`, fetch result `bytes=151257 hash=d63ff16bb8fd068d` (new flattened logo), `visualViewport.scale=1`; screenshot `device-header-v2.png` shows new logo (orange tile, red cup, cream bag, fork/spoon) in TWA header with no URL bar.
- No notification/launcher assets changed in commit; previously verified vc11 channels/flags/ring/student heads-up continue unchanged.
