# Handoff: Reject closed-shop add-to-cart + filter home featured items 

- Plan: `.AI/plans/active/reject-closed-shop-add-to-cart-filter-home-featu-2026-12-28.md`
- Task: T-20261228-04 (pending → in-progress)
- Started: 2026-12-28T03:22:02.459Z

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

- Diagnosis:
  - `server.js:314-333` home featured query already filters shops through `isShopAvailable` before querying menu items; badge/card carried no effective availability data.
  - `views/home.ejs:41` hardcoded `Open` pill and always rendered active `+ Add` form.
  - `routes/cart.js:280-283` rejected closed-shop `POST /cart/add` only via flash + `302` redirect, no `400/403` or JSON error.
  - `views/shops/menu.ejs:58` + `views/partials/menu-table.ejs:831-849` already showed `Closed` without add form using `getShopAvailability`.
  - `views/cart/index.ejs:258-274` had no closed-shop notice/checkout disable; server payment/checkout guards already reject closed shops at `routes/orders.js:301,656,965,1376`.
- Fix:
  - `routes/cart.js`: `POST /cart/add` now rejects ineffective shops with `403` (`{ error: "This shop is currently closed." }` for JSON, plain 403 message for form requests) before category/orderability checks and before any cart mutation. `GET /cart` passes effective `shopAvailable` via `isShopAvailable`.
  - `server.js`: featured items include `shopAvailable` computed from `isShopAvailable(shop)`.
  - `views/home.ejs`: badge reflects `item.shopAvailable` (`Open`/`Closed`) and closed cards render a disabled button instead of `/cart/add` form; added `.pill-status--warn` style.
  - `views/cart/index.ejs`: renders `[data-shop-closed-notice]` and disables payment buttons when `shopAvailable` is false (server-side + client re-evaluation).
  - Tests: updated closed-shop `cart/add` expectations (`shop-hours.test.js`, `stage1-comprehensive.test.js`); added `tests/unit/closed-shop-cart.test.js` covering home featured filtering/badge/open card, closed menu without add form, direct JSON/plain POST rejection, cart stays empty, open add still works, and closed cart notice + disabled Razorpay button.
- Verification (2026-12-28):
  - Focused: `node --test tests/unit/closed-shop-cart.test.js` 1/1 pass; targeted `shop-hours` 4/4 pass; targeted `stage1-comprehensive` 1/1 pass.
  - `node scripts/orchestrator.mjs verify --full`: 1042 tests / 1040 pass / 2 fail — only deferred `tests/unit/inventory.test.js:658` and `tests/unit/shop-hours.test.js:1621`; syntax checks pass; `git diff --check` pass.
  - `node scripts/check-goal.mjs`: 13/13 pass.

## Deploy + live spot check (2026-12-28)

- Commit `6b575595aa834044c815349f2078328b19adecfe` (`fix(cart): reject add-to-cart from closed shops + filter featured items by effective open status + badge reflects effective status`) pushed to `origin ansh-work`.
- Render live matched: `GET https://flashfoods.in/version.json` returned `buildId=6b57559-2026-12-28T03-28-39-827Z`, `commit=6b575595aa834044c815349f2078328b19adecfe`.
- Live `/styles.css` contains `.pill-status--warn`.
- Live `/shops` returned effective availability (`lalitha-restaurant` and `hummusery` Closed, `well-b` and `testing` Open).
