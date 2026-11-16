# Decision Log — billing diagnosis and implementation

> **Phase 2 (implementation) — 2026-11-16.** The product decisions that were pending in D4–D7
> are now approved and resolved: students keep read-only download; vendors generate from an
> in-card disclosure; Generate Bill creates or reuses; automatic pickup issuance stays. D10 is
> superseded because source did change, so Graphify is updated once at the end.

**D1 — Diagnosis only; no application changes.**
Chosen: read, trace and document. Rejected: fixing the student-generation gap while it was
found. Reason: the brief's Phase 11 coding gate requires explicit approval after the diagnosis.

**D2 — Treat the locked product contract as evidence of intent, the source as evidence of fact.**
Chosen: `00_PRODUCT_CONTRACT.md` + `.AI/History.md` for intention; running code for current
behaviour. Rejected: trusting `.AI/Status.md` alone (it contains at least one stale entry:
F17 is listed as "implementation not started" while the column builder shipped in `93fff74`).

**D3 — Preserve the previous completed Build task instead of overwriting it.**
Chosen: move the payment-reliability task documents (Goal, Tracker, Decision Log, Roadmap,
Implementation Plan, Test Plan) to
`.AI/Reports/Archive/payment-reliability-2026-11-14/`. Rejected: overwriting `Build/Goal.md`
and losing the record; rejected: naming the new files differently, which would break the
orchestrator's Build contract. Its six reports remain in `Build/Reports/` because they do not
collide with this task's report.

**D4 — Keep automatic invoice issuance at pickup.**
Chosen: leave `issueInvoiceBestEffort()` wired to `POST /vendor/verify` and
`POST /vendor/verify-qr`. Rejected: removing it so that a bill exists only after the new button
is clicked. Reason: issuance is already vendor-triggered (the vendor performs the pickup), it is
idempotent, and removing it would delete working functionality and break existing tests. The new
vendor action becomes generate-if-missing/download, not a second engine.

**D5 — The student route should read an issued invoice, never create one.**
Chosen: make `GET /orders/:id/invoice` serve only an existing `Invoice`; if none exists, redirect
with the existing "not available" message. Rejected: deleting the route and the invoice card
(would remove legitimate order-history functionality for invoices already auto-issued and would
break `view-invoice` E2E). Pending confirmation: whether students may keep downloading an invoice
that the vendor already issued. This diagnosis recommends **yes** (download is not generation).

**D6 — Reuse the existing vendor invoice route and PDF engine.**
Chosen: `GET /vendor/orders/:id/invoice` already generates idempotently, is vendor-only and
shop-scoped. Add the missing UI entry point and, at most, `?download=1` attachment support.
Rejected: a new billing engine, new route family, new model, new dependency or a client-side
generator.

**D7 — Completed Orders UI: disclose the action per completed card.**
Chosen (recommended for approval): a `<details>` disclosure inside each `completed` card whose
expanded content holds "Generate Bill / Download Invoice"; the card overlay and existing
`.vendor-order-card__actions` CSS stay. Also add the same action to the completed order details
page, which is where the card already navigates. Rejected: replacing the card grid with a new
accordion UI (unnecessary redesign). Rejected: showing the action on cancelled cards (must never
generate).

**D8 — No new status value, model, schema field or migration.**
Chosen: `Order.status === "completed"` plus the resolver's existing `collectedAt` and payment
evidence checks. Rejected: a new `invoiced` flag or a `billingStatus` field. Reason: the existing
lifecycle and resolver already express eligibility, and the invoice record itself is the
idempotency key.

**D9 — Keep `BILLING_STORAGE_DIR` and the local-file adapter.**
Chosen: no storage change. Rejected: adding an object-storage adapter. Reason: out of scope;
F13's durability risk is operational and already documented.

**D10 — Do not regenerate Graphify.**
Chosen: skip `graphify update .` because no application source changed and the brief forbids
unnecessary regeneration. Rejected: a rebuild to "check" the graph. The stale F17 status line is
recorded as documentation drift for a later documentation update.

## Confirmed facts (as of diagnosis; superseded by Phase 2 where noted)

- One template per **shop** (`InvoiceTemplate.shop` unique), not per vendor user.
- One invoice per **order** (`Invoice.order` unique); numbers are unique and shop-scoped.
- Before Phase 2, students could **generate** an invoice by direct URL on an eligible completed
  order with an active template (`routes/orders.js:1700`). The student route is now read-only.
- Before Phase 2, there was **no vendor UI entry point** to the existing vendor invoice route;
  Completed Orders had no expandable panel and no bill action. The action now exists.
- The PDF engine, template editor, preview, click-to-place mapping, Roboto overlay, continuation
  pages, amount-in-words, reset and private storage are implemented and tested.

## Unknowns

- Whether the product owner wants students to keep downloading **already-issued** invoices.
- Whether "expand" must be an in-page disclosure or the existing order-details page is acceptable.
- Production storage durability / F13 root cause (no production access in this session).
- Whether invoices should be re-issued when automatic pickup issuance failed (current vendor
  route already handles this by generating on demand; no backfill exists).

## Phase 2 — implementation decisions (approved)

**I1 — Read-only resolver flag, not a second lookup.**
Chosen: `ensureInvoiceForOrder(orderId, { allowCreate = true })`; after the existing-invoice
branch, `allowCreate: false` returns `invoice_not_issued`. Rejected: exporting a parallel
`getIssuedInvoiceForOrder` that duplicates the integrity check. Vendor and pickup callers keep
the default, so their behaviour is unchanged.

**I2 — The student route never logs a normal pre-issuance request as an error.**
Chosen: skip `logInvoiceFailure` only for `invoice_not_issued`, still flash the friendly
message and redirect. Rejected: logging every student download attempt before vendor issuance
as `[billing] invoice delivery failed` (false operational alarm).

**I3 — In-card `<details>` disclosure, single action.**
Chosen: `<details>` inside the card's existing `.vendor-order-card__actions` layer, one link to
`/vendor/orders/:id/invoice?download=1`. Rejected: a second parallel button for view vs
download (the route already serves the same bytes; `?download=1` is the useful action) and a
separate billing page.

**I4 — Reuse the existing vendor route and `streamPdf`.**
Chosen: add an optional `disposition` argument and honour `?download=1`. Rejected: a second
download route or header logic in the view.

**I5 — Keep completed-only visibility in EJS, but never rely on it.**
Chosen: render the action only for `order.status === "completed"`; the route still enforces
auth, vendor role, shop scoping and full resolver eligibility. Rejected: querying invoice state
per card to pick the label; the single "Generate / Download Bill" action is accurate in both
states.

**I6 — Test at the route boundary.**
Chosen: a new in-memory HTTP suite mounting `ordersRouter`, `billingRouter` and `vendorRouter`
with real templates/invoices, covering the full access matrix, concurrency and pickup issuance.
Rejected: resolver-only tests, which cannot prove the student route's `allowCreate: false` or
the vendor shop scope.
