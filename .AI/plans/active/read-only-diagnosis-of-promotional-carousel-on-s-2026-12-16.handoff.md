# Handoff: Read-only diagnosis of promotional carousel on student landi

- Plan: `.AI/plans/active/read-only-diagnosis-of-promotional-carousel-on-s-2026-12-16.md`
- Task: T-20261216-03 (pending → in-progress)
- Started: 2026-12-16T10:49:43.517Z

## For the executing agent

1. Read root `AGENTS.md`, then `.AI/README.md` and the mapped docs.
2. Implement the plan's tasks in order; keep diffs minimal.
3. Run focused tests, then `node scripts/orchestrator.mjs verify --check-only`.
4. Record evidence in this file; do not claim unverified completion.

## Checkpoints

- [x] read-only diagnosis
- [x] promotion tests pass
- [x] verification recorded

## Findings (2026-12-16)

- All 8 promo files exist, tracked on HEAD, last modified 2026-12-12; added in commit `9a1eb36` ("categories timings fixed"), which is an ancestor of current branch `feature/delivery-pipeline` and on `main`/`origin/main`.
- Server wiring: `server.js:15,16,41,289-293,328,337`, home include `views/home.ejs:21` (between hero and Express grid). Admin routes `routes/admin.js:1437-1570`, mount `server.js:342`, sidebar `views/admin/partials/sidebar.ejs:7`.
- DB read-only: Promotion total 0, isActive 0, live 0. No sample docs.
- `node --test tests/unit/promotion.test.js`: 18/18 pass.
- Gap vs reference (Neha Restaurant Specials): current is full-width 2:1 banner with bottom gradient overlay; not split text-left/image-right. Title, subtitle, CTA and click-through exist. CTA is inline orange text link, not a pill button. Dots only when >1 live slide. Manual swipe/scroll-snap + dot click, no auto-rotate. Rounded 18px card and orange accent; background image fills card, no separate gradient card surface.
- Verdict: PARTIAL — feature is present and wired, but visual layout differs from the split reference and carousel does not render right now because the DB has 0 promotions.
