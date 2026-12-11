# Handoff: Fix Access Forbidden by strictly enforcing shop Razorpay credentials

- Plan: `.AI/plans/active/fix-access-forbidden-by-strictly-enforcing-shop--2026-12-11.md`
- Task: T-20261211-10 (in-progress)
- Started: 2026-12-11T13:35:00.000Z

## For the executing agent

Refunds must use the shop's own Razorpay credentials and never fall back to the
(revoked) platform `.env` key. The platform key now returns "Authentication failed",
and a silent fallback would surface that confusing error instead of the true
configuration problem.

## Checkpoints

- [x] task implementation (strict refund credential resolver + masked key log)
- [x] focused tests pass (razorpay-refund-config + order-cancel + order-adjust 20/20)
- [x] verification recorded (`verify --full` → **850/850 pass**)

## Changes

1. `config/razorpay.js`
   - Added `maskKeyId(keyId)` — `rzp_live…0xJa` style, never the full value.
   - Added `createRazorpayForRefund(shop)` — returns the shop's `keyId/keySecret/instance`;
     **throws** `"Shop has no Razorpay credentials configured; refusing to refund with
     platform keys."` when `paymentConfigured` is false or `keyId`/`keySecret` are blank
     (or `shop` is null). No platform-key fallback.

2. `routes/vendor.js`
   - `refundViaRazorpay` and `partialRefundViaRazorpay` now call
     `createRazorpayForRefund(shop)` and log the masked key right before the refund call:
     `console.log('[refund] using Razorpay key_id ' + maskKeyId(keyId))`.
   - The stale `createRazorpayFromShop` import was dropped (it is no longer used here;
     checkout/verify/reconciliation in `routes/orders.js`, `utils/payment-confirmation.js`
     and `utils/payment-reconciliation.js` keep the platform fallback by design).

3. `utils/order-cancel.js` — no change needed: the shop object was already passed correctly
   via the `refundFn` closure (`makeGatewayRefundFn(gateway, shop)`). A missing/blank shop
   now surfaces through `createRazorpayForRefund`'s explicit error, which the existing
   `describeError` persistence captures.

4. `tests/unit/razorpay-refund-config.test.js` — new: `maskKeyId` masking, strict shop
   credential resolution, and the no-fallback throw (unconfigured / blank / null shop).

## Result of the change

The vendor cancel/retry refund now deterministically uses the shop's custom
`rzp_live…0xJa` key (verified earlier as the account that owns the payment) and logs it
masked. If a shop ever has no Razorpay credentials, the failure is a clear, persisted
configuration error — not a gateway "Authentication failed"/"Access is forbidden".

## Verification

- `node --test tests/unit/razorpay-refund-config.test.js tests/unit/order-cancel.test.js tests/unit/order-adjust.test.js` → 20/20.
- `node scripts/orchestrator.mjs verify --full` → `npm test` **850/850 pass**, `git diff --check` clean.
