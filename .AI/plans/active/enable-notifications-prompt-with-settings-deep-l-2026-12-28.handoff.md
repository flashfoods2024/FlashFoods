# Handoff: Enable-notifications prompt with settings deep-link + fallba

- Plan: `.AI/plans/active/enable-notifications-prompt-with-settings-deep-l-2026-12-28.md`
- Task: T-20261228-02 (pending → in-progress)
- Started: 2026-12-28T02:10:53.491Z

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

- New shared partial `views/partials/notification-enable-prompt.ejs` included globally in `views/partials/header.ejs` for logged-in vendor/student only:
  - role-aware copy, `[data-notif-enable]` button, `[data-notif-dismiss]` "Not now", `[data-notif-help]` "How to enable?", fallback instruction, and `[data-notif-settings]` anchor with exact URI `intent:#Intent;action=android.settings.APP_NOTIFICATION_SETTINGS;S.android.provider.extra.APP_PACKAGE=in.flashfoods.app;end`.
  - added `public/js/notif-enable-prompt.js?v=<assetVersion>-notif1`; server no-store route + SW no-store list updated for new JS.
- Behaviour: show only when Notification.permission is `default`/`denied`, not dismissed within 7 days (`notif_prompt_dismissed_at`), and no `fcm_token:*` marker; `default` calls `Notification.requestPermission()` on user click, granted hides + calls `window.__FCM_RETRY__`, denied shows instructions; `denied` click reveals/clicks intent anchor + fallback text; visibilitychange/focus re-check permission and hide/register on grant; no polling; hidden when granted/anonymous; coexists with Repair notifications card on profiles.
- Removed old duplicate opt-in UI from `views/home.ejs` and `views/vendor/pending-orders.ejs` (old vendor prompt partial/JS left in repo for backwards compatibility/tests but no longer rendered).
- Tests: new `tests/unit/notif-enable-prompt.test.js` 8 tests pass (banner visibility, default grant/deny, denied intent exact URI, 7-day dismissal, visibility/focus recheck, How to enable toggle, shared partial conditions/styles/no polling).
- Gates: `orchestrator verify --full` 1041 tests / 1039 pass / 2 fail — only deferred `inventory.test.js:658`, `shop-hours.test.js:1621`; `check-goal.mjs` 13/13 pass.

## Live deploy + vivo device verification (2026-12-28)

- Commit `5e00644387af38219af10caf032d805c0f0984b1` pushed to `ansh-work`; Render live matched (`buildId=5e00644-2026-12-28T02-15-27-903Z`).
- Live `https://flashfoods.in/js/notif-enable-prompt.js`: HTTP 200 `cache-control: no-store`; contains `notif_prompt_dismissed_at`, exact `intent:#Intent;action=android.settings.APP_NOTIFICATION_SETTINGS;S.android.provider.extra.APP_PACKAGE=in.flashfoods.app;end`, `visibilitychange`, `focus`, fallback strings.
- Live `/sw.js`: new `BUILD_ID = "5e00644-2026-12-28T02-15-27-903Z"`, `skipWaiting`, `clients.claim()`, `/js/notif-enable-prompt.js` in no-store list. Anonymous live `/` HTML contains no prompt markup.
- Vivo TWA (`in.flashfoods.app` vc11/3.8): loaded `notif-enable-prompt.js?v=5e00644-notif1`; when permission granted prompt hidden (`promptHidden=true`).
- Owner disabled Android app notifications (`POST_NOTIFICATIONS: granted=false`, `AppSettings importance=NONE`), but Chrome web `Notification.permission` remained `granted`; owner approved browser permission reset simulation. With `Notification.permission='denied'` and no `fcm_token:*` marker, banner rendered visibly with role-aware student copy, Enable/Not now/How to enable?, settings href exact intent URI, and fallback text `If Settings didn't open: Settings → Apps → Flash Foods → Notifications → Allow`.
- Tapping Enable and then directly tapping the revealed anchor on vivo TWA did NOT open Android Settings; `topResumedActivity` stayed `com.android.chrome/org.chromium.chrome.browser.customtabs.TranslucentCustomTabActivity` (intent:// not handled by Chrome/TWA on vivo). Per scope: no workaround; native deep-link handler follow-up needed for AAB release.
- Test simulation injection removed; owner restored Android app notifications ON; reload showed `Notification.permission = granted`, prompt hidden, fresh token marker restored.
