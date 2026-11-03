# Reference — Operations

> Commands verified against `package.json` and `build-scripts/` on 2026-11-03.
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
| `BASE_URL` | public origin (links, redirects, payment callbacks) |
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

## 5. Deployment notes

1. Provide a persistent, shared `BILLING_STORAGE_DIR` (local disk is not durable on
   ephemeral hosts) before enabling invoices.
2. Use an external session store for anything beyond a single process (MemoryStore is
   in-memory).
3. Set the webhook secret for every shop that takes Razorpay payments, otherwise webhook
   deliveries return 503.
4. Do not enable the `testing` shop slug in production; mock checkout is gated to it.
5. Remove the temporary payment debug logging in `routes/orders.js` before shipping.
6. No rate limiting is enabled by product decision — do not add one silently.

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
