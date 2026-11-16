# Task Tracker — vendor-controlled bill generation

Status: **implementation complete; verification recorded below.**

| # | Step | State | Evidence |
|---|---|---|---|
| 1 | Read orchestrator, rules, status, architecture, business rules, security, testing, history, billing reference | done | `.AI/*`, `AGENTS.md` |
| 2 | Re-read forensic diagnosis and approved plan | done | `../FLASHFOODS_BILLING_SYSTEM_FORENSIC_DIAGNOSIS.md` §14–15 |
| 3 | Inspect Git state and preserve pre-existing work | done | `main` at `bd76d43`; Build docs + archived payment task preserved |
| 4 | Graphify navigation for billing modules | done | diagnosis queries; source re-validated during edits |
| 5 | Add read-only resolver path (`allowCreate: false`) | done | `utils/invoice/invoice-resolver.js` |
| 6 | Make student invoice route read-only with `invoice_not_issued` | done | `routes/orders.js` |
| 7 | Add completed-only bill disclosure to Completed Orders | done | `views/vendor/completed-orders.ejs`, `public/styles.css` |
| 8 | Add bill action to completed order details | done | `views/vendor/order-details.ejs` |
| 9 | Add `?download=1` attachment parity to vendor route | done | `routes/billing.js` |
| 10 | Add route authorization/eligibility/idempotency/concurrency tests | done | `tests/unit/billing-access.test.js` 12/12 |
| 11 | Add completed-only render + mobile/desktop interaction tests | done | `tests/unit/vendor-completed-orders.test.js` 20/20 |
| 12 | Add vendor E2E bill download; extend billing E2E | done | `tests/e2e/view-invoice.spec.js` (4/4); `billing-template.spec.js` step 10a |
| 13 | Run focused baseline + expanded billing/order suites | done | 94/94 across seven files |
| 14 | Run full unit suite | done | `npm test` → 664/664 pass |
| 15 | Run Playwright invoice-view suite | done | 4/4 pass, including new vendor bill test |
| 16 | Run Playwright billing suite; compare with clean HEAD | done | fails at editor step 458 on both; pre-existing, unrelated |
| 17 | `node --check` changed server files; `git diff --check` | done | both clean |
| 18 | Update canonical documentation | done | `.AI/Business Rules.md`, `Security.md`, `Testing.md`, `Status.md`, `History.md`, `Reference/Billing.md` |
| 19 | Graphify incremental update | done | `graphify update .` → 1787 nodes, 4668 edges, 98 communities; changed modules present |
| 20 | Final diff review, no commit or push | done | `git status` reviewed |
