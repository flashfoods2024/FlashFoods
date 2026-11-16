# Task Tracker — GST-inclusive invoice breakdown

Status: **implementation complete; verification recorded.**

| # | Step | State | Evidence |
|---|---|---|---|
| 1 | Read orchestrator, rules, status, business rules, testing, billing reference, Graphify index | done | `.AI/*`, `AGENTS.md` |
| 2 | Graphify-first trace of tax, mapping, renderer and resolver | done | `buildTax`, `buildInvoiceData`, `FIELD_VALUES` |
| 3 | Confirm root cause | done | `taxMode` defaults to `none`; no editor control; Subtotal ignores `taxableBaseText` |
| 4 | Fixed 5% inclusive breakdown in `buildTax` | done | `utils/invoice/invoice-data.js` |
| 5 | Subtotal renders taxable value when tax applies | done | `utils/invoice/invoice-generator.js` |
| 6 | GST data tests (₹790, ₹355, 1–500 paise, zero, no-tax template) | done | `tests/unit/invoice-data.test.js` 13/13 |
| 7 | PDF text test for rendered GST values | done | `tests/unit/invoice-render.test.js` 10/10 |
| 8 | Focused invoice/billing suites | done | 100/100 |
| 9 | Full unit suite | done | `npm test` 671/671 |
| 10 | Invoice-view E2E | done | 4/4 |
| 11 | Billing-template E2E | done | same pre-existing failure at spec line 458 |
| 12 | Canonical documentation | done | Business Rules, Billing reference, Testing, Status, History |
| 13 | Graphify update | done | `graphify update .` → 1790 nodes, 4678 edges, 95 communities |
| 14 | Archive Build docs/report; keep Build clean | done | `.AI/Reports/Archive/gst-invoice-2026-11-16/` |
