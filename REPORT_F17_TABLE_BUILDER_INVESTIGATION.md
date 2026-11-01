# F17-A — Manual Invoice Item Table & Column Builder

**Architecture investigation. No application source was modified.**
Date: 2026-11-01 · Scope: `public/js/billing-template-editor.js`, `views/vendor/billing-template.ejs`,
`utils/invoice/{header-measure,mapping,template-service,invoice-generator,invoice-data}.js`,
`models/InvoiceTemplate.js`, `routes/billing.js`, billing unit + Playwright suites.

---

## 0. Headline finding (read this first)

**The "Column Layout" panel currently on screen has no behaviour at all. It is static markup.**

`views/vendor/billing-template.ejs` (lines 199–228, all **uncommitted** — `git show HEAD:` has no
`Column Layout` block) defines a complete F17 column-builder UI:

| Control | Line | Listener bound? |
|---|---|---|
| `#billing-table-width` (Table width, `value="500"`) | 206 | **none** |
| `#billing-column-gap` (Column gap, `value="4"`) | 207 | **none** |
| `#billing-table-width-used` (blue bar) | 212 | **none** |
| `#billing-table-width-text` ("Table width: 500 pt \| Used: 0 pt \| Remaining: 500 pt") | 214 | **none** |
| `#billing-column-config-list` (column cards container) | 218 | **never populated** |
| `#billing-add-column` ("Add Column") | 221 | **none** |
| `#billing-reset-columns` ("Reset to Measured") | 222 | **none** |
| `#billing-show-guides` (checkbox) | 224 | **none** |

`grep -n "add-column\|table-width\|column-config\|boundary\|reset-columns\|show-guides"`
over `public/js/*.js` returns **zero matches**. The only script the page loads is
`/js/billing-template-editor.js` (view line 239), and it contains no column-builder code.

So the panel is a mock-up: the numbers in it are the literal strings typed into the EJS, and the
CSS classes `.column-config-card`, `.column-boundary-handle`, `.column-anchor-marker` are dead styles.

Everything the vendor *believes* they are configuring in that panel (table width, gap, per-column
width/alignment/padding) is written nowhere, sent nowhere, and validated nowhere. That single fact
explains most of the reported inconsistencies — the remaining ones are genuine geometry bugs in the
F16 overlay/measurement layer that does work. Both are itemised in §2.

---

## 1. Current architecture and data flow

### 1.1 Storage model

`models/InvoiceTemplate.js`

```
InvoiceTemplate  (one document per shop)
 ├─ shop (unique)
 ├─ currentVersionId → subdocument _id (the "active pointer")
 ├─ nextVersion
 └─ versions[]  (immutable revisions)
     ├─ version, originalFileKey, sha256, byteSize, pageCount, pageSizes[{width,height}]
     ├─ mapping        (Mixed — the whole geometry document)
     ├─ mappingHash / previewMappingHash
     └─ status: uploaded | configured | previewed | active | superseded | archived
```

`mapping` (as normalised by `utils/invoice/mapping.js:validateMapping`) is:

```
{
  schemaVersion: 2, page: 0,
  taxMode, cgstRateBp, sgstRateBp,
  constants: { sellerNote, termsText },
  fields: { invoiceNumber: {x, y, align, fontSize, font, maxWidth, maxLines, lineHeight, truncate}, … },
  itemTable: {
    originX, originY, rowHeight, maxRowsFirstPage, baselineOffsetFromRowTop,
    tableWidth, columnGap,                 ← written, never read by the renderer
    columns: [ {key, x, width, align, alignment, label, headerText,
                enabled, order, widthUnit, leftPadding, rightPadding,
                headerAnchorX, fontSize, font, maxLines} ],
    continuation: { originY, bottomMargin, showPageNumbers }
  },
  continuationTotals: { subtotal: {...}, total: {...}, … } | null
}
```

Issued invoices freeze the result: `models/Invoice.js` stores the generated PDF bytes plus an
immutable snapshot (`utils/invoice/invoice-snapshot.js`) including `template.versionId`,
`template.mappingHash` and `template.sha256`. **A mapping change can never alter an issued invoice** —
the PDF is stored, not re-rendered (`tests/unit/invoice-flow.test.js`, "an issued invoice whose
stored PDF disappeared is reported, never reissued").

### 1.2 The pipeline, end to end

```
Upload PDF ──► validateTemplatePdf (pdf-validate.js) ──► store original + pageSizes
                                                            │
Editor page  GET /vendor/menu/billing-template ──► routes/billing.js:170-230 builds `config`
   config = { versionId, pageSizes, mapping, mappingFrozen, saveUrl, previewUrl,
              activateUrl, measureHeadersUrl: "/vendor/menu/billing-template/measure-headers" }
                                                            │
Step A  click canvas (mode "table")  ──► editor.js:701-733
   originX/originY = clicked PDF point
   columns = buildColumns(originX, rowHeight)          ← 5 auto columns (editor.js:350)
   then measureAndApplyColumns() POST /measure-headers ← editor.js:294
                                                            │
Step B  measure-headers ──► template-service.js:226 measureTemplateHeaders
   reads the PDF, scans a text band around the *saved* originY (header-measure.js:42-47)
   buildColumnsFromMeasured() → {columns, tableWidth}   (header-measure.js:138)
                                                            │
Save    POST /mapping ──► template-service.saveMapping ──► validateMapping (mapping.js:250)
   • per-column normalize (key enum, page bounds, width ≥ 10, maxLines ≤ row capacity)
   • drops disabled columns entirely (mapping.js:291)
   • requires keys description+quantity+unitRate+lineAmount (mapping.js:81, 293-296)
   • sorts by `order`, then RE-DERIVES x cumulatively from originX + width + columnGap (mapping.js:313-334)
   • clamps width to the remaining table width (mapping.js:321-322)
                                                            │
Sample  POST /preview ──► renderSampleInvoice ──► generateInvoicePdf (invoice-generator.js:337)
                                                            │
Activate activateVersion (requires previewMappingHash === mappingHash)
                                                            │
Issued   ensureInvoiceForOrder ──► same renderer ──► Invoice document + stored PDF
```

### 1.3 What the renderer actually consumes

`invoice-generator.js`

| Consumed | Where |
|---|---|
| `itemTable.originY`, `rowHeight`, `maxRowsFirstPage`, `baselineOffsetFromRowTop` | 360-361, 379, 255 |
| `itemTable.continuation.{originY,bottomMargin,showPageNumbers}` | 362-364, 384, 403-425 |
| `column.x`, `column.width`, `column.leftPadding`, `column.rightPadding` | 254-300 |
| `column.alignment ‖ column.align`, `column.fontSize`, `column.maxLines`, `column.font` | 277-299 |
| `column.key` → `COLUMN_VALUES` getter | 61-68, 256 |
| **`itemTable.tableWidth`** | **never** |
| **`itemTable.columnGap`** | **never** (only used to derive `x` at save time) |
| **`column.headerAnchorX`** | **never** |
| **`column.label` / `headerText`** | **never** (continuation headers are re-derived from `key`, 403) |

`COLUMN_VALUES` is the complete set of supported cell data sources:

```js
description → line.description     quantity  → line.quantity
unitRate    → line.unitRateText    lineAmount→ line.lineAmountText
serial      → line.index           foodType  → line.foodType   // always "" (invoice-data.js:64,277)
```

That is the **only** list the F17 data-field dropdown may offer, and `foodType` is currently
always empty, so effectively five usable sources.

The renderer draws **no table borders and no headers on page 1** — the vendor PDF's own printed
headings are the headers. It only writes cell text inside the configured columns. This is correct
behaviour and must be preserved (F17 must not "erase" or duplicate printed headings).

---

## 2. Exact causes of the reported problems

Each symptom below was traced to code, not guessed.

### 2.1 `Table at 73, 618 · 10 rows` is origin + a typed row count, not a size

`public/js/billing-template-editor.js:281`

```js
tableInfo.textContent = mapping.itemTable
  ? `Table at ${originX.toFixed(0)}, ${originY.toFixed(0)} · ${maxRowsFirstPage} rows`
```

- It prints the **origin**, never the width or height. The `10 rows` is `#billing-maxrows`
  (default 10), not the number of rows that actually fit in the printed area.
- PDF user space is bottom-up, so `y = 618` is 224 pt *from the bottom*, not "618 px down".
  A vendor clicking near the top of the page reads `618` and concludes the placement is wrong.
- There is no vertical validation anywhere: `mapping.js:250-270` only checks
  `0 ≤ originY ≤ pageHeight`. Nothing checks `originY − maxRowsFirstPage × rowHeight` against the
  page bottom, the printed table's bottom, or the totals block. A table can silently run over the
  totals area or off the page.

### 2.2 `Table width` input shows a value that means nothing

The input is `value="500"` in the markup and nothing ever writes to it (see §0). In this checkout
the number on screen **cannot change**, so:

- If a screenshot shows `30 pt`, that value is not produced by any code in this tree. The only
  `30 pt` that occurs naturally in the system is the **measured serial column width** (`#` at x=48,
  `Item` at x=78 → 30 pt, exactly the numbers in `scripts/verify-column-alignment.mjs`). That is
  consistent with a build where the "Table width" box was bound to `columns[0].width`, and with
  the vendor reading a column width as the table width. It is also consistent with a
  browser-restored form value on reload.
- Either way the structural defect is identical: **there are four competing definitions of "table
  width" and the panel is authoritative for none of them.**

| Where | Value | Used for |
|---|---|---|
| `billing-template.ejs:206` | `500` (static) | nothing |
| `billing-template.ejs:214` | `"Table width: 500 pt \| Used: 0 pt \| Remaining: 500 pt"` (static string) | nothing |
| `billing-template-editor.js:171` | `pageSize().width − originX − 24` | drawing the green rectangle |
| `mapping.js:303` | `clamp(round(tableWidth), 100, pageWidth − 48)`, default `500` | clamping column widths |
| `invoice-generator.js` | — | **never read** |

### 2.3 `Table width: 500 pt | Used: 0 pt | Remaining: 500 pt` is a literal

`billing-template.ejs:214` is a hardcoded sentence. `Used` is not computed from anything, so it is
always `0` and `Remaining` always equals the hardcoded table width. No code computes the sum of
column widths + gaps anywhere in the client. (The closest thing that exists is
`mapping.js:313-334`, server-side, which clamps silently instead of reporting.)

### 2.4 Blue column labels overlap the printed PDF headings

`billing-template-editor.js:202`

```js
ctx.fillText(label, colX + 2, start.y - 4);   // start.y = table originY, i.e. the table's TOP edge
```

The label is drawn 4 px **above the top of the table box**, with the canvas text baseline at the
bottom — i.e. exactly in the band occupied by the vendor's printed column headings. This is a
placement bug in the overlay, not a CSS issue, and it gets worse the smaller the first row height is.

Two aggravating factors:

- `columnLabel()` (198-209) returns `key` for anything unmapped, so a measured/foreign key prints raw.
- Font size is 10px regardless of zoom (`ctx.font = "10px sans-serif"`), so at mobile widths the
  labels occupy a large share of the table.

### 2.5 Some guides extend past the visible table boundary

Two separate mechanisms:

1. **Draw-time mismatch.** The box is drawn `pageWidth − originX − 24` wide (line 171) while the
   guides are drawn from `column.x` / `column.width` (186-196). For columns that came from
   `buildColumns()` (`available = width − originX − 36`, line 352) the two formulas differ by 12 pt;
   for **measured** columns the rightmost x is `pageWidth − 24`, and because gaps are not counted in
   the box, the last guide can sit on or outside the box's right edge.
2. **Save-time silent overflow.** `mapping.js:321-322`:

   ```js
   const maxWidth = tableWidth - (currentX - tableRaw.originX);
   col.width = Math.min(col.width, Math.max(10, maxWidth));
   ```

   When the columns and gaps already exceed `tableWidth`, `maxWidth` goes negative,
   `Math.max(10, negative)` = `10`, and the column is placed anyway — 10 pt wide, **beyond the end of
   the table**. There is no `columns_exceed_table_width` error, so the vendor only sees guides
   sticking out, and the reloaded mapping contains columns outside their own table.

### 2.6 Columns are auto-generated, and the "measurement" step silently no-ops

This is the workflow problem, and it is two bugs stacked:

**a) Placement creates five columns immediately.** `billing-template-editor.js:701-716` calls
`buildColumns(originX, rowHeight)` (350-373) on click: serial, description, quantity, unitRate,
lineAmount, with percentage-ish splits. The vendor never asked for them, and there is no state in
which the table exists with **zero** columns.

**b) The measurement request cannot succeed on a fresh template.** `measureAndApplyColumns()`
(294) fires immediately after the click and POSTs only `{ versionId }`. The route
(`routes/billing.js:385-400`) and `measureTemplateHeaders` (`template-service.js:226-263`) reload the
**saved** mapping from MongoDB and bail with `missing_item_table` if there is none:

```js
if (!version.mapping?.itemTable) return res.json({ ok: false, reason: "missing_item_table" });
```

So on first configuration the call always fails. The failure is swallowed by a `catch` +
`console.warn` (editor.js:329-331) — the vendor gets no message beyond the optimistic
"Item table placed. Measuring column headers…" (729) that precedes it. The five auto columns stay.

Even after a save, measurement uses the **stale stored** `originY`/`rowHeight`, so the guides are
measured around wherever the table used to be, not where the vendor just clicked.

**c) The text band assumes headers sit within 1.5 row heights above the origin.**
`header-measure.js:42-47`:

```js
const headerBandTop = tableOriginY + rowHeight * 0.2;
const headerBandBottom = tableOriginY + rowHeight * 1.5;
```

With the E2E fixture (`tests/e2e/billing-template.spec.js:44-47`: headings at y = 590, table origin
542, rowHeight 22) the band is `546…575` — the headings at 590 are **15 pt outside** it, and the
fallback band (`originY … originY + 3 × rowHeight` = `542…608`) only rescues it by luck. Any vendor
with more air between the heading row and the first item row gets `no_header_text_found`, or worse,
gets cell text measured as a heading.

**d) The measurement output does not survive validation.** `buildColumnsFromMeasured`
(`header-measure.js:138-198`) emits `alignment`, `label`, `headerText`, `order`, `widthUnit` — but
**no `align`**. Consequences:

- `mapping.js:172` accepts it (falls back to `alignment`), so the *saved* mapping is fine;
- but the client applies the raw response straight into state (editor.js:315-322), and then
  `drawItemTableOverlay` line 217 does `column.align[0].toUpperCase()` on a column with no `align`
  → **TypeError, thrown inside the overlay draw, uncaught**. The rest of the overlay (and every
  later draw call in that frame) aborts. This is why a measured layout can look half-drawn.
- `scripts/verify-column-alignment.mjs:79-83` still logs `align=undefined` and was evidently an
  in-repo debugging aid for exactly this class of mismatch.

### 2.7 `No fields placed yet` while table guides are visible

`renderFieldList()` (editor.js:233-285) populates `#billing-field-list` from
`mapping.fields` only — the text fields (invoice number, totals, …). The item table lives under
`mapping.itemTable` and is rendered separately as canvas guides. So an empty
`mapping.fields` prints "No fields placed yet." while the table overlay is fully drawn. The message
is technically correct but reads as a contradiction because both live in the same visual panel.

### 2.8 Additional defects found while tracing (not in the bug list, but they will bite F17)

| # | Defect | Evidence |
|---|---|---|
| 1 | Only **six** column keys can ever be saved, and the four "required" ones are mandatory → a 2- or 3-column table is **impossible** (`missing_column:quantity`). | `mapping.js:81, 293-296` |
| 2 | Column identity **is** the data field → two columns cannot read the same field, so the vendor cannot build e.g. a second description column or split name/price. | `mapping.js:87-93`, `normalizeColumn` |
| 3 | `enabled: false` columns are **discarded on save** (`continue`), so "disable" is really "delete"; re-enabling after reload is impossible. Disabling a required column fails validation. | `mapping.js:291` |
| 4 | `column.widthUnit: "%"` is converted to pt **at save time** (313-319) and the unit flag is then re-normalised to `"pt"` — the percentage intent is destroyed on first save. | `mapping.js:172, 317-319` |
| 5 | Widths are silently **shrunk** to fit (321-322) — the exact "silently rescale" behaviour §4 asks to avoid; there is no error, so the sample invoice quietly differs from the editor. | `mapping.js:321-322` |
| 6 | Continuation-page headings ignore `column.label`/`headerText` and are re-derived from `key` with a hardcoded ternary → a custom column name prints as `Description`/`Rate`/… on page 2+ while the editor shows the vendor's name. | `invoice-generator.js:403` |
| 7 | `truncate` is hardcoded to `column.key === "description"`; every other column **throws** `text_overflow` on overflow instead of ellipsizing. | `invoice-generator.js:279` |
| 8 | `headerAnchorX` is computed and stored but never read; the renderer recomputes anchors from x/width/padding. Two sources of truth for the same number. | `mapping.js:324-331` vs `invoice-generator.js:290-298` |
| 9 | No continuation-page vertical bounds check either: `continuationRows = floor((originY − bottomMargin)/rowHeight)` can exceed the printable area. | `invoice-generator.js:362-364` |
| 10 | The measurement endpoint accepts an arbitrary mapping state and re-measures on every call; header text is matched by regex against a fixed English vocabulary, so a Gujarati/Hindi master silently produces `no_matching_headers`. | `header-measure.js:99-131` |

---

## 3. Existing schema and renderer limitations

### 3.1 Schema

- **No stable column identity.** `key` is simultaneously identity, ordering fallback
  (`DEFAULT_COLUMN_ORDER`) and data binding. This is *the* blocking limitation for an
  arbitrary column builder.
- **No `gapAfter`.** The gap is global (`itemTable.columnGap`) although the vendor has been shown a
  per-column gap field in the mock-up (§0).
- **No per-column padding in the spec's sense** — `leftPadding`/`rightPadding` exist and are used.
- **`enabled` is transient** (see 2.8-3).
- **`order` is a separate integer** that must be kept consistent with array order; `validateMapping`
  sorts by it, so a stale `order` silently reorders the table.
- **No table height** — only `maxRowsFirstPage × rowHeight`, both stored separately, so the vertical
  extent is implicit and cannot be validated as a rectangle.
- `tableWidth` is stored but inert (see 1.3).
- `schemaVersion` is pinned to `2` in `MAPPING_SCHEMA_VERSION` and is written into every mapping, but
  **nothing reads it back** — there is no version-aware normalisation today, which is why F16 fields
  had to be bolted on with defaults instead of a schema branch.

### 3.2 Renderer

- Assumes `column.key` is a data-field name (`COLUMN_VALUES[column.key]`).
- Assumes `column.x` is already materialised; it never applies gaps. **Good** — keep this: one
  materialisation point (save) makes issued PDFs reproducible.
- Draws no rules/borders, which is correct for overlay-on-vendor-PDF and must not change.
- Draws continuation headings from `key` (bug 2.8-6).
- Aborts the whole render on any cell overflow except `description` (2.8-7).
- `RENDERER_VERSION = 1` is recorded in every snapshot (`invoice-snapshot.js`), so a renderer change
  is detectable in historical records.

### 3.3 What the renderer guarantees for F17

Because issued PDFs are **stored bytes**, changing the column schema cannot alter any historical
invoice. `Invoice.template.mappingHash` / `sha256` / `versionId` in the snapshot keep provenance.
The only re-render paths are the vendor sample (`renderSampleInvoice`) and new invoices.

---

## 4. Proposed two-stage workflow

Two independent editors over one document, never mixed:

### Stage A — Table area (`itemTable`, no `columns`)

The vendor positions and sizes a rectangle; **no columns are created**.

1. Upload PDF → open template settings.
2. `Place table origin` → click the **top-left corner of the table area**.
   Recorded as `originX`, `originY` in PDF pt (y = top edge of row 1).
3. Drag the four corner handles to set `tableWidth` and the vertical extent
   (`tableHeight`, with `rowHeight` and `maxRowsFirstPage` derived & editable).
4. Set `rowHeight`, `maxRowsFirstPage`, `baselineOffsetFromRowTop`.
5. Optional: `Suggest from printed headings` runs measurement **on demand** and only
   *proposes* a rectangle + columns; accepting it is an explicit button. Measurement is never
   automatic and never overwrites a manual layout.

Stage A stores **no data fields**, so there is nothing to misalign and nothing to auto-generate.

### Stage B — Columns (`itemTable.columns`)

Enabled as soon as a table exists. Empty at first: `No columns yet. Add a column to print item data.`

`+ Add Column` appends one column with sane defaults (`description`, 120 pt, gap 4, left, enabled).
Every column card exposes exactly the fields the brief lists:

| Control | Field | Notes |
|---|---|---|
| Name | `label` | free text, defaults from the data field |
| Data field | `field` | dropdown of the **five** real sources (`description, quantity, unitRate, lineAmount, serial`); `foodType` only if/when the snapshot populates it |
| Width (pt) | `width` | number + canvas drag handle |
| Gap after (pt) | `gapAfter` | number, 0–40 |
| Alignment | `align` | L / C / R segmented control |
| Padding | `paddingLeft`, `paddingRight` | 0–20 |
| Enabled | `enabled` | toggle — **persisted**, not dropped |
| Reorder | drag handle | array order is the layout order |
| Remove | ✕ | with undo (single-step) |

Save is blocked **only** on genuinely invalid input: total width + gaps > table width (named
overflow), width < 10, or a required text field missing. Never silently rescaled.

### Why this is better than the current implementation

- The table is a **container**; columns are **contents**. Today one click creates both, and the
  contents are then re-derived by a measurement pass the vendor did not ask for and cannot inspect.
- The vendor's numbers become the source of truth. Today the numbers on screen are hardcoded and
  the saved mapping is recomputed server-side from a different formula.
- A two-stage flow makes "no columns" a legal state, which is what "empty table" means — and it
  removes the `missing_item_table`/`no_header_text_found` failure paths from first-run entirely.

---

## 5. Proposed column schema (v3)

```jsonc
itemTable: {
  originX: 73.0,                 // pt, left edge (PDF user space)
  originY: 618.0,                // pt, TOP edge of row 1 (y grows upward)
  tableWidth: 480.0,             // pt, authoritative (was inert)
  rowHeight: 22.0,
  maxRowsFirstPage: 10,
  baselineOffsetFromRowTop: 11.0,
  continuation: { originY: 732, bottomMargin: 60, showPageNumbers: true },

  columns: [                     // ordered; array index == draw order
    { id: "c1", field: "serial",      label: "#",           width: 35,  gapAfter: 5, align: "center",
      paddingLeft: 2, paddingRight: 2, fontSize: 9, maxLines: 1, enabled: true, truncate: false },

    { id: "c2", field: "description", label: "Description", width: 190, gapAfter: 8, align: "left",
      paddingLeft: 2, paddingRight: 2, fontSize: 9, maxLines: 2, enabled: true, truncate: true },

    { id: "c3", field: "quantity",    label: "Quantity",    width: 45,  gapAfter: 5, align: "center",
      paddingLeft: 2, paddingRight: 2, fontSize: 9, maxLines: 1, enabled: true, truncate: false },

    { id: "c4", field: "unitRate",    label: "Rate",        width: 65,  gapAfter: 8, align: "right",
      paddingLeft: 2, paddingRight: 2, fontSize: 9, maxLines: 1, enabled: true, truncate: false },

    { id: "c5", field: "lineAmount",  label: "Amount",      width: 75,  gapAfter: 0, align: "right",
      paddingLeft: 2, paddingRight: 2, fontSize: 9, maxLines: 1, enabled: true, truncate: false }
  ]
}
```

Decisions worth reviewing:

- **`id` + `field` are separate.** `id` is identity (stable across reorder/rename/edit);
  `field` is the binding. This is what allows N columns, repeated fields and custom labels.
- **`gapAfter` replaces the global `columnGap`.** It matches what the UI already advertises and
  makes "gap after the last column" meaningful (`0`).
- **`order` is dropped.** Array order is the layout order; nothing to keep in sync.
- **`x` is still stored after normalisation** (materialised by the server on save) even though the
  vendor edits widths/gaps. Rationale: the renderer stays dumb and deterministic, and an issued
  invoice can always be reproduced from `mapping + mappingHash`. Store `x` on save, recompute on
  every save — never trust a client-sent `x`.
- **`tableWidth` becomes authoritative** for validation and for the editor rectangle, and is also
  what the renderer *may* use for continuation-heading placement (it currently derives anchors
  per column, which is fine).
- **`enabled: false` is kept** in the array, skipped at draw + validation, so toggling is reversible.
- **`truncate` becomes per column** instead of hardcoded to `description`.
- **No `headerAnchorX`** — delete the field; the anchor is derived at draw time from
  `x, width, padding, align` (one source of truth).

`MAPPING_SCHEMA_VERSION` → `3`; v1/v2 are upgraded **in memory** on read (§7).

---

## 6. Geometry calculation strategy

### 6.1 Single coordinate system

All persisted geometry is **PDF user-space points on the mapped page**, origin bottom-left
(consistent with `mapping.fields.y` and `viewport.convertToPdfPoint`). The editor converts
pixels ⇄ pt through the live PDF.js viewport (`editor.js:104-126`); nothing outside that pair ever
touches CSS pixels.

`originY` is the **top edge of row 1**. Baseline of row *i* =
`originY − i × rowHeight − baselineOffsetFromRowTop` (matches `invoice-generator.js:255`).
This must be stated in the UI, because "place origin" today silently means "row top", while vendors
tend to click the baseline.

### 6.2 Cumulative horizontal layout (materialised on save)

```
cursor = originX
for i in columns where enabled:
    column.x = cursor
    cursor   = cursor + column.width + column.gapAfter
```

- Column 1 starts at the table's left edge.
- Column *n* starts after every preceding `width + gapAfter`.
- The renderer consumes only the resulting `x`/`width` (unchanged behaviour).
- Overlap is therefore structurally impossible; gaps are visible in the editor as the empty strip
  between two columns.

### 6.3 Remaining space and overflow

```
used      = Σ (width_i + gapAfter_i)          // last gapAfter should be 0 but is included if set
remaining = tableWidth − used
```

- `remaining > 0`: green, `Remaining 52 pt` + a hatched strip drawn at the right of the table.
- `remaining == 0`: table full.
- `remaining < 0`: **red**, `Overflow 12 pt`, the overflowing column's card is highlighted, `Save`
  stays enabled but the server rejects with `columns_exceed_table_width` and the offending column id.
  The vendor fixes a width — nothing is rescaled.
- The editor never moves the table, never changes another column, and never lets a column cross
  the right edge (the canvas clamps the drag at `tableWidth` and shows the clamp).
- Vertical: `tableHeight = maxRowsFirstPage × rowHeight` is drawn as the green rectangle; if it
  crosses the page bottom margin or the totals block, show a warning band (not an error) — the
  renderer keeps working, it just prints where told.

### 6.4 Dragging ↔ numbers synchronisation

One state store, two views:

- `columns[i].width` is the only number. The canvas handle writes `width` (rounded to 0.5 pt, min 10);
  the number input writes the same property. No parallel DOM-derived state.
- Dragging a boundary changes exactly one `width`; every later `x` is **derived** (`xOf(i)`), so
  column *i+1* slides right/left while the table and all earlier columns stay put.
- Dragging the table's corner changes `tableWidth` (and vertical extent), never column widths.
- Canvas interaction is pointer-events based on the overlay canvas (today `pointer-events: none`,
  view line 12 — must change for handles), with handles drawn in a separate DOM layer so hit
  targets are 24 px on touch.

---

## 7. Backward compatibility

Stored mappings in the wild, and the plan for each:

| Shape | Marker | Read strategy | Write strategy |
|---|---|---|---|
| **F11-era five-column** | `schemaVersion: 1`, `itemTable.columns[].key`, no paddings | `key` → `field`; `align` → `align`; padding default 2 | upgraded on first save by the vendor only |
| **Percentage legacy** | `column.widthUnit === "%"` | `width` interpreted as a share of `tableWidth`, keeping `%` intent | **keep `%`** in the new schema (`widthUnit` retained, resolved in `resolveColumnWidths`) instead of destroying it at save (fixes 2.8-4) |
| **F16 measured** | columns carry `alignment`, `label`, `headerText`, `order`, `widthUnit:"pt"`, `x` | `alignment` → `align`; `order` → array position (stable sort by `order`) | rewritten to v3 with `id` assigned on save |
| **New manual (v3)** | `schemaVersion: 3`, `id` + `field` + `gapAfter` | direct | direct |
| **Archived revisions** (`status:"archived"`, F15) | — | untouched, read-only, hidden from the editor | never rewritten |

Rules:

1. **No destructive migration.** Nothing is rewritten in the database until a vendor saves in the new
   editor; the normaliser converts on read in memory.
2. **No automatic reset** of any configuration (restriction §F15/F17).
3. **Historical invoices untouched** — their PDFs are stored bytes with a frozen snapshot (see §3.3).
4. **Activation gate unchanged**: a mapping whose hash changed still requires a fresh sample
   preview (`activateVersion` → `preview_required`). This means upgrading a draft mapping is safe;
   an *active* mapping is frozen (`mapping_frozen`) and can only be changed by uploading a new version.
5. **`schemaVersion` becomes load-bearing**: `validateMapping(raw)` branches on it, so old payloads
   normalise identically to before. The current code already writes `2` but ignores it — F17 makes
   it real, which is a prerequisite for ever adding v4.
6. **Two columns minimum drops to one allowed** (only `description` required? — see open question 1).

---

## 8. Files that would need modification

| File | Change | Risk |
|---|---|---|
| `utils/invoice/mapping.js` | `MAPPING_SCHEMA_VERSION = 3`; v1/v2→v3 read normalisers; `id`/`field`/`gapAfter`/`truncate`; drop `REQUIRED_COLUMNS` enforcement (or reduce); keep-but-skip disabled columns; overflow as a named error instead of silent clamp; materialise `x`; drop `headerAnchorX`; keep `%` widths | **High** — single validation choke point for every mapping write |
| `utils/invoice/invoice-generator.js` | `COLUMN_VALUES[column.field ?? column.key]`; continuation headings from `column.label`; per-column `truncate`; no other drawing change | **Medium** — touches every generated invoice |
| `utils/invoice/header-measure.js` | Demote to suggestion-only: accept explicit `originY`/`rowHeight`, widen/derive the header band from the actual first-row baseline, emit `field` (not `key`) + `align`, alignment no longer missing; stop shifting columns left (`x = Math.min(x, maxX - width)`) | Medium |
| `utils/invoice/template-service.js` | `measureTemplateHeaders` must accept unsaved geometry (`originX/originY/rowHeight` in the POST body) instead of requiring a saved `itemTable` | Low |
| `routes/billing.js` | `/measure-headers` accepts geometry in body; `/mapping` response includes normalised `columnGeometry` (x/used/remaining/overflow) so the editor can reconcile after save | Low |
| `views/vendor/billing-template.ejs` | Replace the mock-up panel with the two-stage UI; drop dead CSS (`.column-config-*`, `.column-boundary-handle`, `.column-anchor-marker`) or repurpose it; overlay canvas needs `pointer-events: auto` | Medium |
| `public/js/billing-template-editor.js` | New `tableEditor` + `columnBuilder` modules; remove `buildColumns()` auto-generation; fix label placement (2.4); fix `column.align[0]` crash (2.6d); live used/remaining; drag handles; reorder; delete the `.backup` file | **High** — the largest change |
| `tests/unit/invoice-mapping.test.js` | v1/v2/v3 normalisation, overflow error, disabled persistence, `%` retention, `id` stability | — |
| `tests/unit/invoice-columns.test.js` *(new)* | cumulative geometry matrix (§10) | — |
| `tests/unit/invoice-field-fit.test.js` | per-column truncate, overflow naming | — |
| `tests/unit/invoice-render.test.js` | continuation headings from `label`; 2/3/6-column renders | — |
| `tests/e2e/billing-template.spec.js` | Stage A→B flow, add/resize/reorder/remove, overflow, reload persistence, mobile 393×852 & 414×896 | — |
| `scripts/verify-column-alignment.mjs` | delete (its `align=undefined` debugging is what masked 2.6d) | — |
| `views/partials/menu-manager.ejs` | none expected (billing card untouched) | — |

Not touched: `models/InvoiceTemplate.js` (mapping is `Mixed`), `models/Invoice*.js`, payment/OTP/QR/
auth, `utils/invoice/storage.js`, F15 reset flow.

---

## 9. UI wireframe

### Desktop (≥ 960 px) — two-column layout, unchanged shell

```
┌──────────────────────────── Billing Template ────────────────────────────┐
│ Draft v3 — configure the item table, then add columns.                    │
├───────────────────────────────────┬──────────────────────────────────────┤
│                                   │  [ 1 · Table area ]  [ 2 · Columns ] │  ← segmented
│   ┌───────────────────────────┐   │  ─────────────────────────────────── │
│   │  ruler: │# │Descrip│Qty…  │   │  STEP 1 — TABLE AREA                 │
│   ├───────────────────────────┤   │  Origin X 73      Origin Y 618       │
│   │  ████ vendor PDF ███████  │   │  Width  480 pt    Height 220 pt      │
│   │  ┌─ ─ ─ ─ ─ ─ ─ ─ ─┐ ◢   │   │  Row height 22    Rows on p1 10      │
│   │  │  0 0 0 0 0 0 0   │     │   │  Baseline offset 11                  │
│   │  │  empty table     │     │   │  ┌ Suggest from printed headings ┐   │
│   │  │  (no columns)    │◣    │   │  └ suggested only, never applied ┘   │
│   │  └─ ─ ─ ─ ─ ─ ─ ─ ─┘     │   │  … or STEP 2 — COLUMNS               │
│   └───────────────────────────┘   │                                      │
│   remember: y counts up from the  │  Used 463 · Remaining 17 · Overflow 0│
│   bottom of the page              │  ██████████████████████████░░░       │
│                                   │  [+ Add column]                      │
└───────────────────────────────────┴──────────────────────────────────────┘
```

Column card (expanded), one per row:

```
┌ ⋮⋮ ── ✎ Description ─────────────── [on] ── ✕ ┐
│ Data field [description ▾]                     │
│ Width [190] pt  Gap after [8] pt               │
│ Align  ( L )( C )( R )     Padding [2] [2]     │
│ Lines [2]   Truncate with … [off]              │
└────────────────────────────────────────────────┘
```

Column card (collapsed, the default once > 4 columns) is a single row:
`⋮⋮  Description   description   190 pt   +8    L   [on]  ✕` with a mini width bar.

### Overlay (the fix for 2.4)

```
┌──── label ruler (separate 22px canvas strip, ABOVE the page image) ─────┐
│      #        Description            Qty   Rate   Amount               │  ← no PDF here
├─────────────────────────────────────────────────────────────────────────┤
│   vendor PDF page image                                                  │
│   ┌──────────┬──────────────────────────┬────┬─────┬──────┐  ← table rect │
│   │          │                          │    │     │      │     (green)   │
│   │        ← 6pt gap (visible strip) →   │    │     │      │               │
│   └──────────┴──────────────────────────┴────┴─────┴──────┘               │
│                              ▲ 24px drag handles at each boundary         │
└─────────────────────────────────────────────────────────────────────────┘
```

Labels live **outside** the PDF image, in their own strip aligned to the same x scale; drawn guides
stop at the table rectangle. That removes the overlap with printed headings structurally (no pixel
nudging), and the labels scale with the canvas.

### Mobile (≤ 480 px; test at 393×852 and 414×896)

- Mouse-style canvas editing is replaced by: pinch-zoom / pan on the PDF, drag handles enlarged to
  24 pt, and a numeric fallback for every value.
- Stage selector becomes a full-width segmented control; the column list is a stack of cards.
- Each card's fields go single-column (`billing-grid` already collapses at 720 px, view line 31).
- The label ruler becomes a horizontal scroller synced to the canvas; labels are abbreviated
  (`Desc`, `Qty`, `Rate`, `Amt`) below 420 px.
- Width/gap/alignment are always reachable without the canvas, so the flow works at 100 % zoom.

---

## 10. Testing and acceptance plan

### 10.1 Unit — `tests/unit/invoice-columns.test.js` (new)

| # | Test | Assertion |
|---|---|---|
| 1 | 2 columns | saves; `x` = origin, then origin+width+gap; no `missing_column` |
| 2 | 3 columns | same + remaining space reported |
| 3 | 5 columns | matches illustration geometry exactly (35/5, 190/8, 45/5, 65/8, 75/0) |
| 4 | 6+ columns (7) | no key-enum error; every column draws |
| 5 | repeated `field` (two description columns) | allowed, distinct `id`s |
| 6 | widths: min 10, fractional 0.5 | rounded to 3 dp, never < 10 |
| 7 | gaps: 0 and 40 | cumulative x honours gap; last gapAfter ignored for remaining |
| 8 | align left/center/right | anchor math: `x+pad`, `x+w/2`, `x+w−pad` |
| 9 | reorder | array order changes `x` order; ids stable |
| 10 | remove | remaining columns re-flow, no phantom width |
| 11 | disable | `enabled:false` persists; skipped in geometry and drawing; re-enable restores |
| 12 | width overflow | `columns_exceed_table_width` + offending `id`; **nothing rescaled** |
| 13 | unused space | `remaining` > 0 reported, not padded out |
| 14 | save → reload → save | byte-identical mapping (idempotent hash) |
| 15 | v1 mapping | upgraded in memory; hash stable across repeated reads |
| 16 | percentage mapping | `%` preserved; resolved widths correct |
| 17 | F16 measured mapping (`alignment`, no `align`) | normalises without throwing |
| 18 | continuation rows | capacity from `originY − bottomMargin`; overflow clamps, never overlaps |

### 10.2 Unit — renderer (`invoice-render.test.js`, `invoice-field-fit.test.js`)

- 2/3/5/7-column sample renders; `pdftotext` text appears at expected x within ±1 pt.
- Continuation header uses `column.label` (custom name), not the derived default.
- Per-column `truncate`: long description ellipsizes; a narrow numeric column fails with
  `text_overflow` naming the column.
- Long description (200 chars) with `maxLines: 2` and `rowHeight: 22`.
- Two different vendor designs (A4 with printed headings tight to row 1; A4 with 48 pt of air) —
  the manual layout is unaffected by either.

### 10.3 E2E (`tests/e2e/billing-template.spec.js`, extended)

1. Upload → Stage A place origin by click → table rect appears, `#billing-column-config-list` is
   **empty** ("No columns yet").
2. Add column ×5 with the illustration values → live `Used/Remaining` text matches the arithmetic.
3. Drag a boundary → width input changes, later columns shift, table origin unchanged, save → reload
   → identical geometry.
4. Reorder via drag → persisted array order.
5. Remove a column → persisted.
6. Overflow (sum > width) → red state, save rejected with named column, sample not generated.
7. Disable a column → saved `enabled:false`, absent from the sample PDF text.
8. Sample invoice generated → activate → issue an invoice → reset (F15) → historical PDF still
   downloads (guards the F15 contract against this change).
9. Mobile 393×852 and 414×896: no horizontal overflow, every control reachable, cards stack.
10. Screenshot artifacts: `f17-stage-a.png`, `f17-stage-b.png`, `f17-overflow.png`,
    `f17-393x852.png`, `f17-414x896.png`.

### 10.4 Acceptance criteria

- Zero columns is a valid saved state; no column is created by placement.
- The number in the table-width box equals `mapping.itemTable.tableWidth` after reload.
- `Σ(width+gapAfter) ≤ tableWidth` always, or the save is refused with a named reason.
- No blue label is drawn over the PDF page image at any zoom.
- Every control in Stage B survives reload (none are decorative).
- `npm test`, `npm run test:e2e:billing`, `npm run test:e2e:invoice-view`,
  `npm run test:e2e:vendor-profile` all green.

---

## 11. Risks and trade-offs

| Risk | Impact | Mitigation |
|---|---|---|
| `mapping.js` is the validation choke point for **every** mapping write | A bug here can block all vendors from saving | v3 normaliser + full v1/v2 fixture suite before switching the default; keep `MAPPING_SCHEMA_VERSION` read branch explicit |
| Renderer edit touches issued-invoice generation | Wrong output for new invoices (history is safe: stored bytes) | Renderer change limited to `field` lookup + label source + `truncate`; golden-PDF text assertions in `invoice-render.test.js` |
| Making `tableWidth` authoritative changes existing layouts | Old mappings had `tableWidth: 500` by default and columns wider than that; enforcing it on read would reject them | Enforce only on **save** of v3; on read, derive `tableWidth = max(stored, rightmost column)` and warn, never reject |
| Dropping the four required columns | A vendor could save a table with only `description`, producing invoices without rate/amount | Keep a soft "recommended columns" hint + activation warning; if legal/compliance needs amount, make it an explicit activation requirement rather than a save error |
| `previewMappingHash` invalidation | Upgrading a mapping forces a new sample before activation | Unchanged, intended behaviour; show it clearly ("Sample required after changes") |
| Drag handles on canvas vs PDF.js re-render | Re-render on resize resets overlay state | Overlay is a separate canvas; state is the single store, redraw is idempotent |
| Measurement treated as optional | Vendors with no printed headings get no help | Suggestion button only; the empty-table + Add column flow needs no measurement at all |
| Scope creep into F15/F16 reports | Conflicting documentation | This report is F17-A only; no source changed |

### Open questions for approval

1. **Minimum viable columns** — may a table contain only `description`? (Recommendation: yes, warn
   at activation; never a save error.)
2. **Vertical extent** — expose `tableHeight` directly, or keep `maxRowsFirstPage × rowHeight`
   (recommended: keep the pair, display the derived height, since the renderer already paginates on
   `maxRowsFirstPage`).
3. **`foodType`** — currently always empty; expose it in the dropdown (harmless, prints nothing) or
   omit it until the snapshot populates it (recommended: omit).
4. **Continuation headings** — print `column.label` above continuation rows by default, or leave the
   continuation page header-free (recommended: print the label, it is already implemented, just with
   the wrong source).

---

## 12. Plain English: how the new two-stage workflow will work, and why it is better

Today the vendor clicks once on the PDF and the app does four things at the same time: it places a
rectangle, invents five columns, tries to guess where the printed headings are, and then quietly
throws that guess away when the guess fails. The "Column Layout" panel underneath looks like it
controls all of this — it has a table width, a gap, an Add Column button, a live width bar — but it
is a drawing. Nothing is connected to it. That is why the table can say it is 500 pt wide in one
place and 30 pt in another, why `Used` is always 0, why the blue labels land on top of the printed
headings, and why guides can stick out past the table: there is no single truth about the table's
geometry, so every place invents its own.

The proposal is to split the job into two steps that each own one thing.

**Step A — decide where the table lives.** The vendor clicks the top-left corner and then drags the
corners until the green rectangle sits exactly over the empty area in their PDF. Width, row height
and rows-per-page are set here, and they are stored in PDF points, the same units the PDF uses. No
columns are created. The rectangle is now a real, saved fact — the one number that everything else
consults. Printed headings are untouched: the app still never draws a header on page 1, so nothing
is duplicated or erased.

**Step B — decide what goes inside.** The vendor presses Add Column as many times as their paper has
boxes. Each column gets a name, a data field (the app offers only the fields it can actually print:
description, quantity, rate, amount, and the row number), a width in points, a gap after it, an
alignment, cell padding, an on/off switch, drag-to-reorder and remove. Columns sit side by side
inside the rectangle, and the editor shows one honest line: used space, remaining space, or the
exact overflow. If the total does not fit, it says so and refuses to save — it never quietly shrinks
everything by 8 % and produces a PDF that looks nothing like the editor. Widening one column slides
the ones after it to the right and leaves the table and the earlier columns exactly where they
were, because only that one width changed.

Automatic heading detection survives as a button, not a step: "suggest from printed headings" can
propose a starting layout, and the vendor either accepts it or keeps typing their own numbers. It is
never applied on its own, and it can no longer overwrite a layout the vendor built.

Why it is better: every number the vendor sees is the number that gets saved and the number the PDF
uses; there is exactly one table width and one place that computes it; the labels move out of the
PDF into a ruler strip so they cannot cover the printed headings; the app stops creating columns
nobody asked for; and a two-column table or a seven-column table is just a different number of cards,
because columns no longer have to be one of five hard-coded names. Nothing is migrated or reset —
existing configurations keep working, old invoices are already frozen as stored PDFs, and a vendor
only moves to the new layout the next time they choose to edit their template.

---

**Status: awaiting architecture approval. No source file, database record, mapping or template was
modified.**
