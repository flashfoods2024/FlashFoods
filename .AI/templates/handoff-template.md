# Handoff: <title>

- Plan: `.AI/plans/active/<plan-id>.md`
- Task: `<T-YYYYMMDD-NN>` (pending → in-progress)
- Started: <ISO date>

## For the executing agent

1. Read root `AGENTS.md`, then `.AI/README.md` and the mapped docs.
2. Implement the plan's tasks in order; keep diffs minimal.
3. Run focused tests, then `node scripts/orchestrator.mjs verify --check-only`.
4. Record evidence below; do not claim unverified completion.

## Briefing (what the planner found)

- Affected components: ...
- Watch out for: ...

## Checkpoints

- [ ] task implementation
- [ ] focused tests pass
- [ ] verification recorded

## Evidence log

- ...
