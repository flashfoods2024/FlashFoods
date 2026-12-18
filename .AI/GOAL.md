# GOAL — Delivery Pipeline v1 (parallel branch to takeaway)

## Mission
Add an off-campus delivery pipeline as a PARALLEL, OPT-IN branch to the existing takeaway pipeline. Takeaway behavior must remain byte-identical (same status flow, same OTP/QR/daily verification, same pickup-time selector, same refund rules, same invoice with no delivery line). Only new dependency: Leaflet (lazy-loaded, delivery cart only).

## Locked decisions (do not re-litigate)
- Order.status enum is `pending_payment, paid, accepted, ready_for_pickup, completed, cancelled` (no `preparing`). Delivery lifecycle: `paid → accepted → out_for_delivery → completed`. `out_for_delivery` is REQUIRED — no accepted→completed direct jump for delivery.
- `pickupOtp` is UNCHANGED: generated for every order (pickup AND delivery) via existing path. No schema change, no conditional-required. Delivery completion may or may not use the OTP — vendor's choice per order.
- Delivery completion supports the same three handover methods as pickup (minus daily number): (a) manual Complete Order button, (b) OTP entry, (c) QR scan. Vendor picks per order.
- Delivery fee: integer paise, server-derived from `shop.deliveryFeePaise`, client-sent fee ignored. Appears in total + invoice line for delivery orders only; pickup invoice byte-identical (no delivery line).
- Cancel/refund allowed ONLY before `out_for_delivery`. Full refund including delivery fee when cancelled before dispatch. Locked after `out_for_delivery` — no automated cancel.
- Address storage: `deliveryAddress: { lat, lng, landmark, addressLabel?, source: "pin"|"geolocation"|"text" }`. Text-only fallback allowed if GPS denied.
- View Location URL: `https://maps.google.com/?q=lat,lng`.
- Completed delivery cards retain address + View Location (recovery if wrongly completed).
- Leaflet is the ONLY new dependency, lazy-loaded for delivery cart.
- Delivery time slots: NONE in v1.
- Admin UI for delivery: NONE in v1.
- Order adjust: unchanged (works the same for delivery, fee stays).
- Customer notification: via existing status/socket updates.

## Acceptance criteria (each checkable; raw output required in report)
C1  — Phase 1 (committed 188d0e2): `node --test tests/unit/delivery-settings.test.js` → all pass.
C2  — Cart selector: pickup default; Delivery option renders ONLY when shop.deliveryEnabled === true; hidden when false; pickup mode still renders pickupTime selector.
C3  — Address module: delivery order creation with lat/lng + landmark succeeds; direct POST without coords AND without address text is rejected; text-only fallback accepted; deliveryAddress stored server-side.
C4  — Fee + invoice: deliveryFeePaise === shop.deliveryFeePaise (server-derived; client fee ignored); total includes fee; delivery invoice has delivery line item; pickup invoice has NO delivery line.
C5  — pickupOtp invariance: delivery order created has pickupOtp set (same as pickup); no schema change to pickupOtp; existing pickup validation still requires it.
C6  — Disabled shop rejection: direct API delivery order when shop.deliveryEnabled=false is rejected with clear error; no order created.
C7  — Status transitions: `out_for_delivery` exists in Order.status enum; accepted→out_for_delivery atomic; out_for_delivery→completed atomic; accepted→completed direct for delivery is rejected.
C8  — Vendor card + 3 completion methods: delivery card in out_for_delivery shows address + View Location URL; three completion methods render (manual button, OTP input, QR scanner); manual button completes without OTP/QR; OTP completion works with correct code, fails with wrong; QR completion works with valid token, fails with invalid.
C9  — Customer view: student order page shows "Out for Delivery" when status is out_for_delivery.
C10 — Completed recovery: completed delivery card retains address + View Location.
C11 — Cancel guard: cancel/refund routes reject delivery orders in out_for_delivery; still allow cancel/refund for delivery orders in paid/accepted.
C12 — Takeaway invariance: pickup end-to-end flow still passes (create→pay→accept→ready→OTP/daily→complete); pickup cart still renders pickupTime selector; refund on paid pickup order still works; pickup invoice has no delivery line.
C13 — Full suite gate: `node scripts/orchestrator.mjs verify --full` raw output shows `fail 2` and both failures are EXACTLY `tests/unit/inventory.test.js:658` ("shop settings render without horizontal overflow…") and `tests/unit/shop-hours.test.js:1621` ("one-click status stays synchronized…"). Any other failure count or identity = BLOCKER.

## Deferred (MUST NOT be fixed as part of this mission)
- `tests/unit/inventory.test.js:658` — shop settings horizontal overflow at 320px (pre-existing on HEAD).
- `tests/unit/shop-hours.test.js:1621` — one-click status overflow at 390px (pre-existing on HEAD).

## Out of scope
No delivery time slots; no admin UI for delivery; no fixing the 2 deferred overflows; no new deps beyond Leaflet (lazy-loaded, delivery cart only); no touching webhook/auth/refund core; no editing files not required by a phase.
