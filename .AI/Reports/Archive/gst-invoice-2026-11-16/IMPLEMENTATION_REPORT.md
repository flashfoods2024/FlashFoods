# GST-inclusive invoice breakdown — implementation report

Date: 2026-11-16 · Base: `bd76d43` (main) plus the uncommitted vendor-billing work · No commit
or push.

## 1. Root cause

Two independent gaps produced blank tax fields:

1. `utils/invoice/invoice-data.js#buildTax` only computed a breakdown when
   `mapping.taxMode === "inclusive_breakdown"`. `public/js/billing-template-editor.js` defaults
   every mapping to `taxMode: "none"` and exposes no tax control, so the vendor's saved template
   never had a tax mode and the CGST/SGST fields rendered `""`.
2. `utils/invoice/invoice-generator.js` mapped `subtotal` to `foodSubtotalText`. The taxable
   base was already computed when a breakdown ran, but the Subtotal field ignored it.

## 2. Files changed and why

| File | Why |
|---|---|
| `utils/invoice/invoice-data.js` | Single authoritative GST calculation: fixed 5% inclusive breakdown in integer paise, applied when the mapping has CGST and/or SGST. |
| `utils/invoice/invoice-generator.js` | Mapped `subtotal` prints `taxableBaseText` when tax applies, falling back to `foodSubtotalText`. |
| `tests/unit/invoice-data.test.js` | ₹790, ₹355, rate override, 1–500 paise reconciliation, zero total, no-tax template. |
| `tests/unit/invoice-render.test.js` | Generated PDF text contains ₹752.38, ₹18.81 twice and ₹790.00. |
| `.AI/Business Rules.md`, `.AI/Reference/Billing.md`, `.AI/Testing.md`, `.AI/Status.md`, `.AI/History.md` | Behaviour, invariants, counts, current state and the dated record. |

No model, schema, migration, dependency, route, authorization, numbering, storage, template
editor, snapshot or PDF-engine change.

## 3. Calculation

```js
// mapping has a cgst or sgst field
taxableBasePaise = Number((BigInt(payablePaise) * 10000n + 5250n) / 10500n); // total / 1.05, half-up
totalTaxPaise    = payablePaise - taxableBasePaise;
cgstPaise        = Math.round(totalTaxPaise / 2);
sgstPaise        = totalTaxPaise - cgstPaise;
```

Guarantees:

- `taxableBasePaise + cgstPaise + sgstPaise === payablePaise` for every positive total.
- `cgstPaise + sgstPaise === totalTaxPaise`; an odd paisa goes to CGST deterministically.
- No subtraction of 1.05 and no floating-point money arithmetic.
- `order.total` and the payable are never modified; no tax is added.

Tax applies from mapped fields, not from a flag: existing saved templates that mapped CGST/SGST
start working without remapping. Templates without those fields keep both values blank and the
Subtotal equal to the food subtotal.

## 4. Template compatibility

- Field identifiers (`cgst`, `sgst`, `subtotal`) and the mapping schema are unchanged.
- No snapshots or issued invoices were rewritten; historical bytes stay identical.
- New invoices freeze the computed values in their snapshot, as with every other total.
- `taxMode` in the snapshot reads `inclusive_breakdown` when the breakdown ran, `none` otherwise.

## 5. Sample invoice for ₹790

| Field | Value |
|---|---:|
| Subtotal (taxable value) | ₹752.38 |
| CGST @ 2.5% | ₹18.81 |
| SGST @ 2.5% | ₹18.81 |
| Total | ₹790.00 |

Verify: 75238 + 1881 + 1881 = 79000 paise.

## 6. Tests executed

| Command | Result |
|---|---|
| `node --test tests/unit/invoice-data.test.js` | 13/13 pass |
| `node --test tests/unit/invoice-render.test.js` | 10/10 pass |
| Focused invoice/billing set (9 files) | 100/100 pass |
| `npm test` | **671/671 pass, 0 fail** |
| `npm run test:e2e:invoice-view` | **4/4 pass** |
| `npm run test:e2e:billing` | Fails at `billing-template.spec.js:458` (`draftVersionId` has no length) before billing; same pre-existing failure reproduced on clean `bd76d43` in the previous task. Unrelated. |

## 7. Unresolved issues / limitations

- With tax applied, Subtotal is the taxable value; a template that also prints discount or
  parcel rows will not add up row-by-row because GST is backed out of the final payable.
- Historical invoices keep their original snapshot (by design); no backfill.
- The billing-template E2E remains blocked by its pre-existing editor assertion.

## 8. Git

Only intended source, test and `.AI` documentation changes are present, alongside the
pre-existing uncommitted vendor-billing work and archive moves. `git diff --check` is clean. No
commit, push, reset, clean or destructive Git operation was performed.
