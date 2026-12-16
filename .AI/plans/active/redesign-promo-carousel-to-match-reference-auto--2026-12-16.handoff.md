# Handoff: Redesign promo carousel to match reference + auto-rotate + b

- Plan: `.AI/plans/active/redesign-promo-carousel-to-match-reference-auto--2026-12-16.md`
- Task: T-20261216-05 (pending → in-progress)
- Started: 2026-12-16T10:55:12.038Z

## For the executing agent

1. Read root `AGENTS.md`, then `.AI/README.md` and the mapped docs.
2. Implement the plan's tasks in order; keep diffs minimal.
3. Run focused tests, then `node scripts/orchestrator.mjs verify --check-only`.
4. Record evidence in this file; do not claim unverified completion.

## Checkpoints

- [x] task implementation
- [x] focused tests pass
- [x] verification recorded

## Evidence (2026-12-16)

- `views/partials/promo-carousel.ejs`: slide is now `.promo-slide__body` (left text/title/subtitle/pill CTA) + `.promo-slide__media` (right image); whole slide remains one `<a href="/promotions/:id/click">`; dots only when 2+ slides.
- `public/styles.css`: split card (55%/45%) on desktop, stacked text-above-image under 480px, rounded 20px card with shadow, warm cream/orange surface, orange gradient pill CTA, dots unchanged.
- `public/js/promo-carousel.js`: 5s auto-rotate with wrap, pause on mouseenter/touchstart/touchmove/document.hidden, disabled for prefers-reduced-motion, single slide does nothing, manual dot/swipe handlers preserved.
- New `tests/unit/promo-carousel-browser.test.js`: boots real server against in-memory Mongo, seeds 2 live promotions, logs in as student, asserts split-card structure, 2 dots/active state, dot switch, click-through increments clicks, no overflow at 320/375/390/768, stacked mobile layout and auto-rotate advance. Pass 1/1.
- `tests/unit/promotion.test.js`: 18/18 unchanged.
- `verify --full`: 973 tests, 971 pass, 2 fail (only deferred `inventory.test.js:658` and `shop-hours.test.js:1621`).
- `check-goal.mjs`: 13/13, exit 0.
- Guest note: home promotions remain behind `if (req.user)` by design; guests see none. Not changed.
- Working tree had pre-existing uncommitted delivery-timings and unrelated category-timings/`.AI` changes; this task only touched the 4 promo files.
