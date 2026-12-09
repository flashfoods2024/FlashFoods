# Reference — HTTP API

> Verified 2026-12-08 against `server.js` and `routes/*.js` (`e681f46` plus the master
> reliability work). Mounts and guard chains matter: a route listed here without its
> guard is not a statement that it is public.

## 1. Conventions

- HTML routes redirect with `req.flash` on success/error; JSON routes return
  `{ error }` with a 4xx/5xx status.
- `:id` parameters must be valid ObjectIds; invalid ids flash and redirect.
- All state-changing routes are subject to `csrfOriginProtection` (Origin/Referer) except
  gateway postbacks.
- `/api/*` errors are returned as JSON by the global error handler.

## 2. Auth — `routes/auth.js` (mount `/`)

| Method | Path | Guard |
|---|---|---|
| GET | `/signup` | public (Google-only registration entry) |
| POST | `/signup` | public; **closed** — redirects with a message, creates nothing |
| GET | `/signup/phone` | pending Google registration (session) |
| POST | `/signup/google/phone` | `requireDb` + pending Google registration |
| GET | `/signup/verify` | pending Google registration + live challenge |
| POST | `/signup/google/verify` | `requireDb` + pending Google registration |
| POST | `/signup/google/resend` | `requireDb` + pending Google registration |
| POST | `/signup/google/cancel` | pending Google registration |
| GET | `/auth/google/login` | public — starts OAuth for an existing account |
| GET | `/auth/google/register` | public — starts OAuth for registration |
| GET | `/auth/google/callback` | `requireDb`; valid single-use `state` + PKCE required |
| GET/POST | `/login` | public |
| POST | `/logout` | authenticated session |
| GET/POST | `/forgot-password` | public |
| GET/POST | `/reset-password/:token` | public |

`GET /api/auth/me` (`routes/api/authMe.js`, mount `/api/auth`) returns the current user or
null; no guard.

## 3. Catalog — `routes/shops.js`, `routes/menu.js`

| Method | Path | Guard |
|---|---|---|
| GET | `/shops` | `requireDb` |
| GET | `/shops/:slug` | `requireDb` |
| PATCH | `/menu/:id/toggle` | `requireDb, requireAuth, requireVendor` |

`GET /shops/:slug` renders the student menu from `MenuItem` records, including each
item's stored `description` (blank descriptions are omitted) and `prepTimeMinutes`.

## 4. Cart — `routes/cart.js`

`GET /cart`, `POST /cart/add`, `POST /cart/variant`, `POST /cart/line`, `POST /cart/clear` —
all `requireDb, requireAuth, requireStudent`. Cart lives in the session.

`POST /cart/line` keeps the form redirect for ordinary submissions. With
`Accept: application/json` it returns the authoritative cart state
(`line`, `lines`, `subtotalPaise`, `discountPaise`, `parcelChargePaise`,
`totalPaise`, `allVariantsSelected`, `cartOrderable`) and uses `400` for malformed
quantity and `409` for unavailable or over-stock items.

## 5. Orders and payments — `routes/orders.js`

| Method | Path | Purpose |
|---|---|---|
| POST | `/create-razorpay-order` | create gateway order + `pending_payment` order |
| POST | `/verify-payment` | verify Razorpay capture → atomic direct-stock deduction → `paid` |
| POST | `/easebuzz/initiate` | build hash, redirect |
| POST | `/easebuzz/callback` | verify hash → atomic direct-stock deduction → `paid` |
| POST | `/phonepe/initiate` | create payment request |
| ALL | `/phonepe/callback` | verify status + amount → atomic direct-stock deduction → `paid` |
| POST | `/orders/checkout` | **mock checkout, `testing` shop only** |
| GET | `/orders` | student order list |
| GET | `/api/orders/:id/status` | polling status |
| GET | `/orders/:id` | order detail |
| GET | `/orders/:id/invoice` | invoice PDF (owner only; `?download=1`) |

Student routes use `requireDb, requireAuth, requireStudent`; the invoice route additionally
verifies `order.customer`.

All four order-creation paths derive the pickup lead from the DB-built order lines:
MAX(item `prepTimeMinutes` ?? `Shop.pickupSlots.durationMinutes`). A client-submitted
preparation time is never accepted.

## 6. Vendor — `routes/vendor.js`, `routes/billing.js`, `routes/vendor-profile.js`

Menu: `GET /vendor/menu`, `POST /vendor/menu`, `PATCH /vendor/menu/:id`,
`PATCH /vendor/menu/:id/inventory` (body `{ enabled, quantity }`; the stepper autosaves,
there is no Save action; 4xx responses include the stored `item` for client
reconciliation), `DELETE /vendor/menu/:id`.

Inventory (`routes/vendor-inventory.js`): `GET /vendor/inventory`,
`POST /vendor/inventory/items` (multipart: name, price, category, description, image,
`initialStock`, `defaultStock`, `prepTimeMinutes`, `available`),
`PATCH /vendor/inventory/:id` (field-level body — any of `quantity`, `defaultStock`,
`prepTimeMinutes`, `enabled`; omitted fields are preserved; 4xx includes stored `item`),
`POST /vendor/inventory/reset` (manual reset; JSON `{ ok, itemsReset, itemsSkipped,
itemsUnchanged, businessDate }` or redirect), `POST /vendor/inventory/reset-time`
(`{ resetTime: "HH:MM" }`).

Shop settings: `POST /vendor/shop/toggle`, `/hours`, `/pickup-slots`, `/discount`,
`/order-automation` (exact `"true"` or absent for OFF).

Orders: `GET /vendor/orders/pending` (+ `.json` for 5 s polling),
`POST /vendor/orders/:id/{accept,ready,cancel,adjust,toggle-parcel,mark-reminder-sent}`,
`POST /vendor/orders/:id/complete` (manual handover; JSON for the card script, HTML fallback),
`GET /vendor/{order-details,completed,adjust}`, `POST /vendor/verify` (OTP),
`POST /vendor/verify-qr` (QR). Verification UI is on `GET /vendor/orders/pending`.

`GET /vendor/orders/pending.json` includes the persisted
`autoReadyAtPickupTime` order snapshot for accepted-card eligibility. It does not expose
`pickupOtp`; OTP verification stays server-side through `POST /vendor/verify`.

Settings: `POST /vendor/shop/{toggle,hours,pickup-slots,discount,order-automation}`,
`POST /vendor/menu/parcel-charge`. `order-automation` accepts only the exact string `"true"`
(or no field for off).

Payments: `GET|POST /vendor/payment/settings`.

Billing: `GET /vendor/menu/billing-template`, `POST …/upload`, `…/configure`, `…/preview`,
`…/activate`, `…/remove`, `…/reset`, `…/measure-headers`, `GET …/file|sample.pdf`,
`GET /vendor/orders/:id/invoice`.

Profile: `GET /vendor/profile`, `GET /vendor/profile/analytics`, `POST /vendor/profile`.

All vendor routes require `requireDb, requireAuth, requireVendor`; order/menu/billing routes
also require `requireVendorShop`. Ownership is checked per object in every handler.

## 7. Admin — `routes/admin.js` (mount `/admin`)

Router-level `requireDb, requireAuth, requireAdmin`; 40 routes covering shops, vendors,
students, orders, menus, analytics, per-shop payment settings and menu import
(`POST /vendors/:vendorId/menu/import`, `/import/confirm`). The confirm takes `importId`, the
`items[]` payload and an optional `importMode=all`; default behaviour is Import Ready. Import All
renders the import summary page, verifies the staged session belongs to the target shop, and
claims the session once so a repeated submit cannot insert twice.

## 8. Devices — `routes/api/fcm.js` (mount `/api/fcm`)

`POST /register`, `/unregister` (vendor); `POST /student/register`, `/student/unregister`
(student). A token bound to another owner is rejected with 409.

## 9. Webhooks — `routes/webhooks.js`

`POST /webhooks/razorpay` — mounted **before** JSON parsing, `express.raw`, `requireDb`,
signature verified with the shop secret (503 if missing), idempotent on `webhookEventId`.

## 10. PWA endpoints

`GET /sw.js`, `GET /firebase-messaging-sw.js`, `GET /version.json` — served by `server.js`
with injected config and `no-cache` headers.

## 11. Socket.IO shop status

- Vendor clients emit `vendor:join(shopId)` and receive `shop-status` with the manual
  `isOpen` preference plus effective `available`, label, reason and hours fields; this room
  also carries the vendor-only pending count.
- Student shop listing/menu clients emit `shop-availability:join(shopId)` and receive the
  same public status fields in `shop-availability`. This separate room never includes
  `pending-count`. Payload includes `updatedAt` and `evaluatedAt` so clients discard older
  snapshots that arrive after a newer write; shop deletion sends a `deleted` tombstone.
- The server publishes changed effective status after vendor/admin settings writes and from
  the per-instance 30-second availability sweep. Both joins return a current snapshot.
- `menu:item-deleted` is broadcast to a shop's student menu room with the deleted public item id.

## 11. Adding an endpoint

1. Put it in the router that owns the resource; mount it in `server.js` in the correct
   position (webhooks stay before body parsers).
2. Apply the full guard chain, then object-level ownership checks.
3. Validate inputs; return flash+redirect for HTML, JSON for `/api/*`.
4. Add a test covering the success path and a cross-owner denial.
5. Update this file and `.AI/Architecture.md` if the mount changes.
