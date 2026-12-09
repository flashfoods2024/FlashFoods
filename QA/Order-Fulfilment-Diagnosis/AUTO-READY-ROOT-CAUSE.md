# Auto-Ready — Root Cause Analysis

Scope: `accepted → ready_for_pickup` automation, commit `e681f46`.
Classification: mechanism **CONFIRMED**. The scheduler hypothesis is **REFUTED**.

---

## 1. Executive conclusion

Auto-ready works when, and only when, two persisted facts are true:

| Fact | Written where | When | Visible to vendor? |
|---|---|---|---|
| `Shop.orderAutomation.autoReadyAtPickupTime = true` | `POST /vendor/shop/order-automation` (`routes/vendor.js:388–421`) | Only when the vendor presses **Save Settings** on that card | Only as the switch position after a reload |
| `Order.orderAutomation.autoReadyAtPickupTime = true` | `POST /vendor/orders/:id/accept` (`routes/vendor.js:867–919`) | Once, at acceptance | **Never** |

If either is false, the order stays `accepted` forever (until manually marked ready). The vendor has no way to see which of the two is false, and the switch itself shows ON as soon as it is clicked — before anything is saved.

> Clarification after independent review: the save route itself is correct. Mongoose creates the missing nested path on `shop.set(...)`, and the route + rendered checkbox are covered by `tests/unit/order-automation.test.js:270–294`. The failure is that the form is **never submitted** for the affected shops, not that a correct submission is lost.

Production data proves both halves:
- Where the shop fact is saved, the automation fires (9 automatic transitions, 2026-12-05 → 2026-12-08).
- Where it was never saved (`orderAutomation` absent), no order can ever fire.

The reported symptom is therefore **a silent eligibility failure, not a scheduler failure**.

---

## 2. Stage-by-stage trace

### STAGE 1 — Setting

- **Render:** `views/partials/menu-manager.ejs:365–397`. The checkbox (`:378`) is checked from `shop.orderAutomation?.autoReadyAtPickupTime`; `shop` is the full lean document (`routes/vendor.js:200`, `.lean()` — no projection), so the rendered state does reflect MongoDB **on page load**.
- **Interaction:** it is a *native checkbox* inside its own `<form>` with a separate "Save Settings" button (`:395`). There is no `id`, no JavaScript, no `change` handler, no auto-submit, no "unsaved changes" state, and no optimistic/echoed persistence. The other four settings cards on the same page are independent forms. Flipping the switch changes only the browser DOM.
- **Submit:** `POST /vendor/shop/order-automation` (`routes/vendor.js:388–392`). Validation is exact-string: `raw !== undefined && raw !== "true"` → error (`:395–399`); `enabled = raw === "true"` (`:405`); unchecked submits no field and therefore writes `false`. Writes with `shop.set(...)` + `shop.save()` scoped to `req.vendorShopId` (`:402–410`) — owner-scoped, extra fields ignored.
- **So the preconditions for a false ON are real:** the switch can be ON on screen while the document still has no value. Production confirms the outcome: `shops.orderAutomation` is **absent** for 2 of 4 shops (see §6).

### STAGE 2 — Order creation

- Student side: `views/cart/index.ejs:182–198` renders a `<select id="pickupTime">`; slot-enabled shops populate ISO instants (`slot.startIso`), and the checkout JS refuses to submit without a value (`:974–975`, `:1026–1027`, `:1060–1061`).
- Server: `POST /create-razorpay-order` (`routes/orders.js:248`) → `reserveOrderPickupSlot()` (`:73–81`) → `reservePickupSlot()` (`utils/pickup-slots.js:296–339`) → `pickupTime: pickupReservation.date || null` (`routes/orders.js:332`).
- Type: `Order.pickupTime` is `Date` (`models/Order.js:91–95`). Slot instants are absolute (`utils/pickup-slots.js:120–124`, IST wall time → UTC instant), so timezone is preserved. **No defect.**
- Production check: all 71 Well B and all 18 testing-shop orders in the last 21 days have a BSON `Date` `pickupTime` (`withDate = n`, `nullPickup = 0`). The scheduler's `$type: "date"` filter cannot be the blocker.

### STAGE 3 — Payment and acceptance

- Payment: `pending_payment → paid` via `utils/payment-confirmation.js` (`confirmOrderWithInventory`); pickup time is not rewritten.
- Acceptance: `POST /vendor/orders/:id/accept` (`routes/vendor.js:867`) reads
  `Shop.findById(req.vendorShopId).select("orderAutomation").lean()` (`:879`) and writes
  `{ status: "accepted", "orderAutomation.autoReadyAtPickupTime": <shop value> }` in the same atomic `paid → accepted` update (`:881–887`).
- Snapshot is correct and client-proof: extra form/body fields are ignored (tested, `tests/unit/order-automation.test.js:367–397`).
- **Consequence:** the snapshot is frozen. Enabling automation later never rewrites existing orders — by design (`.AI/Business Rules.md` §3, §6). There is no UI that says so.

### STAGE 4 — Scheduler initialization

- Import: `server.js:21`. Wiring: `server.js:446–457`, after `await connectDb()` (`:357–365`), after `app.listen` (`:383`) and `initSocket` (`:387`).
- One boot sweep, then `setInterval(..., 30_000).unref()`. `.unref()` does not stop the timer while the HTTP server keeps the loop alive.
- No duplicate initialization; no second call site (`grep`).
- **Verified locally:** booting the real `server.js` against an in-memory Mongo produced
  `[orders] automatic ready sweep: {"ok":true,"scanned":1,"ready":1,"conflicts":0,"failed":0}`
  and the overdue order became `ready_for_pickup` with `readyAt` set.

### STAGE 5 — Scheduler execution

`utils/order-readiness.js:91–104` → `runDueAutomaticReadyOrders` (`:52–89`):

- Query (`:58–66`): `{ status: "accepted", "orderAutomation.autoReadyAtPickupTime": true, pickupTime: { $type: "date", $lte: now } }`, sorted by `(pickupTime, _id)`, `limit 50`.
- Index used: `{ status: 1, "orderAutomation.autoReadyAtPickupTime": 1, pickupTime: 1 }` (`models/Order.js:261`).
- Batch math clamps 1…100 with a 50 default (`:57`).
- Per-order failure is isolated (`:71–86`); the wrapper returns `{ok:false,…}` on scan failure (`:98–100`).
- `sweepRunning` is a per-process single-flight flag; cross-process safety comes from the atomic update, not the flag.
- Notifications: `dispatchOrderReadyNotification` only after the transition wins (`:46–47`).

**No defect.** Verified by 19/19 passing tests, including a two-process race and a SIGKILL/restart catch-up, and by the local boot test.

### STAGE 6 — Transition

- `markOrderReady` (`utils/order-readiness.js:22–49`): one `findOneAndUpdate` with `status: "accepted"` and, when automatic, the snapshot flag and `pickupTime ≤ now`; sets `status: "ready_for_pickup"` and `readyAt: now`; returns `null` for a loser.
- Both manual ("Mark ready", `routes/vendor.js:830`) and automatic paths share this function.
- `emitPendingCount` is fire-and-forget and internally caught (`socket/index.js:75–82`); notifications are fire-and-forget with a catch (`utils/order-readiness.js:10–19`).
- Manual-ready no longer dispatches a second notification (removed in the commit).
- **No defect.**

### STAGE 7 — Production runtime

- Deployed revision = investigated commit (`/version.json`).
- Boot catch-up is proven in principle by the local boot test; production shows one transition 288 s after pickup, consistent with a wake/restart catch-up (or a manual action — indistinguishable from stored data).
- Render free-tier sleep can only *delay* a transition until the next request wakes the process; the boot sweep then catches up. It cannot make an eligible order stay `accepted` forever while the process is serving traffic.

---

## 3. Production evidence (read-only)

Database `canteenDB`, 4 shops, snapshot taken 2026-12-08 (UTC times):

| Shop | `orderAutomation.autoReadyAtPickupTime` | Pickup slots | Shop `updatedAt` | Orders (21 d) | Orders with snapshot `true` |
|---|---|---|---|---|---|
| Well B | `true` | enabled 08:00–18:30 / 20 m | 2026-12-07T13:31Z | 71 | 18 |
| testing | `false` | enabled | 2026-12-05T21:30Z | 18 | 0 |
| The Hummusery | **field absent** | disabled | 2026-11-04T13:05Z | 1 | 0 |
| BreakTime | **field absent** | disabled | 2026-11-11T05:46Z | 0 | 0 |

All orders, no date filter: `completed 175`, `cancelled 83`, **`accepted`, `paid`, `ready_for_pickup` = 0**. There is no live stuck order to inspect.

Well B, 18 orders with snapshot `true` (2026-12-05 → 2026-12-08):

| `readyAt − pickupTime` | Count | Interpretation |
|---|---|---|
| **+11 s … +18 s** (pickup on `:00`) | **9** | **Automatic sweep** (30 s cadence; manual clicks are not second-aligned) |
| −0.135 s | 1 | Manual click at the slot boundary (rounding artefact of the analysis) |
| −113 s … −481 s | 7 | Vendor marked ready early (manual) |
| +288 s | 1 | Late catch-up (restart/wake) **or** manual — not distinguishable from stored data |

The most recent automatic transition: pickup `2026-12-08T07:09:00Z`, ready `2026-12-08T07:09:17.689Z`.

Orders that were **never eligible**: 34 Well B orders (2026-11-30 → 2026-12-05) and 18 testing-shop orders carry snapshot `false`/absent. Those dates precede the shop-level save, which is exactly the snapshot-lock-in behaviour.

---

## 4. Diagnostic matrix

| Investigation | Expected | Actual | Evidence | Result |
|---|---|---|---|---|
| Toggle persistence | ON stored | `true` on Well B; **absent** on Hummusery and BreakTime; `false` on testing | `shops` read-only projection; shop `updatedAt` predates the feature for the two absent shops | **FAIL (2/4)** — not saved |
| Shop association | Correct shop | Owner-scoped write via `req.vendorShopId`; cross-shop POST test | `routes/vendor.js:402–410`; `tests/unit/order-automation.test.js:342–365` | PASS |
| Order snapshot | `true` | `true` for 18 Well B orders; `false`/absent for 34 Well B + 18 testing orders accepted before the save | `orders.orderAutomation` projection | **Mixed** — snapshot works, lock-in is real |
| Pickup time | Valid persisted `Date` | All 90 recent orders have BSON `Date`; 0 invalid | `$type` aggregation per shop | PASS |
| Acceptance status | `accepted` | No acceptance failure observed; every reviewable order progressed out of `accepted` (0 orders left in any pre-completion status) | `routes/vendor.js:881–887`; tests; production status counts | PASS |
| Scheduler startup | Once per process, after DB connect | Once; after `connectDb`, `listen`, `initSocket` | `server.js:357–457`; local boot log | PASS |
| Scheduler execution | Every 30 s | Boot sweep + 30 s interval; production transitions 11–18 s after pickup | `server.js:446–457`; production `readyAt` | PASS |
| Eligible-order query | Finds the target | Finds and transitions when all three predicates hold | `utils/order-readiness.js:58–66`; test 19/19 | PASS |
| Pickup comparison | Correct timezone | Absolute `Date` vs `new Date()`; transitions land 11–18 s after slot | `utils/pickup-slots.js:120–124`; production timestamps | PASS |
| Atomic transition | One winner | One winner across threads and processes | `utils/order-readiness.js:33–44`; two-process tests | PASS |
| Notification | Existing ready pipeline | Same dispatcher; only the winner dispatches | `utils/order-readiness.js:46–47`; `utils/notification-dispatch.js:123` | PASS (delivery not re-verified) |
| Student state | `ready_for_pickup` | Reached automatically 9 times | production `status`/`readyAt` | PASS |
| Sweep observability | Failures and idle work are visible | Thrown exceptions **are** logged by the wrapper (`utils/order-readiness.js:99`). But `server.js:450` logs only transitions: `scanned>0`, `conflicts`, `skipped` and a systematic data-shape mismatch (which yields `scanned:0` forever) are silent | `utils/order-readiness.js:98–100`; `server.js:449–453` | **PARTIAL (observability)** |

---

## 5. Why previous tests did not catch it

The test suite is strong on the *mechanism* and blind to the *affordance and lifecycle*:

- `tests/unit/order-automation.test.js:270–299` saves the setting by POSTing the form directly. It never simulates "vendor flips the switch and does not submit" — the actual failure mode.
- `:367–397` asserts the snapshot semantics as *desired* behaviour; the suite cannot fail on "the vendor expected old orders to become eligible".
- No test asserts that the Pending Orders card communicates automation eligibility, and no test renders the settings card and checks for an unsaved-state indicator.
- The suite never exercises `server.js`, so boot wiring is proven only by the separate local boot test in this investigation.

---

## 6. Root-cause statement (standard form)

1. **What fails:** orders accepted under automation never become `ready_for_pickup`.
2. **Why:** the per-order snapshot is `false`/absent, either because the shop setting was never saved or because the order was accepted before it was saved.
3. **Where:** `views/partials/menu-manager.ejs:365–397` (unpersisted switch) and `routes/vendor.js:879–887` (snapshot frozen at acceptance), consumed by `utils/order-readiness.js:58–66`.
4. **Conditions:** vendor flips the switch without pressing that card's Save; or vendor saves, then relies on orders already in `accepted`.
5. **Why tests missed it:** see §5.
6. **Why observations match:** the described screenshot shows the switch ON on a page with several independent Save buttons; production shows shops with no saved value and dozens of orders whose snapshot is false/absent; where the value was saved, transitions are present and on time.
7. **What resolves it:** make the persisted state and the per-order eligibility visible, and log failed/skipped sweeps; optionally allow an explicit re-snapshot for already-accepted orders. No scheduler rewrite.

Contributing causes: sweep summaries are silent unless they transition or throw (`server.js:449–453`; exceptions themselves are logged at `utils/order-readiness.js:99`), no per-order indicator, no explanation that the setting applies only to future acceptances, and possible runtime sleep (one +288 s transition).

---

## 7. Additional edge cases and gaps (found in independent review)

These do **not** change the primary root cause; they are adjacent behaviours an implementer should know.

| # | Finding | Evidence | Consequence |
|---|---|---|---|
| E1 | The accept route writes `orderAutomation.autoReadyAtPickupTime: true` even when `pickupTime` is null/invalid, while the sweep requires a BSON date. | `routes/vendor.js:879–887`; `utils/order-readiness.js:36` | The order stores "auto-ready ON" that can never fire. The flash is honest (`:905–911`), the persisted state is not. Not observed in production (all 90 recent orders have valid Dates), but possible for shops without pickup slots. |
| E2 | There is no upper bound on lateness. The sweep predicate is `pickupTime <= now`, so an order accepted *after* its pickup time becomes ready within ≤30 s; after downtime `readyAt` is the catch-up time, not the pickup time. | `utils/order-readiness.js:36, 41, 61` | Semantically correct for the stated feature, but a vendor who accepts a stale order will see it jump straight to Ready. Consider a max-lateness product rule if that surprises vendors. |
| E3 | The shop setting is read *before* the atomic `paid → accepted` update. | `routes/vendor.js:879–887` | A vendor enabling automation in the same instant an acceptance is processed can permanently snapshot `false`. Extremely narrow; mitigate by re-reading inside the update only if it ever matters (it would complicate the atomic update). |
| E4 | Socket.IO has no multi-instance adapter. | `socket/index.js:42`; deployment checklist | With >1 instance, `pending-count` only reaches clients connected to the winning instance. The 5 s JSON poll masks it. Not a correctness issue for orders. |
| E5 | The student push is skipped when Firebase is not configured. | `utils/notification-dispatch.js:124–127` | State transitions correctly; the student just gets no push. If the complaint is ever "ready but no notification", check FCM configuration first. |

Residual alternative explanations that would still need production logs: a period of process sleep/restart around 2026-12-08T03:56Z. This cannot keep an order ineligible while the process is awake and serving, so it does not change the root cause.
