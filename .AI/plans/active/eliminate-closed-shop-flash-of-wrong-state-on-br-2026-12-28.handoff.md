# Handoff: Eliminate closed-shop flash of wrong state on Browse, menu, 

- Plan: `.AI/plans/active/eliminate-closed-shop-flash-of-wrong-state-on-br-2026-12-28.md`
- Task: T-20261228-05 (pending → in-progress)
- Started: 2026-12-28T03:41:21.115Z

## For the executing agent

1. Read root `AGENTS.md`, then `.AI/README.md` and the mapped docs.
2. Implement the plan's tasks in order; keep diffs minimal.
3. Run focused tests, then `node scripts/orchestrator.mjs verify --check-only`.
4. Record evidence in this file; do not claim unverified completion.

## Checkpoints

- [ ] task implementation
- [ ] focused tests pass
- [ ] verification recorded

## Diagnosis (read-only, 2026-12-28 ~09:08 IST)

- Live `/version.json`: `buildId=6b57559-2026-12-28T03-28-39-827Z`, commit `6b575595...`; current IST 09:08 is inside Well B 07:30–18:30, so live `/shops` Well B is legitimately Open now.
- Live `/shops` Well B row: `7:30 AM – 6:30 PM`, `View Menu`; live `/shops/well-b` server HTML: `data-shop-available="true"`, anonymous action cells `Log in to order` (no Add form). Closed-time server rendering verified locally with fixed closed hours: `/shops` badge Closed, `/shops/well-b` no Add form, home excludes closed items.
- Live `/sw.js` lines 118-123: `if (req.mode === "navigate") { e.respondWith(fetch(req)); return; }` — navigation did not force `cache: "no-store"`; static cache only, no SW HTML caching/fallback.
- Live HTML responses `/shops`, `/shops/well-b`, `/` had no `Cache-Control` header (`cf-cache-status: DYNAMIC`); only ETag.
- Client JS: `shop-availability.js` recomputes no local time, but unconditionally applied first socket snapshot with no server-render time baseline; `menu.ejs` uses server `availability.available` and socket `shopavailabilitychange`.
- Real server/client mismatch found: `socket/index.js` join projections omitted `manualOverrideAt` (lines 62,78), so expired manual overrides disagreed with server HTML after midnight IST.
- `POST /cart/add`: closed guard at `routes/cart.js:274-279` returns 403 JSON/plain before any cart mutation (`getCart` only at line 293); stale Add click test confirmed 403 + cart empty.

## Implementation evidence (2026-12-28)

- `public/sw.template.js`: navigation/document requests now `fetch(req, { cache: "no-store" })`; HTML is never cached/served stale.
- `server.js`: dynamic GET responses without file extension set `Cache-Control: no-store` (static assets handled earlier unchanged).
- `socket/index.js`: both vendor/availability join selects include `manualOverrideAt`.
- `routes/shops.js`: single render `now` used for availability + menu decoration; passes `availabilityNow` to views.
- `views/shops/index.ejs` + `views/shops/menu.ejs`: render `data-shop-evaluated-at` baseline timestamp.
- `public/js/shop-availability.js`: seeds status version from server `data-shop-evaluated-at` so socket snapshots evaluated before paint cannot overwrite server HTML.
- `tests/unit/closed-shop-no-flash.test.js`: 6 Playwright tests — Browse Closed + no Open mutation, no-JS menu HTML no enabled Add, home excludes closed shop, stale SW cache HTML ignored + served SW source check, stale Add click 403 + cart empty, open-shop control + expired-manual-override socket consistency + Add works.
- Focused runs: new test 6/6 pass 3 consecutive runs; existing closed-shop cart 1/1; shop-availability + vendor-notifications 17/17.
- Gates: `verify --full` 1048 tests / 1046 pass / 2 fail — only deferred `tests/unit/inventory.test.js:658`, `tests/unit/shop-hours.test.js:1621`; `check-goal.mjs` 13/13 pass.

## Deploy + live check (2026-12-28)

- Commit `c2aeabf66496d3468da28f690f458554ee8de41d` pushed to `origin ansh-work`; Render live matched `buildId=c2aeabf-2026-12-28T03-49-38-576Z`.
- Live `GET /shops`, `/shops/well-b`, `/` all return `cache-control: no-store`.
- Live `/sw.js` navigation handler now: `if (req.mode === "navigate" || req.destination === "document") { e.respondWith(fetch(req, { cache: "no-store" })); return; }`.
- Live `/shops` HTML includes `data-shop-evaluated-at="2026-12-28T03:50:16.683Z"` on availability roots.
