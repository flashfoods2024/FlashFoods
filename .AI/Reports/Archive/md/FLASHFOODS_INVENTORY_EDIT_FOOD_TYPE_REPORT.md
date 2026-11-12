# FlashFoods — Food type in the Inventory Edit Product form

Date: 2026-11-13
Scope: `/vendor/inventory` Edit Product form.
Status: implemented and verified; **not committed, pushed or deployed**.

## 1. Files inspected

| File | Why |
| --- | --- |
| `views/partials/menu-manager.ejs` | Authoritative Manage Menu add/edit pill selector, preselect logic and save payload. |
| `routes/vendor.js` | `GET /vendor/menu` passes `FOOD_TYPE_OPTIONS`; `PATCH /vendor/menu/:id` parses and persists `foodType`. |
| `utils/food-type.js` | Canonical values, labels, hints, normalization and `parseFoodType`. |
| `models/MenuItem.js` | Existing `foodType` field and enum/default. |
| `views/partials/menu-table.ejs` | Student-facing food-type badges and filter data. |
| `routes/vendor-inventory.js` | Inventory page locals and the separate inventory PATCH endpoint. |
| `views/vendor/inventory.ejs` | Include locals for the inventory partial. |
| `views/partials/inventory-manager.ejs` | Inventory card, Edit Product form and client save logic. |
| `tests/unit/menu-food-type.test.js` | Existing taxonomy, persistence, Manage Menu and storefront coverage. |
| `tests/unit/vendor-inventory.test.js` | Inventory page, stock/prep autosave and browser coverage. |

## 2. Files modified

| File | Change |
| --- | --- |
| `routes/vendor-inventory.js` | Imports `FOOD_TYPE_OPTIONS` and passes it to the inventory view. |
| `views/vendor/inventory.ejs` | Forwards `foodTypeOptions` into the inventory partial. |
| `views/partials/inventory-manager.ejs` | Food Type pill fieldset in Edit Product, matching compact pill CSS, preselect/cancel/save logic and `foodType` payload field. |
| `tests/unit/vendor-inventory.test.js` | Two focused tests: four-option/legacy rendering and a browser flow saving all four types across Inventory, Manage Menu and the student menu. |
| `.AI/Status.md` | Uncommitted inventory entry records the new selector. |
| `Build/Task Tracker.md` | Task 6 records this change. |
| `Build/Reports/FLASHFOODS_INVENTORY_EDIT_FOOD_TYPE_REPORT.md` | This report. |

No schema, route validation, dependency or Manage Menu file was changed.

## 3. Existing field reused

- **Database field:** `MenuItem.foodType`.
- **Accepted values:** `veg`, `egg`, `non-veg`, `both`, plus legacy `unknown`.
- **Labels:** Veg, Egg, Non-Veg, Both; `unknown` displays as Unclassified.
- **Source of truth:** `utils/food-type.js` (`FOOD_TYPE_OPTIONS`, `parseFoodType`,
  `normalizeFoodType`). The inventory page receives exactly the same option objects as
  Manage Menu.
- **Endpoint:** the existing `PATCH /vendor/menu/:id` multipart route used by Manage Menu
  and already used by the inventory Edit form for name/category/price/description/image.
- **Behaviour:** a valid `foodType` is lower-cased and persisted; an omitted field leaves the
  saved value unchanged; an invalid value returns `400 { error }`; blank input means the
  pre-existing optional-classification behaviour (`unknown`).

No second field or duplicate food-type implementation was added.

## 4. UI changes

- Added a `Food Type` fieldset to the Inventory Edit Product form between Price and
  Description.
- It reuses the Manage Menu compact pill structure: hidden radio, styled label, four
  options in taxonomy order (Veg, Egg, Non-Veg, Both), with the same selected colours
  (green/red/yellow/purple), border treatment and focus ring.
- Reads `foodTypeOptions` so the option list cannot drift from Manage Menu.
- The saved value is preselected from `item.foodType`; a legacy item with no value renders
  `data-saved="unknown"` and no checked pill, exactly like Manage Menu.
- Native radios with a per-item name allow one selection only.
- At mobile widths the pills use `min-height: 44px` and grow to fill the row; at 390px all
  four fit on one line with no overflow. At desktop they use the compact 32px pill style.
- Reopening Edit after a save shows the persisted choice. Cancel restores the last saved
  choice; an unrelated inventory autosave cannot overwrite a selection while the form is
  being edited (`data-foodtype-dirty` guard).

Screenshots: `test-results/vendor-inventory-ui/inventory-foodtype-390.png` and
`inventory-foodtype-1280.png`, visually inspected.

## 5. Persistence flow

1. Save Changes collects the checked radio value (`checkedFoodType`).
2. If present it appends `foodType` to the existing `FormData` payload alongside name,
   description, category, price and optional image.
3. `PATCH /vendor/menu/:id` validates it with `parseFoodType` and writes
   `MenuItem.foodType` only when provided.
4. The route returns `serializeMenuItem(item)`, including `foodType` and
   `foodTypeLabel`.
5. Inventory applies the returned item, updates the edit selector's `data-saved` state and
   closes the form. A reload renders the saved radio as checked.
6. Because the same document field is used, Manage Menu badges and the student menu's
   Veg/Egg/Non-Veg/Both filters read the new value without any filtering change.

## 6. Tests executed

`node --test tests/unit/vendor-inventory.test.js tests/unit/menu-food-type.test.js`

- **44/44 pass.**
- New server-render test verifies the four options, their labels, no `unknown` option, and
  no checked radio for a legacy record with no `foodType`.
- New browser test verifies:
  - all four options are displayed and the saved Veg value is preselected;
  - 44px pill targets and zero horizontal overflow at 390px;
  - selecting and saving **Egg, Non-Veg, Both and Veg** each updates MongoDB;
  - each saved value is preselected when the form is reopened;
  - reload preserves the final value;
  - changing price and description in the same save still works, while name, category,
    current stock, default stock and prep time are preserved;
  - Manage Menu shows the same `data-value="veg"` and label;
  - the student Veg filter includes the item and the Egg filter excludes it.
- Existing `menu-food-type.test.js` coverage still passes for taxonomy, validation,
  Manage Menu, admin and storefront filters.

Full suite:

| Check | Result |
| --- | --- |
| `npm test` | **585/595 pass, 10 fail** — the same pre-existing failures (2 student-vendor-contact, 8 vendor-completed-orders) |
| EJS compile | pass |
| `git diff --check` | clean |

## 7. Preserved behaviour and limitations

Name, category, price, description, image replacement, preparation time, default stock,
current stock, Track Inventory, availability, deletion, student ordering and Manage Menu
were not changed. Existing uncommitted work is preserved. No new limitations were
introduced; the 10 full-suite failures pre-date this task and are documented in
`.AI/Status.md`.
