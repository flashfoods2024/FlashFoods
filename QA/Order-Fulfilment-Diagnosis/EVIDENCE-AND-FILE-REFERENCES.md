# Evidence and File References

Every claim in this diagnosis maps to a file line, a command output, or a read-only database observation. No credential, connection string, customer name, phone or address is reproduced here.

**Evidence limitation:** the three screenshots referenced in the brief were not supplied as files to this session and are not present in the repository (the only images under the repo are unrelated `test-results/` and `temp/` artefacts). Statements about what the screenshots show are based on the written description, not on pixel inspection. The root causes do not depend on them.

---

## 1. Environment and Git state

| Item | Value |
|---|---|
| Working directory | `/home/shubham/startup/main folder/k6 loadtesting/flashfoods` |
| Branch | `main` |
| HEAD | `e681f46bc1d1881df267f017ddd5ce8a12400b19` — `feat(orders): add semi-automated order fulfilment` (2026-12-04 17:30:51 +0530) |
| Working tree at start and end | clean (verified with `git status --short`) |
| Feature files in the commit | `utils/order-readiness.js` (new), `models/Order.js`, `models/Shop.js`, `routes/vendor.js`, `server.js`, `views/partials/menu-manager.ejs`, `views/vendor/menu.ejs`, `views/vendor/pending-orders.ejs`, `views/orders/show.ejs`, three test files |
| Deployed revision | `GET <APP_URL>/version.json` → `{"buildId":"e681f46-2026-12-04T12-02-37-380Z","commit":"e681f46bc1d1881df267f017ddd5ce8a12400b19",...}` |

Note: two tracked root documents (`FLASHFOODS_AUTH_LOGOUT_ROOT_CAUSE.md`, `FLASHFOODS_STAGING_DEPLOYMENT_CHECKLIST.md`) were found deleted mid-session; they were restored verbatim with `git checkout --` because the tree had been clean at session start. No content was authored or altered.

---

## 2. Auto-ready source references

| Concern | File:line |
|---|---|
| Shop setting schema | `models/Shop.js:80–82` |
| Order snapshot schema | `models/Order.js:97–100` |
| `pickupTime` type | `models/Order.js:91–95` |
| Scheduler index | `models/Order.js:260–261` |
| Save endpoint | `routes/vendor.js:388–421` (validation 395–400, write 405–410) |
| Settings card | `views/partials/menu-manager.ejs:365–397` (checkbox 378, Save 395) |
| Menu route passes the action | `views/vendor/menu.ejs:20` |
| Accept route / snapshot | `routes/vendor.js:867–919` (read 879, atomic write 881–887, flash 905–912) |
| Manual ready route | `routes/vendor.js:829–866` |
| `markOrderReady` | `utils/order-readiness.js:22–49` (filter 33–37, update 39–43) |
| Due sweep | `utils/order-readiness.js:52–89` (query 58–66, loop 71–86) |
| Single-flight wrapper | `utils/order-readiness.js:91–104` (error return 98–100) |
| Server wiring | `server.js:21` (import), `server.js:446–457` (boot + 30 s interval) |
| DB connect precedes scheduler | `server.js:357–365` |
| Notification reuse | `utils/notification-dispatch.js:123–147` |
| Socket count reuse | `socket/index.js:75–82` |
| Pending list query | `routes/vendor.js:686–731` |
| Pending JSON payload | `routes/vendor.js:762–799` (`pickupOtp` 779) |
| Manual completion | `routes/vendor.js:1013–1086`; `utils/inventory.js:838–847` |
| OTP verify | `routes/vendor.js:1088–1184` (lookup 1107–1111) |
| QR verify | `routes/vendor.js:1189–1300` |
| Pickup time storage | `routes/orders.js:73–81`, `:332`; `utils/pickup-slots.js:120–124`, `:296–339` |
| Timezone formatting | `utils/time.js:15–27` |
| Documented lifecycle | `.AI/Business Rules.md` §3 (setting), §6 (transition), §9 (pickup UI) |
| Prior feature report | `.AI/Reports/Archive/order-fulfilment-2026-12-04/REPORT.md` |
| Operations note | `.AI/Reference/Operations.md` §4, §5.4 |

### Database fields

| Collection.field | Type | Written by |
|---|---|---|
| `shops.orderAutomation.autoReadyAtPickupTime` | Boolean, default false | `POST /vendor/shop/order-automation` |
| `orders.orderAutomation.autoReadyAtPickupTime` | Boolean, default false | `POST /vendor/orders/:id/accept` |
| `orders.pickupTime` | Date, default null | order creation / late-capture recovery |
| `orders.status` | enum `pending_payment, paid, accepted, ready_for_pickup, completed, cancelled` | lifecycle routes |
| `orders.readyAt` | Date | `markOrderReady` (manual and automatic) |
| `orders.collectedAt`, `orders.pickupMethod` | Date; enum `qr, otp, manual` | completion routes |

### Endpoints

| Method | Path | File:line | Purpose |
|---|---|---|---|
| POST | `/vendor/shop/order-automation` | `routes/vendor.js:388` | persist the opt-in |
| POST | `/vendor/orders/:id/accept` | `routes/vendor.js:867` | `paid → accepted` + snapshot |
| POST | `/vendor/orders/:id/ready` | `routes/vendor.js:830` | manual `accepted → ready_for_pickup` |
| POST | `/vendor/orders/:id/complete` | `routes/vendor.js:1014` | manual completion |
| POST | `/vendor/verify` | `routes/vendor.js:1089` | OTP completion |
| POST | `/vendor/verify-qr` | `routes/vendor.js:1190` | QR completion |
| GET | `/vendor/orders/pending` | `routes/vendor.js:735` | SSR page |
| GET | `/vendor/orders/pending.json` | `routes/vendor.js:762` | 5 s polling |
| GET | `/vendor/orders/:id` | `routes/vendor.js:1566` | order details |

---

## 3. OTP UI references

| # | Location | File:line |
|---|---|---|
| 1 | Global verification card (unconditional) | `views/vendor/pending-orders.ejs:300–317` |
| 2 | Global form, OTP input, Scan QR, Verify OTP | `:306–315` |
| 3 | Per-card Complete Order (SSR) | `:391–393` |
| 4 | Per-card Pickup code + Verify OTP (SSR) | `:394–401` |
| 5 | Per-card block re-created in JS | `:494–503` (`cardHtml` 454–560) |
| 6 | `render()` replaces the region | `:574–589` |
| 7 | Per-card verify handler | `:712–753` |
| 8 | QR scanner + submit | `:788–910` |
| 9 | Global OTP handler + client-side pre-match | `:912–980` (match 930–944) |
| 10 | Polling | `:1011–1047` |
| 11 | Details page OTP-only action | `views/vendor/order-details.ejs:56–58` |
| 12 | Details page prints the OTP | `views/vendor/order-details.ejs:112–115` |
| 13 | Completed-orders prints the used code | `views/vendor/completed-orders.ejs:47–52` |
| 14 | Student OTP/QR display | `views/orders/show.ejs:70–82` |
| 15 | Global card CSS (no hiding) | `views/vendor/pending-orders.ejs:187–265` (`:empty` hide 257–259) |
| 16 | Per-card form CSS + ≤480 layout | `views/vendor/pending-orders.ejs:112–176` |
| 17 | Card action stacking / overlay z-index | `public/styles.css:862–867`, `:898–904`, `:1205–1213`, `:1226–1237` |
| 18 | OTP input sizing in global CSS | `public/styles.css:824–830` |

---

## 4. Commands and observations (auto-ready)

### 4.1 Test suite (isolated, in-memory Mongo)

```
$ node --test tests/unit/order-automation.test.js
✔ Shop and Order automation default OFF, and legacy documents stay ineligible
✔ the scheduler index has status, opt-in, and pickupTime in query order
✔ the owner saves ON/OFF and sees the persisted checkbox after reload
✔ only the exact form string true is valid; invalid values never overwrite ON
✔ unauthenticated and non-vendor requests cannot change automation
✔ cross-shop ids and extra form fields cannot change another setting or shop
✔ accept snapshots the shop setting, ignores client fields, and never rewrites old orders
✔ only overdue and exactly-due opted-in accepted orders with BSON dates transition
✔ paid and every other non-accepted status never become automatically ready
✔ manual early ready wins permanently and the due sweep does not notify again
✔ markOrderReady returns the updated order or null and notifies only its winner
✔ repeated core sweeps make one transition and one notification
✔ concurrent core sweeps have one winner, one conflict, and one notification
✔ the default batch bound drains across runs without duplicate notifications
✔ one order failure is counted and does not block later orders or retry
✔ the wrapper skips overlap, then resets so a later sweep can do work
✔ the wrapper catches scan failures and resets for the next run
✔ durable worker restart catches up after SIGKILL without duplicate notifications
✔ two fresh processes sweeping the same due order have exactly one winner
ℹ tests 19  ℹ pass 19  ℹ fail 0
```

### 4.1b Baseline regression (isolated)

```
$ node --test tests/unit/vendor-manual-complete.test.js tests/unit/f07-pickup.test.js \
               tests/unit/discount.test.js tests/unit/order-ready-notification.test.js
ℹ tests 72  ℹ pass 72  ℹ fail 0
```

### 4.2 Real server boot (throwaway database)

Script: `/tmp/opencode/sched-diag.cjs` (outside the repo). It starts `mongodb-memory-server`, launches the real `server.js` with `MONGODB_URI` overridden to the memory server, inserts a shop with automation ON and an `accepted` order whose `pickupTime` is 60 s in the past, then polls the order.

```
MEMORY_URI_OK true
SERVER_STARTED true
ORDER_STATUS_AFTER_70s ready_for_pickup readyAt: true
--- server stdout (filtered) ---
MongoDB URI source: MONGODB_URI
MongoDB connected: 127.0.0.1 - flashfoods_diag
Server running on http://localhost:3987
[orders] automatic ready sweep: {"ok":true,"scanned":1,"ready":1,"conflicts":0,"failed":0}
```

This proves stages 4–6 (initialization, query, atomic transition) in the real process, not just the unit harness.

### 4.3 Isolated browser visibility (Chromium, no app server)

Script: `/tmp/opencode/otp-visibility.mjs`. It extracts the real inline `<style>` block and the real global-panel markup from `views/vendor/pending-orders.ejs`, loads `public/styles.css`, and renders one card with the exact server-rendered ready-state actions. It then reads computed styles at two viewports.

| Element | 390×844 | 1280×900 |
|---|---|---|
| `.global-verify-bar` | `display:block`, 314×211, visible | `display:block`, 1220×211, visible |
| `#global-verify-form` | `display:flex`, 270×138, visible | `display:flex`, 1176×138, visible |
| `#global-otp-input` | visible, 270×46 | visible, 1176×46 |
| `#global-qr-scan-btn` | visible, 131×50 | visible |
| `.complete-order-form` / button | visible, 278×50 | visible, 173×50 |
| `.verify-form--inline` | `display:grid`, 278×116 | `display:flex`, 173×62 |
| OTP inputs on page | **2** | **2** |
| Horizontal overflow | none (`scrollWidth 390 == 390`) | none (1280 == 1280) |

This confirms by computed style, not by inference from class names, that both OTP surfaces are visible at both breakpoints and that the mobile layout is taller rather than hidden.

---

## 5. Production read-only observations

Access used: the developer environment's `MONGO_URI` (Atlas). **Only `find`/`aggregate` with short projections were issued. No write, update, delete, index, migration or setting change.** Scripts: `/tmp/opencode/prod-readonly.cjs`, `-2`, `-3`, `-4` (outside the repo). No URI, credential or PII is reproduced here.

### 5.1 Shops

```
SHOPS: 4
{"name":"testing","automation":false,"slots":true,"slotWindow":"00:01-23:59/5m"}
{"name":"The Hummusery","automation":"MISSING","slots":false,"slotWindow":"11:00-21:30/15m"}
{"name":"BreakTime","automation":"MISSING","slots":false,"slotWindow":"-/15m"}
{"name":"Well B","automation":true,"slots":true,"slotWindow":"08:00-18:30/20m"}
```

`updatedAt`: Well B `2026-12-07T13:31:52Z`; testing `2026-12-05T21:30:43Z`; The Hummusery `2026-11-04T13:05:34Z`; BreakTime `2026-11-11T05:46:43Z`. The two shops with no `orderAutomation` have not had a successful shop save since before the feature was deployed.

Legacy-value check that could make `shop.save()` fail validation: all four shops have valid enum values (`paymentGateway:"razorpay"`, `easebuzz.env:"test"`, `phonepe.env:"UAT"`) and valid numeric ranges. **No save-blocking legacy value found.**

### 5.2 Orders

All orders, no date filter:

```
[{"_id":"cancelled","n":83},{"_id":"completed","n":175}]
```

No `pending_payment`, `paid`, `accepted` or `ready_for_pickup` orders exist at the time of the snapshot — there is no live stuck order to inspect.

Last 21 days per shop:

```
testing: 18 orders, 18 with a Date pickupTime, 0 null, 0 snapshot=true
Well B:  71 orders, 71 with a Date pickupTime, 0 null, 18 snapshot=true
The Hummusery: 1 order, 1 Date, 0 snapshot=true
```

### 5.3 Transition signature

The 18 Well B orders with snapshot `true`, sorted by readiness:

```
pickupTime (Z)        readyAt (Z)            Δ         classification
2026-12-05T07:30:00   2026-12-05T07:30:15     +16 s     automatic
2026-12-05T07:44:00   2026-12-05T07:43:59     −0.1 s    manual (boundary)
2026-12-05T07:56:00   2026-12-05T07:51:17     −282 s    manual early
2026-12-05T07:57:00   2026-12-05T07:51:30     −329 s    manual early
2026-12-05T08:02:00   2026-12-05T07:53:58     −481 s    manual early
2026-12-07T05:59:00   2026-12-07T05:59:17      +17 s    automatic
2026-12-07T06:27:00   2026-12-07T06:27:10      +11 s    automatic
2026-12-07T07:47:00   2026-12-07T07:47:17      +17 s    automatic
2026-12-07T07:05:00   2026-12-07T07:05:17      +17 s    automatic
2026-12-07T07:12:00   2026-12-07T07:10:07     −113 s    manual early
2026-12-07T08:06:00   2026-12-07T08:06:17      +17 s    automatic
2026-12-08T03:54:00   2026-12-08T03:54:17      +18 s    automatic
2026-12-08T03:56:00   2026-12-08T04:00:47     +288 s    late catch-up or manual
2026-12-08T06:11:00   2026-12-08T06:06:23     −276 s    manual early
2026-12-08T06:47:00   2026-12-08T06:47:17      +18 s    automatic
2026-12-08T06:50:00   2026-12-08T06:43:54     −365 s    manual early
2026-12-08T06:56:00   2026-12-08T06:52:55     −184 s    manual early
2026-12-08T07:09:00   2026-12-08T07:09:17      +18 s    automatic
```

9 unambiguous automatic transitions, always 11–18 s after an exact `:00` slot boundary — the sweep cadence. Manual clicks produce arbitrary deltas, including negative ones. This refutes "the scheduler is not running".

### 5.4 Ineligible population

34 Well B orders (2026-11-30 → 2026-12-05) carry `orderAutomation` absent or `false`. Their pickup times are valid and in the past; they were completed manually. They predate the shop-level save on 2026-12-05. This is the snapshot lock-in in production.

---

## 6. Reproduction steps (safe, local, no production)

### 6.1 Reproduce "toggle ON but not persisted"

1. Start the app locally against an isolated database.
2. Log in as a vendor; open `/vendor/menu`.
3. Click the Order Automation switch. **Do not press Save Settings.**
4. Navigate away and return (or press Save on a different card, e.g. Discount).
5. The switch is back to its stored value, and the database has no/unchanged `orderAutomation`.
6. Observe that nothing on the page warned that the switch was not saved.

### 6.2 Reproduce snapshot lock-in

1. Automation OFF; accept an order.
2. Enable automation and save.
3. Let the order's pickup time pass and run a sweep.
4. The order stays `accepted`; its `orderAutomation.autoReadyAtPickupTime` is `false`. The UI does not show this.

### 6.3 Reproduce duplicate OTP UI (static + DOM)

1. Render `/vendor/orders/pending` with one `ready_for_pickup` order (or open it in an isolated browser after seeding a test shop).
2. Count: one global "Pickup Verification" card with OTP + Scan QR + Verify OTP; one per-card "Pickup code" + "Verify OTP" **and** Complete Order.
3. Wait 5 s for the poll; the per-card DOM is replaced and the OTP form is re-created.
4. Resize to 390 px: the per-card form becomes a single-column grid (taller), not hidden.
5. Open `/vendor/orders/:id` for the same order: OTP only, no Complete Order.

---

## 7. Evidence → conclusion map

| Conclusion | Evidence |
|---|---|
| Deployed code is the investigated commit | `/version.json` buildId/commit (§1) |
| Scheduler initializes after DB and runs every 30 s | `server.js:357–457`; local boot log (§4.2) |
| Scheduler finds and transitions due orders | test suite 19/19; production `readyAt` deltas (§4.1, §5.3) |
| Atomicity / multi-instance safe | two-process tests; `utils/order-readiness.js:33–44` |
| Timezone/date handling correct | `utils/pickup-slots.js:120–124`; all production pickup times are Dates; +11–18 s deltas |
| The setting is not persisted on 2/4 shops | production `shops` projection (§5.1) |
| A visible ON switch can be unsaved | `menu-manager.ejs:378/395` (bare checkbox + separate submit, no JS) |
| Snapshot lock-in excludes old orders | `routes/vendor.js:881–887`; 34 Well B + 18 testing orders (§5.4) |
| Sweep failures can be silent | `utils/order-readiness.js:98–100` + `server.js:450` |
| OTP UI is duplicated in four places | §3 rows 1–6, 11 |
| Nothing is CSS-hidden | §3 rows 15–17 |
| OTP path is order-agnostic | `routes/vendor.js:1107–1111`; `pending-orders.ejs:729–733` |
| Global OTP can reject a valid code before the first poll | `pending-orders.ejs:433`, `:930–944`, `:1011–1047` |
| Details page has no Complete Order | `order-details.ejs:56–58` |

---

## 8. Constraints respected

| Rule | Status |
|---|---|
| No application source, config, env, Git history or deployment change | Respected. Only `QA/Order-Fulfilment-Diagnosis/*` reports were created (the requested deliverable). The two accidentally deleted root documents were restored to HEAD content. |
| No database write / migration / record change | Respected. Read-only `find`/`aggregate` only. |
| No real payments, orders, shop setting changes, restarts or redeploys | Respected. |
| No credentials or secrets reproduced | Respected. The URI, keys and PII are never printed. |
| Distinguish code findings from production findings | Respected: production observations are labelled with their timestamp and query; everything else is code/test evidence. |
| Do not label a possible cause confirmed | Respected: the 288 s late transition is explicitly marked unresolved and non-blocking. |

---

## 9. Access that was **not** available

| Source | Status |
|---|---|
| Render dashboard, deploy history, process metrics | Not accessible from this environment; no service was restarted, suspended or reconfigured. |
| Production application logs (stdout on Render) | Not accessible. The only runtime log evidence in this report is the local boot of the real `server.js` (§4.2). |
| Production HTTP session as a vendor | Not available; no authenticated page was fetched. `/version.json` and `/login` are public GETs only. |
| Node/SSH shell on the production instance | Not available. |
| The three screenshots as image files | Not supplied to this session; not present in the repository. |

This is why the diagnosis separates:
- **code-level findings** (testable and reproduced locally), and
- **production findings** (read-only database observations with timestamps),
and why the single late transition is flagged as needing Render logs rather than labelled a root cause.

---

## 10. Independent review (Agent E) — what changed

An independent review agent re-read the critical paths without access to the production data and was asked to challenge the lead's conclusions. Outcome:

| Lead claim | Reviewer position | Resolution |
|---|---|---|
| The scheduler code is correct and running | Agreed on code; wanted production proof | Production transitions + `/version.json` + local boot now prove execution. |
| The save route fails to persist on some shops | **Disagreed**: `shop.set(...)` on a document with no `orderAutomation` creates the nested path and saves correctly (Mongoose semantics; tests at `order-automation:270–294`). | Reviewer is right about the **route**. The report was clarified: the route is correct; what fails is that the switch is never submitted for those shops. No claim of a broken save remains. |
| A caught sweep failure logs nothing | **Disagreed**: the wrapper logs `[orders] automatic ready sweep failed` itself (`utils/order-readiness.js:99`). | **Correction applied.** The gap is only silent *non-transition* summaries (`scanned`, `conflicts`, `skipped`, systematic `scanned:0`), not lost exceptions. Matrix row downgraded to PARTIAL. |
| No other code-level defects | Agreed on the state machine, but listed five adjacent gaps | All five added as E1–E5 in `AUTO-READY-ROOT-CAUSE.md` §7. |

The reviewer's residual alternatives and how they were closed:

| Residual alternative | Status |
|---|---|
| Deployed revision is not `e681f46` | Closed: `/version.json` commit + buildId. |
| Pickup times are strings / mixed types | Closed: per-shop `$type` aggregation → 90/90 BSON Dates, 0 missing. |
| No eligible order exists at all | Closed: 0 orders in any pre-completion status; 9 automatic transitions recorded. |
| The vendor enabled a different shop | Closed for the persistence axis: exactly two shops have no saved value, and both are addressed; the fix is shop-agnostic. |
| Render lifecycle / instance sleep | **Open but non-blocking**: one +288 s transition is consistent with it; needs Render logs. |
| Complained orders were `paid`, never accepted | Cannot be reconstructed retrospectively; no live `paid` orders remain. Not a code defect; the accept requirement is explicit in the UI copy (`menu-manager.ejs:375`). |

A second independent agent inventoried every OTP/QR/completion render site and confirmed the four locations, the absence of any CSS hiding at 320–1280, the duplicate SSR/JS per-card paths, the order-agnostic OTP endpoint, and the missing Complete Order on the details page. It added OTP-6/7/8 (poll wipes typed input; no-JS global form; no immediate poll) to `OTP-UI-ROOT-CAUSE.md` §4.
