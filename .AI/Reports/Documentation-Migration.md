# Documentation Migration Manifest

> One-time audit record of the 2026-11-03 documentation consolidation. This file is
> **evidence, not instructions**; future agents do not need to load it for normal tasks.

- Date: **2026-11-03**
- Base revision: `7ce7d00a284ec5834e2d158561c9bc6201b4c967`
- Markdown documents tracked at HEAD: **74**
- Plus 2 untracked context docs produced by the graphify session (moved into `.AI/Graphify/`).
- Actions: **41 moved**, **31 removed after consolidation**, **2 retained in place**.
- Nothing was deleted before its content was either moved verbatim or summarised in `.AI/`. Every removed file is recoverable from Git at the base revision.

## 1. Documents moved (verbatim, no content change)

| Original path | Final destination | Reason |
|---|---|---|
| `.ai/CODE_REVIEW_TEMPLATE.md` | `.AI/Reports/Archive/ai/CODE_REVIEW_TEMPLATE.md` | Historical agent control/plan/evidence; preserved verbatim, never active instructions. |
| `.ai/COMMON_PATTERNS.md` | `.AI/Reference/Patterns.md` | Reusable route/handler patterns; moved verbatim, still accurate. |
| `.ai/DEPENDENCY_GRAPH.md` | `.AI/Reports/Archive/ai/DEPENDENCY_GRAPH.md` | Historical agent control/plan/evidence; preserved verbatim, never active instructions. |
| `.ai/F08_ANALYSIS.md` | `.AI/Reports/Archive/ai/F08_ANALYSIS.md` | Historical agent control/plan/evidence; preserved verbatim, never active instructions. |
| `.ai/UI_STANDARD.md` | `.AI/Reference/UI_Standard.md` | Permanent student-portal UI standard; moved verbatim, still active. |
| `.ai/VALIDATION_CHECKLIST.md` | `.AI/Reports/Archive/ai/VALIDATION_CHECKLIST.md` | Historical agent control/plan/evidence; preserved verbatim, never active instructions. |
| `.ai/bug_fix.md` | `.AI/Reports/Archive/ai/bug_fix.md` | Historical agent control/plan/evidence; preserved verbatim, never active instructions. |
| `.ai/git.md` | `.AI/Reports/Archive/ai/git.md` | Historical agent control/plan/evidence; preserved verbatim, never active instructions. |
| `.ai/goal.md` | `.AI/Reports/Archive/ai/goal.md` | Historical agent control/plan/evidence; preserved verbatim, never active instructions. |
| `.ai/permissions.md` | `.AI/Reports/Archive/ai/permissions.md` | Historical agent control/plan/evidence; preserved verbatim, never active instructions. |
| `.ai/roadmap.md` | `.AI/Reports/Archive/ai/roadmap.md` | Historical agent control/plan/evidence; preserved verbatim, never active instructions. |
| `.ai/test-reports/RUN-2026-10-02-2112.md` | `.AI/Reports/Archive/ai/test-reports/RUN-2026-10-02-2112.md` | Historical agent control/plan/evidence; preserved verbatim, never active instructions. |
| `.ai/test.md` | `.AI/Reports/Archive/ai/test.md` | Historical agent control/plan/evidence; preserved verbatim, never active instructions. |
| `OMNIRUSH_PROJECT_CONTEXT.md` | `.AI/Reports/Archive/root-reports/OMNIRUSH_PROJECT_CONTEXT.md` | Investigation/reference report; preserved verbatim as evidence only. |
| `REPORT_BILLING_FINAL_AUDIT.md` | `.AI/Reports/Archive/root-reports/REPORT_BILLING_FINAL_AUDIT.md` | Investigation/reference report; preserved verbatim as evidence only. |
| `REPORT_BILLING_TEMPLATE.md` | `.AI/Reports/Archive/root-reports/REPORT_BILLING_TEMPLATE.md` | Investigation/reference report; preserved verbatim as evidence only. |
| `REPORT_F17_TABLE_BUILDER_INVESTIGATION.md` | `.AI/Reports/Archive/root-reports/REPORT_F17_TABLE_BUILDER_INVESTIGATION.md` | Investigation/reference report; preserved verbatim as evidence only. |
| `REPORT_F19_EDITOR_FUNCTIONALITY_AUDIT.md` | `.AI/Reports/Archive/root-reports/REPORT_F19_EDITOR_FUNCTIONALITY_AUDIT.md` | Investigation/reference report; preserved verbatim as evidence only. |
| `billing-template/00_PRODUCT_CONTRACT.md` | `.AI/Reports/Archive/billing-template/00_PRODUCT_CONTRACT.md` | Billing spec/execution record; preserved verbatim. Durable knowledge summarised in `.AI/Reference/Billing.md`. |
| `billing-template/01_CODEBASE_AUDIT.md` | `.AI/Reports/Archive/billing-template/01_CODEBASE_AUDIT.md` | Billing spec/execution record; preserved verbatim. Durable knowledge summarised in `.AI/Reference/Billing.md`. |
| `billing-template/02_SYSTEM_ARCHITECTURE.md` | `.AI/Reports/Archive/billing-template/02_SYSTEM_ARCHITECTURE.md` | Billing spec/execution record; preserved verbatim. Durable knowledge summarised in `.AI/Reference/Billing.md`. |
| `billing-template/03_VENDOR_UPLOAD_WORKFLOW.md` | `.AI/Reports/Archive/billing-template/03_VENDOR_UPLOAD_WORKFLOW.md` | Billing spec/execution record; preserved verbatim. Durable knowledge summarised in `.AI/Reference/Billing.md`. |
| `billing-template/04_PDF_TEMPLATE_ENGINE.md` | `.AI/Reports/Archive/billing-template/04_PDF_TEMPLATE_ENGINE.md` | Billing spec/execution record; preserved verbatim. Durable knowledge summarised in `.AI/Reference/Billing.md`. |
| `billing-template/05_INVOICE_DATA_AND_GENERATION.md` | `.AI/Reports/Archive/billing-template/05_INVOICE_DATA_AND_GENERATION.md` | Billing spec/execution record; preserved verbatim. Durable knowledge summarised in `.AI/Reference/Billing.md`. |
| `billing-template/06_STORAGE_SECURITY_AND_INTEGRATION.md` | `.AI/Reports/Archive/billing-template/06_STORAGE_SECURITY_AND_INTEGRATION.md` | Billing spec/execution record; preserved verbatim. Durable knowledge summarised in `.AI/Reference/Billing.md`. |
| `billing-template/07_TESTING_AND_ACCEPTANCE.md` | `.AI/Reports/Archive/billing-template/07_TESTING_AND_ACCEPTANCE.md` | Billing spec/execution record; preserved verbatim. Durable knowledge summarised in `.AI/Reference/Billing.md`. |
| `billing-template/08_IMPLEMENTATION_PHASES.md` | `.AI/Reports/Archive/billing-template/08_IMPLEMENTATION_PHASES.md` | Billing spec/execution record; preserved verbatim. Durable knowledge summarised in `.AI/Reference/Billing.md`. |
| `billing-template/EXECUTION_LOG.md` | `.AI/Reports/Archive/billing-template/EXECUTION_LOG.md` | Billing spec/execution record; preserved verbatim. Durable knowledge summarised in `.AI/Reference/Billing.md`. |
| `billing-template/README.md` | `.AI/Reports/Archive/billing-template/README.md` | Billing spec/execution record; preserved verbatim. Durable knowledge summarised in `.AI/Reference/Billing.md`. |
| `billing-template/TRIGGER_PROMPT.md` | `.AI/Reports/Archive/billing-template/TRIGGER_PROMPT.md` | Billing spec/execution record; preserved verbatim. Durable knowledge summarised in `.AI/Reference/Billing.md`. |
| `md/CODEBASE_CLEANUP_PLAN.md` | `.AI/Reports/Archive/md/CODEBASE_CLEANUP_PLAN.md` | Historical report/plan; preserved verbatim as evidence only. |
| `md/CODEBASE_REVIEW.md` | `.AI/Reports/Archive/md/CODEBASE_REVIEW.md` | Historical report/plan; preserved verbatim as evidence only. |
| `md/INCIDENT_REPORT.md` | `.AI/Reports/Archive/md/INCIDENT_REPORT.md` | Historical report/plan; preserved verbatim as evidence only. |
| `md/MIGRATION_ASSESSMENT.md` | `.AI/Reports/Archive/md/MIGRATION_ASSESSMENT.md` | Historical report/plan; preserved verbatim as evidence only. |
| `md/OMNIRUSH_PROJECT_CONTEXT.md` | `.AI/Reports/Archive/md/OMNIRUSH_PROJECT_CONTEXT.md` | Historical report/plan; preserved verbatim as evidence only. |
| `md/REACT_MIGRATION_REPORT.md` | `.AI/Reports/Archive/md/REACT_MIGRATION_REPORT.md` | Historical report/plan; preserved verbatim as evidence only. |
| `md/ROUTE_MIGRATION_REPORT.md` | `.AI/Reports/Archive/md/ROUTE_MIGRATION_REPORT.md` | Historical report/plan; preserved verbatim as evidence only. |
| `md/STAGE0_EXECUTION_PLAN.md` | `.AI/Reports/Archive/md/STAGE0_EXECUTION_PLAN.md` | Historical report/plan; preserved verbatim as evidence only. |
| `md/STAGE0_HARDENING_PLAN.md` | `.AI/Reports/Archive/md/STAGE0_HARDENING_PLAN.md` | Historical report/plan; preserved verbatim as evidence only. |
| `md/STAGE0_PLAN.md` | `.AI/Reports/Archive/md/STAGE0_PLAN.md` | Historical report/plan; preserved verbatim as evidence only. |
| `md/report.md` | `.AI/Reports/Archive/md/report.md` | Historical report/plan; preserved verbatim as evidence only. |

## 2. Documents removed after consolidation

| Original path | Action | Reason |
|---|---|---|
| `.ai/ARCHITECTURE.md` | Removed | Superseded by the rewritten `.AI/` document of the same purpose; content verified before removal. Recoverable at `7ce7d00`. |
| `.ai/BUSINESS_RULES.md` | Removed | Superseded by the rewritten `.AI/` document of the same purpose; content verified before removal. Recoverable at `7ce7d00`. |
| `.ai/HISTORY.md` | Removed | Superseded by the rewritten `.AI/` document of the same purpose; content verified before removal. Recoverable at `7ce7d00`. |
| `.ai/ORCHESTRATOR.md` | Removed | Superseded by the rewritten `.AI/` document of the same purpose; content verified before removal. Recoverable at `7ce7d00`. |
| `.ai/STATUS.md` | Removed | Superseded by the rewritten `.AI/` document of the same purpose; content verified before removal. Recoverable at `7ce7d00`. |
| `.ai/rules.md` | Removed | Superseded by the rewritten `.AI/` document of the same purpose; content verified before removal. Recoverable at `7ce7d00`. |
| `docs/ARCHITECTURE.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/BUG_REPORT.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/BUSINESS_RULES.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/DEPENDENCY_GRAPH.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/ENGINEERING_AUDIT.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/KNOWN_ISSUES.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/MODEL_MAP.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/PAYMENT_FLOW.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/PERMISSIONS.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/README.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/ROUTE_MAP.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/SOCKET_EVENTS.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/STABILIZATION_PLAN.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/STATUS.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/SYSTEM_MAP.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/TECH_DEBT.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/TESTING.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/archive/BUG_REPORT.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/archive/QA_REPORT.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/archive/REGRESSION_REPORT.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/archive/SECURITY_REPORT.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/archive/STAGE0_STATUS.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/archive/STAGE1_ROADMAP.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/payment-architecture-V1.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |
| `docs/pilot bugs.md` | Removed | Consolidated into `.AI/` (Architecture / Business Rules / Security / Testing / Reference / History) or obsolete and superseded; verified against source before removal. Recoverable at `7ce7d00`. |

## 3. Documents intentionally retained outside `.AI/`

| Path | Reason |
|---|---|
| `README.md` | Canonical onboarding README; expanded, not moved. |
| `assets/fonts/Roboto/NOTICE.md` | Font licence/attribution required for compliance. |
| `1001fonts-transcity-eula.txt` | Third-party font licence (not Markdown; retained). |
| `test-results/**/error-context.md` | Generated Playwright artefact (gitignored); not documentation. |

## 4. Documents created by this transformation

| Path | Purpose |
|---|---|
| `.AI/Rules.md` | Permanent engineering constraints. |
| `.AI/Architecture.md` | Verified architecture, mounts, lifecycle, constraints. |
| `.AI/Business Rules.md` | Implemented business behaviour, verified against source. |
| `.AI/Security.md` | Existing protections and documented gaps. |
| `.AI/Testing.md` | Frameworks, commands, gates, destructive surfaces. |
| `.AI/Status.md` | Current state, in-flight work, open issues, priorities. |
| `.AI/History.md` | Consolidated decisions, incidents, migrations and lessons. |
| `.AI/Orchestrator.md` | Task lifecycle, gates, memory updates, graph policy, cleanup. |
| `.AI/Reference/Payments.md` | Gateway flows, credentials, idempotency. |
| `.AI/Reference/Billing.md` | Invoice templates, pipeline, invariants, limitations. |
| `.AI/Reference/Inventory.md` | Reservation lifecycle, concurrency, status. |
| `.AI/Reference/Notifications.md` | Socket.IO, FCM, PWA. |
| `.AI/Reference/Database.md` | Models, relationships, integrity rules. |
| `.AI/Reference/API.md` | Route map with guard chains. |
| `.AI/Reference/Operations.md` | Commands, env var names, deployment, destructive ops. |
| `.AI/Graphify/README.md` | Authoritative graph location, usage, update and validation. |
| `.AI/Graphify/AI_CONTEXT.md` | Graph-derived compact context (was `docs/AI_CONTEXT.md`, untracked). |
| `.AI/Graphify/AI_CONTEXT_INDEX.md` | Routing index (was `docs/AI_CONTEXT_INDEX.md`, untracked). |
| `AGENTS.md` | Cross-agent entry point into `.AI/`. |
| `.graphifyignore` | Excludes Build/archive/caches/vendors/secrets from the corpus. |
| `Build/.gitkeep` | Keeps the temporary task workspace present when empty. |

## 5. Knowledge extraction map (where the old content went)

| Topic | Old sources | New home |
|---|---|---|
| Architecture, mounts, stack | `.ai/ARCHITECTURE.md`, `docs/ARCHITECTURE.md`, `docs/SYSTEM_MAP.md`, `OMNIRUSH_PROJECT_CONTEXT.md` | `.AI/Architecture.md` |
| Product behaviour | `.ai/BUSINESS_RULES.md`, `docs/BUSINESS_RULES.md`, `docs/PERMISSIONS.md` | `.AI/Business Rules.md` |
| Security | `docs/KNOWN_ISSUES.md`, `docs/archive/SECURITY_REPORT.md`, `.ai/permissions.md` | `.AI/Security.md` |
| Testing | `docs/TESTING.md`, `.ai/test.md`, `.ai/test-reports/*`, `docs/archive/QA_REPORT.md` | `.AI/Testing.md` |
| Workflow + agent rules | `.ai/ORCHESTRATOR.md`, `.ai/rules.md`, `.ai/git.md`, `.ai/bug_fix.md`, `.ai/CODE_REVIEW_TEMPLATE.md`, `.ai/VALIDATION_CHECKLIST.md` | `.AI/Orchestrator.md`, `.AI/Rules.md` |
| Current state | `.ai/STATUS.md`, `docs/STATUS.md` | `.AI/Status.md` |
| History | `.ai/HISTORY.md`, `billing-template/EXECUTION_LOG.md`, `md/*`, `REPORT_*` | `.AI/History.md` (+ verbatim archive) |
| Payments | `docs/PAYMENT_FLOW.md`, `docs/payment-architecture-V1.md` | `.AI/Reference/Payments.md` |
| Billing | `billing-template/*`, `REPORT_BILLING_*`, `REPORT_F17*`, `REPORT_F19*` | `.AI/Reference/Billing.md` (+ verbatim archive) |
| Inventory | (uncommitted module + `docs/AI_CONTEXT.md` §8K) | `.AI/Reference/Inventory.md` |
| Notifications/PWA | `docs/SOCKET_EVENTS.md`, `.ai/ARCHITECTURE.md` | `.AI/Reference/Notifications.md` |
| Database | `docs/MODEL_MAP.md`, `docs/DEPENDENCY_GRAPH.md` | `.AI/Reference/Database.md` |
| Routes/API | `docs/ROUTE_MAP.md`, `md/ROUTE_MIGRATION_REPORT.md` | `.AI/Reference/API.md` |
| UI standard | `.ai/UI_STANDARD.md`, `.ai/F08_ANALYSIS.md` | `.AI/Reference/UI_Standard.md` (+ archived analysis) |
| Patterns | `.ai/COMMON_PATTERNS.md` | `.AI/Reference/Patterns.md` |
| Operations | `package.json`, `.env.example`, execution logs | `.AI/Reference/Operations.md` |

## 6. Verification

| Check | Result |
|---|---|
| Every moved file still exists at its destination | verified (`find .AI -type f`) |
| No competing `.ai/` directory remains | verified (removed) |
| No `docs/` tree remains | verified (removed) |
| Application code untouched | verified via `git status` (only pre-existing modifications remain) |
| Unit suite after migration | `npm test` → 413 passed / 0 failed |
| Secrets in migrated documents | none copied; env names only |
| Graph preserved, not rebuilt | `graphify-out/graph.json` unchanged (1,275 nodes / 3,354 links) |

> Report merge note: `REACT_MIGRATION_REPORT.md` and `ROUTE_MIGRATION_REPORT.md` are two
> copies of the same route inventory; both were preserved verbatim and the durable route
> contract was summarised in `.AI/Reference/API.md`. Neither is an active instruction.

