# Reference — Billing (custom invoice templates)

> Verified 2026-11-03 from `utils/invoice/*`, `models/Invoice*.js`, `routes/billing.js`
> and the F10–F16 execution record (`.AI/Reports/Archive/billing-template/`).

## 1. What it is

Vendors upload their own invoice PDF design; the system overlays authoritative order data
onto it and issues an immutable invoice when an order is picked up. Billing is an ordinary
FlashFoods feature — its knowledge lives here, not in a separate documentation tree.

## 2. Data model

| Model | Purpose |
|---|---|
| `InvoiceTemplate` | one per shop (`shop` unique); `versions[]` with `status: uploaded → configured → previewed → active → superseded → archived`, `mapping`, `sha256`, `originalFileKey`, `archivedAt` |
| `Invoice` | one per order (`order` unique); `number` unique, `snapshot`, `storageKey`, `outputSha256`, `events[]`; pre-save/update hooks enforce immutability |
| `InvoiceCounter` | one per shop; atomic `$inc` on `seq` for shop-scoped numbering |

Storage keys: `templates/<shop>/<templateId>/…`, `previews/<shop>/<templateId>/…`,
`invoices/<shop>/<invoiceId>/…`, under `BILLING_STORAGE_DIR` (default `./storage`,
gitignored, outside `public/`).

## 3. Pipeline

```
upload (10 MB, %PDF-, parse, unencrypted, page/rotation checks)
 → preview (pdf.js canvas) → place fields + item table → save mapping
 → sample render → activate
 …
 pickup completion (QR or OTP)
 → ensureInvoiceForOrder
     eligibility: completed + collected + payment evidence + payable + active template
     → allocateInvoiceNumber (atomic, shop-scoped)
     → buildInvoiceData + snapshot (paise reconciliation, fail closed)
     → generateInvoicePdf (pdf-lib + Roboto overlay, continuation pages)
     → putFile → Invoice document (idempotent; duplicate key returns winner)
```

Issuance is **best effort** after the pickup write (`issueInvoiceBestEffort` in
`routes/vendor.js`); a failure is logged (`[billing] invoice not issued: <reason>`) and
never blocks the pickup response.

## 4. Module map

| Module | Responsibility |
|---|---|
| `utils/invoice/template-service.js` | version lifecycle, `resolveActiveTemplate`, card state, reset, dedupe |
| `utils/invoice/mapping.js` | mapping schema validation, field labels, available room, row line capacity |
| `utils/invoice/invoice-data.js` | authoritative invoice data from the order |
| `utils/invoice/invoice-snapshot.js` | canonical snapshot, suffix style, reconciliation |
| `utils/invoice/invoice-number.js` | atomic shop-scoped numbering |
| `utils/invoice/invoice-generator.js` | PDF overlay rendering, continuation pages, diagnostics |
| `utils/invoice/invoice-resolver.js` | eligibility + idempotent issuance |
| `utils/invoice/storage.js` | private file storage seam (`putFile`/`getFile`/`fileExists`/`fileStatus`) |
| `utils/invoice/header-measure.js` | measures template header x-positions → column config |
| `utils/invoice/pdf-validate.js`, `canonical.js`, `format.js` | validation, hashing, formatting |
| `public/js/billing-template-editor.js` | browser editor (preview, fields, table, columns) |
| `routes/billing.js` | vendor template routes incl. `measure-headers`, reset |
| `middleware/billingUpload.js` | dedicated invoice-PDF upload |

## 5. Invariants

1. Issued invoices are **immutable**: no renumbering, re-rendering or overwriting. A stored
   invoice whose PDF is missing is reported (`invoice_file_missing`), never regenerated.
2. Numbering is atomic and shop-scoped; one invoice per order.
3. Money fields are never truncated and the font is never shrunk to fit — an overflow is
   rejected with a named field.
4. `taxMode: "none"` by default: no tax values are fabricated; tax fields are skipped and
   the payable total excludes tax.
5. No active/usable template ⇒ the default order bill (`views/orders/show.ejs`) is used and
   the download action appears only when an `Invoice` exists.
6. Reset Template archives referenced revisions (PDF intact) and removes unreferenced ones;
   it never touches `Invoice` records, numbers or `InvoiceCounter`.

## 6. Resolver semantics (F13)

`resolveActiveTemplate(shop)` returns `{ ok, version, reason }` and distinguishes:
`no_template`, `no_active_pointer`, `version_superseded`, `mapping_missing`,
`template_file_missing`, `template_unreadable`. The vendor card and the download route use
the same function, so the UI cannot claim "Active" for an unusable version.

## 7. Known limitations

- Continuation-page totals are drawn without printed labels (the master's labels are static
  page-1 text).
- Frozen active mappings do not gain new columns/serial numbers automatically; a new
  template version or re-created mapping is required.
- No bulk backfill: issuance is lazy on completion/download.
- Local-disk storage requires `BILLING_STORAGE_DIR` to be persistent and shared; an
  object-storage adapter is not implemented (the `storage.js` seam is ready).
- Production root cause for F13 remains unproven; `scripts/diagnose-production-billing.mjs`
  is the read-only diagnostic to run against production.

## 8. Failure messages operators will see

| Message | Meaning |
|---|---|
| "This canteen has not enabled custom invoices." | no usable active template (see §6 reasons) |
| "The invoice file could not be read." | `Invoice` exists but its PDF is missing/unreadable |
| "A value is too long for its field…" | named field overflow; widen the box or add lines |
