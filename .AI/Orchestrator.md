# Orchestrator — Operating Manual

> The control plane for every engineering task on FlashFoods. Any compatible AI coding
> agent should be able to start here and run a task end to end without re-reading the
> repository or rediscovering the architecture.

## 1. The three components

| Component | Role | Lifetime |
|---|---|---|
| `.AI/` | permanent memory: rules, architecture, business rules, security, testing, references, history | forever |
| `Build/` | the **current** task workspace: goal, plan, tracker, findings, decisions | one task |
| `graphify-out/` | structural index of the code (nodes, edges, communities) | regenerated |
| `Build/../.AI/Orchestrator.md` | this manual: governs both | forever |

`.AI/` remembers the project. `Build/` manages the task. This file governs the lifecycle.
Graphify navigates the code; **the source code is still the only proof.**

## 2. Stage 0 — Initialize (every task)

1. Read `.AI/Rules.md` (constraints).
2. Read `.AI/Status.md` (what is true now, what is in flight).
3. Read the relevant section of `.AI/Architecture.md` and `.AI/Business Rules.md`.
4. Grep `.AI/History.md` for related decisions, incidents and failed approaches.
5. Query the graph for the area: `graphify query "<question>"`, then
   `graphify explain "<node>"` / `graphify path "A" "B"`; open only the cited files.
6. Read `.AI/Reference/<area>.md` when the task touches payments, billing, inventory,
   notifications, database or API.
7. Inspect Git state: `git status --porcelain`, current branch, staged/unstaged changes.
   **Preserve every pre-existing modification — they are the user's work.**
8. Check `Build/` for an unfinished task. If `Build/Goal.md` exists and is incomplete,
   resume it rather than starting a new one (see §8).

Do not read every document in full. Do not rescan the repository. Do not trust a
documented fact that you are about to change without opening the source.

## 3. Stage 1 — Create the build plan

Create in `Build/` only what the task needs:

| File | Required when |
|---|---|
| `Goal.md` | always |
| `Roadmap.md` | more than a trivial edit |
| `Implementation Plan.md` | more than one module or any schema/API change |
| `Task Tracker.md` | more than a trivial edit |
| `Test Plan.md` | always (may be three lines) |
| `Findings.md` | discovered behaviour worth keeping |
| `Decision Log.md` | a real choice with alternatives |
| `Reports/` | only if a report is genuinely useful |

`Goal.md` must contain: the request verbatim, the problem, desired outcome, in-scope,
explicitly out-of-scope, and **measurable acceptance criteria**.

A CSS tweak needs `Goal.md` + `Test Plan.md`. A payment or schema change needs all of them.

## 4. Stage 2 — Investigate

- Trace the real execution path (route → middleware → handler → service → model → view).
- Identify the database documents and indexes involved.
- Identify the authorization boundary (role + ownership) for every touched route.
- Find the existing tests that already cover the area; run them for a baseline.
- Determine the **smallest safe change** and the regressions it could cause.
- Record findings; do not invent routes, functions, fields or behaviour.

## 5. Stage 3 — Implement

- Smallest complete change; reuse existing utilities and patterns.
- No unrelated refactors, renames, formatting or dependency additions.
- Server authority preserved; money in paise; atomic conditional updates for state changes.
- Update `Build/Task Tracker.md` at meaningful milestones.
- Record significant choices in `Build/Decision Log.md` with the reason and the rejected
  alternative.

## 6. Stage 4 — Test and validate

Risk-based, not exhaustive:

1. Focused test for the new behaviour (fails before, passes after).
2. The affected unit suites (`npm test` for shared logic; a focused file while iterating).
3. The relevant isolated Playwright suite when a browser flow changed.
4. Authorization checks for every new/changed route.
5. Concurrency check when inventory, slots, refunds or status transitions are involved.
6. `node --check` on changed server files.
7. Desktop/mobile regression check when views or CSS changed.

Never weaken tests. Never claim zero regressions without the run.

## 7. Stage 5 — Completion gate

A task is complete only when **all** hold:

- [ ] Acceptance criteria in `Goal.md` are met and demonstrably verified.
- [ ] Relevant tests pass (recorded command + counts).
- [ ] No unresolved critical regression.
- [ ] Security/authorization checked for changed surfaces.
- [ ] Syntax/build check passed; app boots if startup code changed.
- [ ] `git diff` reviewed; only intended files changed; user's prior work intact.
- [ ] Limitations documented honestly.
- [ ] `Build/` report finalized (if one was required).

If any check fails, stay in the task and fix the cause — do not clean `Build/`.

## 8. Stage 6 — Update permanent memory

Update only what actually changed:

| Change | Document |
|---|---|
| module/dependency/entry point | `.AI/Architecture.md` |
| user-visible rule or workflow | `.AI/Business Rules.md` |
| auth, validation, payment verification | `.AI/Security.md` |
| test commands, suites, gates | `.AI/Testing.md` |
| current state, priorities, blockers | `.AI/Status.md` |
| decision, incident, migration, lesson | `.AI/History.md` |
| durable domain contract | `.AI/Reference/<area>.md` |
| a new permanent constraint | `.AI/Rules.md` |
| workflow change | this file |

Never duplicate a fact across files. `Status.md` = now, `History.md` = what happened and
why, `Architecture.md` = structure, `Business Rules.md` = behaviour, `Rules.md` = how to work.

## 9. Stage 7 — Update Graphify (once, at the end)

After code **and** documentation are final:

```bash
graphify update .            # incremental, no LLM needed
# full rebuild only if the graph is demonstrably wrong:
# graphify update . --force
```

Then validate:

1. `graphify-out/graph.json` loads; node/edge counts are sane.
2. Changed modules appear as nodes with correct `source_file` paths.
3. `graphify-out/GRAPH_REPORT.md` reflects the new build.
4. `graphify-out/graph.html` opens.
5. No `Build/` document, secret, report or cache entered the graph.
6. Record generation date, revision and known graph limitations (see
   `.AI/Graphify/README.md`).

Do **not** regenerate during implementation. Do not rebuild to "check" the policy.

## 10. Stage 8 — Clean Build

Only after Stage 5–7 pass:

1. Confirm every useful finding is in `.AI/` or `Build/Reports/`.
2. Confirm permanent docs reflect the change.
3. Confirm the graph update succeeded (or record why it was skipped).
4. **Move completed implementation and diagnostic reports into `.AI/Reports/Archive/`**.
5. **Remove completed task-specific Markdown documents from `Build/`** (Goal.md, Task Tracker.md,
   Implementation Plan.md, Decision Log.md, Test Plan.md).
6. **Remove confirmed temporary scripts and artifacts from `Build/`** (e.g., `tmp-nav-ui.mjs`).
7. Preserve `Build/.gitkeep` and any explicitly required active resources.
8. Keep `Build/` itself ready for the next task.

If the task is incomplete, tests fail, a blocker remains, or knowledge consolidation is
unfinished: **keep the workspace**. Never delete unfinished work.

## Report retention

Historical reports must not accumulate in `Build/`.
The permanent archive is `.AI/Reports/Archive/`.
Do not impose an arbitrary limit such as retaining only the last three reports.
FlashFoods must preserve its useful historical records.

## No silent deletion

Agents must never delete historical records without first preserving their unique information.
These rules must become part of the actual canonical orchestrator instructions, not merely
suggestions in a task report.

Avoid creating unnecessary new documentation files just to describe these rules.

## 11. Interrupted-task recovery

- `Build/Goal.md` + `Build/Task Tracker.md` are the resume point. Read them first.
- Trust only the tracker's *verified* items; re-run the last recorded check.
- If the tracker and `git status` disagree, the working tree wins — inspect the diff.
- Never assume a step finished because a document says so.

## 12. Failure loop

Reproduce → root cause → smallest correct fix → rerun the failed test → run the
related regression set → verify the original requirement. If the preferred approach is
blocked, design a safer alternative and continue; do not lower acceptance criteria.

## 13. When to stop and ask

Only for: contradictory requirements with no repository evidence, an undefined business
decision, missing credentials/access, destructive or irreversible actions outside
`.AI/Rules.md`, or a scope change the user did not authorize. Never ask the user to pick
the next ordinary coding step, test run or phase.

## 14. Git

- Inspect before staging; stage specific paths.
- Commit only when the user asks, and only after the completion gate passes.
- Never `reset --hard`, `clean`, force-push, or discard files you did not create.
- Never stage `.env`, `storage/`, `graphify-out/`, test artifacts.
- See `.AI/Rules.md` §10.

## 15. Instruction precedence

1. Running source code.
2. `.AI/Rules.md` (including security and honesty constraints).
3. `.AI/Business Rules.md`.
4. `.AI/Architecture.md` / `.AI/Security.md` / `.AI/Reference/*`.
5. `.AI/Status.md`.
6. `.AI/History.md` and `.AI/Reports/Archive/*` — evidence only.

Locked product decisions override older descriptions wherever they appear. Archived
documents are never instructions.

## 16. Autonomous delivery loop

Mission, locked decisions and acceptance criteria live in `.AI/GOAL.md`.
The machine-readable criterion list lives in `.AI/DELIVERY_ACCEPTANCE.json`
(fields: `id`, `description`, `command`, `phase`, `deferred`,
`expectedPassSignal`). Run it with:

```bash
node scripts/check-goal.mjs                 # all non-deferred criteria
node scripts/check-goal.mjs --phase 3       # one phase
node scripts/check-goal.mjs --id C7,C8      # selected criteria
node scripts/check-goal.mjs --list          # show commands, run nothing
```

The checker runs each criterion command, prints its RAW output and a PASS/FAIL
result, and exits non-zero if any selected non-deferred criterion fails. No
criterion may be marked complete from a summary or from a prior session.

Autonomous loop for a future session:

1. Read `.AI/GOAL.md`, `.AI/DELIVERY_ACCEPTANCE.json` and the active plan.
2. Run `node scripts/check-goal.mjs --list` to see pending criteria.
3. For the next failing criterion, plan → run → implement the smallest change
   required by `.AI/GOAL.md`, without touching files outside the phase scope.
4. Re-run that criterion and the related criteria. Paste raw output.
5. When all non-deferred criteria PASS, run the full-suite gate:
   `node scripts/orchestrator.mjs verify --full`. Accept only `fail 2` with
   exactly `tests/unit/inventory.test.js:658` and
   `tests/unit/shop-hours.test.js:1621`; any other failure is a BLOCKER.
6. Record evidence in the handoff file and History; call `report`.
7. Never fix the two deferred overflow failures here. Never claim green
   without the raw output that shows it.
