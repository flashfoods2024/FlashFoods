# DECISIONS (compat pointer)

Canonical: `.AI/History.md` (dated entries: what was done, why, lessons) and
full originals in `.AI/Reports/Archive/`. History is evidence only — active
behaviour lives in `Architecture.md`, `Business Rules.md`, `Rules.md`.

Record new architecture/business-logic decisions in `History.md` (dated entry
with reason + rejected alternative) after the change is verified, and surface
them via `node scripts/orchestrator.mjs report`.
