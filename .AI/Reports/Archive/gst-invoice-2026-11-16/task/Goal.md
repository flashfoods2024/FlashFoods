# Goal — GST-inclusive invoice breakdown (2026-11-16)

## Request (verbatim, abbreviated)

Fix the GST/invoice pipeline so a GST-inclusive order total produces a 5% breakdown (CGST
2.5% + SGST 2.5%) in the vendor's already-mapped PDF fields. Subtotal must show the taxable
value, Total must stay the order amount, and the components must reconcile to the paisa.
Templates must not need remapping.

## Problem

`buildTax` only ran for `taxMode: "inclusive_breakdown"` with declared rates, but every saved
mapping defaults to `taxMode: "none"` and the editor has no tax control. The mapped CGST/SGST
fields therefore render blank, and the mapped Subtotal prints the food subtotal rather than the
taxable value.

## Desired outcome

- Fixed 5% inclusive GST calculated from the persisted order total.
- CGST/SGST populated whenever the template maps them, with no remapping.
- Subtotal prints the taxable value when tax applies.
- Exact reconciliation: `taxable + CGST + SGST === total` to the paisa.
- Order totals, snapshots of issued invoices, numbering, storage and PDF engine unchanged.

## In scope

- `utils/invoice/invoice-data.js` (one authoritative calculation).
- `utils/invoice/invoice-generator.js` (Subtotal source).
- Focused GST data/render tests; canonical documentation; one Graphify update.

## Out of scope

- Schema, migration, dependency, payment, order lifecycle, template editor or PDF engine change.
- Rewriting or reissuing historical invoices.

## Acceptance criteria

1. ₹790 → Subtotal ₹752.38, CGST ₹18.81, SGST ₹18.81, Total ₹790.00.
2. ₹355 reconciles exactly.
3. Every payable from 1 to 500 paise satisfies `taxable + CGST + SGST === payable`.
4. Zero/invalid totals fail closed with `invalid_payable`.
5. Templates without CGST/SGST fields keep blank tax values.
6. Rendered PDF text contains the three amounts.
7. Full `npm test`, invoice-view E2E and focused suites pass; pre-existing E2E failure reported.
