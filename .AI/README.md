# .AI — Project Knowledge Base

Permanent memory for every agent working on FlashFoods. Source code is always
the truth about *what is*; these docs govern *how you may change it*.

## Start here

1. `Rules.md` — permanent engineering constraints (outranks everything but source).
2. `Status.md` — what is true now: runtime state, working tree, priorities, verification.
3. `Orchestrator.md` — the task lifecycle (stages 0–8). Follow it for every task.
4. `Architecture.md` + `Business Rules.md` + `Security.md` + `Testing.md` — how it is built.
5. `Reference/` — durable domain contracts (API, payments, billing, DB, inventory, …).
6. `History.md` + `Reports/Archive/` — evidence only, never instructions.

## Requested-name → canonical-file map

An external orchestration spec asks for these names. They map to the canonical
files above — read the canonical file, not a duplicate:

| Requested | Canonical |
|---|---|
| `PROJECT_CONTEXT.md` | `Status.md` §1–2 + `Business Rules.md` |
| `ARCHITECTURE.md` | `Architecture.md` |
| `PROJECT_MAP.md` | `PROJECT_MAP.md` (generated) + `Architecture.md` §5 |
| `DEVELOPMENT_RULES.md` | `Rules.md` |
| `WORKFLOW.md` | `Orchestrator.md` |
| `TASKS.md` | live: `node scripts/orchestrator.mjs status`; context: `Status.md` §4 |
| `DECISIONS.md` | `History.md` |
| `BASELINE.md` | `BASELINE.md` + `Status.md` §7 |

## Orchestrator CLI

`node scripts/orchestrator.mjs <command>` — `init status scan plan run verify
history report resume`. State in `state/`, plans in `plans/active/`, task
packages in `tasks/{pending,in-progress,completed}/`, output in
`reports/{scans,implementation,testing,audits}/`, blank forms in `templates/`.
`--help` lists every command. Verification runs only allowlisted project
commands and reports actual results.
