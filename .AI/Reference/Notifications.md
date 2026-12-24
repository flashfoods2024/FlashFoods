# Reference — Notifications (Socket.IO + FCM + PWA)

> Verified 2026-12-08 against `socket/index.js`, `utils/notification-dispatch.js`,
> `utils/order-readiness.js`, `routes/api/fcm.js`,
> `public/js/{notification-manager,firebase-client,update-manager}.js`,
> `public/sw.template.js`.

## 1. Two channels

| Channel | Audience | Purpose |
|---|---|---|
| Socket.IO | vendor browser session | live pending-order count + ringing |
| Socket.IO | student menu page | live item availability after a vendor stock/availability change |
| Socket.IO | student shop listing/menu + vendor status controls | current effective shop availability |
| FCM | vendor and student devices | push when the browser is closed/backgrounded |

Students receive FCM only on `ready_for_pickup`; menu availability is Socket.IO only.

## 2. Socket.IO

- `initSocket(server)` is called after `listen`.
- Client emits `vendor:join(shopId)`; server joins room `shop:<shopId>` and immediately
  emits `pending-count`.
- `countPendingOrders(shopId)` = orders with `status: "paid"`.
- `emitPendingCount(shopId)` broadcasts the new count.
- Emit sites: `routes/orders.js` (4), `routes/vendor.js` (3), `routes/webhooks.js` (1).
  Any new code path that moves an order into or out of `paid` must call it.
- Client emits `menu:join(shopId)`; server joins room `menu:<shopId>` and emits a
  `menu:availability` snapshot of every item to that socket only (this is the reconnect
   resync). `emitMenuAvailability(shopId, items)` broadcasts after a vendor/admin inventory or
   availability change and after a confirmed-order direct stock deduction/restoration;
   `emitMenuSnapshot(shopId)` remains available for full resyncs after background work.
- Successful vendor/admin item deletion emits `menu:item-deleted` with only the item id; an
  admin bulk reset or shop deletion emits `menu:reset`. The student menu removes stale rows
  and reapplies its current filters. The server still validates cart/order operations
  independently.
- Payload: `[{ id, available, outOfStock, quantity }]`, where `quantity` is the current
  configured `inventoryStock` count (`null` when inventory tracking is off), never stock
  minus a historical reservation counter.
- **No authentication**: any client can join a shop room. Known gap; do not assume privacy.
- Public shop availability uses a separate `shop-availability:<shopId>` room and
  `shop-availability:join(shopId)` / `shop-availability` event. Its allowlisted payload
  contains public manual/effective status, operating-hour labels, snapshot timestamps, and a
  deletion tombstone only. Clients compare `updatedAt` + `evaluatedAt`, ignore older versions,
  and treat a deleted-shop tombstone as terminal. Do not join
  `shop:<shopId>` for student availability: that room also broadcasts vendor pending counts.
- `utils/shop-availability.js` checks derived availability at boot and every 30 seconds on
  each app instance, publishing only changes. Vendor/admin writes publish immediately.
  Reconnect and PWA `pageshow`/visibility resume rejoin for a fresh snapshot. Each instance
  emits only to its local sockets; there is no Socket.IO adapter.

## 3. Client behaviour

`public/js/notification-manager.js` connects, joins the vendor room, listens for
`pending-count`, updates the tab title and plays `/audio/ringing_sound.mp3` while the count
is > 0. It is loaded globally by `views/partials/header.ejs`; it must remain harmless on
pages without a vendor shop.

`views/shops/menu.ejs` connects as a student menu viewer, joins `menu:join(shopId)` and
re-renders the availability badge, sellable count and Add-to-Cart control on
`menu:availability`. It never trusts the payload for checkout; the server revalidates.

## 4. FCM

| Notification | Trigger | Target |
|---|---|---|
| New order | order becomes `paid` (`dispatchNewOrderNotification`) | vendor tokens for that shop |
| Order ready | atomic `accepted → ready_for_pickup` (vendor manual or automatic sweep; `dispatchOrderReadyNotification`) | the order's student tokens |

The ready push is dispatched by whichever request/sweep won the atomic transition, exactly
once per successful transition. It is not replayed after a process crash between the write
and the dispatch (known limit); the order state itself is always correct.

- Payloads are data-only multicast with `android: { priority: "high", ttl: 3600 }` and a
  `webpush.notification` section; the service worker displays the web notification.
  The payload is tagged per order id and deep-links to the order page: vendor
  `click_action` is `/vendor/orders/:id`, student is `/orders/:id`. The FCM
  `webpush.fcmOptions.link` must be an absolute HTTPS URL (`absoluteClickUrl`);
  relative paths in `data.click_action` are for the service worker only.
- Vendor TWA/web pages show an explicit opt-in prompt on Pending Orders when
  notification permission is not granted or no token is cached; clicking requests
  permission and registers immediately via `window.__FCM_RETRY__`. Vendor pages
  expose explicit `/api/fcm/register` and `/api/fcm/unregister` URLs in `header.ejs`.
- Android force-stop blocks FCM delivery until the app is reopened; this is an OS
  restriction, not an app bug.
- Never broadcast to all tokens; always scope by vendor/shop or student.
- `FcmToken`: `vendorId` xor `customerId`, unique `token`, `lastSeenAt`, `failCount`,
  90-day TTL index. Tokens are pruned after 3 consecutive permanent failures and 60 days
  unseen (`pruneStaleTokens`, scheduled at boot and every 24 h).
- `POST /api/fcm/register` / `unregister` (vendor), `POST /api/fcm/student/register` /
  `unregister` (student). A token already bound to another owner is rejected (409).

## 5. Service worker and PWA

- `public/sw.template.js` → `public/sw.js` via `build-scripts/generate-version.js`
  (build/version id injected); `GET /sw.js` in `server.js` injects Firebase config.
- Background messages: `showNotification`; `notificationclick` focuses an existing client
  or opens the target URL.
- Asset caching: navigation and CSS are network-first; static assets are cached.
  Do not switch navigation to cache-first without a measured reason.
- `public/js/update-manager.js` registers the SW, detects a waiting worker, shows
  `views/partials/update-banner.ejs`, and reloads on `SKIP_WAITING` acceptance.

## 6. Adding a notification safely

1. Identify the exact state transition; use the existing atomic update as the trigger.
2. Dispatch **after** the write succeeds, and never let a push failure fail the request.
3. Scope tokens (vendor/shop or student) — no broadcast.
4. Reuse `buildNewOrderNotification` / `buildOrderReadyNotification` shapes.
5. Add a unit test with a mocked messaging client; no live FCM calls in tests.

## 7. Env / configuration

Firebase admin credentials are configured via environment variables/service account
(names in `.AI/Reference/Operations.md`); the web config is injected into the SW and
`res.locals.firebaseConfig`. When FCM is not configured the app must degrade silently
(no crash, no blocking).
