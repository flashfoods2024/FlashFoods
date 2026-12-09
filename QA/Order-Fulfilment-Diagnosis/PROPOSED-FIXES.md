# Proposed Fixes

No patch is applied by this diagnosis. Every item below is a design for a future implementation agent. Reuse the existing order lifecycle, endpoints and components; add no dependency.

---

## 0. What must **not** change

- The atomic `accepted → ready_for_pickup` transition and its predicates.
- The acceptance-time snapshot semantics (documented in `.AI/Business Rules.md` §3/§6).
- `POST /vendor/verify`, `POST /vendor/verify-qr`, `POST /vendor/orders/:id/complete` contracts.
- `completeOrderWithInventory` (`utils/inventory.js:838–847`) and the `ready_for_pickup` precondition.
- Invoice issuance, inventory deduction/restoration, student notification dispatch.

---

## 1. AUTO-READY

The scheduler needs no behavioural change. The fix makes eligibility **visible and loggable**.

### 1.1 Settings card — show persisted vs unsaved state

**File:** `views/partials/menu-manager.ejs` (card at `:365–397`)

Required changes:

1. Give the checkbox an `id` and the form an `id` (`order-automation-form`).
2. Add a persisted-state line rendered from the document, e.g.
   `Status: Enabled — saved 7 Dec, 19:01 IST` using `shop.updatedAt` and the checkbox value; when the value is absent/false, `Status: Disabled`.
3. Add an unsaved-change indicator driven by a tiny inline `change` listener on the checkbox: the Save button gains `aria-disabled`/emphasis and the hint text changes to "Not saved yet — press Save Settings". Do **not** auto-submit silently; the card shares a page with four other forms.
4. Reword the hint to state the lifecycle truth:
   *"Applies to orders you accept from now on. Orders already accepted keep the setting they were accepted with."*

Pseudocode (view only):

```
<input id="auto-ready-toggle" name="autoReadyAtPickupTime" type="checkbox" value="true" checked=... >
<p id="auto-ready-state" class="muted small">
   Status: {enabled|disabled} · saved {formatLocalDateTime(shop.updatedAt)}
</p>
<script>
  toggle.addEventListener("change", () => {
    state.textContent = "Not saved yet — press Save Settings.";
    submit.classList.add("btn--attention");
  });
</script>
```

Effort: small. Risk: low. No server change.

### 1.2 Order card — show automation eligibility

**Files:** `routes/vendor.js` (`getPendingOrders` projection / `pending.json` payload), `views/vendor/pending-orders.ejs` (SSR card + `cardHtml()`)

1. In `getPendingOrders` (`routes/vendor.js:686–731`), add `orderAutomation` to the `$project` (it is currently passed through because the projection is exclusion-only, so no change may be needed — verify).
2. In `pending.json` (`:770–793`), add `autoReadyAtPickupTime: !!order.orderAutomation?.autoReadyAtPickupTime`.
3. On accepted cards render a neutral tag:
   - snapshot `true` → `Auto-ready at pickup`
   - snapshot `false`/absent → `Manual ready only`
4. Use the same text in `cardHtml()` so polling preserves it.

Why: this is the only place where the vendor can see the difference between "the shop switch is on" and "this order will auto-ready". It converts a silent failure into a visible state.

### 1.3 Scheduler observability — log non-idle sweeps

**Files:** `server.js` (`:447–455`), no logic change in `utils/order-readiness.js`

Current behaviour: thrown exceptions **are** logged twice-protected — the wrapper catches and logs `[orders] automatic ready sweep failed` (`utils/order-readiness.js:98–100`), and the `server.js` `.catch` is a second net. What is invisible is *non-failing* work: `server.js:450` logs only when `summary.ready || summary.failed`. A sweep that scanned orders but lost every race (`conflicts > 0`), an overlapping sweep (`skipped`), and a systematic data-shape mismatch (query matches nothing, `scanned:0` forever) leave no trace.

Change (logging only):

```
if (!summary.ok) console.error("[orders] automatic ready sweep failed:", JSON.stringify(summary));
else if (summary.ready || summary.conflicts || summary.failed || summary.skipped) console.log(...);
```

Optional: a once-per-minute heartbeat with `scanned` in non-production, and the last sweep result on a health surface (`.AI/Reference/Operations.md` §4 already flags the missing health endpoint).

No change to the query, the transition or the interval. Do **not** raise the interval or add a lock: the atomic claim is the correct design.

### 1.4 (Optional product decision) apply automation to already-accepted orders

Only if the product owner wants "enable now" to affect in-flight orders. Two acceptable designs:

- **Explicit action:** a second button on the card — "Apply to N accepted orders" — that runs a one-off, owner-scoped atomic update over `{shop, status:"accepted", pickupTime: {$lte|$gt: now}}` setting the snapshot. It must be an explicit, audited action, never a silent side effect of saving.
- **Live read:** remove the per-order snapshot and read the shop setting in the sweep. This contradicts the documented snapshot rule and would make later setting changes retroactive; do **not** do this without a product decision.

Recommendation: keep the snapshot; add the explicit action only if asked. The visibility fixes in 1.1–1.3 resolve the reported confusion with far less risk.

### 1.5 Truthfulness when pickup time is missing

`POST /vendor/orders/:id/accept` currently stores `orderAutomation.autoReadyAtPickupTime: true` even when the order has no valid `pickupTime`, and the sweep requires a date (`utils/order-readiness.js:36`). The order then advertises "auto-ready" but can never fire.

Minimal change: keep the documented snapshot, and in the card badge (1.2) render three states:

- snapshot `true` + valid `pickupTime` → "Auto-ready at {time}"
- snapshot `true` + no `pickupTime` → "Manual ready — no pickup time set"
- snapshot `false` → "Manual ready only"

Optional stricter change (decide with product): write `autoReadyAtPickupTime = shopSetting && hasPickupTime` at acceptance so the persisted snapshot always means "eligible". Do not do this silently — it changes the meaning of the field documented in `.AI/Business Rules.md` §6.

### 1.6 Operations

- Confirm the Render plan/instance count. If the instance sleeps, auto-ready can lag until the next request (boot sweep catches up). This is a product expectation, not a bug; document it in vendor-facing copy or keep one always-on instance during service hours.
- Add a lightweight health signal (log line or `/health`) that includes the last sweep result timestamp. `.AI/Reference/Operations.md` §4 already flags the missing health endpoint.

---

## 2. OTP / QR UI

### 2.1 Per-order card — progressive disclosure

**File:** `views/vendor/pending-orders.ejs`

Server-rendered block (`:390–402`) and `cardHtml()` (`:494–503`) must be changed together, otherwise polling reverts the UI.

Target markup (both paths):

```html
<div class="vendor-order-card__actions">
  <form method="post" action="/vendor/orders/:id/complete"
        class="complete-order-form" data-complete-order-form data-order-id=":id">
    <button class="btn btn--wide" type="submit">Complete Order</button>
  </form>

  <details class="verify-disclosure">
    <summary>More verification options</summary>
    <form method="post" action="/vendor/verify" class="form verify-form verify-form--inline">
      <label>
        <span>Pickup code</span>
        <input name="otp" type="text" inputmode="numeric" pattern="[0-9]*"
               maxlength="12" autocomplete="one-time-code" placeholder="000000" required />
      </label>
      <button class="btn btn--outline" type="submit">Verify OTP</button>
    </form>
    <button class="btn btn--ghost" type="button" data-qr-scan>Scan QR instead</button>
  </details>
</div>
```

Notes:
- The existing `region` submit listener (`:712–753`) already matches `.verify-form`, so it keeps working inside `<details>`.
- `data-qr-scan` should simply call the existing `globalQrScanBtn.click()` (or the existing scanner function) so one camera implementation remains.
- Keep the `data-complete-order-form` attributes and `syncCompletionControls()` unchanged.
- Style the `<details>` as a secondary row (no `display:none` tricks; the element is natively collapsed). Reuse the disclosure styling from `views/vendor/completed-orders.ejs:92`.

### 2.2 Global panel — demote to one collapsed section

**File:** `views/vendor/pending-orders.ejs` (`:300–317`)

Wrap the existing card in `<details id="pickup-verification">` with `<summary>Pickup verification (OTP / QR)</summary>`, place it **after** `#pending-orders-region`, and keep exactly one set of ids (`global-verify-form`, `global-otp-input`, `global-qr-scan-btn`, `global-qr-video`, `global-verify-status`, `global-handover`). The handlers at `:788–910` and `:912–980` continue to work.

If the per-card Scan QR button is added, the global panel's visible OTP field becomes redundant; either keep it as the fallback for "I have a code but cannot find the card", or remove the field and keep only the scanner. Recommend keeping both but collapsed — one extra click for the rare case, zero clutter in the common case.

### 2.3 Fix the client-side pre-check

**File:** `views/vendor/pending-orders.ejs:930–944`

Remove the `currentOrders` lookup before the POST and let `POST /vendor/verify` answer. This removes:

- OTP-1 (valid code rejected before the first poll),
- the need to ship `pickupOtp` in `pending.json` (`routes/vendor.js:779`),

and keeps the server as the single authority. The server already returns 404 with "No order waiting for pickup matches that code." (`routes/vendor.js:1114–1121`).

### 2.4 Order details page — primary action parity

**File:** `views/vendor/order-details.ejs:56–58`

Add the same Complete Order form (JSON or HTML fallback both work) above the OTP form and wrap the OTP form in the same `<details>` disclosure.

### 2.5 Direction of the visual hierarchy

```
┌──────────────────────────────────────────┐
│ #AB12CD   Ready      Pickup 19:20        │
│ items…                                   │
│ [            Complete Order            ] │   ← primary, full width
│ ▸ More verification options               │   ← secondary, collapsed
└──────────────────────────────────────────┘

… order cards …

▸ Pickup verification (OTP / QR)            ← one collapsed global section
```

---

## 3. Expected behaviour after the fix

- The settings card always shows the persisted value and warns when the switch has unsaved changes.
- Every accepted order states whether it will auto-ready or must be marked ready; the reason for a missing automation is visible per order.
- A failed sweep writes an error line; a successful batch writes one summary line; idle sweeps stay quiet.
- The common vendor flow is one tap (Complete Order) with no OTP field in the way.
- OTP and QR remain fully functional, one click away, with unchanged endpoints and audit metadata.

---

## 4. Files to change (summary)

| File | Change | Risk |
|---|---|---|
| `views/partials/menu-manager.ejs` | persisted-state line, unsaved-change hint, lifecycle copy | Low |
| `views/vendor/pending-orders.ejs` | per-card disclosure (SSR **and** `cardHtml`), global panel collapsed, remove client pre-check | Medium (two render paths must match) |
| `views/vendor/order-details.ejs` | Complete Order + disclosure | Low |
| `routes/vendor.js` | `pending.json` eligibility field; optional removal of `pickupOtp`; flash copy | Low |
| `server.js` | log `ok:false` sweeps | Very low |
| `utils/order-readiness.js` | none required (logging already returns `ok:false`) | — |
| `tests/unit/order-automation.test.js`, `vendor-manual-complete.test.js`, `f07-pickup.test.js` | new assertions | — |

No schema change, no migration, no new dependency, no endpoint change.
