# BASELINE — last verified state (superseded by `Status.md` §7 after each run)

> Snapshot of the 2026-12-08 session (`Status.md` §7). Re-verify with
> `node scripts/orchestrator.mjs verify --full` before citing these numbers.

## Test status (2026-12-08, revision `e681f46` + uncommitted reliability work)

- `npm test`: **762/762 pass** (52 files, in-memory Mongo; Chromium checks in-file).
- Focused: F07 pickup + QR guard 36/36; related regression set 190/190.
- Browser matrix 320/375/390/768/1280/1440, zero console/page errors.
- `git diff --check` clean. No live service or production DB touched.
- Known flake: 3 unrelated browser timeouts on one full run; passed sequentially.

## Capabilities present

Student ordering (cart → checkout → OTP/QR pickup), vendor console
(pending/completed, inventory, menu, discounts, billing templates, profile V2
with period analytics + best sellers), admin (shops/vendors/students/orders),
Razorpay/PhonePe/Easebuzz paths, webhook hardening + payment recovery sweep,
FCM notifications, PWA, Gemini menu import.

## Known bugs / gaps (from `Status.md` §5)

Easebuzz refunds unimplemented; `paytm`/`bharatpe` enum without flows; no admin
audit log; password reset keeps sessions; Socket.IO unauthenticated;
session-only cart; invoice PDFs need persistent shared `BILLING_STORAGE_DIR`;
production Razorpay webhook registered-but-unverified path (browser +
reconciliation are the confirmation channels until registered); inventory
"add item" form lacks food-type; Google round-trip live-unverified in-repo.

## Technical debt

Large route files (`admin.js` ~2.3k, `vendor.js` ~1.6k, `orders.js` ~1.3k);
in-process menu-reset lock; transactions only on replica sets (else atomic
updates + compensation); gateway enum wider than implemented flows.
