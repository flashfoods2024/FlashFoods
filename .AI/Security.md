# Security

> Verified against `server.js`, `middleware/*`, `utils/*` and the payment routes on
> 2026-11-03 (`7ce7d00`). This file describes protections that exist, not aspirations.

## 1. Authentication

- Session-based (`express-session`), cookie `httpOnly`, `sameSite: "lax"`, `secure` in
  production, `trust proxy 1`.
- **Default MemoryStore** — sessions are lost on restart and not shared across instances.
  Not production-safe; a known limitation, not a silent fix.
- Startup **exits** when `NODE_ENV=production` and `SESSION_SECRET` is unset.
- Passwords: `bcryptjs`, 10 rounds, stored in `User.passwordHash`; never returned to views.
- `attachUser` loads `req.user` on every request and clears the session when the user is
  missing or inactive.
- Password reset tokens are SHA-256 hashed at rest, expiring, single use.
  Existing sessions survive a reset (known limitation).
- No email verification, no login rate limiting (product policy).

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
- PhonePe callback verifies status and amount before `paid`.
- Easebuzz callback verifies the response hash.
- Refunds are single-flight (`refundStatus` claim) and use `amountChargedPaise`.
- Mock checkout is hard-gated to the `testing` shop slug.
- **Standing risk:** `routes/orders.js` contains temporary debug logging of the Razorpay
  key id and partial secret fragments — remove before production, never extend it.
- Gateway secrets are stored plaintext in `Shop.paymentSettings` (schema decision);
  never expose them to views, logs or API responses.

## 5. Data exposure

- EJS escapes by default (`<%= %>`); `<%- %>` is used only for trusted partials/content.
  Never interpolate user input with `<%- %>`.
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
  server-side; never rely on HTML `min`/`max`.
- File paths from requests are never used to build storage paths; keys are derived from
  ids (`utils/invoice/storage.js`).

## 7. Session and transport

- `helmet` is enabled with CSP disabled (inline scripts and the PDF.js worker require it).
- Cookies are `httpOnly` + `sameSite: "lax"`; `secure` only in production (local HTTP).
- Sessions are in-memory: a multi-instance deployment requires an external store before
  scaling — a deployment blocker, not a code bug.

## 8. Known gaps (documented, not fixed)

| Gap | Impact | Status |
|---|---|---|
| Socket.IO has no auth | any client can join a shop room and read pending counts | open |
| MemoryStore sessions | loss on restart, no horizontal scale | open |
| No admin audit log | actions are unattributable | open |
| Password reset keeps sessions | compromised account stays logged in | open |
| No email verification | fake accounts possible | open |
| No rate limiting | brute force possible by policy decision | accepted |
| Paytm/BharatPe selectable but unimplemented | checkout errors | open |
| Easebuzz refunds unimplemented | manual refunds | open |

Do not "fix" the accepted policy items (rate limiting) or the documented product
limitations without an explicit request.
