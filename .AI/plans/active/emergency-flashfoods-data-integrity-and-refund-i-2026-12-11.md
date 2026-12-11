# Implementation plan: Emergency FlashFoods data integrity and refund investigation

- Plan id: `emergency-flashfoods-data-integrity-and-refund-i-2026-12-11`
- Created: 2026-12-11T12:30:54.424Z
- Status: planned

## Requirement

Emergency FlashFoods data integrity and refund investigation

## Affected components (read-only inspection only)

- Database environment: `.env` connection target, `APP_URL`/`NODE_ENV`, Atlas database name, topology/version (no credentials printed)
- `orders` collection: total/status breakdown, daily-field coverage, newest-order samples (ids + timestamps only, no PII)
- `dailyordercounters` collection: full small-collection dump (shop, businessDate, seq)
- Order `6b1be75b77e0510a00cdf602` (CDF602): state re-confirmation, no modification
- Atlas backup/PITR availability: capability evidence + UI verification path (no restore attempted)

## Findings to establish

1. Exact database + environment localhost uses (connection string never printed).
2. Whether any document deletion is evidenced (counter gaps are NOT evidence — gaps are by design; prod orders lacking numbers are expected pre-deploy).
3. Collection ownership of any anomaly found (orders vs counters vs other).
4. Daily-field coverage across orders.
5. Why new orders show shortId (expected: production build `311ccea` predates the allocator).
6. Refund failure state (already retrieved; re-confirm unchanged).
7. Backup/PITR options available.

## Dependencies

1. Environment identification before collection inspection (establishes data ownership).
2. Coverage/counter inspection before deletion conclusions (prevents false positives).
3. All reads use find/aggregate/count/listCollections/hello/buildInfo only.

## Risks

- Misreading expected states (counter gaps, numberless prod orders) as deletions — guarded by explicit expected-vs-anomaly criteria in each task.
- No production log access from this machine; gateway exception type stays unknown unless the operator supplies the `REFUND ERROR:` line.

## Tasks (read-only; each independently verifiable)

1. [ ] Identify localhost database + environment: DB name, APP_URL/NODE_ENV, topology, server version (acceptance: recorded without exposing connection string; stop if ownership unclear)
2. [ ] Collection inventory: names + estimated counts (acceptance: orders/counters present with plausible counts)
3. [ ] Order coverage: totals by status; count missing `dailyOrderNumber`; distinct `dailyOrderDate`s; newest-order id/timestamp/status sample (acceptance: numbers reconcile; no PII printed)
4. [ ] Counter dump: all `dailyordercounters` docs (acceptance: seq continuity assessed per shop-day; gaps documented as by-design unless contradicted)
5. [ ] Deletion-anomaly check: orders with date-but-no-number, numbers without counter docs, orphaned refs (acceptance: each anomaly classified expected vs suspicious with evidence)
6. [ ] Re-confirm CDF602 state unchanged + shortId explanation (acceptance: state matches prior retrieval; prod-build explanation recorded)
7. [ ] Backup/PITR evidence: replica-set/change-stream capability + Atlas UI verification path + prioritized preserve-records recovery plan (acceptance: no restore attempted, plan written)

## Rollback & safety boundaries

- Zero writes: no inserts/updates/deletes, no migrations, no restores, no gateway calls, no refunds, no code changes, no secrets/PII in output or reports.
- Stop and report if database environment or data ownership cannot be established.



> Planning only. No application code was modified to produce this plan.
