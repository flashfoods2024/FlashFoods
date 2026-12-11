# Implementation plan: Finalize executable implementation plan for per-vendor daily

- Plan id: `finalize-executable-implementation-plan-for-per--2026-12-11`
- Created: 2026-12-11T11:38:11.717Z
- Status: planned

## Requirement

Finalize executable implementation plan for per-vendor daily order numbering, checkout idempotency and flexible pickup verification

## Affected components

- `models/Order.js` — add `dailyOrderNumber` (Number, min 1, no default), `dailyOrderDate` (String YYYY-MM-DD, no default), `checkoutAttemptId` (String, no default), `pickupMethod` enum += `daily_number`; partial-unique index `{shop:1,dailyOrderDate:1,dailyOrderNumber:1}` + sparse-unique `checkoutAttemptId` + non-unique `{shop:1,dailyOrderDate:1,status:1}`
- `models/DailyOrderCounter.js` (NEW, clones `models/InvoiceCounter.js`) — `{shop unique ref, businessDate: String, seq: Number}` + unique `{shop:1,businessDate:1}`
- `utils/daily-order-number.js` (NEW) — `businessDateFor(date, "Asia/Kolkata")` literal reuse; `formatDailyNumber`; `allocateDailyNumber` (`$inc` upsert + bounded E11000 retry, max 3, no locks/transactions)
- `utils/checkout-idempotency.js` (NEW) — `findReusableCheckout({key,customerId,shopId})`, `isDuplicateCheckoutAttempt(err)`, gateway response rebuilders
- `utils/db-readiness.js` (NEW) — `ensureCriticalIndexes()` (`Order.syncIndexes()` + `DailyOrderCounter.syncIndexes()`); called in server boot after `connectDb()` success, before `app.listen`; failure → `process.exit(1)`
- `utils/inventory.js#createOrderWithInventory` — single-timestamp alloc + field set; persist `checkoutAttemptId` when supplied
- `routes/orders.js` — 4 initiate handlers (Razorpay ~L248, Easebuzz `/easebuzz/initiate`, PhonePe `/phonepe/initiate`, mock `/orders/checkout` ~L1138): optional `checkoutAttemptId` validation + reuse-before-create + E11000-winner-reuse
- `routes/vendor.js` — `POST /vendor/verify` strict branch (`/^\d{3,5}$/` daily vs `/^\d{6}$/` OTP); `getPendingOrders` + `pending.json` projection; 3 handover builders prefer `dailyOrderNumber`
- `views/vendor/pending-orders.ejs` — SSR header, `cardHtml`, reminder text, verify input (accept 3/4/5/6 digits)
- `views/vendor/completed-orders.ejs`, `views/vendor/order-details.ejs`, `views/orders/show.ejs`, `views/home.ejs` — additive daily-number display with shortId fallback
- `views/cart/index.ejs` — per-click `checkoutAttemptId` lifecycle (sessionStorage, cleared on success/definitive failure/cart change)
- `tests/unit/daily-order-number.test.js` (NEW), `tests/unit/checkout-idempotency.test.js` (NEW), extend `tests/unit/f07-pickup.test.js` (+ `inventory.test.js` create-path asserts)

Explicitly untouched: `routes/cart.js`, `utils/pickup-slots.js`, `utils/otp.js`, `utils/qr-pickup.js`, webhooks, gateway configs, `connect-mongo` session handling.

## Dependencies

1. Tasks 1-2 (counter model + allocator) before task 3 (Order schema references the allocation contract).
2. Task 3 (schema/indexes) before tasks 4-5 (creation + idempotency write the new fields).
3. Task 6 (readiness gate) before any production run; blocks `run` acceptance.
4. Tasks 4-5 before task 7 (verify-by-number needs numbered orders) and before task 9 (idempotency tests need handlers).
5. Tasks 7-8 (server) before task 10 (UI needs `pending.json` fields).
6. All implementation before tasks 11-12 (focused tests, then `verify --full`).

## Risks

- Cross-vendor data leak if shop scoping is client-derived — always derive from session (`requireVendorShop`, never trust body `shopId`).
- Working tree currently has pre-existing deletions/modifications (incl. `server.js` deleted, `scripts/orchestrator.mjs` modified): executing agent must first reconcile with the in-progress repository-cleanup state; `run` will require `--allow-dirty "<reason>"` or a clean tree.
- Double-initiate today creates two payable orders (pre-existing money-path behavior): idempotency key is per-attempt reuse, not a payment guard; gateway retry/reconcile flows unchanged.
- Index builds on a large `orders` collection take time: partial/sparse indexes only scan matching docs; deploy off-peak, watch build progress.

## Tasks (each independently verifiable)

1. [ ] Create `models/DailyOrderCounter.js` cloning `InvoiceCounter.js` shape with unique `{shop:1,businessDate:1}` (acceptance: model loads; duplicate `(shop,businessDate)` insert fails E11000 in `daily-order-number.test.js`)
2. [ ] Create `utils/daily-order-number.js`: IST literal `businessDateFor(d,"Asia/Kolkata")`, `formatDailyNumber` (padStart 3, natural expansion), `allocateDailyNumber` (`findOneAndUpdate $inc upsert` + E11000-only retry max 3, other errors propagate) (acceptance: sequential/per-shop/day-boundary/concurrency/E11000-retry unit tests pass on standalone memory mongo)
3. [ ] Extend `models/Order.js`: `dailyOrderNumber`/`dailyOrderDate` (no defaults), `checkoutAttemptId` (no defaults), enum `+= daily_number`, partial-unique `$type` index + sparse-unique `checkoutAttemptId` + lookup index (acceptance: historical null-docs coexist; cross-day/shop duplicates allowed; true duplicates rejected)
4. [ ] Integrate allocation into `createOrderWithInventory` (one `now`, derive date once, allocate, set fields + `checkoutAttemptId`) for all 4 creation entries with zero per-route logic (acceptance: `inventory.test.js` create-path asserts number+date; failure-after-alloc skips without reuse)
5. [ ] Add `utils/checkout-idempotency.js` + wire 4 initiate handlers: validate `/^[A-Za-z0-9-]{8,64}$/`, reuse `pending_payment` hit scoped to customer+shop (Razorpay rebuild response; Easebuzz/PhonePe 409 `CHECKOUT_IN_PROGRESS`+orderId; no slot re-reserve), E11000-winner reuse, cancelled/paid never reused, ownership mismatch ignored (acceptance: `checkout-idempotency.test.js` — concurrent same-key single order, retry reuses number, new key new number, cross-user rejection)
6. [ ] Add `utils/db-readiness.js#ensureCriticalIndexes` + boot call after `connectDb()` before `listen` with fail-closed `process.exit(1)` (acceptance: unit test proves rejection on `syncIndexes` failure; post-ensure `listIndexes` shows counter + partial indexes; startup behavior otherwise unchanged)
7. [ ] Extend `POST /vendor/verify`: strict `/^\d{3,5}$/` daily lookup (`{shop,todayIST,number,ready_for_pickup}`) → `completeOrderWithInventory` (`pickupMethod:"daily_number"`); `/^\d{6}$/` OTP byte-identical; else 400; 7+-digit 400; no OTP/QR/crypto changes (acceptance: F07 extension — 3/4/5-digit success, isolation, wrong-date, ineligible-matrix, OTP/QR regression, 200+409 single-close)
8. [ ] Project daily fields in `pending.json` (+handover builders prefer daily w/ fallback); assert `pickupOtp` absent (acceptance: pending-JSON regression test)
9. [ ] Update `views/cart/index.ejs` key lifecycle (per-click UUID, sessionStorage persist, clear on success/failure/cart change) (acceptance: idempotency client contract covered in `checkout-idempotency.test.js` + manual QA note)
10. [ ] UI surfaces: pending-orders SSR + `cardHtml` + reminder text, completed-orders (daily alongside OTP, OTP search retained), vendor order-details header, student show header + `completed`-branch fix, home pass pill — all with shortId fallback; invoice filename, adjust-order title, overlay hrefs/URLs unchanged (acceptance: F07 HTML assertions + historical-null render test)
11. [ ] Run focused suites: `daily-order-number`, `checkout-idempotency`, `f07-pickup`, `inventory`, `qr-pickup`, `otp`, `invoice-flow` (acceptance: all green, no unrelated failures)
12. [ ] Run `node scripts/orchestrator.mjs verify --full` and record report (acceptance: full pass; smoke result is NOT accepted as evidence)

## Rollback & safety boundaries

- Rollback = revert code; leftover fields/counters/indexes are inert (partial/sparse indexes ignore unnumbered docs). To fully revert indexes: `Order.syncIndexes()` after removing definitions, or `dropIndex` the two named indexes.
- Never: weaken OTP/QR/auth, touch payment math (paise), reorder middleware, add dependencies, backfill historical numbers, widen daily lookup beyond current IST date, or cap allocation.
- `run` precondition: reconcile pre-existing dirty tree first (or `--allow-dirty` with recorded reason); never claim done without a `verify --full` pass.



> Planning only. No application code was modified to produce this plan.
