# Roadmap — payment reliability remediation

| Stage | Scope | Gate |
|---|---|---|
| 0 | Baseline: read rules/status, audit report, trace payment paths, run payment suites | baseline green |
| 1 | Shared confirmation service + gateway seam + structured payment log | unit tests for service outcomes |
| 2 | Webhook hardening (`payment.captured`, `order.paid`, `payment.failed`, payload verification) | webhook tests green |
| 3 | Late-capture recovery/refund + tracked recovery ledger | late-capture tests green |
| 4 | Reconciliation sweep + expiry guard wiring in `server.js` | guard/sweep tests green |
| 5 | `/verify-payment` rewrite (cart-independent, pending vs terminal) | verification tests green |
| 6 | Student status/recovery endpoints + cart & order views | endpoint + structural tests green |
| 7 | Observability, remove credential debug logging | no secret in any log path |
| 8 | Full regression (`npm test`), reports, permanent memory | 633/633 |
| 9 | Operator steps (not performed): Render secret, deploy, Razorpay dashboard registration, test delivery | requires approval |
