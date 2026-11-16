# FlashFoods — Billing System Forensic Diagnosis

**Date:** 2026-11-16
**Repository:** `flashfoods` @ `main` (`bd76d43`)
**Nature:** read-only diagnosis. No application source, test, schema or configuration was changed.
**Task gate:** implementation deliberately not started (see §14).

---

## 1. Executive summary

FlashFoods has a **working, vendor-managed PDF overlay billing engine**. A vendor uploads a
clean master invoice PDF, places dynamic fields and item-table columns once with PDF.js
click-to-place, renders a sample, and activates the template. When a pickup completes, the
existing engine allocates an atomic shop-scoped invoice number, builds an immutable snapshot from
persisted order facts, overlays Roboto text and item rows on the vendor's PDF, stores the result
in private storage, and creates one immutable `Invoice` per order. The same engine is idempotent
on every later read: existing invoices are integrity-checked and returned, never re-rendered.

The **new requirement is not a new billing engine**. It is a change of entry points and
permissions:

1. **Students must not generate invoices.** Today they can: `GET /orders/:id/invoice`
   (`routes/orders.js:1675-1755`) calls `ensureInvoiceForOrder(order._id)` at line 1700, which
   **creates and stores an invoice** for any eligible completed order with an active template.
   The student UI only shows the invoice card after an `Invoice` already exists
   (`views/orders/show.ejs:122-131`), but the URL itself generates.
2. **Vendors have no usable bill action.** The correct vendor route already exists
   (`GET /vendor/orders/:id/invoice`, `routes/billing.js:674-712`) and is vendor-authenticated,
   shop-scoped and idempotent, but **no view links to it**. Completed Orders
   (`views/vendor/completed-orders.ejs`) has search, status filters and cards that link to the
   order-details page; neither the card nor `views/vendor/order-details.ejs` offers a bill action,
   and there is no expandable panel.

Everything else the brief asks to preserve is present and tested: upload validation, PDF.js
preview, click-to-place mapping with PDF-coordinate conversion, Roboto dynamic text, multi-item
tables with configurable columns and alignment, wrapping/overflow diagnostics, continuation
pages, amount-in-words, serial numbers, template replacement/reset, private storage and access
control.

The minimal change is therefore: make the student route read-only, add a completed-only vendor
bill action to the Completed Orders interface (expanded card) and the order-details page, and add
authorization regression tests. No model, schema, dependency, PDF-engine or pickup-flow change is
needed.

---

## 2. Method and evidence base

### 2.1 Orchestration followed

Read `AGENTS.md`, `.AI/Orchestrator.md`, `.AI/Rules.md`, `.AI/Status.md`,
`.AI/Reference/Billing.md`, `.AI/Business Rules.md` §11, `.AI/Security.md`, `.AI/Testing.md`,
`.AI/History.md` (billing section, lines 88–112), the archived billing contract and audits, then
the running source.

### 2.2 Graphify used before source exploration

The graph (`graphify-out/graph.json`, 1,777 nodes) confirmed:

- `ensureInvoiceForOrder()` at `utils/invoice/invoice-resolver.js:198`, imported by
  `routes/orders.js:48`, `routes/vendor.js:38` and `routes/billing.js:30`, and called by
  `issueInvoiceBestEffort()` (`routes/vendor.js:57`).
- Call edges to `resolveActiveTemplate`, `allocateInvoiceNumber`, `buildInvoiceData`,
  `generateInvoicePdf`, `putFile`, `buildSnapshot`, `verifyIssuedInvoice`.
- `billing.js` imports the `Invoice` model; `routes/billing.js` is the template controller
  community.

Every Graphify claim used below was validated against the source file and line.

### 2.3 Baseline executed

```text
node --test tests/unit/invoice-flow.test.js tests/unit/invoice-data.test.js \
  tests/unit/invoice-render.test.js tests/unit/invoice-reset.test.js
→ 42 tests, 42 pass, 0 fail (9.7 s)
```

No Playwright suite was run (isolated billing E2E requires the QA harness; it is not destructive,
but it was not necessary for diagnosis). No production or configured database was touched.

### 2.4 Git state

- Branch `main`, HEAD `bd76d43`, upstream `origin/main`, working tree clean at task start.
- No application file changed by this task.
- The previous completed Build task's documents were moved (not deleted) to
  `.AI/Reports/Archive/payment-reliability-2026-11-14/` so the orchestrator-mandated
  `Build/Goal.md` etc. could be created. Its reports remain in `Build/Reports/`.

---

## 3. Original billing system intention

The authoritative record is the locked product contract
`.AI/Reports/Archive/billing-template/00_PRODUCT_CONTRACT.md` (F10, 2026-10-30), with the
execution record in `EXECUTION_LOG.md` and the F14/F16 audit
`.AI/Reports/Archive/root-reports/REPORT_BILLING_FINAL_AUDIT.md`. Current business rules are in
`.AI/Business Rules.md` §11 and `.AI/Reference/Billing.md`.

### 3.1 Locked architecture

- This is a **PDF overlay** system, not an HTML/CSS invoice designer: load the vendor's original
  PDF, draw dynamic content on top, save a **new** PDF. The original is never written to
  (`00_PRODUCT_CONTRACT.md` §2).
- Vendors upload **only a clean master PDF**. Logos, artwork, static text, borders and the PDF's
  own embedded fonts must be preserved byte-for-byte; only dynamic content is added (§2, §3).
- **Roboto is the single font for dynamic content** (Regular/Medium/Bold, bundled with licence);
  embedding uses `@pdf-lib/fontkit`; `₹` (U+20B9) must render. Vendors never upload fonts (§3).
- Upload rules: PDF only, ≤10 MB, server-side extension/MIME/`%PDF-`/parse/encryption/page/
  geometry validation; dedicated upload path, not the image/Cloudinary path (§4).
- Field positions are configured **once per template version** with PDF.js; saved coordinates
  are **PDF-native**, converted from viewport coordinates (§5).
- A sample invoice must be produced before activation; pre-printed sample values are not masked
  (clean master required) (§5–§6).
- Issuance is for **eligible collected orders only**: `status === "completed"`, `collectedAt`
  set, persisted payment evidence, positive payable total, active usable template. `completed`
  alone is never sufficient (§7).
- Exactly **one invoice per order**, atomic shop-scoped numbering, immutable snapshot and PDF
  bytes; template replacement/removal must not change issued invoices (§7).
- Financial values come from persisted order data and must reconcile; no invented tax (`taxMode:
  "none"` default); discounts apply to food subtotal; parcel charge only when persisted;
  adjustments/refunds are metadata, never a rewrite (§8).
- No generic FlashFoods-branded PDF: the fallback for a shop without a usable template is the
  existing HTML order bill in `views/orders/show.ejs` (§7).
- Security: vendor operations use `req.vendorShopId` only; student download requires ownership;
  private storage outside `public/`; `Cache-Control: private, no-store` + `nosniff`; existing
  CSRF Origin/Referer protection applies (§12).

### 3.2 Original delivery model

The contract and `05_INVOICE_DATA_AND_GENERATION.md` describe issuance on pickup completion
(best effort) **plus lazy issuance on download**, explicitly to cover a missed background attempt
(`EXECUTION_LOG.md` "Remaining work": "No bulk backfill (by design; lazy issuance on download)").
The student was always an intended **downloader** of an issued invoice, and the lazy path was a
recovery mechanism. The new requirement removes student-initiated generation while keeping the
invoice available after the vendor issues it.

### 3.3 What was actually built (F10–F19)

| Capability | Implemented? | Evidence |
|---|---|---|
| Vendor PDF upload, 10 MB, validation | yes | `middleware/billingUpload.js`, `utils/invoice/pdf-validate.js` |
| Template versions, mapping per version, activation | yes | `models/InvoiceTemplate.js`, `utils/invoice/template-service.js` |
| PDF.js preview + click-to-place | yes | `public/js/billing-template-editor.js:332-343, 1863-1871`; `views/vendor/billing-template.ejs` |
| PDF-native coordinate storage | yes | editor `viewport.convertToPdfPoint`; `utils/invoice/mapping.js` |
| Manual item-table/column builder (F17) | **yes** (despite stale Status text) | `mapping.js` v3, `invoice-generator.js:278-330`, editor column controls; Git `93fff74` |
| Roboto overlay, triple weight, `₹` | yes | `invoice-generator.js:95-110, 374-379`; `assets/fonts/Roboto/`; `invoice-render.test.js:313` |
| Wrapping, alignment, overflow diagnostics | yes | `invoice-generator.js:112-265, 278-330`; `invoice-field-fit.test.js` |
| Serial numbers | yes | `invoice-generator.js:63-69`; `invoice-render.test.js:219` |
| Continuation pages | yes | `invoice-generator.js:332-347, 386-471`; `invoice-render.test.js:172` |
| Amount in words (Indian numbering) | yes | `utils/invoice/format.js:89-113`; `invoice-format.test.js` |
| Atomic shop-scoped numbering | yes | `utils/invoice/invoice-number.js:18-26`; `models/InvoiceCounter.js` |
| Immutable invoice + snapshot | yes | `models/Invoice.js:49-112`, `utils/invoice/invoice-snapshot.js` |
| Private storage + integrity verification | yes | `utils/invoice/storage.js`, `invoice-resolver.js:152-192` |
| Template replacement / remove / reset | yes | `template-service.js:448-581`; `invoice-reset.test.js` (16 tests) |
| Admin billing UI | **no** (by design) | no billing route in `routes/admin.js`; no billing view in `views/admin/` |

Historical limitations still recorded: continuation-page totals carry no printed labels;
frozen active mappings do not gain new columns automatically; no bulk backfill; local-disk
storage must be durable; production F13 root cause unproven.

---

## 4. Current billing architecture

### 4.1 Module map

| Layer | File | Responsibility |
|---|---|---|
| Routes | `routes/billing.js` | 12 vendor template routes + vendor invoice download |
| Routes | `routes/orders.js` | student order detail + student invoice download |
| Routes | `routes/vendor.js` | vendor order console, pickup completion, best-effort issuance |
| Middleware | `middleware/auth.js` | `requireAuth`, `requireVendor`, `requireStudent`, `requireVendorShop` |
| Middleware | `middleware/billingUpload.js` | dedicated PDF multipart upload (memory, 10 MB) |
| Models | `models/InvoiceTemplate.js` | one template per shop, embedded versions |
| Models | `models/Invoice.js` | immutable issued invoice, unique order + number |
| Models | `models/InvoiceCounter.js` | atomic shop-scoped sequence |
| Services | `utils/invoice/template-service.js` | lifecycle, dedupe, mapping save, sample, activation, reset, card state |
| Services | `utils/invoice/invoice-resolver.js` | eligibility, active-template resolution, idempotent issuance |
| Services | `utils/invoice/invoice-data.js` | authoritative data contract + sample data |
| Services | `utils/invoice/invoice-generator.js` | PDF overlay renderer |
| Services | `utils/invoice/invoice-number.js` | atomic numbering |
| Services | `utils/invoice/invoice-snapshot.js` | frozen snapshot + output metadata |
| Services | `utils/invoice/storage.js` | private file storage seam and path guards |
| Services | `utils/invoice/pdf-validate.js` | upload validation |
| Services | `utils/invoice/mapping.js` | mapping schema/geometry validation |
| Services | `utils/invoice/header-measure.js` | measure printed table headers |
| Services | `utils/invoice/template-text.js` | amount-in-words suffix detection |
| Services | `utils/invoice/format.js` | paise/date/words formatting |
| Services | `utils/invoice/canonical.js` | canonical JSON + SHA-256 |
| Frontend | `public/js/billing-template-editor.js` | editor, PDF.js canvas, placement, columns |
| Views | `views/vendor/billing-template.ejs` | editor page |
| Views | `views/partials/menu-manager.ejs` | vendor menu billing card + reset modal |
| Views | `views/vendor/completed-orders.ejs` | completed/cancelled list, search/filter |
| Views | `views/vendor/order-details.ejs` | vendor order detail |
| Views | `views/orders/show.ejs` | student default bill + invoice card |

### 4.2 Mount points

`server.js:326` mounts `ordersRouter`, `server.js:330` mounts `billingRouter` (and `vendorRouter`
earlier in the same block). Static hosting is only `public/` (`server.js:170`); billing files are
outside it. `csrfOriginProtection` is global (`server.js:187`).

---

## 5. Complete route inventory

All routes below are server-rendered or PDF responses; none is public. `VENDOR_CHAIN` =
`requireDb, requireAuth, requireVendor, requireVendorShop` (`routes/billing.js:38`). The shop is
always taken from the session (`req.vendorShopId`), never from a client-supplied shop id.

### 5.1 Billing template / vendor invoice routes (`routes/billing.js`)

| Route | Method | Authentication | Authorization | Input | Output | Purpose |
|---|---|---|---|---|---|---|
| `/vendor/menu/billing-template` | GET | session | vendor + linked shop | `?version=` | HTML editor | Render template editor/config |
| `/vendor/menu/billing-template/upload` | POST | session | vendor + linked shop | multipart `template` PDF | JSON or redirect | Validate + create template version |
| `/vendor/menu/billing-template/file` | GET | session | vendor + linked shop | `?version=` | PDF bytes | Preview the uploaded template |
| `/vendor/menu/billing-template/mapping` | POST | session | vendor + linked shop | `versionId`, `mapping` | JSON or redirect | Validate + persist field/table mapping |
| `/vendor/menu/billing-template/preview` | POST | session | vendor + linked shop | `versionId` | JSON/redirect | Render + store sample invoice |
| `/vendor/menu/billing-template/sample.pdf` | GET | session | vendor + linked shop | `?version=` | PDF bytes | Download sample |
| `/vendor/menu/billing-template/measure-headers` | POST | session | vendor + linked shop | `versionId`, `geometry` | JSON | Suggest columns from printed headers |
| `/vendor/menu/billing-template/activate` | POST | session | vendor + linked shop | `versionId`, optional `mapping` | JSON/redirect | Save + freeze active version |
| `/vendor/menu/billing-template/update` | POST | session | vendor + linked shop | `mapping` | JSON/redirect | Create/reuse editable draft from active |
| `/vendor/menu/billing-template/remove` | POST | session | vendor + linked shop | — | JSON/redirect | Clear active pointer (files kept) |
| `/vendor/menu/billing-template/reset` | POST | session | vendor + linked shop | — | JSON/redirect | Archive referenced revisions, delete unreferenced, clear config |
| `/vendor/orders/:id/invoice` | GET | session | vendor + linked shop + order belongs to shop | `:id` | PDF | **Generate if missing / serve issued invoice** |

### 5.2 Student routes (`routes/orders.js`)

| Route | Method | Authentication | Authorization | Input | Output | Purpose |
|---|---|---|---|---|---|---|
| `/orders/:id` | GET | session | `requireStudent` + `order.customer === session.userId` | `:id` | HTML | Order detail / default bill; invoice card only if `Invoice` exists |
| `/orders/:id/invoice` | GET | session | `requireStudent` + `order.customer === session.userId` | `:id`, `?download=1` | PDF | **Currently generates if missing**; then serves inline/attachment |

### 5.3 Vendor order routes relevant to billing (`routes/vendor.js`)

| Route | Method | Authentication | Authorization | Input | Output | Purpose |
|---|---|---|---|---|---|---|
| `/vendor/menu` | GET | session | vendor + linked shop | — | HTML | Menu + billing card (`getBillingCardState`) |
| `/vendor/orders/completed` | GET | session | vendor + linked shop | — | HTML | Completed + vendor-cancelled orders, client-side search/filter |
| `/vendor/orders/:id` | GET | session | vendor + linked shop + order shop match | `:id` | HTML | Order details (no bill action today) |
| `/vendor/verify` | POST | session | vendor + linked shop + matching 6-digit OTP on `ready_for_pickup` | `otp` | JSON/redirect | Atomic pickup completion + `issueInvoiceBestEffort` |
| `/vendor/verify-qr` | POST | session | vendor + linked shop + signed QR token | token | JSON/redirect | Same completion path + `issueInvoiceBestEffort` |

### 5.4 Routes that do **not** exist

- No admin billing route or admin invoice view.
- No public/static invoice or template URL.
- No student template-management route.
- No dedicated "generate invoice" POST route; generation is a side effect of the two GET routes
  and of pickup completion.

### 5.5 Authorization mechanism

- `middleware/auth.js:50-56` `requireVendor` checks `role === "vendor"`.
- `middleware/auth.js:74-86` `requireVendorShop` rejects a vendor without a shop and sets
  `req.vendorShopId` / `req.vendorShopIdStr` from `req.user.shop`.
- `middleware/auth.js:58-64` `requireStudent` checks `role === "student"`.
- Object-level checks are in the handlers: vendor invoice route filters
  `Order.findOne({ _id: id, shop: req.vendorShopId })` (`routes/billing.js:684`); student routes
  compare `order.customer` to the session user (`routes/orders.js:1569, 1689`).
- Template routes never read a shop id from the body/query.

---

## 6. Model and data-flow inventory

### 6.1 `InvoiceTemplate` (`models/InvoiceTemplate.js`)

- `shop`: ObjectId, **unique** (`:48-53`) → one template per shop, not per vendor user.
- `currentVersionId`: pointer to the active embedded version (`:54`).
- `nextVersion`: monotonic version counter (`:55`).
- `versions[]` (`:5-44`): `version`, `originalFileKey`, `originalFileName`, `byteSize`,
  `sha256`, `pageCount`, `pageSizes[]`, `mapping` (Mixed), `mappingHash`,
  `previewMappingHash`, `previewedAt`, `status`
  (`uploaded → configured → previewed → active → superseded → archived`), timestamps.
- Mapping is stored **inside the version**, so it is version-specific. Archived versions keep
  their original PDF for audit.

### 6.2 `Invoice` (`models/Invoice.js`)

- `order`: ObjectId, **unique** (`:8-13`) → one invoice per order.
- `shop`, `customer`, `number` (String, **unique**, `:20`), `snapshot` (Mixed),
  `templateVersionId`, `templateSha256`, `mappingHash`, `rendererVersion`,
  `storageKey`, `outputSha256`, `byteSize`, `pageCount`, `issuedAt`, `events[]`.
- Immutability: `pre("save")` rejects updates (`:87-92`); update hooks reject any write to
  protected paths including nested `$set` (`:49-112`).
- Indexes: `{shop, issuedAt}` and `{customer, issuedAt}` (`:46-47`).

### 6.3 `InvoiceCounter` (`models/InvoiceCounter.js`)

- `shop` unique, `seq` number. Allocation is a single
  `findOneAndUpdate({shop}, {$inc:{seq:1}}, {upsert:true})` (`invoice-number.js:19-23`), so
  concurrent completions cannot share a number.

### 6.4 Order fields the invoice reads

From `utils/invoice/invoice-data.js` and `utils/invoice/invoice-resolver.js`:

- Identity/state: `_id`, `shop`, `customer`, `status`, `collectedAt`, `pickupMethod`,
  `pickupTime`, `createdAt`.
- Money: `total` (rupees → paise), `discountPercent`, `discountAmountPaise`, `parcelCharge`,
  `amountChargedPaise`, `transactionId`, `gatewayTxnId`, `razorpayPaymentId`, `paymentNote`,
  `refundStatus`, `refundAmount`, `refundProcessedAt`, `adjustedAt`, `adjustmentReason`,
  `originalTotal`, `updatedTotal`.
- Items: `name`, `variantName`, `price`, `quantity`, `status` (`active|removed`).
- Related documents: `Shop.name/slug`, `User.name/phone/email`.

No invoice value is accepted from the browser. The only client inputs are template mapping
geometry (validated) and the order id (ownership-checked).

### 6.5 Storage keys

`utils/invoice/storage.js:103-121`:

```text
templates/<shop>/<templateId>/v<version>-<sha256>.pdf
previews/<shop>/<templateId>/v<version>-<mappingHash>.pdf
invoices/<shop>/<invoiceId>/<sha256>.pdf
```

Root is `BILLING_STORAGE_DIR` (default `./storage`), resolved absolutely; `resolveKey` rejects
path traversal (`:56-63`). The tree is outside `public/` and gitignored.

### 6.6 Persistence vs on-demand

- The `Invoice` document and its PDF are **persisted** at issuance.
- Issuance is **automatic** on pickup completion (best effort) and **lazy** on the two download
  routes. That lazy path is the current student-generation gap.
- Once an `Invoice` exists, every route verifies size, `%PDF-` signature and SHA-256 and returns
  the stored bytes; it never re-renders or renumbers (`invoice-resolver.js:143-219`).

---

## 7. PDF-generation pipeline

### 7.1 Upload and validation

1. `POST /vendor/menu/billing-template/upload` → `VENDOR_CHAIN` → `handleBillingTemplateUpload`
   (`routes/billing.js:302-333`).
2. `middleware/billingUpload.js`: `multer.memoryStorage()`, one file, 10 MB; `fileFilter` accepts
   `.pdf` extension or PDF/octet-stream/empty MIME (convenience only).
3. `createTemplateVersion` (`template-service.js:63-108`) calls `validateTemplatePdf`:
   non-empty, `.pdf` extension, ≤ `10 * 1024 * 1024`, `%PDF-` in the first 1024 bytes, parse with
   `PDFDocument.load({ignoreEncryption:false})` (encrypted → `encrypted_pdf`), 1–10 pages,
   rotation must be a multiple of 360°, page 200–2000 pt, zero MediaBox origin, and the document
   must be saveable (`pdf-validate.js:21-99`).
4. SHA-256 dedupe among **visible** versions; identical re-upload returns the existing version
   (`template-service.js:72-85`). Archived revisions are excluded so a post-reset re-upload is
   never mistaken for a duplicate.
5. Bytes are written via `putFile` **before** the template document is saved.

### 7.2 Preview and click-to-place mapping

- The editor page (`views/vendor/billing-template.ejs`) serialises server config into
  `#billing-config` and loads `public/js/billing-template-editor.js` as a module.
- The editor loads the template PDF with vendored PDF.js (`pdf.min.mjs` / worker,
  `billing-template-editor.js:1-3, 1909`) and renders it to a canvas
  (`:1863-1871`).
- Pointer coordinates are converted from CSS → viewport → **PDF native** with
  `viewport.convertToPdfPoint(vx, vy)` (`:332-343`). The inverse is used for drawing handles.
- Placement modes: `field` and `table`; selected fields expose alignment, font size/weight,
  max width, max lines, line height and amount-in-words style. Table controls set origin, width,
  row height, first-page rows, continuation origin/bottom margin, column gap, and per-column
  width/field/label/alignment/padding/font/max lines/enabled/gap. F17's manual column builder is
  present.
- `POST /vendor/menu/billing-template/mapping` → `saveMapping` (`template-service.js:110-153`)
  validates with `validateMapping` (`utils/invoice/mapping.js`), normalises legacy v1/v2 payloads,
  stores the mapping, computes a stable hash, invalidates a sample when geometry changes, and
  returns the canonical mapping + geometry.
- Active mappings are frozen: `saveMapping` rejects status `active` with `mapping_frozen`.

### 7.3 Sample and activation

- `POST .../preview` / `GET .../sample.pdf` → `renderSampleInvoice`
  (`template-service.js:155-218`): reads the original bytes, resolves the amount-in-words style
  from the printed suffix, builds deterministic `buildSampleData`, renders through the same
  `generateInvoicePdf`, stores a preview, and records `previewMappingHash`.
- `POST .../activate` → `activateVersion` (`template-service.js:396-426`): requires a mapping, at
  least one enabled column, and a preview hash equal to the current mapping hash; supersedes the
  old active version and sets `currentVersionId`.

### 7.4 Eligibility and issuance

`ensureInvoiceForOrder` (`invoice-resolver.js:198-347`):

1. Validate ObjectId.
2. Existing invoice: `verifyIssuedInvoice` checks storage existence, read, byte size, `%PDF-`
   signature and SHA-256; on failure returns `invoice_file_missing` **without** regenerating
   (`:203-219`).
3. Load the order; `evaluateEligibility` (`:18-34`):
   - `status === "completed"` (`:20`),
   - `collectedAt` present (`:21`),
   - `amountChargedPaise > 0` **or** `paymentNote === "mock"` (`:23-26`),
   - `toPaise(order.total) > 0` (`:28-31`).
4. `resolveActiveTemplate(order.shop)` (`:43-136`): template exists and belongs to the shop,
   `currentVersionId` resolves, status `active`, mapping present and valid against page sizes,
   original file exists. Returns named reasons (`no_active_template`,
   `current_version_missing`, `version_not_active`, `missing_mapping`, `invalid_mapping`,
   `template_file_missing`). The vendor card uses the same function, so the UI cannot claim
   "Active" for an unusable version (`template-service.js:599-638`).
5. Load `Shop` + `User`; allocate the invoice number atomically (`invoice-number.js:18-26`).
6. Read the template bytes.
7. Resolve amount-in-words style; `buildInvoiceData` (`invoice-data.js:111-260`) builds item
   lines (removed items excluded), food subtotal, discount (persisted or computed), persisted
   parcel charge, payable total, optional inclusive tax breakdown, amount in words, payment and
   adjustment metadata; it **fails closed** on discount > subtotal, total mismatch, invalid item,
   no billable items or tax mismatch.
8. `generateInvoicePdf` renders a **new** document from the template bytes.
9. SHA-256 the output, derive the storage key, `putFile`, then `Invoice.create`. A duplicate-key
   race returns the winner (`:339-344`).

### 7.5 Renderer details (`utils/invoice/invoice-generator.js`)

- Loads template with `ignoreEncryption: false`, `updateMetadata: false`; never saves over the
  template.
- Registers fontkit and embeds all three Roboto weights (`:374-379`); missing assets fail closed
  with `font_asset_missing` (`:95-110`).
- `FIELD_VALUES` maps invoice number/date, customer, order ref/type/pickup, subtotal, discount,
  parcel, CGST/SGST, total, amount in words, payment reference, seller note, terms, sample
  watermark (`:37-58`).
- `COLUMN_VALUES` supports serial, description, quantity, unit rate, line amount (`:63-69`).
- `layoutText` wraps by real font metrics, never shrinks the font, never truncates money/fields;
  a value that still does not fit throws `text_overflow` with field/column name, required lines,
  font size and widths (`:190-218`). Descriptions in table columns wrap then ellipsize within
  the row's line capacity (`:300-311`).
- Alignment is honoured for fields and columns (`drawLines`, `:220-236`; row anchors,
  `:312-328`).
- Rows: `maxRowsFirstPage`; continuation count is computed from
  `(originY - bottomMargin) / rowHeight`; if rows overflow and no `continuationTotals` are
  configured, rendering fails with `layout_overflow` rather than dropping items (`:386-402`).
- Continuation pages get a header (`number · shop · Continued items`, page X of Y), repeated
  vendor column labels, the remaining rows, and the continuation totals block (`:332-347,
  414-471`).
- Output is `Buffer.from(await doc.save({useObjectStreams:true}))` (`:473-474`).

### 7.6 Numbering, snapshot and immutability

- `formatInvoiceNumber` = `INV-<sanitised slug>-<6-digit seq>` (`invoice-number.js:7-15`);
  DECISION-1 (statutory format) remains open.
- `buildSnapshot` freezes the full invoice data plus template provenance (version, sha256,
  mapping hash, page), renderer version and eligibility source (`invoice-snapshot.js:14-33`);
  `attachOutput` adds SHA-256, byte size and page count (`:35-44`).
- `Invoice` hooks make the document immutable; later refund/adjustment events may only append to
  `events` (model comment, `:3-5`).
- Template replacement/removal never touches `Invoice` rows, numbers, counters or stored PDFs.
  `resetTemplate` only archives revisions that an issued invoice references and deletes
  unreferenced files/counters-free configuration (`template-service.js:448-567`).

### 7.7 Storage and access

- All reads/writes go through `storage.js`; keys are derived from ids/hashes, never request paths.
- `resolveKey` rejects escape from the storage root (`:56-63`); `sweepFiles` walks only inside
  that root and honours a keep-list (`:148-179`).
- PDF responses set `Content-Type: application/pdf`, `Content-Disposition` inline/attachment,
  `Cache-Control: private, no-store`, `Pragma: no-cache`, `X-Content-Type-Options: nosniff`
  (`routes/orders.js:1744-1753`, `routes/billing.js:178-186`).
- `BILLING_STORAGE_DIR` is warned about at startup when unset (`server.js:373-380`); durability
  is an operator concern (F13, known issue 8 in `.AI/Status.md`).

---

## 8. Current student workflow

1. Student signs in and opens `/orders` or `/orders/:id`. `GET /orders/:id`
   (`routes/orders.js:1551-1605`) enforces `requireStudent` and `order.customer === session user`,
   then renders the default HTML bill (items, parcel, total, status, pickup OTP/QR).
2. The route queries `Invoice.findOne({ order })` (`:1592-1594`) and passes `customInvoice`.
3. `views/orders/show.ejs:122-131` renders a "Your Invoice" card with **View Invoice**
   (`/orders/:id/invoice`) and **Download PDF** (`?download=1`) **only when an `Invoice` exists**.
4. `GET /orders/:id/invoice` (`routes/orders.js:1675-1755`) re-checks ownership, then calls
   `ensureInvoiceForOrder(order._id)` (`:1700`). If the invoice does not exist and the order is
   eligible, **the student's request creates, numbers, renders and stores it**. It then streams
   the PDF inline (default) or as an attachment (`?download=1`).
5. Order history (`views/orders/index.ejs`) has no invoice action.

**Consequence:** hiding the student card does not remove generation. A signed-in student who owns
a completed order with an active template can type `/orders/<id>/invoice` and create the invoice.
This is the main violation of the new requirement.

**What a student cannot do:** access another student's invoice (302), access vendor template
routes (redirect), upload a template, reset a template, or generate an invoice for a
non-completed/unpaid order (resolver rejects). No invoice data is client-supplied.

---

## 9. Current vendor workflow

### 9.1 Template management (working)

1. Vendor → `/vendor/menu`. `views/partials/menu-manager.ejs:362-411` renders the Billing
   Template card with status, upload form (10 MB), "Open template settings" and a
   typed-confirmation reset modal.
2. `views/vendor/billing-template.ejs` is the editor: PDF.js preview, field palette,
   click-to-place, table/column builder, sample preview, save, activate, update draft, remove.
3. All mutations go through `routes/billing.js` under `VENDOR_CHAIN`; the shop is the session
   vendor's shop.

### 9.2 Pickup and automatic issuance (working)

- `POST /vendor/verify` (OTP, `routes/vendor.js:947-1017`) and `POST /vendor/verify-qr`
  (QR, `:1048-1130`) atomically move `ready_for_pickup → completed`, set `collectedAt` and
  `pickupMethod`, then call `issueInvoiceBestEffort(order._id)` (`:1017`, `:1130`).
- `issueInvoiceBestEffort` (`:55-66`) logs and swallows failures; it never changes the pickup
  response. This is the original contracted behaviour.

### 9.3 Completed Orders (no bill action)

- `GET /vendor/orders/completed` (`routes/vendor.js:1381-1420`) returns **completed** orders and
  **vendor-cancelled** orders, newest first, with no hard cap; populates student name/phone.
- `views/vendor/completed-orders.ejs` renders:
  - a client-side search input (name, OTP, item names) and All/Completed/Cancelled chips
    (`:16-35`, script `:99-162`);
  - one card per order; the whole card is an overlay link to `/vendor/orders/:id` (`:40-41`);
  - head, OTP, student, items, parcel charge and total (`:42-90`).
- There is **no invoice link, button or expandable panel** anywhere on this page, and no
  `<details>` pattern. The existing actions CSS (`.vendor-order-card__actions`, z-index 2,
  `public/styles.css:898-913`) is only used by Pending Orders.
- `GET /vendor/orders/:id` (`routes/vendor.js:1423-1470`) renders
  `views/vendor/order-details.ejs`. Its action block (`:47-65`) shows accept/ready/verify/adjust/
  cancel for active statuses and **"No operational actions"** for completed. The only footer
  action is "Back" (`:67-69`). No invoice link.
- Therefore, the only way a vendor can reach the existing invoice route is to type
  `/vendor/orders/<id>/invoice` manually. The capability exists; the workflow does not.

### 9.4 What the vendor route does

`GET /vendor/orders/:id/invoice` (`routes/billing.js:674-712`):

1. Validates the id.
2. `Order.findOne({ _id: id, shop: req.vendorShopId })` → cross-vendor orders are "not found".
3. `ensureInvoiceForOrder(order._id)` → generates if missing, returns existing otherwise.
4. Reads the stored PDF and streams it inline.

So the backend already implements the new vendor workflow (generate once, download repeatedly,
shop-scoped, completed-only via the resolver). Only the UI and the student permission need to
change.

---

## 10. Authorization and security assessment

### 10.1 Confirmed controls (actual, verified)

| Control | Evidence | Verdict |
|---|---|---|
| Vendor template routes require vendor + linked shop | `middleware/auth.js:50-86`, `routes/billing.js:38` | enforced |
| Shop identity never taken from client | all billing handlers use `req.vendorShopId`; no `req.body.shop`/`req.query.shop` | enforced |
| Template lookups scoped to the vendor's shop | every `InvoiceTemplate.findOne({shop: ...})` in `template-service.js` | enforced |
| Active version belongs to the order's shop | `resolveActiveTemplate(order.shop)` (`invoice-resolver.js:227`) | enforced |
| Vendor invoice route verifies order ownership | `routes/billing.js:684-690` | enforced |
| Student invoice route verifies customer ownership | `routes/orders.js:1687-1692` | enforced |
| Cross-student access | 302 redirect (E2E `view-invoice.spec.js` third test) | enforced |
| Cross-vendor access to template files | foreign `GET .../file?version=` → 302 (E2E step 13) | enforced |
| Completed-only eligibility | `evaluateEligibility` (`invoice-resolver.js:18-34`) | enforced |
| Payment evidence, positive payable | same function | enforced |
| Invoice data from persisted order only | `invoice-data.js`; no request money fields | enforced |
| Upload validation | extension/MIME/signature/parse/encryption/rotation/pages/size | enforced |
| Private storage, traversal guard | `storage.js:56-63`; outside `public/` | enforced |
| Authorization/CSRF on mutations | global `csrfOriginProtection` (`server.js:187`) | enforced |
| Immutability | `models/Invoice.js:49-112` | enforced |
| One invoice per order, unique number | unique indexes + atomic counter | enforced |
| No stale invoice after template replacement | stored bytes/template version preserved (E2E step 11) | enforced |
| PDF response hardening | `private, no-store`, `nosniff` | enforced |

### 10.2 Actual gaps / vulnerabilities (relative to the new requirement)

1. **Student-initiated invoice generation.** `routes/orders.js:1700` creates an invoice on a
   student GET. Direct URL access defeats the hidden UI. This is the primary requirement gap.
   It is not a data-leak vulnerability (the student owns the order and the data is derived), but
   it violates the vendor-only rule and bypasses vendor control of issuance.
2. **Undiscoverable vendor action.** No UI entry point to `GET /vendor/orders/:id/invoice`.
   Operational gap, not a security hole.
3. **No expanded completed-order interface.** The card links to a details page, but neither view
   offers the action.
4. **No route-level regression test** for student generation restriction, vendor cross-shop
   invoice access, or completed-only route behaviour. Service-level and E2E coverage exists, but
   it does not pin these boundaries.

### 10.3 Theoretical / lower-severity concerns (not exploited here)

- **Invoice-number gaps.** `allocateInvoiceNumber` runs before render/persist
  (`invoice-resolver.js:243`). A render failure, storage failure or lost create race consumes a
  sequence number, leaving a gap. Numbers stay unique; no duplicate or reuse. Cosmetic/audit
  concern, not a security issue.
- **Orphan stored PDF.** If `putFile` succeeds and `Invoice.create` fails with a non-duplicate
  error, the rendered file remains unreferenced. A lost duplicate race can also leave the loser's
  file. Storage hygiene, not data exposure.
- **Vendor invoice route re-reads the file** instead of using `result.bytes`
  (`routes/billing.js:698-707`), unlike the student route. Redundant I/O only.
- **Sample regeneration on every `sample.pdf` GET** writes a preview file (idempotent key).
  Storage churn only.
- **Malformed/encrypted PDF handling** is fail-closed at upload; a PDF that passes validation but
  cannot be rendered at issuance fails with `render_failed` and issues no invoice. Documented.
- **Storage durability** (F13): a missing stored invoice file is reported, never regenerated
  (`invoice_file_missing`). This is deliberate immutability, but means production storage loss
  is unrecoverable without a backup. No production access in this session; root cause unproven.
- **No admin audit log / no admin billing UI.** Admin cannot generate or inspect invoices.
  Matches the current architecture; not a regression.
- **No rate limiting** is an explicit product decision (`.AI/Rules.md` §7). Not changed.

### 10.4 Things that are *not* vulnerabilities

- Passing another order id to the vendor route: filtered by `shop`.
- Passing another student's order id: filtered by `customer`.
- Passing a `versionId` from another shop: looked up inside the caller's own template only.
- Client-supplied totals/prices/tax: never read; totals are reconciled against persisted values.
- Forged template mapping coordinates: validated against page bounds and types.
- Public PDF URL: none; storage is outside `public/` and every read is authorized.

---

## 11. Existing test coverage

### 11.1 Billing unit suites

| File | Tests | Covers |
|---|---|---|
| `tests/unit/invoice-flow.test.js` | included below | eligibility, one-per-order, concurrency, numbering scope, immutability, missing file, template replacement/removal |
| `tests/unit/invoice-data.test.js` | 7 | persisted facts, removed items, tampered total, invalid item, parcel, inclusive tax, adjusted orders |
| `tests/unit/invoice-render.test.js` | 9 | upload validation, template unchanged + Roboto, continuation pages, overflow fail-closed, serials, amount-in-words style, rupee glyph |
| `tests/unit/invoice-reset.test.js` | 16 | no-op reset, uploaded/configured/active reset, referenced-version archive, numbering untouched, shop scoping, repeated reset, cleanup failure |
| `tests/unit/invoice-format.test.js` | 4 | Indian numbering, suffix dedupe, paise formatting, IST date |
| `tests/unit/invoice-mapping.test.js` | 19 | coordinates, required fields, bounds, columns, overflow, legacy upgrade, tax rates |
| `tests/unit/invoice-columns.test.js` | 10 | multi-column geometry, alignment, padding, reorder, disabled columns, wrapping, continuation |
| `tests/unit/invoice-field-fit.test.js` | — | field fitting/overflow diagnostics |
| `tests/unit/billing-draft.test.js` | — | draft/version lifecycle |

Baseline executed (four files): **42/42 pass**.

### 11.2 Billing E2E

| Spec | Tests | Covers |
|---|---|---|
| `tests/e2e/billing-template.spec.js` | 2 | full upload → column build → save → drag → overflow → sample → activate → pickup → invoice issued → replacement → removal → default fallback → role boundaries |
| `tests/e2e/view-invoice.spec.js` | 3 | student invoice card, byte-identical view/download, hidden when absent, cross-student denial |
| `tests/e2e/vendor-profile.spec.js` | 15 | vendor portal regression (not billing-specific) |

Harnesses: `scripts/qa-billing-server.mjs` (in-memory Mongo, `testing` shop, second vendor/student
for boundary checks).

### 11.3 Gaps in coverage (relevant to the new requirement)

- No test asserts that a **student GET does not create** an invoice.
- No test asserts that the **vendor invoice route rejects another vendor's order** at the route
  level (E2E covers template-file cross-vendor, not invoice download).
- No test asserts completed-only at the route level for the vendor invoice route
  (service-level eligibility is covered).
- No test asserts the Completed Orders bill action exists only for `completed` (because it does
  not exist yet).
- No test asserts the expanded-card UI or mobile layout for the new action.

---

## 12. Original vs current vs target comparison

Legend for "Current": **Working** = implemented and tested; **Exposed** = works but in the wrong
place for the new rule; **Partial**; **Missing**; **Redundant**; **Uncertain**.

| Feature | Original intention | Current implementation | New requirement | Gap |
|---|---|---|---|---|
| Template management | Vendor uploads/configures own PDF | Working: editor + menu card (`routes/billing.js`, `views/vendor/billing-template.ejs`) | Preserve | None |
| PDF uploads | PDF only, ≤10 MB, validated | Working: `billingUpload.js`, `pdf-validate.js` | Preserve | None |
| Template editor | Click-to-place, PDF-native coords | Working: PDF.js + `convertToPdfPoint` | Preserve | None |
| Template preview | Canvas + sample PDF | Working: editor + `renderSampleInvoice` | Preserve | None |
| Item table / columns | Multi-item, configurable | Working: v3 mapping, renderer columns, continuation | Preserve | None |
| Amounts / words / serials | Persisted data, Indian words, serials | Working: `invoice-data.js`, `format.js` | Preserve | None |
| Roboto overlay | Single fixed font, `₹` | Working: three weights embedded | Preserve | None |
| Artwork/font preservation | Original PDF untouched | Working: load + new output | Preserve | None |
| Validation/encryption/rotation | Fail closed | Working | Preserve | None |
| Reset/replacement | Archive referenced, keep invoices | Working | Preserve | None |
| Private storage | Outside public, auth reads | Working | Preserve | None |
| PDF generation | On completion, idempotent | Working + lazy on download | Vendor-only trigger | **Exposed**: student GET generates |
| Student access | Download issued invoice | Working, but `/orders/:id/invoice` generates | No generation actions; direct URL must not generate | **Broken for target** |
| Vendor access | Vendor can download own shop invoice | Backend working, **no UI** | Vendor-only generation from Completed Orders | **Missing UI** |
| Completed-order integration | Completion triggers issuance | Working (`issueInvoiceBestEffort`) | Vendor clicks bill action from expanded completed order | **Partial** |
| Search + order expansion | Vendor finds order | Search/filter working; no expansion | Expand matching completed order | **Missing** |
| Vendor ownership | Shop-scoped | Working | Preserve | None |
| Order-status validation | `completed` + collected + payment evidence | Working (`evaluateEligibility`) | Only completed | None (stricter already) |
| Invoice storage/retrieval | Immutable, private | Working | Preserve | None |
| Download | Identical bytes, no-store | Working (student + vendor) | Preserve | None |
| Error handling | Named, user-safe | Working | Preserve | None |
| Testing | Billing suites | 9 unit files + 3 E2E; no route-level restriction tests | Add regression tests | **Missing tests** |
| Documentation | One canonical home | Mostly accurate; `.AI/Status.md:166` says F17 not started while it shipped | Update after approval | **Stale** |

---

## 13. Identified bugs and gaps

| ID | Severity | Finding | Evidence | Status |
|---|---|---|---|---|
| B1 | High (requirement) | Student GET creates an invoice | `routes/orders.js:1700` | actual |
| B2 | High (workflow) | No vendor UI entry point to the invoice route | `views/vendor/completed-orders.ejs`, `views/vendor/order-details.ejs` | actual |
| B3 | High (workflow) | Completed Orders has no expansion/bill panel | `views/vendor/completed-orders.ejs:37-91` | actual |
| B4 | Low (docs) | `.AI/Status.md:166` says F17 not implemented; code has the column builder since `93fff74` (2026-11-01) | `mapping.js` v3, editor, tests | actual |
| B5 | Medium (tests) | No route-level tests for student generation ban, vendor cross-shop invoice, completed-only | `tests/unit/`, E2E | actual |
| B6 | Low | Consumed invoice number on failed render/persist | `invoice-resolver.js:243` before `:280/:321` | actual |
| B7 | Low | Unreferenced PDF on create failure/lost race | `invoice-resolver.js:314-345` | theoretical |
| B8 | Low | Vendor route re-reads bytes unnecessarily | `routes/billing.js:698-707` | actual |
| B9 | Low | Sample route regenerates/stores each GET | `routes/billing.js:445-467` | actual |
| B10 | Operational | Missing stored invoice file is unrecoverable by design | `invoice-resolver.js:176-192`; F13 | documented |
| B11 | — | No admin billing/invoice UI | no admin route | by design |
| B12 | — | Cancelled orders appear on Completed page | `routes/vendor.js:1388-1393` | intended; action must be gated to completed |

No bug was found in the PDF engine, mapping validation, totals reconciliation, numbering
uniqueness, immutability or storage path handling during this diagnosis.

---

## 14. Minimal implementation plan (after approval)

Principle: change permissions and entry points, not the engine. No new dependency, model, schema
or migration.

### Step 1 — Make the student route read-only

- **File:** `utils/invoice/invoice-resolver.js`
- **Existing:** `ensureInvoiceForOrder(orderId)` always creates when missing.
- **Required:** a read path that verifies and returns an existing invoice but never creates.
- **Proposed modification (smallest):** add an optional second argument
  `{ allowCreate = true }`; after the existing-invoice branch, `if (!allowCreate) return { ok:
  false, reason: "invoice_not_issued" }`. Vendor and pickup callers keep the default.
  (Alternative: export a `getIssuedInvoiceForOrder()` helper that reuses
  `verifyIssuedInvoice`; both reuse existing code. The optional flag is the smaller diff.)
- **File:** `routes/orders.js`
- **Existing:** line 1700 calls `ensureInvoiceForOrder(order._id)`.
- **Required:** student access must not generate.
- **Proposed modification:** call with `{ allowCreate: false }`; add
  `invoice_not_issued: "Your invoice is not available yet. Please contact the canteen."` to
  `INVOICE_FAILURE_MESSAGES`. Keep the existing redirect and log.
- **Preserve:** the card/links in `views/orders/show.ejs` remain; they only appear when an
  `Invoice` exists and now serve stored bytes only.
- **Dependencies:** none.
- **Risk:** if automatic pickup issuance failed and no invoice exists, the student sees the
  fallback message until the vendor generates it. This is the intended new control.
- **Tests:** new route test — completed order + active template + no `Invoice` + student GET →
  302 and `Invoice.countDocuments() === 0`; existing invoice + student GET → 200 and identical
  bytes.

### Step 2 — Add the vendor bill action to Completed Orders

- **File:** `views/vendor/completed-orders.ejs`
- **Existing:** each card is an overlay link; no actions block.
- **Required:** expanded completed order exposes bill generation; only `completed`.
- **Proposed modification:** inside the card, for `order.status === "completed"`, render a
  `<details>` disclosure (e.g. "Bill / invoice") whose expanded content holds one action:
  `Generate / Download Bill` → `/vendor/orders/<id>/invoice?download=1` (the route generates if
  missing). Keep the overlay link and add the action block above it with the existing
  `.vendor-order-card__actions` class. Do not render it for cancelled orders.
- **File:** `public/styles.css`
- **Existing:** `.vendor-order-card__overlay` z-index 1; `.vendor-order-card__actions` z-index 2.
- **Required:** the disclosure summary and action must be clickable above the overlay.
- **Proposed modification:** two small rules for the new `<details>`/`<summary>` (position
  relative, z-index 2, cursor) and reuse the existing action styles. No new layout system.
- **Dependencies:** Step 3 (route must still be reachable; it already is).
- **Risk:** overlay/click conflict; verify keyboard focus and 320–1440 px widths.
- **Tests:** EJS render test — action present on completed cards, absent on cancelled; browser
  test — expand, click, PDF returned.

### Step 3 — Add the same action on the completed order details page

- **File:** `views/vendor/order-details.ejs`
- **Existing:** completed branch says "No operational actions"; footer only "Back".
- **Required:** the order the vendor opened from Completed Orders offers bill generation.
- **Proposed modification:** in the completed branch (and/or `.vendor-detail-actions`), render
  `Generate / Download Bill` → `/vendor/orders/<%= order._id %>/invoice?download=1`.
- **Dependencies:** Step 1/3 route already supports it.
- **Risk:** none beyond layout; keep the existing "No operational actions" sentence or replace it
  with the action.
- **Tests:** route/render assertion in the vendor order-details test.

### Step 4 — Optional attachment parity on the vendor route

- **File:** `routes/billing.js`
- **Existing:** vendor invoice always `Content-Disposition: inline`.
- **Required:** "Download Invoice" should download.
- **Proposed modification:** honour `?download=1` exactly like `routes/orders.js:1697-1698,
  1746-1749`; default stays inline.
- **Risk:** none; header only.
- **Tests:** header assertion (`attachment` vs `inline`).

### Step 5 — Regression and authorization tests

- **New file:** `tests/unit/billing-access.test.js` (follow the in-memory Mongo +
  express-session + `req.query.as` harness pattern in
  `tests/unit/vendor-completed-orders.test.js`). Mount `ordersRouter` and `billingRouter`.
  Required cases:
  1. Student direct GET on eligible completed order with active template but no invoice → no
     invoice created (302).
  2. Student GET on an already-issued invoice → 200, identical bytes; `?download=1` →
     `attachment`.
  3. Vendor A GET own completed order invoice → 200, exactly one invoice; repeat → same number
     and bytes.
  4. Vendor B GET Vendor A's order invoice → redirect; no invoice created.
  5. Vendor GET a `paid`/`accepted`/`ready_for_pickup`/`cancelled` order invoice → redirect; no
     invoice created.
  6. Vendor A template routes still work; Vendor B cannot read A's template file (existing E2E
     boundary, now also route-level).
- **Extend:** `tests/unit/vendor-completed-orders.test.js` for the completed-only action render.
- **Extend:** `tests/e2e/billing-template.spec.js` or a new isolated spec for expand → click →
  PDF, and for the student pre-issuance direct URL.
- **Do not change:** `tests/e2e/view-invoice.spec.js` expectations (card + download still valid).

### Step 6 — Documentation after verification

Update only what changed: `.AI/Business Rules.md` §11 (vendor-only generation), `.AI/Security.md`
(student read-only, vendor action), `.AI/Testing.md` (new suites), `.AI/Status.md` (F17 drift +
billing state), `.AI/History.md` (decision record), and `.AI/Reference/Billing.md` (workflow).
Do not rebuild the graph unless code changed; then run `graphify update .` once at the end.

---

## 15. Files likely to require changes

| File | Change | Why |
|---|---|---|
| `utils/invoice/invoice-resolver.js` | optional `allowCreate` read-only path | student route must not generate |
| `routes/orders.js` | pass `{ allowCreate: false }`; add message | server-side restriction |
| `views/vendor/completed-orders.ejs` | `<details>` + completed-only bill action | new vendor workflow |
| `views/vendor/order-details.ejs` | completed-only bill action | opened-order workflow |
| `public/styles.css` | disclosure/action z-index rules | clickable above overlay |
| `routes/billing.js` | optional `?download=1` | attachment parity (optional) |
| `tests/unit/billing-access.test.js` (new) | authorization/regression | proves the rule |
| `tests/unit/vendor-completed-orders.test.js` | action render/absence | UI contract |
| `tests/e2e/billing-template.spec.js` (or new spec) | expand/click/student ban | browser proof |
| `.AI/*` docs | after approval | permanent memory |

**Explicitly unchanged:** `models/Invoice*.js`, `models/Order.js`, `utils/invoice/*` other than
the resolver, `invoice-generator.js`, `mapping.js`, `storage.js`, `pdf-validate.js`,
`template-service.js`, the editor JS, pickup/payment flows, dependencies and schema.

---

## 16. Risks and unresolved questions

### Risks of the proposed change

1. **Lost lazy recovery for students.** If automatic issuance failed at pickup, a student can no
   longer recover the invoice themselves. Mitigation: the vendor action regenerates on demand;
   the resolver already supports it; document the operational path.
2. **Strict reading of "vendor-only".** Automatic issuance at pickup is triggered by the vendor's
   own completion action, but it is not a click on "Generate Bill". If the product owner requires
   no invoice to exist until that click, the change is larger (remove `issueInvoiceBestEffort`
   calls and adjust tests). Recommendation: keep it; it is vendor-initiated and already working.
3. **Student download of an issued invoice.** The plan keeps it. A stricter reading could remove
   the card and route entirely, but that would delete ordinary order-history functionality and
   break the `view-invoice` E2E. This needs explicit confirmation.
4. **"Expanded" definition.** The plan adds an in-card disclosure plus the details-page action.
   If the owner meant a specific accordion design, only the view changes; the route does not.
5. **Overlay/CSS interaction.** The card overlay can swallow clicks on new controls; the existing
   z-index pattern solves it, but mobile/keyboard must be verified.
6. **Test harness cost.** A new in-memory route test is more setup than a service test; it is the
   only way to prove the student route and vendor authorization end to end.

### Unresolved questions

1. May students keep **downloading** invoices the vendor already issued? (Recommended: yes.)
2. Is the existing order-details page an acceptable "expanded order", or must the Completed
   Orders card itself expand? (Recommended: both, as planned.)
3. Should the vendor action create the invoice if it is missing, or only download an existing
   one? (Recommended: generate-if-missing — the route is already idempotent.)
4. Should invoices also be generated automatically at pickup? (Recommended: keep, as today.)
5. Is the default fallback (HTML order bill) still required exactly as-is for shops without a
   template? (Yes per the locked contract; the plan preserves it.)

### Not verified in this session

- No production database or storage was inspected; F13's production root cause remains unproven.
- No live gateway, FCM, email or OAuth path was exercised.
- The billing Playwright suites were not run (diagnosis only); the focused unit baseline is
  recorded in §2.3.
- No Graphify rebuild was performed (no code change; the brief forbids unnecessary regeneration).
  The graph remains a navigation aid, not proof.

---

## Appendix A — Source evidence index

| Claim | File:line |
|---|---|
| Student invoice route generates | `routes/orders.js:1675-1755` (call at `:1700`) |
| Vendor invoice route | `routes/billing.js:674-712` |
| Vendor chain | `routes/billing.js:38`; `middleware/auth.js:50-86` |
| Pickup issuance | `routes/vendor.js:55-66, 1017, 1130` |
| Eligibility | `utils/invoice/invoice-resolver.js:18-34` |
| Idempotent issuance | `utils/invoice/invoice-resolver.js:198-347` |
| Existing-invoice integrity | `utils/invoice/invoice-resolver.js:152-192` |
| Active template resolver | `utils/invoice/invoice-resolver.js:43-136` |
| Invoice data/reconciliation | `utils/invoice/invoice-data.js:37-70, 111-260` |
| Renderer | `utils/invoice/invoice-generator.js:353-475` |
| Fonts/Roboto | `utils/invoice/invoice-generator.js:95-110, 374-379` |
| Numbering | `utils/invoice/invoice-number.js:18-26` |
| Storage guards | `utils/invoice/storage.js:56-63, 148-179` |
| Upload validation | `utils/invoice/pdf-validate.js:21-99` |
| Template lifecycle | `utils/invoice/template-service.js:63-218, 396-567` |
| Models | `models/Invoice.js:8-112`; `models/InvoiceTemplate.js:48-57`; `models/InvoiceCounter.js:5-16` |
| Editor coordinate conversion | `public/js/billing-template-editor.js:332-343` |
| Completed Orders UI | `views/vendor/completed-orders.ejs:16-162` |
| Order details UI | `views/vendor/order-details.ejs:47-69` |
| Student invoice card | `views/orders/show.ejs:122-131` |
| Business rules | `.AI/Business Rules.md:220-229` |
| Original contract | `.AI/Reports/Archive/billing-template/00_PRODUCT_CONTRACT.md` |
| History | `.AI/History.md:88-112` |
| Status drift | `.AI/Status.md:42, 166, 178` |
