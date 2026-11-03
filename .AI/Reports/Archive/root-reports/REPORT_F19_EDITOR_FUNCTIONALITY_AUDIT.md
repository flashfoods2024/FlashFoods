# Report F19 — Billing Template Editor: Functionality Audit

**Status:** audit complete, defect report attached, fix plan attached.
**Scope:** public JS editor, billing template view, billing routes, template service, mapping validation, renderer.
**What this report is:** a control inventory, a defect report with root causes, and the implementation plan that follows it.
**What this report is not:** a patch. Implementation is separate and comes after this audit is approved.

---

## 1. Audit method

I traced one complete lifecycle end to end:

`HTML control → editor state object → save request → route → validation → service → MongoDB → editor reload → sample generation → activation`

For each interactive control I recorded:

1. HTML element / id.
2. JavaScript handler or binding.
3. State variable it updates.
4. Backend field it serializes.
5. Validation path.
6. Reload behavior.
7. Whether it currently works.

I read these files directly:

- `public/js/billing-template-editor.js`
- `views/vendor/billing-template.ejs`
- `routes/billing.js`
- `utils/invoice/template-service.js`
- `utils/invoice/mapping.js`
- `utils/invoice/invoice-generator.js`
- `utils/invoice/header-measure.js`
- `models/InvoiceTemplate.js`
- `tests/e2e/billing-template.spec.js`

I did not modify application source files during this audit.

---

## 2. Control inventory

### 2.1 Page-level config and lifecycle

| Control | Element / id | Handler | State | Backend | Validation | Reload | Works? |
|---|---|---|---|---|---|---|---|
| Config bootstrap | `#billing-config` | `init(JSON.parse(...))` at module load | `state.mapping`, `state.page`, `state.scale`, `state.viewport` | n/a | n/a | On full page reload only | Yes |
| PDF load + render | `billing-canvas` + pdf.js | async IIFE at end of `init()` | `state.pdfPage`, `state.viewport`, `state.scale` | n/a | n/a | No; re-render only on resize | Yes |
| Save positions | `#billing-save` | `saveMapping()` | serializes `state.mapping` | `POST /vendor/menu/billing-template/mapping` | `validateMapping()` in `mapping.js` | Editor adopts `payload.mapping` | Partial — see Bug A/B/D |
| Save + sample | `#billing-preview` | `saveMapping({ silent:true })` then `POST config.previewUrl` | same as Save positions | mapping route, then `POST /vendor/menu/billing-template/preview` | same mapping validation, then renderer | On success opens sample in new tab | Partial — see Bug C |
| Update Template | `#billing-update` | `POST config.updateUrl` then `setTimeout(()=>location.reload(), 600)` | none captured before reload | `POST /vendor/menu/billing-template/update` | `createDraftFromActive()` | Hard reload | No — see Bug A/B/D |
| Activate | `#billing-activate` | `saveMapping({ silent:true })` then `POST config.activateUrl` | same as Save positions | mapping route, then `POST /vendor/menu/billing-template/activate` | mapping validation, then `activateVersion()` | Hard reload | Yes, once mapping is valid |
| Field placement mode | `#billing-mode-field` | sets `state.mode = "field"` | `state.mode` | n/a | n/a | n/a | Yes |
| Table placement mode | `#billing-mode-table` | sets `state.mode = "table"` | `state.mode` | n/a | n/a | n/a | Yes |
| Default positions | `#billing-defaults` | `applyDefaultPositions()` | creates `mapping.fields` and `mapping.itemTable` | n/a | n/a | n/a | Yes |
| Field controls | `#billing-align`, `#billing-fontsize`, `#billing-maxwidth`, `#billing-maxlines` | `input`/`change` → `applyControls()` | mutates `state.mapping.fields[selectedField]` | n/a | n/a | n/a | Yes for selected field |
| Field select | `#billing-field-select` | `change` → selectField / clear | `state.selectedField` | n/a | n/a | n/a | Yes |
| Words style | `#billing-words-style` | `change` → `applyControls()` | `field.wordsStyle` | n/a | n/a | n/a | Yes |
| Place field on canvas | pointer down on handle surface in `field` mode | `placeField(point)` | mutates `mapping.fields[key]` | n/a | n/a | n/a | Yes |
| Place table on canvas | pointer down in `table` mode | `placeTable(point)` | mutates `mapping.itemTable` | n/a | n/a | n/a | Yes |
| Table width input | `#billing-table-width` | `input` → mutates `itemTable.tableWidth` | `itemTable.tableWidth` | n/a | n/a | n/a | Yes |
| Row height input | `#billing-rowheight` | `change` → mutates `itemTable.rowHeight` and caps columns | `itemTable.rowHeight` | n/a | n/a | n/a | Works in DOM, does not survive reload — see Bug A |
| Rows on page 1 | `#billing-maxrows` | `change` → mutates `itemTable.maxRowsFirstPage` | `itemTable.maxRowsFirstPage` | n/a | n/a | n/a | Works in DOM, does not survive reload reliably — see Bug A |
| Show/hide guides | `#billing-show-guides` | `change` → `state.showGuides` | `state.showGuides` | n/a | n/a | n/a | Yes |
| Add column | `#billing-add-column` | click → `newColumn()` + push | `itemTable.columns` | n/a | n/a | n/a | Yes |
| Reset columns | `#billing-reset-columns` | click → distribute widths | `itemTable.columns[*].width` | n/a | n/a | n/a | Yes |
| Global gap input | `#billing-column-gap` | `change` → sets every column.gapAfter | `itemTable.columns[*].gapAfter` | n/a | n/a | n/a | Yes |
| Column cards | `.column-config-card` built by `renderColumnList()` | delegated `input`/`change`/`click` on `#billing-column-config-list` | per-column fields | n/a | n/a | n/a | Yes in DOM, persistence is indirect — see Bug B |
| Column drag handles | `.column-drag-handle` draggable + ↑/↓ buttons | drag/drop + click reorder | column order in `itemTable.columns` | n/a | n/a | n/a | Yes in DOM, persistence indirect — see Bug B |
| Column boundary drag | pointer down on handle canvas edge | `onPointerDown/Move/Up` → mutates `column.width` or `itemTable.tableWidth` | `column.width` or `itemTable.tableWidth` | n/a | n/a | n/a | Yes in DOM, persistence indirect — see Bug B |
| Suggest columns | `#billing-suggest-columns` | click → `suggestColumns()` | replaces `itemTable.columns` from server suggestion | `POST /vendor/menu/billing-template/measure-headers` | server measurement only | n/a | Yes as a suggestion tool |

### 2.2 Backend endpoints

| Endpoint | Purpose | State it reads | State it writes | Notes |
|---|---|---|---|---|
| `GET /vendor/menu/billing-template` | Renders editor | `getTemplate()` + `selectedVersion()` + `resolveActiveTemplate()` | HTML + JSON config | Picks version by `?version=` or `req.body.versionId` else active else latest |
| `POST /vendor/menu/billing-template/upload` | Uploads a new PDF, creates a version | shop + uploaded file | new template version + stored PDF | Deduplicates by sha256 among visible versions |
| `POST /vendor/menu/billing-template/mapping` | Saves a mapping | `versionId` from body, mapping from body | `version.mapping`, `version.mappingHash`, status | Rejects active versions with `mapping_frozen` |
| `POST /vendor/menu/billing-template/preview` | Renders a sample | `versionId` from body | stored sample PDF + `previewMappingHash` | Uses whatever `version.mapping` is currently stored |
| `GET /vendor/menu/billing-template/sample.pdf` | Downloads the stored sample | `versionId` from query | bytes from storage | Regenerates if needed? No — renders from current version.mapping |
| `POST /vendor/menu/billing-template/measure-headers` | Suggests columns | `versionId` + posted geometry | nothing stored | Pure suggestion |
| `POST /vendor/menu/billing-template/activate` | Activates a version | `versionId` from body | active version set, old marked superseded | Requires preview hash match + at least one column |
| `POST /vendor/menu/billing-template/update` | Creates editable draft from active | shop only | new version copied from active | `createDraftFromActive()` |
| `POST /vendor/menu/billing-template/remove` | Removes template pointer | shop only | `currentVersionId = null` | Does not delete files |
| `POST /vendor/menu/billing-template/reset` | Full destructive reset | shop only | archived versions + null pointer + file cleanup | Preserves invoices, counter, historical PDFs |

---

## 3. Defect report

### Bug A — Row height does not persist

**Observed:** set row height to 19 pt, click Update Template, page refreshes, 21 pt is back.

**Root cause:** three independent failure points combine.

1. **The Update Template button does not save before it reloads.**
   `billing-update` handler calls `POST config.updateUrl` and then `setTimeout(()=>location.reload(), 600)`. It never calls `saveMapping()` first. So the row height the vendor just edited in the DOM is not serialized to the backend at all. The reload then re-renders the editor from `config.mapping`, which is still the pre-edit active mapping.

   File: `public/js/billing-template-editor.js`, `bind("billing-update", ...)` handler.

2. **The backend Update endpoint does not persist the editor's current DOM state.**
   `POST /vendor/menu/billing-template/update` only calls `createDraftFromActive()`. That copies the active version's mapping verbatim into a new draft. It never receives the DOM-edited field positions, row height, or columns. So even if the frontend saved first, this endpoint would ignore the edit.

   File: `routes/billing.js`, `/vendor/menu/billing-template/update` handler; `utils/invoice/template-service.js`, `createDraftFromActive()`.

3. **The editor reloads from the stale config, not from the draft it just created.**
   After Update Template, the page reloads and the GET route re-picks a version. If the route picks the active version again (because `selectedVersion()` prefers `?version=` / `req.body.versionId` / active / latest, and the freshly created draft is neither `?version=` nor active), the editor re-renders the old active mapping. That is the stale-restore behavior.

   File: `routes/billing.js`, `selectedVersion()` and the GET handler's `config` construction; `public/js/billing-template-editor.js`, `init(config)`.

**Why this also breaks row height specifically:** row height is stored on `mapping.itemTable.rowHeight`. It is edited through `#billing-rowheight` `change` → direct mutation of `state.mapping.itemTable.rowHeight`. That mutation is real in the DOM, but it is never captured by Update Template and never sent to the backend, so it disappears on reload.

### Bug B — Column configurations are not reliably updated

**Observed:** after Update Template, column widths, gaps, alignment, padding, font size, max lines, order, enabled state, names, and data fields do not consistently reflect the changes.

**Root cause:** same lifecycle gap as Bug A, plus a second architectural weakness.

1. **Columns are edited in the DOM state but Update Template never serializes them.**
   Columns live in `state.mapping.itemTable.columns`. The column cards, drag handles, and inputs mutate that array in place. That is correct for live preview. But the Update Template handler does not persist that array before reload, so the columns the vendor just changed are not on the server when the page reloads.

   File: `public/js/billing-template-editor.js`, column card event delegation and `bind("billing-update", ...)`.

2. **`saveMapping()` does persist columns, but it is not wired to Update Template.**
   `saveMapping()` calls `materializeColumns()` and POSTs the full `mapping` including `itemTable.columns`. That path is correct and is used by Save positions and Save + sample. It is simply not invoked by Update Template.

   File: `public/js/billing-template-editor.js`, `saveMapping()`.

3. **The reload can restore the wrong version.**
   Same `selectedVersion()` problem as Bug A. If the freshly created draft is not the version the GET route re-selects, the editor re-renders the old mapping and all column edits vanish.

   File: `routes/billing.js`, `selectedVersion()`.

4. **The editor adopts the server materialized mapping only after a successful save, not after Update Template.**
   After `saveMapping()` succeeds, the editor sets `state.mapping = payload.mapping`. That keeps the frontend and backend in sync. Update Template does not do this; it just reloads the page. So the post-update editor state is whatever the GET route served, not necessarily what the vendor edited.

   File: `public/js/billing-template-editor.js`, `saveMapping()` vs `bind("billing-update", ...)`.

### Bug C — Save + sample invoice stops working after Update Template

**Observed:** after clicking Update Template, Save + sample invoice is unreliable.

**Root cause:** a combination of stale version selection and the active/draft lifecycle.

1. **After Update Template, the editor may still be configured with `versionId` of the old active version.**
   The GET route sets `config.versionId` from `selectedVersion()`. If that selection still points at the old active version, then Save + sample will POST `versionId` of the old active version to the mapping route.

   File: `routes/billing.js`, GET handler and `selectedVersion()`.

2. **`versionId` of the old active version rejects mapping saves.**
   The mapping route calls `saveMapping({ shopId, versionId, rawMapping })`. Inside, if `version.status === "active"` it returns `{ ok:false, reason:"mapping_frozen" }`. So if the editor is still pointing at the old active version, Save positions and Save + sample will fail with a frozen-mapping error, not because the configuration is bad but because the wrong version id is being used.

   File: `routes/billing.js`, `/vendor/menu/billing-template/mapping`; `utils/invoice/template-service.js`, `saveMapping()`.

3. **`createDraftFromActive()` can return a duplicate draft, and the frontend does not always land on it.**
   `createDraftFromActive()` reuses an existing draft when one matches `originalFileKey` and `mappingHash`. That is good. But the frontend reloads and re-picks a version without ensuring it lands on that draft version. If it lands on the old active version instead, the draft is ignored and the active version's frozen mapping is what Save + sample tries to use.

   File: `utils/invoice/template-service.js`, `createDraftFromActive()`; `routes/billing.js`, `selectedVersion()`; `public/js/billing-template-editor.js`, `bind("billing-update", ...)`.

4. **Sample generation uses whatever `version.mapping` is stored for the version id it receives.**
   `renderSampleInvoice()` reads `version.mapping` for the given `versionId`. If the wrong version id is used, or if the draft was created but never saved into, the sample will be generated from stale or incomplete mapping.

   File: `utils/invoice/template-service.js`, `renderSampleInvoice()`.

### Bug D — Updating causes a page refresh and loses changes

**Observed:** the editor refreshes but the newly entered values are not restored.

**Root cause:** the Update Template path treats a SPA-style edit as a full page reload without a save, and the reload re-enters the editor from the server state instead of from the in-flight edit.

Specifically:

1. `billing-update` does not capture the current editor state.
2. `billing-update` does not POST the current mapping.
3. `createDraftFromActive()` copies the old mapping; it does not receive the edited one.
4. The hard reload re-renders from `config.mapping`, which is the version the GET route selected, not necessarily the draft that was just created or the edits that were in the DOM.
5. There is no draft version token in `config`, so the editor has no reliable way to reopen the exact working draft after the reload.

Files: `public/js/billing-template-editor.js`, `bind("billing-update", ...)`; `routes/billing.js`, GET handler and `selectedVersion()`; `utils/invoice/template-service.js`, `createDraftFromActive()`.

---

## 4. Why the editor feels unreliable even where the code is locally correct

The editor has two good pieces that are not connected to each other:

- The live editor state and preview are correct. `state.mapping` is the single source of truth for the preview, `materializeColumns()` keeps column geometry consistent, and the handle layer, ruler, table panel, and column cards all render from the same state. This part works.
- The persistence path through `saveMapping()` is correct. It validates, materializes, POSTs the full mapping, and adopts the server response.

What is broken is the bridge between them for the Update Template flow. The editor can edit and preview, and it can save and sample, but the "make an active template editable and keep editing it" path does none of the save/adopt/version-select steps. The result is exactly the symptoms described: edits that are real in the DOM disappear on reload, and sample generation starts from the wrong version.

---

## 5. Secondary observations (not the reported bugs, but relevant)

- **`selectedVersion()` is the hidden pivot for several bugs.** It is used by the GET handler to build `config.versionId` and by several POST handlers to pick the version to operate on. Its preference order (`?version=` / `req.body.versionId` / active / latest) is reasonable for many operations, but it is not a reliable way to reopen the exact draft created by Update Template. After Update Template, the created draft is neither `?version=` nor active, so a reload can skip it.
- **`config.versionId` is a single static value per page load.** The editor does not receive a draft-specific version id separate from the active version id. That is why the editor cannot, on its own, know which version to save against after Update Template. The backend knows, but the frontend does not.
- **`saveMapping()` is the one correct persistence entry point.** All fixes should route the lifecycle through this same path rather than inventing a second one.
- **The renderer is not part of these bugs.** `generateInvoicePdf()` already consumes `mapping.itemTable.columns` as an ordered array and computes geometry from `layoutColumns()`. It does not assume five columns. It is not the cause of Bug A/B/C/D.
- **Header measurement is not the cause.** `measureTemplateHeaders()` and `suggestColumns()` are optional suggestion tools. They are not automatically applied, and they are not responsible for the persistence failures.

---

## 6. Implementation plan

### 6.1 Establish one authoritative editor state

Already mostly in place: `state.mapping` is the authoritative state for fields, item table, and columns. The main gaps are:

- `saveMapping()` already materializes and adopts the server mapping. Keep that.
- Make `state.savedWidths` and any reset-width behavior derive from the last successfully saved mapping, not from in-memory guesses that can diverge from the server.
- Keep `normalizeTableForEditor()` as the read-time normalizer for legacy shapes, so old mappings still open correctly.

No new state object is required. The fix is to ensure every lifecycle path uses the existing one consistently.

### 6.2 Fix the Update Template lifecycle

Goal: clicking Update Template should save the current editor state into a working draft, then reopen that exact draft, without discarding in-flight edits and without creating duplicate drafts.

Changes:

**Frontend:**

- `billing-update` should first capture the complete current editor state and persist it through the same save path used by Save positions, rather than reload without saving.
- After the save succeeds, the editor should move to the working draft version instead of blindly reloading from whatever the GET route returns.
- The editor should stop discarding unsaved edits on reload: either save-before-reload, or block the reload when there is an in-flight edit that has not been persisted.
- The editor needs a reliable way to know which version id is the current working draft. That means `config` must carry a draft version id when the page is in editable draft mode, and the save path must target that id.

**Backend:**

- The Update endpoint should not be a blind "copy active to a new version" that ignores the incoming edit. It should transition the active template into editable draft mode and, when the frontend has already saved the new configuration against a working draft, reuse that draft instead of creating another copy.
- `createDraftFromActive()` already has a duplicate-detection branch. That is good, but it detects duplicates by `originalFileKey` + `mappingHash`. After an edit, the draft will have a different mapping hash, so the duplicate detection will not help until the frontend has saved the edited mapping first. The lifecycle must save first, then transition / reuse.
- The GET route must be able to serve the working draft when the editor is in draft-editing mode, not only the active version or the latest version. That may mean the GET handler should prefer an existing editable draft when one exists for the shop, or the frontend should carry the draft version id explicitly in `config`.

**Single working draft rule:**

- One current working draft per shop editing session.
- Creating an edit session from an active template should reuse an existing valid draft when appropriate.
- Repeated Update clicks must not create duplicate drafts.
- Subsequent saves replace the previous unsaved/working mapping with the latest complete configuration.
- The old active version stays functional until the updated draft is activated.

### 6.3 Fix Save positions and Save + sample consistency

Goal: Save positions and Save + sample should always operate on the current working draft, should always persist the full mapping, and should always adopt the server materialized result so the frontend and backend agree.

Changes:

- Ensure Save positions (`#billing-save`) always POSTs the current `state.mapping` against the current working draft version id, and adopts `payload.mapping` on success.
- Ensure Save + sample (`#billing-preview`) always saves first, then samples from the version it just saved to, not from a stale version id.
- Ensure sample generation uses the version id that corresponds to the saved mapping, so the sample reflects the vendor's current columns and row height.
- Ensure a failed save preserves the entire frontend state and shows the real validation error, instead of silently reloading or resetting.

### 6.4 Fix reload restore

Goal: after any save, reload, or sample, the editor must restore exactly what was saved.

Changes:

- The GET route must serve the version the editor is actually editing. In draft-editing mode that is the working draft version, not the old active version.
- The editor must restore `itemTable.rowHeight`, `itemTable.maxRowsFirstPage`, `itemTable.tableWidth`, and `itemTable.columns` from the loaded mapping, which it already does through `normalizeTableForEditor()` + `renderColumnList()` + `renderTablePanel()`. The bug is not in restore per se; it is that the wrong version is loaded.
- After a successful save, the editor should not need a hard reload to see its own changes; it should adopt the saved mapping in place. Hard reloads are acceptable only when intentionally moving between versions, and when they happen, the correct version must be loaded.

### 6.5 Keep column builder behavior intact

The column builder already supports add, edit, duplicate, remove, reorder, enable/disable, drag, reset width, and distribute widths. These should remain functional. The fix here is not to rewrite the builder but to ensure its in-memory edits are included in the mapping that gets saved and reloaded.

### 6.6 Prevent race conditions and stale state

- Disable the relevant buttons during in-flight save/sample/update so rapid clicks cannot create duplicate requests or duplicate drafts.
- After a save, adopt the server mapping before any other async operation uses `state.mapping`.
- Ensure sample generation does not run from a stale mapping that predates the most recent save.
- Show clear loading and error states; never show success before the backend confirms persistence.

### 6.7 Preserve template version and data safety

- Do not mutate the immutable active version in place.
- Do not delete issued invoices, historical generated PDFs, invoice numbers, or InvoiceCounter.
- Only replace the current working draft configuration.
- Historical versions needed by issued invoices remain intact.

---

## 7. Acceptance criteria for the fix

- Edit row height, click Update Template, and the new row height persists across reload.
- Edit any column property, click Update Template, and all column properties persist across reload.
- Save positions persists the complete mapping, including table geometry and columns, and the reloaded editor shows exactly what was saved.
- Save + sample generates a sample from the current edited mapping, not from the old active version.
- After Update Template, the editor opens on the working draft version, not on the old active version.
- Repeated Update Template clicks do not create duplicate drafts.
- A failed save leaves the frontend state intact and shows the actual error.
- Existing behavior for field placement, default positions, guide toggle, column builder interactions, sample generation, activation, removal, and reset remains intact.

---

## 8.files that need modification

At minimum:

- `public/js/billing-template-editor.js` — Update Template handler, save/sample lifecycle, version id handling, reload behavior.
- `routes/billing.js` — version selection for the GET handler and the update/mapping/preview/activate paths, so the working draft is the version the editor actually uses.
- `utils/invoice/template-service.js` — update the draft-creation / draft-reuse lifecycle so it works with the frontend save-first flow and does not create duplicate drafts or ignore incoming edits.

Possibly:

- `views/vendor/billing-template.ejs` — only if `config` needs an additional draft-version indicator or an unsaved-changes indicator.
- `utils/invoice/mapping.js` — only if any validation edge case surfaces during the fix; the existing validation is already correct for the reported bugs.

---

## 9. Out of scope for this audit

- Payment, OTP, QR, pickup, authentication, refund, and order workflows.
- The PDF generation engine itself.
- The default FlashFoods order bill.
- Instrumenting gravity_index or external services.
- Deployment.

---

## 10. Plain-English explanation of the core problem

The editor itself is fine. A vendor can place fields, place the item table, add columns, drag boundaries, and see a live preview that matches the current state. The save path works too: when the vendor uses Save positions or Save + sample, the full mapping is validated, persisted, and reloaded correctly.

The breakage is specifically in the "make my active template editable and keep my changes" path. Right now, clicking Update Template does three things that each lose the vendor's work:

1. It does not save the edits the vendor just made.
2. It asks the server to copy the old active template into a new draft, ignoring the edits that were in the DOM.
3. It reloads the page and lets the server decide which version to show, which often ends up being the old active template again.

So the vendor sees their changes disappear, and when they later try Save + sample, the editor is often still pointing at the old active version, whose mapping is frozen and whose columns are the old ones.

The fix is to make Update Template behave like a real edit transition: save the current state first, create or reuse a single working draft, and reopen that exact draft instead of falling back to the old active template. Once that bridge is fixed, the row height, columns, and all other settings stop reverting, and Save + sample starts using the vendor's actual configuration again.
