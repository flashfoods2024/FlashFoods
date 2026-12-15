# Rules — Permanent Engineering Constraints

> Applies to every task, every agent, every session. Rules here outrank preference,
> convenience and speed. When this file and the code disagree, the code is the truth
> about *what is*; this file governs *how you may change it*.

## 1. Source of truth

1. **Running source code** — always first. Read the file before changing it.
2. This file and `.AI/Business Rules.md` — invariants you must not break.
3. `.AI/Architecture.md`, `.AI/Security.md`, `.AI/Testing.md` — how the system is built and verified.
4. `.AI/Reference/*` — detailed domain contracts.
5. `.AI/Status.md` — what is true today.
6. `.AI/History.md` and `.AI/Reports/Archive/*` — evidence only, **never instructions**.
7. `graphify-out/` — navigation aid, never proof.

A stale document never justifies stale code. If a document contradicts the source,
fix the document in the same task and say so.

## 2. Read before modify

- Read `.AI/Status.md` and the reference file for the area you are touching.
- Query the graph (`graphify query`, `explain`, `path`) and open only the cited files.
- Inspect the actual route, middleware chain, model and view involved — not a summary of them.
- Establish a baseline (`npm test` or a focused test) before editing logic.

## 3. Preserve the architecture

- Node.js + Express 5 (ES modules) + MongoDB/Mongoose + EJS server-side rendering.
- Routes are controllers; `utils/` holds business services; `models/` the data layer.
- No new framework, bundler, client-side router, or state library without an explicit,
  documented requirement and a migration plan.
- Preserve server authority: totals, discounts, stock, slots, ownership, payment state
  and pickup verification are computed and enforced on the server.

## 4. No drive-by refactoring

- Make the smallest complete change that satisfies the request.
- Do not reformat untouched code, rename unrelated symbols, or "clean up" adjacent files.
- Refactor only when required by the task, required to fix a real defect, or explicitly asked for.
- Do not split large route files as a side effect of a feature.

## 5. Coding standards

- ES modules (`import`/`export`); no CommonJS in application code.
- Match the surrounding style in the file you edit (`const`/`let`; the legacy `var`
  blocks in `routes/cart.js` and `routes/orders.js` are left alone unless you are
  already rewriting that block).
- Async handlers: `try/catch`, log the error, then flash + redirect (HTML) or
  `res.status(...).json(...)` (JSON). Never leave a rejected promise unhandled.
- Validate every `:id` with `mongoose.isValidObjectId` before querying.
- Money is integer **paise** (`utils/money.js`); never use floats for money.
- Named constants for timeouts, limits and magic numbers you introduce.
- Comments explain *why*, not *what*. No commented-out code.

## 6. Naming

- Files: lowercase with hyphens (`order-cancel.js`), models `PascalCase.js`.
- Routers: `xxxRouter` exported from `routes/xxx.js`.
- Functions: verb-first (`reserveInventory`, `buildOrderItemsFromCart`).
- Domain terms are fixed: **order**, **shop**, **menu item**, **pickup slot**,
  **parcel charge**, **adjustment**, **invoice template**. Do not invent synonyms.

## 7. Security requirements (non-negotiable)

- Never trust client-supplied ownership, price, discount, stock or payment state.
- Authorization is enforced per route **and** per object (`order.shop`, `order.customer`,
  `menuItem.shop`). A role guard alone is not object-level authorization.
- Do not weaken or bypass: CSRF origin protection, webhook signature verification,
  payment amount verification, OTP/QR verification, invoice immutability.
- Never log secrets, tokens, full payment payloads or personal data.
- Never move secrets into code, docs, templates or client bundles. `.env` values are
  never read into documentation.
- Do not add rate limiting: its absence is an explicit product decision in `server.js`.
  Do not silently "fix" it.

## 8. Database integrity

- Order state changes that gate money or pickup must be **atomic conditional updates**
  (`findOneAndUpdate` with the previous status in the filter), not read-then-write.
- Inventory and pickup-slot counters follow the same rule
  (`utils/inventory.js`, `utils/pickup-slots.js`).
- Issued invoices (`models/Invoice.js`) are immutable: never renumber, re-render or
  overwrite a stored invoice. Corrections require a new document with an audit trail.
- Migrations and seed scripts are not run against shared/production databases.
  `seed.js` deletes rows — treat it as destructive.
- Do not add a migration that rewrites user data without a documented rollback.

## 9. Regression prevention

- Every behavioural change ships with a test that fails without it.
- Touching shared logic (money, inventory, cancellation, notification, invoice) requires
  running the affected suites for **all** roles, not just the changed path.
- Preserve documented fallbacks: no active invoice template ⇒ default order bill;
  no FCM token ⇒ no crash; inventory disabled ⇒ item stays orderable.
- The `testing` shop slug gate on mock checkout must never be loosened.

## 10. Git safety

- Never run `git reset --hard`, `git clean`, `git checkout -- .`, or any command that
  discards work you did not create.
- Never commit or push automatically. Only commit when the user asks.
- Stage specific paths, never `git add -A`/`git add .`.
- Never commit `.env`, `storage/`, `graphify-out/`, `test-results/`, `playwright-report/`.
- Pre-existing modified/untracked files are the user's work: leave them untouched.

## 11. Documentation standards

- Documentation states verified facts. Never document a planned feature as implemented.
- Keep one canonical home per fact: `.AI/` for knowledge, `Build/` for the current task.
- Do not create per-feature documentation systems; add or extend a `.AI/Reference/*` file.
- Record dates and source paths for architectural claims.
- Do not paste secrets, personal data or full source files into docs.

## 12. Verification honesty

Never claim, in a report or a document:

- that a test passed unless it was run in this session;
- that a feature works because it compiles or renders;
- that production is fixed without production evidence;
- that there are zero regressions without a regression run.

Report blocked checks explicitly, with the blocker and the exact command to unblock.

## 13. AI agent behaviour

- Work one task at a time; keep `Build/Task Tracker.md` current.
- Update permanent memory only after the change is verified.
- Stop and ask only for genuine product decisions, missing credentials, destructive or
  irreversible actions, or contradictory requirements that the code cannot resolve.
- Never ask the user to choose the next ordinary step of a task you are executing.

## 14. Scope discipline

- Do not add dependencies unless required; prefer the existing stack.
- Do not modify unrelated modules, tests or views.
- Do not delete tests or weaken assertions to make a suite pass.
- Do not "improve" copy, styling or layout that the task did not request.

## 15. No hallucination

- Report only what a command in this session actually printed. Never invent
  output, counts, file paths, commit hashes or test results.
- A pass claim needs the raw command output that shows it. If a check was not
  run, say "not run" and name the command.
- Do not call a phase, task or acceptance criterion complete based on a plan,
  a summary, a previous session's memory or a passing subset of tests.
- If an expected command fails or a file is missing, report the exact failure.
  Never weaken assertions, delete tests or hide errors to make a check pass.

## 16. Loop until green

- For the Delivery Pipeline mission, `.AI/GOAL.md` holds the mission and
  criteria. `.AI/DELIVERY_ACCEPTANCE.json` holds the machine-checkable list.
- Run `node scripts/check-goal.mjs` (or with `--phase <n>` / `--id C1,C2`).
  Each criterion runs its command, prints RAW output and PASS/FAIL.
- Keep looping plan → run → verify → fix until every non-deferred criterion
  shows PASS with raw evidence. A summary is never evidence.
- Known deferred failures must stay deferred: never fix
  `tests/unit/inventory.test.js:658` or `tests/unit/shop-hours.test.js:1621`
  as part of this mission.
- For the full-suite gate C13 the ONLY accepted result is `fail 2` with exactly
  those two failing test locations. Any other failure count or identity is a
  BLOCKER: stop and report it.
