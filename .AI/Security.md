# Security

> Verified against `server.js`, `middleware/*`, `utils/*` and the payment routes on
> 2026-12-08 (`e681f46` plus the master reliability work). This file describes
> protections that exist, not aspirations.

## 1. Authentication

- Session-based (`express-session`), cookie `httpOnly`, `sameSite: "lax"`, `secure` in
  production, `trust proxy 1`.
- **Persistent sessions** — `connect-mongo` stores them in the `sessions` collection of the
  app database, with a seven-day rolling inactivity window: every valid request re-issues
  the cookie `Expires` and advances the stored `expires` timestamp. Logout destroys the
  document. No MemoryStore fallback exists, so an unreachable database fails loudly.
  All users log in once after the first deployment with this store.
- Startup **exits** when `NODE_ENV=production` and `SESSION_SECRET` is unset.
- Passwords: `bcryptjs`, 10 rounds, stored in `User.passwordHash`; never returned to views.
- `attachUser` loads `req.user` on every request and clears the session when the user is
  missing or inactive.
- Password reset tokens are SHA-256 hashed at rest, expiring, single use.
  Existing sessions survive a reset (known limitation).
- **Google sign-in (students only)** uses the authorization-code flow with `state` + PKCE
  (S256) entirely server-side; no Google token reaches the browser. State and verifier live
  in the session, are compared in constant time, and are deleted before any outcome. The
  redirect URI is configuration (`GOOGLE_OAUTH_REDIRECT_URI` → `APP_URL`; a request-derived
  value only outside production) — a client-supplied redirect is never accepted. In
  production the configured callback must be HTTPS and share `APP_URL`'s origin
  (`googleRedirectUriProblem`); a callback on another origin can never validate this
  process's state and is refused before Google is contacted. ID tokens
  are verified with `google-auth-library#verifyIdToken` (JWKS signature, audience, issuer,
  expiry) plus explicit issuer/expiry assertions and `email_verified === true`. Provider
  error messages are never logged or returned (they can echo token fragments).
- Google identity is `User.googleId` (Google `sub`, unique sparse index), not the email. A
  first sign-in links the verified subject with an atomic conditional update; an existing
  different link is never replaced, duplicate-key races are handled, and vendor/admin
  accounts are never linked, converted or authenticated through Google. Login never creates
  an account.
- **Registration email OTP:** 6-digit CSPRNG code, HMAC-SHA256 at rest keyed by
  `OTP_SECRET`/`SESSION_SECRET` and bound to purpose + email, 10-minute expiry, 5 attempts,
  5 sends, 60-second resend cooldown enforced inside the atomic update filter, atomic single
  consumption. The code is emailed only to the address being registered and never appears in
  logs, responses, storage or templates. Accounts are created only after verification from
  server-side challenge data, with the role assigned server-side.
- **Student registration** has two entry points into that one OTP pipeline: Google
  (`purpose: "student-registration"`, verified `googleId`) and manual email/password
  (`purpose: "manual-registration"`). Manual step 1 validates the address and password and
  keeps only a bcrypt hash in the pending session state; the `OtpChallenge` carries that
  hash (never plaintext) until verification, and no `User` exists before the code is
  consumed. Both flows collect the phone number and create the account from challenge data
  with `role: "student"`.
  Vendor/admin authentication and password login/reset are unchanged.
- No global rate limiting (product policy); the OTP flow carries its own cooldown and caps.

## 2. Authorization

- Guard chain: `requireDb` → `requireAuth` → `requireVendor` / `requireStudent` /
  `requireAdmin` → `requireVendorShop`.
- `requireVendorShop` resolves the vendor's shop and sets `req.vendorShopId` /
  `req.vendorShopIdStr`; handlers must scope every query by it.
- Object-level ownership is enforced inline and is mandatory for new code:
  - vendor order access: `String(order.shop) !== req.vendorShopIdStr`
  - student order access: `order.customer` must equal the session user
  - menu mutation: item's `shop` must equal the vendor's shop
  - invoice download: `Invoice.customer`/`Order.customer` must equal the session user
  - vendor invoice generation: order must be found with `{ _id, shop: req.vendorShopId }`;
    the resolver then enforces completed eligibility and the shop's active template
  - manual completion: `completeOrderWithInventory` filters `{ _id, shop, status:
    "ready_for_pickup" }`, so another shop's order, a non-ready order or a replay changes
    nothing
  - order automation setting: saved on `req.vendorShopId` only; the form can send only the
    exact string `"true"` or nothing
  - public shop availability sockets expose only the allowlisted `isOpen`/`isActive`,
    effective availability and operating-hour labels. They use a separate room from vendor
    pending counts; no student client joins `shop:<id>`.
- Invoice generation is vendor-only. `GET /orders/:id/invoice` is read-only
  (`ensureInvoiceForOrder(..., { allowCreate: false })`) and can never create an `Invoice`;
  hiding the vendor button is presentation only, not the control.
- Admin actions on a vendor's shop go through `resolveAdminVendorShop`; never trust a
  shop/vendor id from the request body without verifying the relation.
- Menu-import confirmation additionally binds the staged session to the shop:
  `session.shopId` must equal `req.vendorShopIdStr`, so a preview staged for one shop cannot
  be confirmed against another. `beginImportClaim` claims the in-memory session once, so a
  double click or repeated request cannot insert the same records twice, and a retry skips
  rows already written.

## 3. CSRF

- `middleware/csrfOriginProtection.js` rejects state-changing requests
  (POST/PUT/PATCH/DELETE) whose `Origin`/`Referer` is not in the allowlist configured in
  `middleware/csrfConfig.js`.
- Payment-gateway postbacks (`/phonepe/callback`, Easebuzz callback) are exempt because
  they are authenticated by their own hash/signature checks — never exempt anything else.
- No per-form CSRF tokens exist; origin checking is the control. Do not remove it and do
  not "simplify" it to a header check.

## 4. Payment integrity

- Amounts are integer paise computed server-side (`utils/money.js`,
  `routes/orders.js#buildOrderItemsFromCart`). Client totals are ignored.
- Razorpay verification (`utils/payment-verification.js`): signature check **plus**
  gateway re-fetch, captured status, exact paise amount and currency; fails closed.
- Webhook (`routes/webhooks.js`): raw body, shop-specific secret, missing secret ⇒ 503,
  constant-time comparison (`utils/webhook-signature.js`), idempotency via the atomic
  `webhookEventId` precondition. Duplicate deliveries ack 200 without re-processing.
  Payload amount and currency are verified against the persisted order; `payment.captured`
  and `order.paid` confirm only a captured payment entity, `payment.authorized` never does.
- Browser verification resolves the order → shop credentials (never the session cart) and
  never reports success for a cancelled order.
- Same-order retry (`POST /api/payments/razorpay/retry`) is the only way the browser may start
  a second attempt: authenticated student, ownership checked against the internal order,
  `pending_payment` + inside the 60-minute window, no `manual_review`, and the shop's own
  checkout keys — never the platform keys for a vendor-owned shop. It queries
  `orders.fetchPayments` first and refuses when a payment is captured (confirming it instead)
  or authorized/pending. It creates no order, slot or inventory hold, and returns only the
  public `key_id`, Razorpay order id and amount.
- Confirmation is funnelled through `utils/payment-confirmation.js`, so browser, webhook and
  reconciliation share one idempotent transition; a race produces one `paid` order and one
  stock deduction.
- Reconciliation (`utils/payment-reconciliation.js`) only ever *confirms* or *refunds*; it
  never creates orders, and the expiry sweep skips any order whose payment state is
  unverified. Refunds are single-flight and checked against `amount_refunded` before retry.
- PhonePe callback verifies status and amount before `paid`.
- Easebuzz callback verifies the response hash.
- Refunds are single-flight (`refundStatus` claim) and use `amountChargedPaise`.
- Mock checkout is hard-gated to the `testing` shop slug.
- The temporary Razorpay credential debug logging in `routes/orders.js` was removed on
  2026-11-14; do not reintroduce it. Payment logging goes through `utils/payment-log.js`,
  which serialises an allowlist of fields only (no keys, secrets, signatures or payloads).
- Gateway secrets are stored plaintext in `Shop.paymentSettings` (schema decision);
  never expose them to views, logs or API responses.

## 5. Data exposure

- EJS escapes by default (`<%= %>`); `<%- %>` is used only for trusted partials/content.
  Never interpolate user input with `<%- %>`.
- `GET /vendor/orders/pending.json` exposes the accepted-order automation snapshot but not
  pickup OTPs; vendor OTP verification remains an authenticated, shop-scoped server lookup.
- Error responses to clients must not include stack traces, connection strings or secrets.
  The global error handler flashes a message for HTML and JSON for `/api/*`.
- Logs must not contain passwords, tokens, full payment payloads or personal data.
  `config/phonepe.js` historically logged refund payloads — do not reintroduce.
- Uploads: menu images are size/type limited (`middleware/upload.js`); invoice PDFs get a
  dedicated 10 MB memory upload with extension/MIME/`%PDF-`/parse/encryption/page checks
  (`middleware/billingUpload.js`), stored outside `public/`.

## 6. Injection and input handling

- Mongoose parameterises queries; never build query objects from raw request bodies
  (`req.body` spread into `find`/`update` is forbidden).
- Validate `:id` with `mongoose.isValidObjectId` before querying.
- Validate enums and numbers (quantity 1–99, discount 0–100, slot capacity, prices > 0)
  server-side; never rely on HTML `min`/`max`. The order-automation checkbox accepts only
  the exact string `"true"`; any other submitted value is rejected and leaves the stored
  setting unchanged.
- File paths from requests are never used to build storage paths; keys are derived from
  ids (`utils/invoice/storage.js`).

## 7. Session and transport

- `helmet` is enabled with CSP disabled (inline scripts and the PDF.js worker require it).
- Cookies are `httpOnly` + `sameSite: "lax"`; `secure` only in production (local HTTP).
- Sessions persist in MongoDB (`sessions` collection, `connect-mongo`) with a TTL index on
  `expires` (seven days). `rolling: true` refreshes cookie and store expiry together, so an
  idle session lapses after seven days and any restart/deploy/second instance keeps it alive.
  There is no in-memory fallback: store errors surface as 500s, and `connectDb()` refuses to
  start when MongoDB is unreachable.

## 8. Known gaps (documented, not fixed)

| Gap | Impact | Status |
|---|---|---|
| Socket.IO has no auth | any client can join a shop room and read pending counts | open |
| No admin audit log | actions are unattributable | open |
| Password reset keeps sessions | compromised account stays logged in | open |
| No email verification for legacy/password accounts | pre-existing password accounts stay unverified | resolved for new students (Google or email/password + email OTP); legacy accounts unchanged |
| Google OAuth + Resend not exercised live | flow correctness proven only against stubs | open — requires `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`/`RESEND_API_KEY` |
| Mobile number is not verified | contact data is user-entered | by design (no SMS provider) |
| No rate limiting | brute force possible by policy decision | accepted |
| Paytm/BharatPe selectable but unimplemented | checkout errors | open |
| Easebuzz refunds unimplemented | manual refunds | open |
| Order-ready FCM is one dispatch attempt per successful transition | a crash between the atomic write and the push loses that notification; the order state is still correct | accepted limit |

Do not "fix" the accepted policy items (rate limiting) or the documented product
limitations without an explicit request.
