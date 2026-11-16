# Goal — vendor-controlled bill generation (2026-11-16)

## Request (verbatim, abbreviated)

Implement the approved changes from
`../FLASHFOODS_BILLING_SYSTEM_FORENSIC_DIAGNOSIS.md`: students may only download
invoices already issued for their own orders; vendors generate bills from the expanded
completed order in Completed Orders; Generate Bill creates when missing and reuses when it
exists; automatic issuance at pickup stays enabled. Preserve the PDF engine, template editor,
storage, numbering, immutability and all existing billing functionality.

## Problem

Students can create an invoice by requesting `GET /orders/:id/invoice`, because the route calls
`ensureInvoiceForOrder` without a read-only option. The vendor invoice route already exists and
is shop-scoped, but no vendor UI reaches it: Completed Orders has no bill action and the order
details completed branch offers "No operational actions".

## Desired outcome

1. Student invoice access is strictly read-only and owner-only.
2. Vendors can expand a completed order and generate or download its bill.
3. Server-side authorization and eligibility remain authoritative; hidden buttons are not a
   control.
4. Issuance stays idempotent, shop-scoped and atomically numbered.
5. Automatic issuance at pickup is unchanged and still best effort.
6. The PDF template/render system is untouched.

## Approved product decisions

1. Students may download invoices already generated for their own orders (read-only).
2. Vendors generate bills from the expanded order inside Completed Orders.
3. Generate Bill generates if missing and reuses an existing invoice.
4. Automatic invoice issuance at pickup remains enabled.

## In scope

- `routes/orders.js`, `utils/invoice/invoice-resolver.js` (read-only option).
- `routes/billing.js` (attachment parity).
- `views/vendor/completed-orders.ejs`, `views/vendor/order-details.ejs`, `public/styles.css`.
- Focused unit, render and Playwright tests; canonical documentation.
- One Graphify incremental update after source and docs are final.

## Out of scope

- PDF engine, template editor, mapping, generator, storage, models or schema changes.
- Payment integrations, order statuses or lifecycle changes.
- Removing automatic issuance; new billing pages or navigation.
- Commit, push, reset, clean or any destructive Git operation.

## Acceptance criteria

1. A student GET on an eligible completed order with no `Invoice` returns the friendly
   "not issued" response and leaves `Invoice.countDocuments` at 0.
2. A student can view/download an existing invoice only for their own order.
3. A vendor GET on their own eligible completed order creates exactly one invoice; repeats
   reuse the same id and number.
4. Cross-shop, non-completed, unpaid/uncollected and template-less orders are refused
   server-side with no invoice written.
5. Concurrent vendor requests produce one invoice and one number.
6. The Completed Orders completed card exposes the bill action inside a disclosure; cancelled
   cards and non-completed details do not.
7. Pickup completion still issues an invoice; a later vendor request reuses it.
8. Existing billing, template, PDF and order tests pass; exact counts recorded.
9. `git diff --check` is clean and no unrelated file changed.
