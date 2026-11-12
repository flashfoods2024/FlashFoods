# FLASHFOODS — CONTROLLED REGRESSION REMEDIATION REPORT

**Date:** 2026-11-13
**Revision:** `d92ce4f` (main) plus pre-existing uncommitted work
**Scope:** R1–R5 only. No commit, push or deploy.
**Result:** R1–R5 **FIXED AND VERIFIED**; full unit suite **599/599 pass**.

---

## 1. Executive summary

Five regressions were confirmed in the owner's audit:

| ID | Regression | Result |
|---|---|---|
| R1 | Vendor Completed/Cancelled search and filters did not hide non-matching cards | **FIXED AND VERIFIED** |
| R2 | Student/vendor contact phone links lost their 44px mobile tap targets | **FIXED AND VERIFIED** |
| R3 | Vendor Completed Orders overflowed by 18px at 320px | **FIXED AND VERIFIED** |
| R4 | Student menu live availability updates lost alphabetical order inside a group | **FIXED AND VERIFIED** |
| R5 | Student/vendor order-card, contact and completed-order toolbar styling was missing | **FIXED AND VERIFIED** |

Four regressions came from `5b220db`'s student-portal CSS rewrite. R4 came from
`d92ce4f`'s availability sorter using the post-partition `data-index` as its live
ordering key.

The repair is deliberately narrow:

- restored the missing hidden-state rules;
- restored the contact/phone rules and 44px interaction height;
- restored the responsive grid minimum;
- restored only the 33 missing selectors from the affected component blocks that
  current templates still use;
- introduced a pre-partition `data-menu-order` key for live menu reordering;
- corrected the student browser harness's `currentUser` resolution, which was a
  test-only false negative;
- added browser coverage for the restored toolbar/card styles, hidden cards,
  tap targets, 320px layout and middle-of-the-alphabet restocking.

No stylesheet was reverted, no existing design system was replaced, no dependency
was added, and no schema/business rule changed.

---

## 2. Initial Git state

- Branch: `main`
- HEAD: `d92ce4f` (“manual account creation restored”)
- Staged changes: none
- Unstaged changes:
  - `.AI/Status.md`
  - `Build/Task Tracker.md`
  - `routes/vendor-inventory.js`
  - `tests/unit/vendor-inventory.test.js`
  - `views/partials/inventory-manager.ejs`
  - `views/vendor/inventory.ejs`
- Untracked:
  - `Build/Reports/FLASHFOODS_INVENTORY_EDIT_FOOD_TYPE_REPORT.md`
  - `Build/Reports/FLASHFOODS_INVENTORY_STEPPER_LAYOUT_REFINEMENT_REPORT.md`
  - `Build/Reports/FLASHFOODS_VENDOR_INVENTORY_UI_REDESIGN_REPORT.md`

All pre-existing modifications were read before editing and preserved. No
`git reset --hard`, `git clean`, broad restore, stash or checkout was used.

---

## 3. Original root causes

### R1 — Missing `[hidden]` override

`views/vendor/completed-orders.ejs` and `views/orders/index.ejs` set
`card.hidden = true` when filtering. The cards also have
`.vendor-order-card { display: grid; }` / `.student-order-card { display: grid; }`.
A component `display` declaration overrides the browser's UA `[hidden]` rule.
`5b220db` deleted the explicit `[hidden] { display: none; }` rules.

### R2 — Contact rules deleted

`5b220db` removed `.vendor-contact`, `.vendor-contact__phone`,
`.vendor-contact--compact`, `.vendor-order-card__student-phone` and related
typography/padding. The phone links remained as inline anchors and measured
22px high instead of the 44px contract.

### R3 — Grid minimum too wide

`5b220db` changed:

```css
minmax(min(100%, 300px), 1fr)
```

to:

```css
minmax(300px, 1fr)
```

The page content area at 320px is narrower than 300px, causing 18px of
horizontal overflow.

### R4 — Post-partition index used for live ordering

`routes/shops.js` sorts by `name: 1`, decorates, then partitions into available
and unavailable groups. `views/partials/menu-table.ejs` assigns `data-index` from
the **already partitioned** array. `public/js/menu-table.js` used that index as
its live secondary sort key, so a restocked item could be appended after
alphabetically later available items. A refresh used the server's name order and
produced a different result.

### R5 — Component CSS block removed

`5b220db` deleted the order-card/contact/toolbar CSS block while the EJS
templates continued to emit those classes. The missing rules covered student
card structure, vendor OTP/student/item presentation, compact contact styling,
student desktop search visibility, empty states and the shared vendor
`inv-*` search/filter toolbar.

---

## 4. Exact files modified

### Product files

| File | Change |
|---|---|
| `public/styles.css` | Restored R1/R2/R5 selectors and R3 grid minimum. |
| `routes/shops.js` | Added pre-partition `menuOrder` before availability sorting. |
| `views/partials/menu-table.ejs` | Rendered `data-menu-order`. |
| `public/js/menu-table.js` | Sorts live rows by `data-menu-order` with `data-index` fallback. |

### Test files

| File | Change |
|---|---|
| `tests/unit/vendor-completed-orders.test.js` | Restored-style browser test; 430/768/1024/1440 widths. |
| `tests/unit/student-vendor-contact.test.js` | 430px contact width; restored card/contact/search style test; corrected browser-session view locals. |
| `tests/unit/menu-availability-sort.test.js` | Restock/disable tests for Badam Milk and Egg Roll; refresh parity; corrected existing expectation to alphabetical position. |

### Documentation/build records

| File | Change |
|---|---|
| `.AI/Status.md` | Current counts, menu-sort key, remediation result, removed stale “10 failures” issue. |
| `.AI/Testing.md` | Current 45-file/599-test count and regression coverage rows. |
| `.AI/History.md` | Dated remediation entry and lesson. |
| `Build/Task Tracker.md` | Task 7 record. |
| `Build/Reports/FLASHFOODS_REGRESSION_REMEDIATION_REPORT.md` | This report. |

---

## 5. R1 remediation

**Classification: FIXED AND VERIFIED.**

Restored at the end of `public/styles.css`, before the auth block:

```css
.vendor-order-card[hidden],
.student-order-card[hidden] {
  display: none;
}
```

No JavaScript search logic was changed; it already set `.hidden` correctly.
This also preserves the existing student `hidden` behavior.

Verification:

- `node --test --test-name-pattern='search|chip|clearing' tests/unit/vendor-completed-orders.test.js`
  → **9/9 pass**.
- Full vendor suite → **17/17 pass**, covering student name, OTP with leading
  zeros, item name, shop/ownership, chip combinations, clearing, empty state and
  no duplicate cards.
- Student search browser test now passes after the harness correction:
  non-matches disappear, `No orders found` appears, clearing restores two cards,
  and the order remains unchanged.
- `student-order-card[hidden]` is explicitly covered by the student search test.

---

## 6. R2 remediation

**Classification: FIXED AND VERIFIED.**

Restored the historical component rules for:

- `.vendor-contact`
- `.vendor-contact__label`
- `.vendor-contact__phone` (including `display: inline-flex`, alignment,
  `gap: 6px`, `min-height: 44px`, wrapping and typography)
- `.vendor-contact__phone--missing`
- `.vendor-contact__note`
- `.vendor-contact--compact` and its phone font size
- `.vendor-order-card__student-phone`
- `.vendor-order-card__student-phone--missing`
- `.vendor-detail-phone { overflow-wrap: anywhere; }`

No contact/backend code changed. No unrelated link or button was given a 44px
height.

Verification:

- Student contact browser test → **pass**, every `.vendor-contact__phone` is
  ≥44px at 375px.
- Vendor completed-order suite checks `.vendor-order-card__student-phone` at
  375px → **pass**.
- Widths checked for `/orders`, `/orders/:id`, `/vendor/orders/completed` and
  `/vendor/orders/:id`: **320, 360, 375, 390, 414, 430, 768, 1024, 1280, 1440**
  (student test covers 320–430 plus 1280; vendor test covers all ten).
- No overflow appeared in those loops.
- The restored style test asserts contact background `rgb(255, 250, 243)`,
  inline-flex presentation and ≥44px height.

Note: `.vendor-detail-phone` historically had only `overflow-wrap: anywhere`,
not a 44px minimum; the historical behavior was restored rather than inventing a
new target size.

---

## 7. R3 remediation

**Classification: FIXED AND VERIFIED.**

Restored `.vendor-order-grid` to:

```css
grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr));
```

No clipping, `overflow-x: hidden`, global grid change or viewport workaround was
added.

Verification:

- Vendor suite 17/17, including:
  - 320, 360, 375, 390, 414, 430, 768, 1024, 1280, 1440 for both the
    completed list and order details.
  - `scrollWidth - innerWidth <= 1` at every width.
  - Long item names, three-line items, buttons, search/filter controls and the
    order-detail link remain usable.
  - No horizontal scroll was introduced.
- Computed toolbar/grid test confirms `display: grid`, `gap: 16px`, `display: flex`
  toolbar and `border-radius: 999px` chips.

---

## 8. R4 remediation

**Classification: FIXED AND VERIFIED.**

Implementation choice: a separate pre-partition order key, not a client name
comparison. This preserves the server's exact Mongo `name: 1` order (including
case/collation behavior) and does not add a field to MongoDB.

`routes/shops.js`:

```js
const nameOrderedItems = (await MenuItem.find({ shop: shop._id }).sort({ name: 1 }).lean())
  .map(decorateMenuItem);
nameOrderedItems.forEach((item, index) => {
  item.menuOrder = index;
});
const menuItems = sortMenuItemsByAvailability(nameOrderedItems);
```

`views/partials/menu-table.ejs`:

```ejs
data-menu-order="<%= item.menuOrder != null ? item.menuOrder : i %>"
```

`public/js/menu-table.js` reads `data-menu-order` first, falls back to
`data-index` for non-student/legacy rows, sorts by that key, then partitions by
`data-available` and re-appends the existing `<tr>` nodes.

No change to product data, availability predicates, search, category/food-type
filters, descriptions, images, prices, ordering, prep time or stock. No new
database field, request or polling.

Regression tests:

- Unavailable **Badam Milk** restocked live → moves from the end of the display
  to first, ahead of French Fries/Paneer Roll/Veg Sandwich.
- Disabled again → returns behind the available group in alphabetical order.
- Unavailable **Egg Roll** enabled live → returns before French Fries.
- A real `MenuItem` restock followed by page reload produces the same order as
  the live update.
- Existing French Fries enable/disable test updated to the correct alphabetical
  position (its old post-partition expectation was the bug).

Result: `tests/unit/menu-availability-sort.test.js` **10/10 pass**.

---

## 9. R5 remediation

**Classification: FIXED AND VERIFIED.**

A selector map compared `5b220db^:public/styles.css` with the current stylesheet
and current EJS usage. It found 33 missing selectors in the five named component
groups. All were restored; unrelated removed selectors were not.

Restored component groups:

- **Student order cards:** `.student-order-card`, `__head`, `__identity`,
  `__label`, `__ref`, `__ref a`, `__status`, `__shop`, `__items`,
  `__items li`, `__items li:last-child`, `__item-name`, `__item-qty`, `__line`.
- **Vendor completed cards:** `.vendor-order-card__identity`, `__otp-label`,
  `__otp`, `__otp--missing`, `__student`, `__student-name`, `__item-name`,
  `__item-qty`.
- **Contact:** `.vendor-contact*`, compact variant, vendor student phone,
  `.vendor-detail-phone`.
- **Student search:** `.canteen-search--orders`, desktop visibility media rule,
  `.orders-search-empty`.
- **Vendor toolbar:** `.inv-toolbar`, `.inv-search`, `.inv-search input`,
  `.inv-filters`, `.inv-filter`, hover/active, `.inv-filter__count`, mobile
  horizontal-scroll media rule.

Existing current rules were not duplicated: base `.vendor-order-card`,
`__overlay`, `__status`, `__items`, `__actions`, `.vendor-order-card__head`, the
student portal layout and the inventory card design remain untouched.

Verification:

- Computed-style browser test for `/vendor/orders/completed`: toolbar flex,
  filter radius 999px, grid 16px gap, card grid, OTP/student/item typography,
  phone flex presentation and ≥44px height.
- Computed-style browser test for `/orders`: desktop search flex, card grid, head
  flex, items grid, empty-state centering, contact background and ≥44px phone.
- All browser tests pass.

---

## 10. CSS restoration methodology

1. Extracted the historical definitions from `5b220db^:public/styles.css`.
2. Extracted the current stylesheet and current EJS class usage.
3. Compared the two selector sets and flagged only selectors absent from the
   current stylesheet that are still emitted by a current template.
4. Excluded removed selectors with no current usage or an existing replacement.
5. Restored the definitions once, in one scoped block after the current student
   portal rules and before the auth block, so current component rules keep their
   original cascade.
6. Kept each base rule single-instance; no `!important` was added.
7. Checked specificity and responsive overrides:
   - `.vendor-order-card h2` intentionally remains the winning OTP size (20px),
     as it did before `5b220db`.
   - `.vendor-order-card__student-phone` computes to `flex` because it is a flex
     item, not because a conflicting rule was added; its 44px height is intact.
   - `.canteen-search--orders` is made visible at desktop only inside the student
     shell, preserving non-student desktop rules.
8. Re-ran the affected browser suites; no unrelated screenshot or global
   stylesheet replacement was used.

Net CSS diff: **331 lines added, 1 line replaced** (the grid minimum). The large
line count is the restored component block, not a full stylesheet revert.

---

## 11. Before-and-after verification

| Check | Before | After |
|---|---|---|
| Vendor completed orders | 8 pass / 8 fail | **17/17 pass** |
| Student/contact | 6 pass / 2 fail | **9/9 pass** |
| Menu availability sort | 9/9 (edge case uncovered) | **10/10**, two middle-item live cases |
| Related inventory/menu/prep/cart | — | **90/90 pass** |
| Full `npm test` | 586/596 (10 fail) | **599/599 pass** |
| Student search test | hidden at desktop (harness) | **pass**, harness corrected |
| Contact height | 22px | **≥44px** |
| Vendor 320px overflow | 18px | **0px overflow** |
| Vendor non-match cards | visible | **hidden**, empty state shown |

The earlier audit's 10 failures are fully resolved: nine were product CSS
regressions; the tenth was the harness false negative, corrected in
`tests/unit/student-vendor-contact.test.js` without changing an assertion.

---

## 12. Responsive test results

### Vendor completed list and detail

Widths: **320, 360, 375, 390, 414, 430, 768, 1024, 1280, 1440**.

- No horizontal overflow (`scrollWidth - innerWidth <= 1`) at any width or URL.
- Grid remains one column on narrow screens and grows columns above 300px
  minimum.
- Long item names wrap; quantity stays visible; action/search/filter controls
  remain usable.
- Vendor student-phone target was measured at 375px → **≥44px**.
- Details page phone link remains readable via restored wrapping.

### Student orders and detail

Widths: **320, 360, 375, 390, 414, 430, 1280**.

- No horizontal overflow.
- Contact phone links measured at 375px → every link **≥44px**.
- Desktop search is visible again under the real student shell.
- Cards retain their head, status, items and contact structure.

No screenshot artifacts were committed; verification used Playwright bounding
boxes and computed styles in isolated in-memory Mongo harnesses.

---

## 13. Unit test results

Commands run in this session:

```text
node --test tests/unit/vendor-completed-orders.test.js
  → 17 tests, 17 pass, 0 fail

node --test tests/unit/student-vendor-contact.test.js
  → 9 tests, 9 pass, 0 fail

node --test tests/unit/menu-availability-sort.test.js
  → 10 tests, 10 pass, 0 fail

node --test tests/unit/vendor-inventory.test.js \
  tests/unit/inventory.test.js \
  tests/unit/menu-food-type.test.js \
  tests/unit/item-prep-time.test.js \
  tests/unit/cart-line.test.js
  → 90 tests, 90 pass, 0 fail
```

All browser checks use `mongodb-memory-server-core` and fail closed if the URI is
not a loopback memory instance.

---

## 14. Full test-suite results

```text
npm test
→ 599 tests
→ 599 pass
→ 0 fail
→ exit 0
→ 45 test files
```

New tests account for the increase from the earlier 596-test run:

- vendor restored toolbar/card presentation;
- student card/contact/search presentation;
- menu middle-item restock and refresh parity.

No test was skipped, disabled, weakened or removed.

---

## 15. Cross-module regression results

The full suite passed all 599 tests, including:

- **Authentication:** Google, manual signup, redirects, OTP, password reset.
- **Vendor inventory:** preparation autosave, default/current stock, Track
  Inventory, availability, low stock, Food Type, reset, edit.
- **Student portal:** availability-first menu, search, category/food type,
  descriptions, images, pricing, add-to-cart, prep time, stock.
- **Orders:** construction, payment, acceptance, ready, QR/OTP completion,
  cancellation, adjustment, pickup, vendor pending/completed/cancelled/detail.
- **Payments/webhooks:** Razorpay, PhonePe, Easebuzz callbacks and signatures,
  idempotency.
- **Admin/authorization:** role and object-level guards.
- **Notifications/PWA:** dispatch, targeting, service worker/version paths.
- **Billing/invoices:** numbering, immutability, fallback, download.

`node --check` passed for `routes/shops.js` and `public/js/menu-table.js`.
EJS compilation passed for all **54** views. `git diff --check` passed.

Graphify was updated once after verification: 1,702 nodes, 4,400 edges, 104
communities. EJS has no AST extractor, so all 54 views remain semantically
unrepresented in the graph (unchanged limitation).

Cross-module no-change measures:

- No inventory card, auth layout, student menu table/filter, login/signup or
  payment file was edited by this task.
- Existing pre-existing inventory modifications remain byte-for-byte untouched.
- The only test-only harness change is the `?as=student` view-user resolution;
  product middleware/routes were not changed for it.

---

## 16. Remaining known issues

These are not regressions from this task:

- Default `npm run test:e2e` is destructive against a configured database and was
  not run.
- Live Google OAuth, Resend, Razorpay/PhonePe/Easebuzz, FCM, Cloudinary, Gemini
  and installed-PWA behavior were not exercised.
- The Inventory “Add item” form still omits Food Type (pre-existing, documented).
- Session store, Socket.IO auth and other long-standing limitations are unchanged.
- The vendor order-detail phone link retains its historical wrapping rule only;
  no new 44px target was invented there.
- No before/after screenshot files were committed; responsive and style
  verification is from the browser tests above.

---

## 17. Tests not executed and reasons

| Check | Reason |
|---|---|
| `npm run test:e2e` | `tests/global-setup.mjs` can mutate the configured Mongo database; not safe. |
| Live Google/Resend round-trip | Requires credentials and external delivery; unit stubs only. |
| Live payment gateway flows | No safe gateway credentials; signed webhook/verify tests used. |
| Live FCM/Cloudinary/Gemini/PWA install | External services/devices unavailable; no calls made. |
| iPhone/Safari, Firefox | Chromium-only local checks; no cross-browser environment. |
| Production database verification | Explicitly out of scope; no production access used. |

None of the checks above is reported as passing.

---

## 18. Final Git status

Expected final working-tree state (verified after this report was written):

```text
 M .AI/History.md
 M .AI/Status.md
 M .AI/Testing.md
 M Build/Task Tracker.md
 M public/js/menu-table.js
 M public/styles.css
 M routes/shops.js
 M routes/vendor-inventory.js
 M tests/unit/menu-availability-sort.test.js
 M tests/unit/student-vendor-contact.test.js
 M tests/unit/vendor-completed-orders.test.js
 M tests/unit/vendor-inventory.test.js
 M views/partials/inventory-manager.ejs
 M views/partials/menu-table.ejs
 M views/vendor/inventory.ejs
?? Build/Reports/FLASHFOODS_INVENTORY_EDIT_FOOD_TYPE_REPORT.md
?? Build/Reports/FLASHFOODS_INVENTORY_STEPPER_LAYOUT_REFINEMENT_REPORT.md
?? Build/Reports/FLASHFOODS_REGRESSION_REMEDIATION_REPORT.md
?? Build/Reports/FLASHFOODS_VENDOR_INVENTORY_UI_REDESIGN_REPORT.md
```

- No stage, commit, push or deploy.
- No pre-existing user change was reverted.
- The inventory files (`routes/vendor-inventory.js`,
  `views/vendor/inventory.ejs`, `views/partials/inventory-manager.ejs`,
  `tests/unit/vendor-inventory.test.js`) were already modified before this task
  and were preserved.

---

## 19. Rollback considerations

If this remediation must be rolled back:

- Revert only the appended order/contact/toolbar block and hidden rules in
  `public/styles.css`; do **not** restore the whole stylesheet or the pre-`5b220db`
  student portal.
- Revert `routes/shops.js`, `views/partials/menu-table.ejs` and
  `public/js/menu-table.js` together; removing only the client sort or only the
  attribute would bring back the live-order drift.
- Revert the three focused test additions separately from product files.
- Keep the test-harness `currentUser` correction: reverting it reintroduces a
  false negative without restoring any product behavior.
- No database migration or stored-data rollback is required; R4 stores no field
  and no inventory/order data was modified.
- No commit exists to revert; use a targeted diff against the pre-task working
  tree, preserving all unrelated uncommitted work.

**End of report.**
