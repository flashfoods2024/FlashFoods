# FlashFoods — Agent Entry Point

Any AI coding agent working in this repository starts here.

1. **Read** `.AI/Rules.md`, then `.AI/Status.md`.
2. **Follow** `.AI/Orchestrator.md` — it defines the full task lifecycle, gates and cleanup.
3. **Navigate** with the graph: `graphify query "<question>"`, `graphify explain "<node>"`,
   `graphify path "A" "B"`; see `.AI/Graphify/README.md`.
4. **Work** in `Build/` (temporary; create only the files the task needs).
5. **Learn** from `.AI/Architecture.md`, `.AI/Business Rules.md`, `.AI/Security.md`,
   `.AI/Testing.md` and `.AI/Reference/*`.

Non-negotiables: the source code is the truth; preserve pre-existing user changes; never
commit or push unless asked; never weaken tests or security; do not rebuild the graph
during implementation — update it once at the end.

Skill entry point (for agents that support skills): `/skill:graphify` for graph queries;
the compact context lives at `.AI/Graphify/AI_CONTEXT.md`.
