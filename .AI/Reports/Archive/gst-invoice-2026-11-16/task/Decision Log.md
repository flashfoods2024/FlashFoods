# Decision Log — GST-inclusive invoice breakdown

**D1 — Tie tax computation to mapped fields, not to `taxMode`.**
Chosen: apply the breakdown when `mapping.fields.cgst` or `mapping.fields.sgst` exists.
Rejected: defaulting `taxMode` to `inclusive_breakdown` in the editor or adding a tax control;
that would require vendors to reconfigure saved templates and would not fix existing mappings.

**D2 — Fixed 5% overrides vendor rates.**
Chosen: constants 2.5% + 2.5% in `buildTax`; ignore `cgstRateBp`/`sgstRateBp`.
Rejected: using the old configurable rates, which the product rule retired and no UI sets.

**D3 — Integer paise with deterministic odd-paisa split.**
Chosen: `taxable = round(total / 1.05)` (BigInt, half up), `totalGST = total - taxable`,
`CGST = round(totalGST / 2)`, `SGST = totalGST - CGST`. Rejected: rounding each component from
the taxable base, which can overshoot the total by a paisa.

**D4 — Subtotal fallback keeps old templates intact.**
Chosen: `subtotal` renders `taxableBaseText || foodSubtotalText`. Rejected: renaming or adding
a field, which would break existing mappings.

**D5 — No historical rewrite.**
Chosen: snapshots of issued invoices stay frozen; only new invoices get the breakdown.
Rejected: backfilling or re-rendering existing invoices.
