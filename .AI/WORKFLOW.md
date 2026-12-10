# WORKFLOW (compat pointer)

Canonical: `.AI/Orchestrator.md` (stages 0 Initialize → 1 Plan → 2 Investigate →
3 Implement → 4 Test → 5 Completion gate → 6 Permanent memory → 7 Graphify →
8 Clean Build), tool-assisted by `node scripts/orchestrator.mjs`
(`init status scan plan run verify history report resume`).

Completion requires: acceptance criteria met and verified, relevant tests run
with counts recorded, auth checked on changed surfaces, `git diff` reviewed,
limitations documented honestly. Never commit/push without explicit authorization.
