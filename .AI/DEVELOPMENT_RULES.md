# DEVELOPMENT_RULES (compat pointer)

Canonical: `.AI/Rules.md` (§§3–9: architecture, coding, naming, security,
database, regression prevention). Security details: `.AI/Security.md`.
Test gates: `.AI/Testing.md`. Workflow: `.AI/Orchestrator.md`.

Non-negotiable subset: no client-trusted prices/ownership/payment state;
per-object authorization; money in integer paise; atomic conditional updates
for money/pickup state; issued invoices immutable; every behaviour change
ships with a test; never claim a pass without running it.
