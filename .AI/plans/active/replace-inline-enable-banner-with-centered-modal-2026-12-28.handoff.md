# Handoff: Replace inline enable banner with centered modal popup style

- Plan: `.AI/plans/active/replace-inline-enable-banner-with-centered-modal-2026-12-28.md`
- Task: T-20261228-03 (pending → in-progress)
- Started: 2026-12-28T02:27:37.117Z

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

- Removed old inline banner entirely: deleted `views/partials/notification-enable-prompt.ejs`, `public/js/notif-enable-prompt.js`, `tests/unit/notif-enable-prompt.test.js`; header now includes `views/partials/notification-enable-modal.ejs`; SW/server no-store path updated to `/js/notif-enable-modal.js`; old `.notif-enable-prompt` CSS removed; grep confirms no old prompt refs outside explicit negative test assertions. Old duplicate home/pending cards already removed in prior commit and re-confirmed.
- New centered modal (`views/partials/notification-enable-modal.ejs` + `public/js/notif-enable-modal.js?v=...-notif2`):
  - fixed overlay + dim backdrop + centered order-ready-style card with Flash Foods mark, role copy, brand accent, buttons Enable notifications / Not now / How to enable?.
  - shown only for logged-in vendor/student, permission default/denied, no `fcm_token:*` marker, not dismissed in 7 days; `notif_prompt_dismissed_at`; session flag prevents re-show after Not now.
  - default Enable calls `Notification.requestPermission()` on gesture; granted hides + calls `__FCM_RETRY__`; denied switches modal to exact fallback instructions `If the prompt doesn't appear again: Settings → Apps → Flash Foods → Notifications → Allow`.
  - denied state shows instructions inside modal + optional secondary `Try opening Settings (if this doesn't work, use the path above)` anchor with exact intent URI; never auto-clicked.
  - visibilitychange/focus re-check permission -> hide/register on grant; no polling; no auto-click; unknown PWA/TWA untouched.
  - mobile layout validated via Playwright 320/375/393: fits, scrollWidth == width, no overflow.
- Updated focused test `tests/unit/notif-enable-modal.test.js` 8/8 pass; added `tests/unit/helpers/notification-modal-test-setup.js` to mark the one-time modal dismissed in existing Playwright feature tests (12 test files each gain one import line; deferred test line numbers preserved by appending import to inventory/shop-hours).
- Gates: `orchestrator verify --full` 1041 tests / 1039 pass / 2 fail — only deferred `inventory.test.js:658`, `shop-hours.test.js:1621`; `check-goal.mjs` 13/13 pass.

## Live deploy + vivo device verification (2026-12-28)

- Commit `657840b00124e1f52c4cb4443315479b017766b7` pushed to `ansh-work`; Render live matched (`buildId=657840b-2026-12-28T02-58-28-775Z`).
- Live `/js/notif-enable-modal.js`: HTTP 200 `cache-control: no-store`; old `/js/notif-enable-prompt.js` returns HTTP 404; live `/sw.js` new BUILD_ID + `/js/notif-enable-modal.js` no-store path; anonymous `/` has no modal markup.
- Vivo TWA (`in.flashfoods.app` vc11/3.8): loaded `firebase-client.js?v=657840b-fcm2` and `notif-enable-modal.js?v=657840b-notif2`.
- Denied-permission simulation on vivo (with no `fcm_token:*` marker): modal rendered centered (`card x=18 y=165 w=357 h=506`, viewport 393x837, `centered=true`), role-aware student copy, instructions exact text visible, optional intent anchor present with exact URI and not auto-clicked; background dimmed. Screenshot `/tmp/opencode/vivo-modal-denied.png`.
- Not now tap: modal hidden, `notif_prompt_dismissed_at` stored (`1798426785273`); reload with real granted permission: modal remained hidden. Test localStorage dismissal cleared; injected test script removed by force-stopping/relaunching Chrome TWA; OS notification permission restored `granted=true`.
