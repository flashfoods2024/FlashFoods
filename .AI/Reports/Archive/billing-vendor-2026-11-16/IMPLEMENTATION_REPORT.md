# Vendor-controlled bill generation — implementation report

Date: 2026-11-16 · Base: `bd76d43` (main) · No commit or push.

## 1. Files changed and why

| File | Why |
|---|---|
| `utils/invoice/invoice-resolver.js` | `ensureInvoiceForOrder(orderId, { allowCreate = true })`; after the existing-invoice branch, a read-only call returns `invoice_not_issued` instead of creating. |
| `routes/orders.js` | Student invoice route calls `{ allowCreate: false }`; adds the friendly `invoice_not_issued` message and does not log that expected state as a delivery error. |
| `routes/billing.js` | `streamPdf` accepts a disposition; vendor invoice honours `?download=1` as `attachment` (default `inline`). |
| `views/vendor/completed-orders.ejs` | Completed-only `<details>` "Bill / invoice" disclosure with one `Generate / Download Bill` link to the existing vendor route. |
| `views/vendor/order-details.ejs` | Completed branch replaces "No operational actions" with the same bill action. |
| `public/styles.css` | Summary cursor/spacing and full-width action inside the existing `.vendor-order-card__actions` stacking layer; no layout redesign. |
| `tests/unit/billing-access.test.js` | New HTTP suite for the access matrix, eligibility, idempotency, concurrency and pickup issuance. |
| `tests/unit/vendor-completed-orders.test.js` | Completed-only action render, completed details action, mobile/desktop disclosure interaction. |
| `tests/e2e/view-invoice.spec.js` | Vendor expands the completed card and downloads the bill. |
| `tests/e2e/billing-template.spec.js` | Step 10a: expand and download from the vendor card (suite currently blocked earlier by a pre-existing editor failure). |
| `.AI/*` | Business rule, security, testing, status, history and billing reference updated. |

No model, schema field, migration, dependency, PDF-engine, generator, storage, numbering,
template-editor or order-status change.

## 2. Student workflow

**Before:** `GET /orders/:id/invoice` called `ensureInvoiceForOrder(order._id)` and created an
invoice for an eligible completed order if none existed.

**After:** the same route verifies session, student role and order ownership, then calls the
resolver with `allowCreate: false`. It serves the stored PDF only when an `Invoice` already
exists. Otherwise it redirects to the order with "Your invoice is not available yet. Please
contact the canteen." A student can view/download an invoice only for their own order.

## 3. Vendor workflow

**Before:** the backend route existed and was shop-scoped, but no UI reached it.

**After:** every completed card in Completed Orders has a "Bill / invoice" disclosure; opening
it reveals `Generate / Download Bill`. The completed order-details page exposes the same action.
Both call `GET /vendor/orders/:id/invoice?download=1`, which generates when missing and reuses
the existing invoice otherwise.

## 4. Authorization changes

- Student route: read-only, owner-only, student role only.
- Vendor route: authenticated vendor + shop-linked account; order must match
  `{ _id, shop: req.vendorShopId }`; another shop's order is "Order not found".
- Resolver eligibility preserved: `status === "completed"`, `collectedAt`, payment evidence
  (`amountChargedPaise > 0` or `paymentNote === "mock"`), positive persisted total, active
  usable template for the order's shop.
- UI hiding is not the control; direct URL tests prove server enforcement.

## 5. Automatic issuance verification

`issueInvoiceBestEffort` and both pickup calls (`/vendor/verify`, `/vendor/verify-qr`) are
unchanged. `billing-access.test.js` completes a real OTP pickup through `vendorRouter`, asserts
one invoice with an `INV-canteen-a-…` number, then performs a vendor download and asserts the
same number and still one invoice. The resolver remains idempotent on duplicates and
concurrent calls.

## 6. PDF engine preservation

No change to `invoice-generator.js`, `mapping.js`, `template-service.js`, `storage.js`,
`pdf-validate.js`, `invoice-data.js`, `invoice-snapshot.js`, `invoice-number.js`, the editor JS,
fonts/Roboto, continuation pages, amount-in-words, preview, upload, reset or download bytes.
The new vendor query parameter only changes `Content-Disposition`.

## 7. Tests executed and exact results

| Command | Result |
|---|---|
| `node --test tests/unit/invoice-flow.test.js tests/unit/invoice-data.test.js tests/unit/invoice-render.test.js tests/unit/invoice-reset.test.js` (baseline before edits) | 42/42 pass |
| `node --test tests/unit/billing-access.test.js tests/unit/invoice-flow.test.js tests/unit/invoice-data.test.js tests/unit/invoice-render.test.js tests/unit/invoice-reset.test.js tests/unit/vendor-completed-orders.test.js tests/unit/f07-pickup.test.js` | 94/94 pass |
| `npm test` | 664/664 pass, 0 fail |
| `npm run test:e2e:invoice-view` | 4/4 pass (includes new vendor bill download) |
| `npm run test:e2e:billing` | Fails at `billing-template.spec.js:458` (`draftVersionId` undefined) before reaching billing; reproduced identically on a clean `bd76d43` worktree. Pre-existing and unrelated. |

`node --check` passed for `routes/orders.js`, `routes/billing.js`,
`utils/invoice/invoice-resolver.js`; `git diff --check` is clean.

## 8. Unresolved issues

- The isolated billing-template E2E editor failure (spec line 458) predates this task and needs
  a separate fix; the new step 10a cannot run until it is resolved.
- No bulk backfill: an eligible completed order whose automatic issuance failed is billed on
  the vendor's next action.
- Storage durability remains operational (`BILLING_STORAGE_DIR` must be persistent/shared).

## 9. Git status

Working tree contains only the intended source, test, CSS, view and `.AI` documentation changes
plus the pre-existing Build/archive moves. No commit and no push were made. No destructive Git
operation was used.
