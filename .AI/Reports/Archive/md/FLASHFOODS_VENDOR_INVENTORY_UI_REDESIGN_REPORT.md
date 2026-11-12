# FlashFoods — Vendor Inventory Compact Card Redesign

> UI-only change, 2026-11-13, based on `d92ce4f` (the earlier auth/menu work is committed).
> No route, model, schema, inventory rule, student ordering or payment code changed.
> No commit, push or deployment was performed.

---

## 1. Files inspected

| File | Why |
|---|---|
| `routes/vendor-inventory.js` | Page route, field-level `PATCH`, reset, reset-time, create |
| `views/vendor/inventory.ejs`, `views/partials/inventory-manager.ejs` | Markup, inline CSS and all client JS for the page |
| `views/vendor/menu.ejs`, `views/partials/menu-manager.ejs` | Compact card structure, icon buttons, overflow menu, stepper and responsive CSS |
| `utils/inventory.js` | `decorateMenuItem`, `parsePrepTimeMinutes`, `updateMenuItemInventory`, field independence |
| `utils/prep-time.js`, `routes/cart.js`, `routes/orders.js` | Item prep time wins, Manage Menu fallback, pickup calculation |
| `utils/menu-item-create.js`, `models/MenuItem.js` | Stored fields (`inventoryStock`, `defaultStock`, `inventoryEnabled`, `prepTimeMinutes` 1–240) |
| `routes/menu.js`, `socket/index.js` | Availability toggle endpoint and live availability emission |
| `tests/unit/vendor-inventory.test.js` | Existing server + browser contract (selectors, layout, persistence) |
| `.AI/Rules.md`, `.AI/Orchestrator.md`, `.AI/Status.md`, `.AI/Business Rules.md` | Project constraints and current state |

## 2. Files modified

| File | Change |
|---|---|
| `views/partials/inventory-manager.ejs` | New compact card markup, scoped CSS and client behaviour (prep stepper autosave, validation, overflow, view/edit swap) |
| `tests/unit/vendor-inventory.test.js` | +1 browser test (prep stepper autosave, validation, failure/retry, menu, toggle, availability, seven widths, screenshots) |
| `.AI/Status.md` | Records the uncommitted redesign and its verification |
| `Build/Task Tracker.md`, this report | Task tracking and evidence |

No backend file, model, migration, dependency or shared `/vendor/menu` file was touched.

## 3. New card structure

```
article.inv-card[data-inv-card]
├─ [data-inv-view]
│  ├─ .inv-card__top
│  │  ├─ img.inv-card__thumb (64px, 56px ≤768, 52–56px ≤360)
│  │  └─ .inv-card__info
│  │     ├─ .inv-card__heading: name + availability pill + three-dot overflow
│  │     ├─ .inv-card__meta: price · category · stock badge
│  │     └─ .inv-card__desc (2-line clamp, hidden when empty)
│  ├─ .inv-card__quick
│  │  ├─ .inv-prep: clock “Prep time” + [− value +] + “min” + inline status
│  │  └─ label.inv-default: “Default stock” + compact number input
│  └─ .inv-card__bottom
│     ├─ .inv-card__inventory: Track Inventory checkbox + − stock +
│     ├─ .inv-card__item-actions: pencil edit, red trash delete
│     └─ .inv-feedback (Saving…/Saved/error for stock and default stock)
└─ form.inv-edit (hidden until Edit; the existing full product fields)
```

The overflow menu follows `/vendor/menu`: one menu open at a time, “View on storefront”
link, closes on outside click or Escape. Edit swaps the view body for the existing inline
form and restores it on cancel/save. Delete keeps the confirmation dialog.

Hierarchy matches the brief: identity and availability → price/description → prep and
default stock → divider → tracking/stock controls → edit/delete.

## 4. Preparation-time implementation

- The control is `[clock] Prep time [−] [value] [+] min`, using the same `.inv-stepper`
  styling as Current stock; there is **no Save button and no form**. The value is the
  **stored per-item `prepTimeMinutes`**. Empty means “not set” (Manage Menu fallback); that
  logic was not touched.
- **Autosave follows Default stock:** typing debounces for 300 ms; blur flushes
  immediately; stepper clicks save immediately. It reuses `PATCH /vendor/inventory/:id`
  with `{ prepTimeMinutes: n | null }` — no new endpoint, field or model change.
- **Newest value wins.** Each card tracks `data-desired-prep`; when a response arrives, the
  input is only updated if no newer local value is pending. `data-saved-prep` suppresses a
  duplicate send of an already-confirmed value, and `data-prep-request` suppresses the same
  value while one request is in flight. Rapid `+`/`−` clicks therefore end on the newest
  value, and a slower older response cannot roll the input back.
- **Bounds:** `−` is disabled at 1 and `+` at 240; from “not set”, `+` starts at 1.
  Keyboard input is still accepted, including empty to clear the override. Client
  validation mirrors the server (whole number 1–240 or empty); invalid input sets
  `aria-invalid`, shows an inline error and sends nothing. The server remains authoritative
  and its `400 { error, item }` is shown inline.
- **Feedback:** “Saving…” → “Saved” in the prep row only (stock/default keep the card
  footer), auto-cleared after 1.8 s. On failure the typed value stays visible, the server
  message is shown and the request marker is cleared, so the next click or blur retries.
- The student pickup rule is untouched: `utils/prep-time.js` continues to prefer the item’s
  own value and fall back to the shop time; `tests/unit/item-prep-time.test.js` passes.

## 5. Inventory functionality preserved

| Capability | Status |
|---|---|
| Current stock increment/decrement | Unchanged handler and endpoint; compact stepper at 32px (46px/44px targets on mobile). Verified in the existing browser test. |
| Default stock editing | Same `PATCH { defaultStock }`, independent of current stock; compact inline input. Verified by server + browser tests. |
| Daily stock reset | Untouched; reset card, time form and confirmation modal unchanged. Browser test resets and sees defaults restored. |
| Track Inventory toggle | Same `PATCH { enabled, quantity }`; unlimited mode shows a disabled stepper and “Unlimited stock” badge. New browser assertions switch an item on and back off. |
| Unlimited-stock mode | Stepper and input disabled, no stock sent while disabled; preserved. |
| Availability calculations | Server unchanged; the pill still calls `PATCH /menu/:id/toggle`, new test toggles unavailable and available with stock still 12. |
| Low-stock indicators | Same `stockState` badge text/classes (`In stock · N left`, `Low stock · N left`, `Out of stock`, `Unlimited stock`). |
| Edit product | Existing fields (name, category, price, description, image) and `PATCH /vendor/menu/:id`; opened from the pencil icon. |
| Delete product | Existing confirmation + `DELETE /vendor/menu/:id`, now a red trash icon. Existing browser test deletes an item successfully. |
| Per-item prep persistence | Stepper click/typing/blur → debounced PATCH → decorated value returned → survives reload. Verified in the new test and DB. |
| Search, stock filters, category filter | Markup hooks unchanged; existing browser test passes. |
| Add item | Form and multipart route unchanged. |

## 6. Responsive test results

Executed with headless Chromium (Playwright) at **320, 360, 390, 430, 768, 1024 and
1440 px**. At every width the test asserts `documentElement.scrollWidth − innerWidth ≤ 1`,
that the prep stepper, stock stepper and action group stay inside the viewport, and that
the name is at least 60 px wide. At ≤640 px it also asserts ≥44 px for the prep step
button, both steppers and the action targets. All assertions pass. Screenshots are written to
`test-results/vendor-inventory-ui/inventory-{320,390,768,1440}.png` and were visually
inspected: white rounded cards, orange actions, green availability, compact rows, no
clipping or horizontal scroll.

| Width | Observed arrangement |
|---|---|
| 320 | Name, availability and overflow stack readably; prep, default stock, tracking and stepper stack; icons on their own right-aligned row |
| 360 | Same stacked top row at the breakpoint |
| 390 / 430 | Thumbnail + name + availability + overflow in the menu-card top row; prep and default stock on one line; tracking + stepper + icons fit |
| 768 | Tablet spacing; prep and default stock inline |
| 1024 / 1440 | Single compact row: prep + default stock; tracking/stepper left, edit/delete right |

## 7. Functional test results

| Command | Result |
|---|---|
| `node --test tests/unit/vendor-inventory.test.js` | **19/19 pass** (18 existing + 1 new browser test) |
| Related suites: inventory, item-prep-time, menu-reset, menu-food-type, menu-import-all, menu-availability-sort, stage1-comprehensive | **105/105 pass** |
| `npm test` | **582/592 pass** — the same 10 pre-existing failures |
| EJS compile of the inventory partial and page | clean |
| `git diff --check` | clean |

The new browser test verifies: there is no Save button; `+`/`−` change prep by exactly one
and autosave; the value survives reload and is stored in MongoDB; five rapid clicks settle
on the newest value (14) with no stale overwrite; 1 is enforced as the minimum (decrement
disabled); `0` is rejected client-side with the stored value unchanged; a forced `500` keeps
the unsaved value, shows the error and retries successfully; the overflow menu opens and
closes with Escape; Track Inventory can be enabled and disabled with unlimited mode
restored; availability toggles off and on without changing stock; and all seven widths
above. The existing browser test also still covers typed input + blur autosave.

The 10 full-suite failures are the unchanged, documented ones in
`tests/unit/student-vendor-contact.test.js` (2 mobile/contact checks) and
`tests/unit/vendor-completed-orders.test.js` (8 order-search/card checks). Neither file nor
its feature was modified.

## 8. Known limitations

1. **Chromium only.** Playwright checks and screenshots were run in bundled headless
   Chromium; Safari/Firefox were not exercised.
2. **Edit still opens the existing inline form.** The default card is compact, but clicking
   Edit shows the full-width product fields (by design, to preserve edit functionality).
3. **Prep autosave is debounced on typing** (300 ms) and immediate on buttons/blur, exactly
   like Default stock; a very fast click sequence is serialized per card, so the last click
   is the one persisted.
4. **Full-width single column on desktop**, matching Manage Menu; no multi-column grid was
   introduced.
5. At ≤360 px the availability pill/overflow intentionally move to a second line, and at
   320 px the tracking row and stepper stack; both avoid clipping and horizontal scroll.
6. Screenshots live under gitignored `test-results/` and are regenerated by the test; they
   are evidence for this task, not committed assets.
7. The 10 pre-existing UI test failures remain; they are unrelated to inventory.
