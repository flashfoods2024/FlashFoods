# FlashFoods — Inventory default-stock stepper and compact action row

Date: 2026-11-13
Scope: `/vendor/inventory` product cards only.
Status: implemented and verified; **not committed, pushed or deployed**.

## 1. What changed

Two refinements were made to the existing compact inventory card:

1. **Default stock is now the same `− / value / +` stepper as Preparation time and
   Current stock** instead of a standalone number input.
2. **The Track Inventory action row fits on one line at 390px**: checkbox + label,
   current-stock stepper, Edit and Delete.

No route, model, schema, validation rule or dependency changed.

## 2. Modified files

| File | Change |
| --- | --- |
| `views/partials/inventory-manager.ejs` | Default-stock stepper markup, its autosave/validation client logic, compact action-row CSS and the mobile inventory gutter. |
| `tests/unit/vendor-inventory.test.js` | New browser test for default-stock stepping/autosave/persistence/validation/stale replies, the 390px one-row measurement and all nine widths. |
| `.AI/Status.md` | Uncommitted inventory entry updated to describe both steppers and the action row. |
| `Build/Task Tracker.md` | Task 5 records this refinement. |
| `Build/Reports/FLASHFOODS_INVENTORY_STEPPER_LAYOUT_REFINEMENT_REPORT.md` | This report. |

## 3. Default stock stepper

Markup is now:

```html
<div class="inv-default">
  <label class="inv-default__label" for="inv-default-…">Default stock</label>
  <div class="inv-stepper inv-default__stepper">
    <button data-inv-default-dec>−</button>
    <input data-inv-default … />
    <button data-inv-default-inc>+</button>
  </div>
</div>
```

- The label is associated with the input through `for`/`id`; buttons carry
  item-specific `aria-label`s.
- The control uses the existing `.inv-stepper` dimensions, borders, typography and
  focus behaviour, so desktop width is ~102px and mobile width is ~107px.
- There is **no Save button and no form**.
- The decrement button is disabled at `0` and when the field is empty; increment is
  disabled at `1,000,000,000`. Incrementing an empty field sets `0`; empty itself
  still means “not set” and clears the override.

### Autosave and consistency

- Typing debounces for **300 ms**; blur saves immediately; each `+`/`−` saves
  immediately — the same contract as the other steppers.
- The existing `PATCH /vendor/inventory/:id` receives `{ defaultStock: n | null }`.
- Each card tracks `data-desired-default`, `data-saved-default` and
  `data-default-request`:
  - an older server reply cannot overwrite a newer local edit;
  - a value already saved, or already in flight, is not sent again;
  - rapid clicks are serialized per card by the existing saver, so the last click
    is the value that persists.
- Feedback uses the existing card-footer status: `Saving…`, `Saved`, or the server
  error. A failed save leaves the typed value visible, shows the message and clears
  the request marker so the next click or blur retries.
- Client validation mirrors the server: only whole numbers from `0` to
  `1,000,000,000` (or empty) are sent. Negatives and fractions show
  “Stock quantity must be a non-negative whole number.” and perform no write.

## 4. Compact Track Inventory row

The row keeps its original DOM responsibilities but now uses:

- label font **13px / 600** on mobile, `white-space: nowrap`, no wrapping, and a
  compact 5px checkbox gap;
- the global `label span` rule (14px/800 with a bottom margin) is overridden for the
  label text only, so the checkbox and text align vertically;
- checkbox visual **19px**;
- current-stock stepper **~107px** wide (34px buttons, 38px input, 44px inner height);
- Edit/Delete **38 × 44px** with a 5px gap;
- `flex-wrap: nowrap` on the row, inventory group and action group, with
  `min-width: 0` and no horizontal scrolling.

At **≤379px** the action buttons wrap to a second row rather than shrinking targets.
The rest of the controls remain accessible; no control leaves the card.

The global mobile container leaves 38px side gutters (a 314px card at 390px). That
left only 290px of card content, which cannot hold the requested five groups at
accessible sizes. The inventory content wrapper (`.inv-page`) therefore uses an
18px negative inline margin at ≤640px, giving the page a normal 20px gutter. All
inventory sections stay aligned; no other page is affected.

At 390px the measured row is:

| Item | Measurement |
| --- | --- |
| Card content width | 324px |
| Checkbox + label | 19px box + 124px label (13px font) |
| Current-stock stepper | 107px |
| Edit / Delete | 38 × 44px each |
| Vertical centre spread of all groups | ≤2px |
| Horizontal overflow | 0px |

Desktop keeps the compact 32px-high controls with the actions pushed right; there is
no forced stretching.

## 5. Verification

### Browser test (`tests/unit/vendor-inventory.test.js`)

The new test covers:

1. Default-stock `−`/`+` by one, each autosaved to MongoDB.
2. Direct typing + blur autosave.
3. Persistence after a full page reload.
4. Minimum validation: `0` is accepted and disables decrement; negatives and
   fractions are rejected without a write.
5. Duplicate suppression: focus + blur without a change sends no PATCH.
6. Rapid clicks with a 350ms-delayed first response: the newest value (53) remains
   in the input and in the database.
7. Track Inventory still enables/disables unlimited mode (existing compact-card
   test).
8. Current-stock controls, Edit and Delete remain present and functional.
9. At 390px all five groups share one row, are non-overlapping, inside the card and
   keep the expected sizes.
10. Widths **320, 360, 375, 390, 414, 430, 768, 1024 and 1440px** have zero
    horizontal overflow and keep every control inside the card.

Screenshots regenerated at `test-results/vendor-inventory-ui/inventory-default-320.png`,
`inventory-default-390.png` and `inventory-default-1440.png`, plus the existing
`inventory-{320,390,768,1440}.png`; all were visually inspected.

### Results

| Check | Result |
| --- | --- |
| `node --test tests/unit/vendor-inventory.test.js` | **20/20 pass** |
| Full `npm test` | **583/593 pass, 10 fail** — same pre-existing failures (2 student-vendor-contact, 8 vendor-completed-orders); this change adds one passing test |
| EJS template compile | pass |
| `git diff --check` | clean |

## 6. Preserved behaviour

Untouched and still covered by the suite: preparation-time autosave, current-stock
increment/decrement, daily reset and its audit row, Track Inventory enable/disable,
unlimited-stock handling, availability calculation and manual toggle, low-stock
badges, Edit/Delete, add-item flow, search/filter/category, student pickup-time
fallback and order snapshots. No backend or schema change was needed.

## 7. Limitations

1. Below 380px the five groups intentionally use two rows; fitting one row there
   would require sub-44px targets or an unreadably small label.
2. The 390px row is tight by design (the card content is exactly filled). Larger
   mobile widths gain breathing room; 375px uses the wrapped fallback.
3. Full suite failures are unchanged and pre-date this work; they are documented in
   `.AI/Status.md` and are unrelated to inventory.
