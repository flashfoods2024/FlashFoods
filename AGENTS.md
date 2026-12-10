# FlashFoods — Agent Entry Point

Any AI coding agent working in this repository starts here. No specific model,
subscription, CLI, or vendor API is required — only this repo and Node.js.

## 1. Mandatory initialization (in order)

1. Read this file completely.
2. Read `.AI/README.md` (knowledge-base index; maps requested names to canonical files).
3. Read `.AI/PROJECT_CONTEXT.md`, `.AI/Architecture.md`, `.AI/PROJECT_MAP.md`.
4. Read `.AI/DEVELOPMENT_RULES.md` (canonical `Rules.md`), `.AI/WORKFLOW.md` (canonical `Orchestrator.md`), `.AI/BASELINE.md`.
5. Read the current `.AI/TASKS.md` pointer, then run orchestrator `status`.
6. Inspect the active plan (`.AI/plans/active/`) and its task documents before touching code.

Then:

7. Check orchestrator status before beginning work: `node scripts/orchestrator.mjs status`.
8. Use the orchestrator's planning and verification workflow (`plan` → `run` → `verify` → `history`/`report`/`resume`); record task status through it.
9. Follow repository architecture and conventions in `.AI/PROJECT_MAP.md` (routes are controllers, `utils/` services, money in paise, ESM, SSR EJS).
10. Update project documentation after meaningful changes (per `Orchestrator.md` §6 — only what actually changed).
11. Record decisions and implementation evidence (handoff file, `History.md` entry, verification report).
12. Run appropriate verification before declaring completion (`verify`; never claim an unrun pass).

## 2. Task lifecycle (`.AI/Orchestrator.md` governs)

- **Navigate** with the graph: `graphify query "<question>"`, `graphify explain "<node>"`, `graphify path "A" "B"`; see `.AI/Graphify/README.md`.
- **Work** in `Build/` (temporary; create only the files the task needs).
- **Learn** from `.AI/Architecture.md`, `.AI/Business Rules.md`, `.AI/Security.md`, `.AI/Testing.md` and `.AI/Reference/*`.
- Orchestrator reference: `node scripts/orchestrator.mjs --help`. State lives in `.AI/state/`; plans in `.AI/plans/active/`; reports in `.AI/reports/`.

## 3. Non-negotiables

- Do not blindly rewrite existing working components.
- Do not make assumptions about schemas — read the model first.
- Do not modify unrelated modules; do not add dependencies without justification.
- Do not silently change existing business logic.
- Do not claim tests passed without running them; incomplete verification means incomplete task.
- Preserve existing uncommitted user changes; never `reset --hard`, `clean`, or discard work you did not create.
- Do not commit or push without explicit authorization.
- Never weaken tests or security; never expose secrets (`.env` is never read into docs or output).
- Do not rebuild the graph during implementation — update it once at the end.

Skill entry point (for agents that support skills): `/skill:graphify` for graph queries;
the compact context lives at `.AI/Graphify/AI_CONTEXT.md`.
