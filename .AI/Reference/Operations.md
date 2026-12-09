# Reference — Operations

> Commands verified against `package.json` and `build-scripts/` on 2026-12-08; OAuth
> deployment notes re-verified against source on 2026-11-10.
> **Only variable names appear here — never values.**

## 1. Local run

```bash
npm install          # postinstall runs build:version + vendor:liquidgl + vendor:pdfjs
npm run dev          # nodemon, regenerates public/version.json first
npm start            # node server.js (prestart regenerates version)
npm run seed         # DESTRUCTIVE demo seeding — see §6
```

The app listens on `PORT` (default 3000) and requires a reachable MongoDB.

## 2. Build artefacts

| Command | Output |
|---|---|
| `npm run build:version` | `public/version.json`, `public/sw.js` (from `public/sw.template.js`) |
| `npm run vendor:liquidgl` | `public/vendor/liquid-gl` bundle |
| `npm run vendor:pdfjs` | `public/vendor/pdfjs/{pdf.min.mjs,pdf.worker.min.mjs}` |

Generated files are gitignored; regenerate rather than commit them.

## 3. Configuration (names only)

| Variable | Purpose |
|---|---|
| `NODE_ENV` | production gating (secure cookies, fatal checks) |
| `PORT` | HTTP port |
| `MONGODB_URI` / `MONGO_URI` | database connection (URI wins; see `config/db.js`) |
| `SESSION_SECRET` | session signing (startup exits in production if unset) |
| `APP_URL` | public origin for absolute links (password reset) and the OAuth callback base |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google OAuth web client; unset disables the Google entry |
| `GOOGLE_OAUTH_REDIRECT_URI` | explicit callback; in production it must be HTTPS on the `APP_URL` origin |
| `OTP_SECRET` | HMAC key for registration codes (falls back to `SESSION_SECRET`) |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | platform Razorpay fallback |
| `EASEBUZZ_*` | platform Easebuzz fallback |
| `PHONEPE_*` | platform PhonePe fallback |
| `CLOUDINARY_*` | menu image uploads |
| `FIREBASE_*` / service-account vars | FCM admin + web config |
| `GEMINI_API_KEY` | menu-import vision |
| `RESEND_API_KEY`, `MAIL_FROM` | password-reset email |
| `BILLING_STORAGE_DIR` | invoice PDF root (must be persistent/shared) |

Shop-level credentials in `Shop.paymentSettings` override the platform fallbacks.
Do not print, copy or commit any value.

## 4. Health and diagnostics

- No `/health` endpoint exists (known gap).
- `scripts/diagnose-production-billing.mjs <24-hex-order-id>` — read-only, refuses without a
  full order id, prints environment fingerprints (no secrets), template checks, invoice
  integrity. Safe to run against production when given an order id.
- `scripts/diagnose-invoice-fields.mjs`, `scripts/measure-invoice-render.mjs`,
  `scripts/render-audit-samples.mjs` — invoice debugging (local only).
- Boot logs report DB selection and whether FCM/Gemini are configured (presence only).
- Effective shop availability is read-only derived from `isActive`, the manual `isOpen`
  preference, and IST operating hours. Each toggle stamps `Shop.manualOverrideAt`; the
  calculation ignores overrides from a previous IST day so the schedule takes over at
  midnight (legacy documents without a stamp keep always-persist behaviour; persisted `isOpen`
  is retained for computing the next toggle). Each app instance checks for status changes at boot and
  every 30 seconds; logs appear only when availability changes or a sweep fails. The timer
  never writes `Shop.isOpen`.

## 5. Deployment notes

1. Provide a persistent, shared `BILLING_STORAGE_DIR` (local disk is not durable on
   ephemeral hosts) before enabling invoices.
2. Sessions persist in the app database's `sessions` collection (`connect-mongo`, seven-day
   TTL with `expires_1` index, rolling cookie). Every instance must use the same durable
   cluster; there is no MemoryStore fallback. Verify with `db.sessions.getIndexes()` and by
   logging in once, restarting the service, and reusing the same `connect.sid` cookie.
3. Set the webhook secret for every shop that takes Razorpay payments, otherwise webhook
   deliveries return 503.
4. Automatic order readiness needs no external scheduler: each instance sweeps at boot and
   every 30 seconds (`utils/order-readiness.js`), using persisted `pickupTime` and an atomic
   transition. Multiple instances are safe. An order without a valid `pickupTime` stays
   manual, and the sweep only catches up while the app is running. Non-idle sweep logs include
   an ISO timestamp, process id, duration, scanned/ready/conflict/failure counts; idle sweeps
   stay quiet while errors, conflicts and overlapping (`skipped`) sweeps remain visible.
5. Scheduled shop closing uses the existing IST hours fields and does not mutate the vendor's
   manual `isOpen` preference. Every instance runs its own read-only availability sweep, so
   connected clients on that instance receive boundary changes even without a Socket.IO
   adapter. Public `shop-availability:<id>` joins expose only shop status, never vendor
   pending counts; reconnect/PWA resume receives a fresh snapshot. Server-side checks remain
   authoritative for cart/order initiation. A sleeping process catches up on startup/request;
   in-browser status may therefore lag while the hosting process is asleep.
6. Do not enable the `testing` shop slug in production; mock checkout is gated to it.
7. Payment diagnostics go through the structured `utils/payment-log.js` allowlist; do not
   reintroduce raw gateway credentials or payload logging.
8. No rate limiting is enabled by product decision — do not add one silently.
9. Google sign-in needs a build that contains it, `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`, and a
   callback the Google Cloud OAuth client authorizes. The callback must be the public HTTPS origin
   (`APP_URL`); production refuses any other origin (`googleRedirectUriProblem`). Pages, OAuth and
   the session must be served by the same origin — a localhost page cannot hold this app's session
   for another host, and a callback on another host cannot validate the state/PKCE stored here.
   Verify the running revision from `/version.json`; a deployment that predates the feature answers
   `/auth/google/login` with 404. Then verify the callback itself: `curl -sI
   https://<host>/auth/google/login` and read the `redirect_uri` in `Location` — it must be the
   public HTTPS host. A button on `/login` only proves the code is deployed, not configured.

## 6. Destructive operations

| Operation | Effect |
|---|---|
| `npm run seed` | deletes known QA accounts and `main-canteen` shop + items, then seeds demo data |
| `npm run test:e2e` (default config) | connects with `MONGO_URI` and mutates shops/users |
| `scripts/*migrate*` | writes to whatever database the environment points at |

Never run these against shared or production data. Unit tests are safe (in-memory Mongo).

## 7. Logs

Application logs go to stdout (`console.*`). Structured logging is not implemented.
Invoice storage failures emit one structured, PII-free record with a correlation id and an
`X-Correlation-Id` response header.
