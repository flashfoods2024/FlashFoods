# Regression and Security Risk Analysis

Applies to the proposed fixes in `PROPOSED-FIXES.md`. Nothing here has been implemented.

---

## 1. Existing behaviour that must survive

| Behaviour | Where | Why the fix cannot break it |
|---|---|---|
| Manual Mark Ready | `routes/vendor.js:830` → `markOrderReady({automatic:false})` | Fix touches no route logic; only logging in `server.js`. |
| Auto-ready OFF | snapshot `false` short-circuits the sweep query | Query unchanged. |
| Auto-ready ON | snapshot `true` + `pickupTime` date ≤ now | Query unchanged. |
| Vendor accept | `routes/vendor.js:867` | Untouched; payload addition is read-only. |
| Vendor adjust | `utils/order-adjust.js:73–94` | Untouched; UI only hides/shows verification. |
| Cancellation | `routes/vendor.js:921+` | Untouched. |
| Inventory deduction/restoration | `utils/inventory.js` | Auto-ready does not touch inventory; completion paths unchanged. |
| Payment confirmation | `utils/payment-confirmation.js` | No status-name or field changes. |
| Student ready notification | `utils/notification-dispatch.js:123` | Only the transition winner dispatches; unchanged. |
| OTP/QR generation | order creation, `utils/qr-pickup.js` | Untouched. |
| OTP verification | `POST /vendor/verify` | Contract unchanged; the UI stops pre-filtering client-side, the server stays authoritative. |
| QR verification | `POST /vendor/verify-qr` | Untouched; the single scanner handler is reused. |
| Manual completion | `POST /vendor/orders/:id/complete` | Untouched; the button is moved/mirrored, not re-implemented. |
| Invoice issuance | `issueInvoiceBestEffort` in all three completion paths | Unchanged. |
| Completed-order history | `GET /vendor/orders/completed` | Unchanged. |
| Socket.IO pending count | `emitPendingCount` | Unchanged. |
| Mobile PWA | `pending-orders.ejs` CSS, service worker | Only layout inside the existing card action area; no route or payload shape change. |

---

## 2. Concurrency analysis

All completion/transition paths use a single atomic conditional update, so exactly one caller wins.

| Race | Guards | Outcome | Residual risk |
|---|---|---|---|
| Scheduler vs manual **Mark ready** | Both `findOneAndUpdate({status:"accepted"})`; scheduler adds snapshot + date | One transition, one notification; the loser gets `null` and the manual route flashes "That order is not awaiting confirmation." | Cosmetic double-click flash; no data risk. |
| Scheduler vs **cancel** | Cancel path accepts only `paid` (`utils/order-cancel.js:34`); an `accepted` order cannot be cancelled through the vendor UI | No race exists today | **Product gap (pre-existing):** a vendor cannot cancel an accepted order. If cancellation is extended to `accepted`, it must keep the status precondition and must not rely on the sweep being stopped. |
| Scheduler vs **adjust** | Adjust filter `{status:{$in:["paid","accepted"]}, adjustedAt:null}`; it never changes `status` | Both may succeed; the order becomes ready with adjusted items and the refund proceeds | If the sweep wins first, the order leaves `accepted` and the adjust claim fails (`invalid_status`/`conflict`). Vendor must adjust before pickup time — same as today, but now automatic. Document it. |
| Scheduler vs **payment confirmation** | Different status sets (`pending_payment`/`paid` vs `accepted`) | No overlap | None. |
| Two app instances sweeping | Atomic filter is the claim; per-process `sweepRunning` only prevents local overlap | One winner; `conflicts` counts the loser | None. Verified by two-process test. |
| **Manual Complete** vs **OTP** | Both call `completeOrderWithInventory` → `{_id, shop, status:"ready_for_pickup"}` inside `withMenuMutationLock` | One winner; loser receives 409 | None. Covered by `vendor-manual-complete.test.js:299–328`. |
| **Manual Complete** vs **QR** | Same | One winner; audit method of the winner is preserved | None. Same test file. |
| Manual Complete double-submit | `completingOrderId` single-flight on the client **and** atomic precondition on the server | One completion | Client single-flight is global to the page (disables all Complete buttons) — intentional. |
| OTP replay / QR replay | `status` precondition | 409 | None. |
| Auto-ready vs invoice issuance | Invoice is issued on completion, not readiness | Unchanged | None. |

---

## 3. Risks introduced by the proposed UI change

| Risk | Why | Mitigation |
|---|---|---|
| SSR/JS divergence | The card is rendered twice (`pending-orders.ejs:390–402` and `cardHtml():494–503`). Changing one leaves the other | Change both in the same commit; add a test that fetches the HTML **and** asserts the polled JSON + `cardHtml` output contain the disclosure and exactly one Complete Order button. |
| Typed OTP lost on poll | Already broken today: `render()` replaces the region every 5 s (OTP-6) | Place the input inside `<details>`; when open, pause full re-render for that card or preserve focus/value. Minimal acceptable fix: keep the disclosure closed unless the vendor opens it, and skip `render()` while a verification input is focused. |
| Overlay link steals clicks | `.vendor-order-card__overlay` is absolutely positioned (`public/styles.css:862–867`) | The actions container already has `position:relative; z-index:2` (`public/styles.css:898–904`). Keep the disclosure inside `.vendor-order-card__actions`. |
| `<details>` + JS scanner | The scanner button lives inside a collapsed element | Buttons remain in the DOM and are clickable programmatically; keep the single `<video>` element outside the disclosure. |
| Global panel moved below the grid | JS looks up `#global-form`, `#global-handover`, `#global-verify-status` by id | IDs are preserved; scripts run after the markup, so ordering is irrelevant. |
| No-JS fallback | The global form has no `action`/`method` (OTP-7) | The per-card forms are native POSTs; Complete Order is a native POST. Do not remove them. If the global OTP field is kept, give it `method="post" action="/vendor/verify"`. |
| Full-width buttons on mobile | `.btn { width:100% }` at ≤480 (`public/styles.css:1226–1237`) | Intended; the disclosure summary must be styled as a secondary control, not a `.btn`. |
| Removing `pickupOtp` from `pending.json` | The client-side pre-match (OTP-1) depends on it | Remove the pre-match in the same commit. If the field is kept, no change. |

---

## 4. Security considerations

1. **OTP exposure in the list payload.** `GET /vendor/orders/pending.json` returns `pickupOtp` for every ready order (`routes/vendor.js:779`). A vendor session (or XSS on the vendor origin) can complete any ready order without the student's code. This is pre-existing, but the new primary Complete Order makes the field unnecessary for the UI. Recommend removing it together with the client-side match.
2. **Manual completion is a deliberate policy change.** It lets the vendor complete an order without the student credential. Ownership (`shop` scoping), status precondition, server-stamped `collectedAt` and `pickupMethod:"manual"` are preserved. This is a product decision, correctly audited.
3. **No CSRF token.** The app relies on `csrfOriginProtection` (same-origin Origin/Referer) for non-GET requests (`server.js:188`). The new forms are same-origin POSTs, so they inherit the existing protection. Do not add a new cross-origin fetch.
4. **Authorization.** All touched endpoints keep `requireDb → requireAuth → requireVendor → requireVendorShop`. The new UI must not expose any new endpoint or accept an order id on the OTP path (the current OTP path is intentionally order-agnostic and shop-scoped).
5. **No secrets in the new UI.** The settings card fix only renders `updatedAt` and a boolean.
6. **Audit metadata.** Manual completion records `pickupMethod:"manual"`, `collectedAt` (server time), and retains `pickupOtp`. Do not change these fields; invoices and completed history depend on them.

---

## 5. Data and operational risks

| Risk | Impact | Mitigation |
|---|---|---|
| Enabling automation retroactively for accepted orders without an explicit action | Vendors may be surprised that a paid order auto-completes before preparation | Keep snapshot semantics; if retroactive application is added, make it an explicit, labelled action. |
| Sweep no-ops silent | A data-shape mismatch (e.g. a string `pickupTime`) yields `scanned:0` forever with no log, so it looks like "automation off". Thrown exceptions are already logged by the wrapper. | Log non-idle summaries (`scanned`, `conflicts`, `skipped`); optionally expose the last sweep result on an admin/health surface. |
| Instance sleep (Render) | Transitions can be delayed until wake | Boot sweep catches up; document the expectation and consider an always-on instance during service hours. |
| `readyAt` attribution | A late transition is indistinguishable from a manual click | Optional: record `readySource: "auto"|"manual"` on the order (schema addition). Recommended only if operations needs it; it requires a migration-free optional field and a test. |
| Removing the always-visible OTP panel | Vendor muscle memory; older staff may look for the top bar | Keep the collapsed global section with a clear summary label; add one line to the page intro ("Use Complete Order, or expand verification options"). |

---

## 6. Regression test surface (minimum)

`tests/unit/order-automation.test.js`, `tests/unit/vendor-manual-complete.test.js`, `tests/unit/f07-pickup.test.js`, `tests/unit/discount.test.js` (settings-card count), `tests/unit/order-ready-notification.test.js`, plus the full `npm test`. New assertions are specified in `TEST-PLAN.md`.
