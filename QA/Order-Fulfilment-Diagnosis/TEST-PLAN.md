# Test Plan for the Eventual Fix

Run order: unit → focused regression → isolated browser → staging smoke. No test may run against production data (`MONGO_URI` / `MONGODB_URI` must point at an isolated database; unit tests already use `mongodb-memory-server`).

---

## A. AUTO-READY

| # | Test | Steps | Expected |
|---|---|---|---|
| A1 | Toggle saves | POST `/vendor/shop/order-automation` with `autoReadyAtPickupTime=true` as the owning vendor | 302 to `/vendor/menu`; success flash; `Shop.findById().orderAutomation.autoReadyAtPickupTime === true` |
| A2 | Reload reflects persistence | GET `/vendor/menu` after A1 | Checkbox `checked`; persisted-state line says Enabled |
| A3 | Unsaved switch is flagged | Render the card, flip the checkbox with JS in an isolated browser, do not submit | Card shows "Not saved yet"; no network POST; after reload the switch returns to the stored value |
| A4 | Unchecking persists OFF | Submit with no field (checkbox unchecked) | Stored `false`; reload shows unchecked and Disabled |
| A5 | Invalid values never overwrite | POST `false`, `on`, `1`, `TRUE`, `""`, JSON `true` (existing test `order-automation:301–322`) | Error flash; stored value unchanged |
| A6 | Shop isolation | Vendor B posts for shop A via extra `shopId`/`_id` fields (`order-automation:342–365`) | Only shop B changes |
| A7 | Order creation stores a Date | Create an order through the real checkout path for a slot-enabled shop | `pickupTime` is a BSON Date equal to the chosen slot instant |
| A8 | Accept snapshots ON | Automation ON, accept a `paid` order | `status:"accepted"`, snapshot `true`; flash says it will be marked ready |
| A9 | Accept snapshots OFF | Automation OFF, accept | Snapshot `false`; flash says manual |
| A10 | Snapshot is not rewritten | Change the shop setting after acceptance | Order snapshot unchanged |
| A11 | Auto transition | Sweep with `now = pickupTime` | `status:"ready_for_pickup"`, `readyAt = now`, one notification |
| A12 | Overdue catch-up | Sweep with `now > pickupTime` | transitions once |
| A13 | Not yet due | `now < pickupTime` | stays `accepted` |
| A14 | Invalid/absent pickup time | `pickupTime` missing, null, string | stays `accepted` |
| A15 | Automation OFF | snapshot false, overdue | stays `accepted` |
| A16 | Early manual ready wins | Manual ready before pickup, then sweep at pickup | stays ready; no second notification |
| A17 | Restart recovery | Kill the worker after a sweep; start a fresh process | remaining overdue orders transition; no duplicate notification for the already-ready order |
| A18 | Two workers | Two processes sweep the same due order | one transition, one notification, one `conflict`/zero scan on the loser |
| A19 | Batch bound | 51 due orders | first sweep 50, second 1, third 0 |
| A20 | One failure does not block | Inject a write failure on one order | later orders transition; failure counted; retry succeeds on the next sweep |
| A21 | Sweep failure is logged | Make `Order.find` throw; run the wrapper from a booted `server.js` | error line written (new logging requirement) |
| A22 | Ineligible order is visible | Render Pending Orders for an accepted order with snapshot false | card shows "Manual ready only" |
| A23 | Eligible order is visible | snapshot true | card shows "Auto-ready at pickup" |
| A24 | Polling keeps the badge | Change the order via the JSON endpoint | `cardHtml()` output contains the same badge |
| A25 | Adjustment before pickup | Accept (snapshot true), adjust, then sweep | adjustment preserved; order becomes ready with adjusted items |
| A26 | Cancellation after accept | Attempt vendor cancel on `accepted` | unchanged behaviour (rejected today; document it) |
| A27 | Disable then accept | Turn automation OFF, accept a new order, re-enable, sweep | that order stays `accepted` (snapshot lock-in is intentional) |
| A28 | Retroactive action (only if 1.4 is built) | Click "Apply to N accepted orders" | only that shop's accepted orders get the snapshot; audit fields updated |

Commands:

```bash
node --test tests/unit/order-automation.test.js
node --test tests/unit/order-automation.test.js \
  tests/unit/vendor-manual-complete.test.js \
  tests/unit/f07-pickup.test.js \
  tests/unit/order-ready-notification.test.js \
  tests/unit/discount.test.js
npm test
```

---

## B. OTP / QR UI

| # | Test | Steps | Expected |
|---|---|---|---|
| B1 | Mobile pending orders (390×844) | Load with a ready order | Complete Order is the only prominent action; no visible pickup-code input; a "More verification options" disclosure is present |
| B2 | Desktop (1280) | Same | same hierarchy |
| B3 | 320 px | Same | no horizontal overflow; disclosure summary fits |
| B4 | Expand verification | Tap the disclosure | pickup-code input + Verify OTP + Scan QR visible; Complete Order still primary |
| B5 | OTP works inside the disclosure | Enter the correct code | order completes; handover card; card disappears after poll |
| B6 | OTP before first poll | Load the page and immediately submit the global OTP (if the global field is retained) | **must not** show "No Ready order matches this OTP"; the server decides |
| B7 | Wrong OTP | Enter 6 wrong digits | server error surfaced in place; no completion |
| B8 | QR scan | Scan the student QR | order completes; method `qr` |
| B9 | Manual completion | Click Complete Order | completes; method `manual`; invoice issued best-effort; stock unchanged |
| B10 | Double click | Click Complete Order twice quickly | one completion; 409/disabled on the second; no duplicate invoice |
| B11 | Manual vs OTP race | Fire both concurrently (existing tests cover the model) | exactly one winner; audit method of the winner |
| B12 | Completed order leaves the list | After completion | card removed immediately and on the next poll |
| B13 | Poll does not wipe typing | Open the disclosure and type into the OTP field while the poll refreshes | the typed value/focus survives (regression for OTP-6) |
| B14 | No-JS behaviour | Disable JS | per-card Complete Order and Verify OTP still submit as normal forms (the global panel may degrade; do not regress the per-card path) |
| B15 | Details page parity | Open `/vendor/orders/:id` for a ready order | Complete Order present; OTP behind the disclosure |
| B16 | Other statuses unchanged | paid / accepted / completed / cancelled details pages | actions unchanged; only the ready branch differs |
| B17 | Global panel collapsed | Load with ready orders | global verification section collapsed by default; one QR button path |
| B18 | a11y | Keyboard only | disclosure toggles with Enter/Space; focus visible; status region announces completion |

---

## C. Staging smoke (after deployment, before announcing)

1. Use the `testing` shop only.
2. Enable automation, reload, confirm the persisted-state line.
3. Place a test order with the next slot, pay, accept.
4. Confirm the card shows "Auto-ready at pickup" and `orderAutomation` is `true` in the database.
5. Wait for the slot (+ ≤30 s). Confirm `ready_for_pickup`, one student notification, card shows Ready.
6. Complete via Complete Order; confirm `pickupMethod:"manual"`, invoice, inventory, socket count.
7. Repeat once via OTP and once via QR.
8. Confirm the sweeper log line `{"ok":true,"ready":1,...}` appears once.

---

## D. Evidence tests already executed in this diagnosis (reproducible, read-only)

```bash
# mechanism, isolated in-memory Mongo
node --test tests/unit/order-automation.test.js          # 19/19 pass

# real server.js boot against throwaway Mongo (see EVIDENCE-AND-FILE-REFERENCES.md §5)
node /tmp/opencode/sched-diag.cjs
# → SERVER_STARTED true
# → ORDER_STATUS_AFTER_70s ready_for_pickup readyAt: true
# → [orders] automatic ready sweep: {"ok":true,"scanned":1,"ready":1,"conflicts":0,"failed":0}
```

No test above was run against production data. The production evidence was a read-only projection query (no writes).
