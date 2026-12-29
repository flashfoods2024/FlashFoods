# Handoff: Fix Phase 1 layout regression: height attr overriding CSS as

- Plan: `.AI/plans/active/fix-phase-1-layout-regression-height-attr-overri-2026-12-28.md`
- Task: T-20261228-08 (pending → in-progress)
- Started: 2026-12-28T17:33:44.958Z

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

- Diagnosis: `.home-dish-img` `public/styles.css:2324-2331` had `width:100%; aspect-ratio:4/3; object-fit:cover` with no `height`; `views/home.ejs:41` has `width="500" height="500"` from Phase 1, forcing 500px height. Local Playwright before: home featured box 116.5×500 (aspect 0.233 vs 4/3); menu `.menu-item-img` 68×68 explicit; shop `.canteen-card__img` 96×96 explicit; admin `.admin-hero-image` 281×320 (height attr 600 clamped by max-height 320, not auto 187).
- Audit: only `.home-dish-img` uses CSS `aspect-ratio`; `.promo-slide__img` uses explicit width/height 100% (promo `aspect-ratio:3/1` container, unchanged before Phase 1). `.menu-item-img`, `.vendor-menu-card__thumb`, `.inv-card__thumb`, `.food-thumb`, `.canteen-card__img` have explicit CSS width+height, so attrs do not affect layout. `.admin-hero-image` / `.admin-preview` had width 100% + max-height 320 without height: auto, and non-`.food-thumb` `.admin-preview` (promo form) was also forced tall by attr height; added scoped `height:auto` for `.admin-hero-image, .admin-preview:not(.food-thumb)` preserving `.food-thumb` 100px thumb rule and existing inline heights.
- Fix diff: `public/styles.css` only — added `height: auto;` in `.home-dish-img`; added `.admin-hero-image, .admin-preview:not(.food-thumb) { height: auto; }`.
- Playwright after (local server, 393×844, seeded data): home featured 116.5×87.38 aspect 1.333 (4:3); menu 68×68 aspect 1; shop card 96×96 aspect 1; admin hero 281×187.33 aspect 1.5; no broken images. Before screenshots `/tmp/opencode/layout-before/{home,menu,shops,admin-shop}-393.png`; after `/tmp/opencode/layout-after/*`; home after size shrank 220K→182K, admin after 288K→243K.
- Focused tests: `node --test tests/unit/cloudinary-url.test.js tests/unit/promotion.test.js tests/unit/menu-availability-sort.test.js` 35/35 pass. `verify --full`: 3 failures only — known deferred `inventory.test.js:658`, `shop-hours.test.js:1621`, plus pre-existing late-night `item-prep-time.test.js:517` (slotAfter(46)+20min > 23:59 IST window; unrelated); no image/layout failures. `check-goal.mjs`: C1-C12 pass, C13 fail only due that extra late-night test (allowed note).
- Commit `cb63279dfa96eeceefc7269c2d6df5db07e0e547` pushed to blazing-fast, ansh-work, main. Render live `buildId=cb63279-2026-12-28T17-40-40-065Z` commit `cb63279...`; live `/styles.css` has `.home-dish-img { width: 100%; height: auto; aspect-ratio: 4 / 3; ... }` and admin auto rule; logged-out `/` has no featured card (auth-only), local identical HTML/CSS Playwright measurement confirms 4:3. No native/Android or Phase-1 image asset changes.
