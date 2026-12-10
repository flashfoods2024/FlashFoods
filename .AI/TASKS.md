# TASKS (compat pointer)

Live registry — run `node scripts/orchestrator.mjs status` (task files live in
`.AI/tasks/{pending,in-progress,completed}/`, plans in `.AI/plans/active/`).
Context on in-flight work: `.AI/Status.md` §4.

Do not treat this file as the registry; it would go stale. Update task state
through the orchestrator (`plan` / `run` / `resume`), which timestamps
`.AI/state/orchestrator-state.json` and `.AI/state/execution-history.json`.
