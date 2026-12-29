# FlashFoods full-performance diagnosis — 2026-12-28

Read-only investigation. No application code changes, commits, rebuilds, or Render changes.
Measurements taken from Linux terminal against live `https://flashfoods.in` (production build `deeffa1`).

## 1. Baseline measurements (3 samples each, live)

Command shape:

```bash
curl -sS -o /dev/null -w "sample=$i http=%{http_code} dns=%{time_namelookup} connect=%{time_connect} appconnect=%{time_appconnect} pretransfer=%{time_pretransfer} ttfb=%{time_starttransfer} total=%{time_total} size=%{size_download}\n" "$url"
```

Raw samples:

```text
=== https://flashfoods.in/ ===
sample=1 http=200 dns=0.160883 connect=0.217923 appconnect=0.555587 pretransfer=0.555714 ttfb=0.875763 total=0.876366 size=8890
sample=2 http=200 dns=0.145704 connect=0.222281 appconnect=0.280249 pretransfer=0.280365 ttfb=0.490523 total=0.490851 size=8890
sample=3 http=200 dns=0.013919 connect=0.038955 appconnect=0.098143 pretransfer=0.098209 ttfb=0.315400 total=0.315691 size=8890
=== https://flashfoods.in/shops ===
sample=1 http=200 dns=0.128690 connect=0.170702 appconnect=0.247021 pretransfer=0.247122 ttfb=0.570483 total=0.574399 size=19122
sample=2 http=200 dns=0.032607 connect=0.053007 appconnect=0.077089 pretransfer=0.077163 ttfb=0.356343 total=0.362484 size=19122
sample=3 http=200 dns=0.037529 connect=0.060242 appconnect=0.082531 pretransfer=0.082600 ttfb=0.346643 total=0.350242 size=19122
=== https://flashfoods.in/shops/well-b ===
sample=1 http=200 dns=0.012950 connect=0.029986 appconnect=0.055682 pretransfer=0.055751 ttfb=0.924494 total=0.965813 size=125263
sample=2 http=200 dns=0.027486 connect=0.043652 appconnect=0.066082 pretransfer=0.066168 ttfb=0.694583 total=0.727313 size=125263
sample=3 http=200 dns=0.012234 connect=0.028117 appconnect=0.052332 pretransfer=0.052406 ttfb=0.642796 total=0.677789 size=125263
=== https://flashfoods.in/cart ===
sample=1 http=302 dns=0.011609 connect=0.030279 appconnect=0.055787 pretransfer=0.055867 ttfb=0.248515 total=0.248562 size=28
sample=2 http=302 dns=0.027231 connect=0.043247 appconnect=0.067001 pretransfer=0.067068 ttfb=0.244757 total=0.244840 size=28
sample=3 http=302 dns=0.042231 connect=0.061663 appconnect=0.084418 pretransfer=0.084518 ttfb=0.260757 total=0.260859 size=28
=== https://flashfoods.in/login ===
sample=1 http=200 dns=0.019859 connect=0.044112 appconnect=0.070282 pretransfer=0.070416 ttfb=0.263951 total=0.266107 size=9822
sample=2 http=200 dns=0.025329 connect=0.041368 appconnect=0.066780 pretransfer=0.066882 ttfb=0.236466 total=0.236534 size=9822
sample=3 http=200 dns=0.128437 connect=0.148332 appconnect=0.173320 pretransfer=0.173385 ttfb=0.976330 total=0.977365 size=9822
=== https://flashfoods.in/orders ===
sample=1 http=302 dns=0.013108 connect=0.029092 appconnect=0.055649 pretransfer=0.055745 ttfb=0.227218 total=0.227269 size=28
sample=2 http=302 dns=0.027161 connect=0.044993 appconnect=0.068227 pretransfer=0.068296 ttfb=0.240758 total=0.240815 size=28
sample=3 http=302 dns=0.016252 connect=0.036261 appconnect=0.065449 pretransfer=0.065540 ttfb=0.234735 total=0.234828 size=28
=== https://flashfoods.in/vendor/orders/pending ===
sample=1 http=302 dns=0.013068 connect=0.032284 appconnect=0.057402 pretransfer=0.057522 ttfb=0.230752 total=0.230804 size=28
sample=2 http=302 dns=0.026269 connect=0.044402 appconnect=0.066718 pretransfer=0.066785 ttfb=0.519611 total=0.519683 size=28
sample=3 http=302 dns=0.028455 connect=0.045004 appconnect=0.068555 pretransfer=0.068644 ttfb=0.237875 total=0.237934 size=28
=== https://flashfoods.in/admin/analytics ===
sample=1 http=302 dns=0.010877 connect=0.027738 appconnect=0.049780 pretransfer=0.049864 ttfb=0.223549 total=0.223610 size=28
sample=2 http=302 dns=0.025747 connect=0.042046 appconnect=0.064561 pretransfer=0.064637 ttfb=0.232116 total=0.232211 size=28
sample=3 http=302 dns=0.018712 connect=0.035216 appconnect=0.062266 pretransfer=0.062335 ttfb=0.230564 total=0.230613 size=28
```

### Summary table (median + range)

| URL | Status | TTFB median (range) | Total median (range) | Raw size | Brotli size |
|---|---|---:|---:|---:|---:|
| `/` | 200 | 0.491s (0.315–0.876s) | 0.491s (0.316–0.876s) | 8,890 B | 2,721 B |
| `/shops` | 200 | 0.356s (0.347–0.570s) | 0.362s (0.350–0.574s) | 19,122 B | 4,297 B |
| `/shops/well-b` | 200 | 0.695s (0.643–0.924s) | 0.727s (0.678–0.966s) | 125,263 B | 12,300 B |
| `/cart` | 302 login | 0.249s (0.245–0.261s) | 0.249s (0.245–0.261s) | 28 B | — |
| `/login` | 200 | 0.264s (0.236–0.976s) | 0.266s (0.237–0.977s) | 9,822 B | 3,070 B |
| `/orders` | 302 login | 0.235s (0.227–0.241s) | 0.235s (0.227–0.241s) | 28 B | — |
| `/vendor/orders/pending` | 302 login | 0.238s (0.231–0.520s) | 0.238s (0.231–0.520s) | 28 B | — |
| `/admin/analytics` | 302 login | 0.231s (0.224–0.232s) | 0.231s (0.224–0.232s) | 28 B | — |

Client DNS/TLS overhead dominates fresh-connection samples; warm keep-alive-like samples on the same host settle around ~0.23s for 302 redirects. The menu page is the slowest HTML page: median TTFB **0.695s**, max **0.924s**, with raw HTML **125,263 B** even though Brotli reduces it to **12,300 B**.

### Compression, HTTP version, headers (raw)

```text
=== https://flashfoods.in/ ===
size=2721 content_type=text/html; charset=utf-8
content-type: text/html; charset=utf-8
content-length: 2721
cache-control: no-store
content-encoding: br
etag: W/"22ba-wiqbY3PkO2gY9sV5Ua9XIDlZLaI"
server: cloudflare
vary: Accept-Encoding
x-content-type-options: nosniff
x-render-origin-server: Render
cf-cache-status: DYNAMIC
cf-ray: a71036676ee84704-BOM

=== https://flashfoods.in/styles.css ===
size=20300 content_type=text/css; charset=utf-8
cache-control: public, max-age=86400
content-encoding: br
cf-cache-status: DYNAMIC

=== https://flashfoods.in/js/firebase-client.js ===
size=7178 content_type=text/javascript; charset=utf-8
cache-control: no-store
content-encoding: br
cf-cache-status: DYNAMIC

=== https://flashfoods.in/sw.js ===
size=2052 content_type=application/javascript; charset=utf-8
cache-control: no-cache
content-encoding: br
cf-cache-status: DYNAMIC

$ curl -sS -D - --http2 https://flashfoods.in/ -o /dev/null | head -1
HTTP/2 200
```

`Content-Encoding: br` IS returned for HTML, CSS, JS, and SW via the edge response; there is no `compression` middleware in `server.js`/`package.json` (`grep -nE 'compression|brotli|gzip' server.js package.json` returned nothing), but the live CDN/Render path currently delivers Brotli. `cf-cache-status: DYNAMIC` on HTML and static assets means Cloudflare is not cache-hitting these; requests still reach Render.

Payload sizes raw vs Brotli:

```text
/ raw=8890 br=2721
/shops raw=19122 br=4297
/shops/well-b raw=125263 br=12300
/login raw=9822 br=3070
/styles.css raw=103160 br=20300
/js/firebase-client.js raw=26306 br=7178
/js/notification-manager.js raw=13428 br=2512
/sw.js raw=5479 br=2052
```

## 2. Render / Atlas region + tier

- `cf-ray: ...-BOM` confirms the user-facing Cloudflare POP is Mumbai; it does NOT identify the Render origin region.
- No Render tier/region/auto-suspend value is present in `server.js`, README, or config files. **Owner must confirm in Render Dashboard → Service → Settings:** `Instance Type` (free/starter/standard), `Region`, and Auto-Suspend / spin-down behavior.
- Atlas host token extracted from `.env` without printing credentials: `["cy01igd"]`. Per the host token convention, this suggests **Atlas AWS Mumbai (`ap-south-1`)**; **owner must confirm in Atlas UI → Database → Cluster → Region**.
- Quick TTFB probe: `dns=0.160843 connect=0.217998 ttfb=0.876114` (cold first sample). Warm samples on home were 0.315–0.491s; one login sample hit 0.976s. No >1s sample, but near-1s spikes exist; if Render free tier sleeps, cold starts would amplify this — owner confirm tier/auto-sleep.

**Verdict:** `Render tier=<owner must confirm> region=<owner must confirm>; Atlas region=ap-south-1 (Mumbai, inferred from host token cy01igd; owner confirm); if Render is not ap-south-1 then network RTT ≈ 30–80 ms per DB query (same-region ≈ 1–10 ms); cold-start TTFB observed: first home sample 0.876s, max login sample 0.976s (no >1s sample; tier/auto-sleep owner confirm).`

## 3. Server-side query count per page (code read)

All Mongoose `.populate()` calls execute additional DB round-trips (batched per path, not per-row N+1). `connect-mongo` session store performs a session read for authenticated requests with a cookie plus a rolling-session write (`rolling: true`), adding session I/O not shown in route `await` counts below.

| Route | Route-level `await` DB calls (single request) | Total incl. `attachUser` (+vendorShop middleware where vendor) | N+1 loops / issues (file:line) | Worst-case |
|---|---:|---:|---|---|
| `GET /` (logged-in student) | 4: `Promotion.find` `server.js:319`, `Shop.find` `server.js:323`, `MenuItem.find` `server.js:331`, `Order.findOne` `server.js:347` | 5 (+1 session read/touch if authenticated) | No await-in-loop; `isShopAvailable`/`decorateMenuItem` pure in-memory (no per-shop/per-item DB query) | 5 DB round-trips (+session); vendor `/` still does middleware `Shop.findById` at `server.js:259` then redirects |
| `GET /shops` | 1: `Shop.find` `routes/shops.js:19` | 2 with logged-in auth | No per-shop query; availability computed in-memory `routes/shops.js:22` using `getShopAvailability` | 2 |
| `GET /shops/:slug` (menu) | 2–3: `Shop.findOne` `:32`, `MenuItem.find` `:52`, plus `getShopBestSellerNames` aggregate `:64` OR `getShopMonthlyBestSellerMap` aggregate `:67`; price sort uses 2 | 3–4 with auth | No N+1; monthly best-seller aggregate runs per menu load (`utils/vendor-analytics.js:278-310`), all items loaded unbounded (`:52`) | 3 route / 4 total |
| `GET /cart` | 2–3: `Shop.findById` `routes/cart.js:50`, `MenuItem.find` `:53`, `PickupSlotBooking.find` via `utils/pickup-slots.js:561` only if pickup slots enabled | 3–4 with auth | No N+1; cart lines decorated in-memory (`routes/cart.js:59-98`); no promo query | 4 |
| `GET /orders` | 3: `Order.find` `routes/orders.js:1549`, `.populate("shop")` `:1554` (1 round-trip), nested `.populate("vendor")` `:1557` (1 round-trip) | 4 with auth | No per-order await loop, but **unbounded** `Order.find` with no `.limit/.skip`; populate fan-out is 2 extra queries | 4; grows in payload/time with order history |
| `GET /orders/:id` | 4: `Order.findById` `:1843`, `.populate("shop")` `:1844`, nested vendor `:1847` (3 total), `Invoice.findOne` `:1877` | 5 with auth | No N+1; QR generation is CPU (`QRCode.toDataURL`, `:1866`) for ready orders; 2 extra populate queries | 5 + QR CPU |
| `GET /vendor/orders/pending` | 2: `Order.aggregate` via `getPendingOrders` `routes/vendor.js:802-845` (`$lookup` executes server-side inside Mongo, one round-trip) + `Shop.findById` `:857` | 4 with auth + `vendorShop` middleware (`server.js:259`) | No app-loop N+1; **duplicate shop lookup** (`server.js:259` and `routes/vendor.js:857`); client polls `/vendor/orders/pending.json` every **5s** (`views/vendor/pending-orders.ejs:435,1150`), each poll costs 1 aggregate + auth/vendorShop (3 total) | 4 page; 3 every 5s |
| `GET /vendor/orders/completed` | 2: `Order.find` `routes/vendor.js:1968` unbounded (intentional no cap comment `:1976-1978`) + `.populate("customer")` `:1979` | 4 with auth + vendorShop | No per-order loop; **unbounded full history** loaded and rendered | 4; grows with history |
| `GET /admin/orders` | 4 normally: `Order.find` `routes/admin.js:268`, `.populate("customer")` `:270`, `.populate("shop")` `:274`, nested vendor `:277`; +1 `Order.aggregate` search `:1298` → `:315` when `?q=` | 5 normally / 6 with search | No per-row loop, but 3 populate round-trips + **unbounded** list (`loadAdminOrderList` `:267-283` has no limit/skip) | 6 + unbounded payload |
| `GET /admin/analytics` | Page: 1 `Shop.find` `routes/admin.js:2355`. Page JS then calls `/admin/analytics/data`: 7 `Order.aggregate` in `Promise.all` `:2434-2524` + 4 more `Order.aggregate` for all-shops `:2532-2583` = **11 aggregates** on cache miss; `analyticsCache` 60s per-process TTL `:2363-2389,2398-2402` | Page 2; data 12 (auth+11) on miss, 1 (auth only) on cache hit | No N+1 loop; repeated full-range aggregate scans (7 separate pipelines over same `$match`) instead of `$facet`; cache is single-instance Map | 14 DB round-trips across page+data cold |

Note: `routes/orders.js:111-112` has `buildOrderItemFromLine` with a per-line `MenuItem.findById`, but hot cart/order builders use the batch `MenuItem.find({ $id: { $in: ids }})` path (`routes/orders.js:141-147`); no page GET invokes a per-item query loop. `routes/shops.js`, `server.js`, `routes/vendor.js`, and `routes/admin.js` hot read routes show no per-row await N+1 loops.

**Per-page estimate:** DB RTT is unknown until Render/Atlas regions are confirmed. Using 5ms (co-located) and 40ms (cross-region) per query:

- Home: 5 queries → ~25ms (co-located) / ~200ms (cross-region) before render; measured warm TTFB 315–491ms.
- Shops: 1–2 → ~5–10ms / ~40–80ms; measured TTFB 347–570ms.
- Menu: 3–4 → ~15–20ms / ~120–160ms; measured TTFB 643–924ms with 53 rows / 125KB raw HTML (EJS/render likely dominates alongside data).
- Cart: 3–4 → ~15–20ms / ~120–160ms.
- Orders list: 4 → ~20ms / ~160ms plus unbounded render/payload.
- Order detail: 5 → ~25ms / ~200ms plus QR CPU when ready.
- Vendor pending: 4 page load → ~20ms / ~160ms; each 5s poll 3 → ~15ms / ~120ms.
- Vendor completed: 4 → ~20ms / ~160ms plus unbounded history render.
- Admin orders: 5–6 → ~25–30ms / ~200–240ms plus unbounded populate/render.
- Admin analytics: 2 page + 11 aggregates on cache miss → ~60ms / ~480ms aggregate wait (plus Mongo scan cost); cache hit ~0 route query.

## 4. Cache layer check

Raw grep result (`grep -rniE 'redis|lru|memory-cache|node-cache|cache-manager|cache|memo' package.json config server.js utils routes`, 41 matches): no Redis/LRU/node-cache dependency; only:

- `routes/admin.js:2363-2401,2672`: in-memory `analyticsCache = new Map()`, `ANALYTICS_CACHE_TTL_MS = 60_000`, keyed by shop/date range; per-process, no invalidation on new orders.
- `server.js:144-210`: HTTP `Cache-Control` headers (sw no-cache, version no-store, dynamic HTML no-store, static max-age 1d).
- `utils/invoice/invoice-generator.js:95-111`: lazy font promise cache.
- `utils/shop-availability.js:4`: `lastPayloadByShop` Map only dedupes outgoing socket status broadcasts.
- `routes/vendor.js:1411-1415`: in-memory verify-attempt rate-limit buckets.
- `config/session.js`: Mongo session store (every authenticated request reads/touches Mongo; no memory fallback).
- `utils/menu-reset.js:5`: mutation lock queue Map.
- All other `new Map()` occurrences are per-request lookup maps, not caches.

`isShopAvailable` (`utils/shop-hours.js:128-133`) and `isWithinOperatingHours` (`:116-124`) are pure CPU functions; they do **not** query DB and do not cache Shop docs or category timings. `decorateMenuItem` (`utils/inventory.js:264-286`) is pure in-memory and does not query DB per item.

**Verdict:** `Caching layer present: NO general cache — only 60s per-process in-memory admin analytics cache (routes/admin.js:2365), invoice font promise, and socket-dedupe map. Every storefront page request hits MongoDB (including session store I/O for logged-in requests).`

## 5. Image pipeline check

### Cloudinary configuration vs delivered URLs

`config/cloudinary.js` sets upload transformations with quality/fetch_format auto:

```js
menuImageStorage: width 500, height 500, crop fill, gravity auto, quality auto, fetch_format auto
shopImageStorage: width 900, height 600, crop fill, gravity auto, quality auto, fetch_format auto
promotionImageStorage: width 1200, height 400, crop fill, gravity auto, quality auto, fetch_format auto
```

Views render raw stored URLs (`s.image`, `item.image`, `promo.imageUrl`, `promotion.imageUrl`) with no runtime transform segment (`grep -rnE 'cloudinary|q_auto|f_auto|w_[0-9]' views public/js` returned no matches). Live HTML example:

```html
<img class="menu-item-img" src="https://res.cloudinary.com/dsvra3zog/image/upload/v1794402344/fast-food/menu-items/xrm0ua0eezusfrahy2c4.jpg" ... loading="lazy" />
```

Live image headers for that URL:

```text
HTTP/2 200
content-type: image/jpeg
content-length: 27096
cache-control: public, no-transform, immutable, max-age=2592000
server: cloudflare
server-timing: ... content-info;desc="width=500,height=500,bytes=27096,format=\"jpg\",o=1,crt=1794402344,ef=(17);"
```

So uploaded Cloudinary menu images are already resized to 500×500 and ~27KB, but delivered URL has no `q_auto`/`f_auto`/`w_` parameter and is served as **JPEG**, not WebP (`format="jpg"`). Shop/promotion/admin images similarly lack delivered-URL transforms.

### `<img>` count / lazy loading / dimensions (13 `<img>` tags in views)

| File:line | Image | loading="lazy"? | width/height attrs? |
|---|---|---|---:|---:|
| `views/shops/index.ejs:35` | shop card image | yes | no |
| `views/home.ejs:41` | home featured item | yes | no |
| `views/partials/menu-table.ejs:777` | student menu item | yes | no |
| `views/partials/menu-manager.ejs:927` | vendor menu card | yes | no |
| `views/partials/inventory-manager.ejs:199` | vendor inventory card | yes | no |
| `views/partials/promo-carousel.ejs:11` | promo slide | conditional (`eager` first, `lazy` rest) | yes (1200×400) |
| `views/partials/notification-enable-modal.ejs:5` | modal icon | **no** | yes (28×28) |
| `views/orders/show.ejs:91` | pickup QR | **no** | yes (240×240) |
| `views/orders/show.ejs:105` | delivery QR | **no** | yes (240×240) |
| `views/admin/shops/show.ejs:44` | admin shop hero | **no** | no |
| `views/admin/shops/form.ejs:31` | admin shop preview | **no** | no |
| `views/admin/promotions/index.ejs:35` | admin promo thumb | **no** | no (inline CSS size 96×32) |
| `views/admin/promotions/form.ejs:27` | admin promo preview | **no** | no |

Counts: **13 `<img>` tags; 5 unconditional `loading="lazy"` + 1 conditional promo lazy = 6 with lazy behavior; 7 without lazy loading; 4 with width+height (promo, modal icon, 2 QR), 9 without width/height (CLS risk).** No `<img>` tags exist in `views/orders/index.ejs` or vendor pending/completed list markup.

### Raw public image assets

`public/` formats: **9 PNG, 0 JPG/JPEG, 0 WebP, 1 SVG** (plus fonts/JS/CSS). Largest public images:

```text
1620057 public/images/student_home_background.png  (838x1877 PNG)
1603478 public/background-image.png                (1713x918 PNG)
1262069 public/images/canteen-bg.png               (1716x917 PNG; grep found no references in views/css)
 151257 public/icons/icon-512.png
 151257 public/icon.png
  25599 public/icons/icon-192x192.png
  25599 public/icons/icon-192.png
  13707 public/icons/icon-notification-192.png
   2081 public/icons/badge-72.png
```

`background-image.png` is referenced by `public/styles.css:60,273,1151`; `student_home_background.png` by `styles.css:2667,2804`. These PNGs are served raw/uncompressed (`br=1603478` equals raw 1,603,478 bytes) with `cache-control: public, max-age=86400` and `cf-cache-status: DYNAMIC`.

**Verdict:** `Images: 13 <img> tags; 6 have lazy loading (5 explicit + 1 conditional promo); 7 lack lazy; 4 have width+height; 9 lack dimensions. Cloudinary upload transformations exist at upload (500x500 / 900x600 / 1200x400, quality auto, fetch_format auto), but delivered URLs have no q_auto/f_auto/w_ transforms and live image response is JPEG; WebP is not enabled on delivered URLs. Raw PNG/JPG URLs found: /images/student_home_background.png (1.62MB), /background-image.png (1.60MB), /images/canteen-bg.png (1.26MB unused), /icon.png + icons*, and raw Cloudinary .jpg URLs in shops/menus/promotions/admin.`

## 6. CSS / JS bundle + compression check

- `public/styles.css`: **103,160 bytes**, **4,593 lines**; no `.min.css`.
- `public/js` top-level files: **157,544 bytes** total; recursive all JS: **525,137 bytes** (includes `public/js/vendor/liquidGL.js` 297,144 B, `public/js/firebase/firebase-messaging-compat.js` 38,660 B, `firebase-app-compat.js` 31,789 B, `billing-template-editor.js` 72,444 B). No `.min.js` found.
- Served sizes: `styles.css` raw 103,160 → **20,300 B Brotli**; `firebase-client.js` 26,306 → 7,178 B br; `socket.io.js` 155,836 → 37,660 B br; `notification-manager.js` 13,428 → 2,512 B br.
- No `compression`/`brotli`/`gzip` middleware in `server.js` or `package.json`; live edge still returns `content-encoding: br`. `cf-cache-status: DYNAMIC` even for `styles.css?v=...` (max-age 86400) and icons/fonts.
- Header (`views/partials/header.ejs`): **6 external `<script src>` tags** (3 base: socket.io, notification-manager, update-manager; 3 for logged-in vendor/student: firebase-app-compat, firebase-messaging-compat, firebase-client), **2 inline `<script>` blocks**, **4 `<link>` tags** (manifest, apple-touch-icon, icon, stylesheet). Footer adds inline update-manager/nav scripts and optional student-glass script; notification modal partial adds `notif-enable-modal.js`; promo carousel partial adds `promo-carousel.js`.
- Live anonymous home: **3 external scripts + 1 stylesheet + 4 link tags; 0 images** (measured HTML). Live `/shops`: 4 scripts, 4 links, 3 images. Live `/shops/well-b`: 5 scripts, 4 links, **52 images**. Logged-in student home additionally loads Firebase SDK (2), firebase-client, notif-enable-modal, module student-glass, optional promo-carousel, 4 featured images, up to 8 promo images.

**Verdict:** `styles.css raw size=103,160 B; served encoding=br; served size=20,300 B; JS top-level total=157,544 B / all recursive=525,137 B; served encoding=br; # requests on live anonymous home=3 script src + 1 stylesheet + 4 link tags (0 images); logged-in home adds ~10 scripts + up to 12 images.`

## 7. Search debounce / client behaviours

- Search inputs (`views/shops/index.ejs:74`, `views/orders/index.ejs:106`, `views/vendor/completed-orders.ejs:185`, `views/partials/inventory-manager.ejs:1687`, `public/js/menu-table.js:195`) attach `input` listeners that run the full client-side filter immediately per keystroke. **No debounce** on any search input (grep found no `debounce` usage for searches; `views/partials/inventory-manager.ejs:1325` has a 300ms debounce only for stock/prep autosave; `liquidGL.js` has a vendor-library debounce unrelated to search). Searches are client-side DOM filters, not network requests per keystroke; missing debounce causes repeated DOM loops on large un-paginated lists (e.g. completed orders).
- Admin orders search (`views/admin/orders/index.ejs:16`) is a server-side GET form (submit once, not per keystroke); admin analytics fetch is explicit.
- **Skeletons:** only `.student-navigation-skeleton` exists (`views/partials/footer.ejs:141-165`, `public/styles.css:3177-3197`), appended when clicking internal student nav links; no skeleton/loading placeholder for initial page loads or data cards. `views/shops/menu.ejs`/others only have empty-state and input placeholders.
- **Pagination:** no `.skip(`, no `page`/`offset`/`cursor` query parameters in routes/views. Only fixed caps: home promos `.limit(8)` (`server.js:321`), featured `.limit(4)` (`server.js:336`), admin vendor recent `.limit(8)` (`routes/admin.js:387,1029`), admin student recent `.limit(10)` (`:1231`), promo clicks `.limit(500)` (`:1502`). Unbounded lists: `routes/orders.js:1549` all student orders; `routes/vendor.js:1968` all completed/cancelled vendor orders; `routes/admin.js:267-282` all admin orders; `routes/admin.js:2355` all shops on analytics page; `routes/shops.js:52` all menu items.

## 8. Site / Service worker / network strategy

Live `/sw.js` raw (grep):

```js
66:              return c.navigate(urlToOpen);
92:    caches
101:    caches
107:            .map(function (k) { return caches.delete(k); }),
118:self.addEventListener("fetch", function (e) {
121:  // Navigations are server-authoritative: never serve a cached HTML document.
122:  if (req.mode === "navigate" || req.destination === "document") {
123:    e.respondWith(fetch(req, { cache: "no-store" }));
137:    e.respondWith(fetch(req, { cache: "no-store" }));
144:      fetch(req, { cache: "no-store" }).then(function (res) {
146:        caches.open(STATIC_CACHE).then(function (c) { return c.put(req, copy); });
148:      }).catch(function () { return caches.match(req); }),
152:  e.respondWith(caches.match(req).then(function (hit) { return hit || fetch(req); }));
```

- Navigations are always network-only `no-store` → every page navigation is a fresh server round-trip (deliberate availability-authoritative policy from closed-shop fix). Static assets are SW cache-first after first load (`:152`), CSS is network-first with fallback (`:144-148`), FCM/client scripts are no-store (`:137`).
- No `preconnect`, `dns-prefetch`, `preload`, or `modulepreload` tags found in `views/` or `public/styles.css`; Cloudinary (`res.cloudinary.com`) and Razorpay (`checkout.razorpay.com` on cart) have no resource hints.
- Fonts: only custom `@font-face` is local `Transcity-DEMO.otf` (19,000 B) with **`font-display: swap`** (`styles.css:22-26`); no external Google Fonts; body uses system font stack. So font-loading is not render-blocking; only the 103KB raw / 20KB br CSS stylesheet is render-blocking.

## 9. Bottleneck ranking + plain-English summary

### HIGH impact

1. **No storefront caching layer** — every `/`, `/shops`, `/shops/:slug` request hits MongoDB (5/1–2/3–4 queries) and authenticated requests also hit Mongo session store read+touch. Add TTL cache (30–120s) for shop list/menu/best-seller/home promos + shop docs, with invalidation on vendor/admin writes; co-locate Render/Atlas or confirm regions.
2. **Menu page render/payload cost** — `/shops/well-b` is slowest (median TTFB 0.695s, max 0.924s; 125KB raw HTML, 52 `<img>` tags, 53 rows) and does a monthly best-seller aggregate inside the menu request (`routes/shops.js:67`). Cache best-seller map/menu data and paginate/virtualize large menus.
3. **Render/Atlas region + tier uncertainty** — Render tier/region and auto-sleep must be confirmed; if Render origin and Atlas `cy01igd` (Mumbai) differ, each of the 3–12 DB round-trips pays 30–80ms cross-region RTT. Also repeated `attachUser` + `vendorShop` queries and polling (`/vendor/orders/pending.json` every 5s, 3 queries/poll).
4. **Unbounded lists + heavy populate fan-out** — `/orders`, `/vendor/orders/completed`, `/admin/orders`, and admin searches load all rows and add 2–3 populate queries; add pagination (`.skip/.limit` or cursor) and lean selects/projection. Admin analytics runs 11 full-range aggregate scans on a 60s per-process cache miss; combine with `$facet`/cache.
5. **Huge uncompressed PNG backgrounds** — `student_home_background.png` 1.62MB, `background-image.png` 1.60MB, `canteen-bg.png` 1.26MB (unused), plus `icon.png` 151KB; served raw PNG with no transform. Convert to WebP/AVIF/responsive sizes and lazy/eager correctly; biggest first-visit payload win.

### MEDIUM impact

6. **Image pipeline gaps** — Cloudinary upload transform exists but delivered URLs lack `f_auto/q_auto/w_` (live image is 27KB JPEG for 500×500; no WebP negotiation); 7/13 `<img>` tags lack `loading="lazy"` (modal icon, order QR×2, admin shop/promotion previews); 9/13 lack width/height (CLS risk); add `f_auto,q_auto,w_*` URL helpers.
7. **No initial skeleton / loading states** — only student client-nav skeleton exists; first paint waits on server HTML. Add lightweight skeletons for home/shops/menu/orders/vendor lists or progressive placeholders.
8. **Search debounce missing on large client lists** — client-side search runs full DOM filter on every `input`; debounce (~120–150ms) for menu/completed orders/inventory/orders. (No keystroke network storm currently.)
9. **No pagination** on `/orders`, `/vendor/orders/completed`, `/admin/orders`, menu (see HIGH #4).

### LOW impact

10. **No preconnect / dns-prefetch / preload hints** for Cloudinary/Razorpay/fonts; add `preconnect` to `res.cloudinary.com` and preload critical stylesheet/font if needed.
11. **CSS/JS weight/minification** — `styles.css` 4,593 lines/103KB raw (20KB br), 157KB top-level JS + 525KB recursive (including 297KB vendor liquidGL, 72KB billing editor, 70KB vendored Firebase); no minified bundles; add minification/route-splitting/conditional loading (e.g. load billing editor/liquidGL/Firebase only on pages that need them).
12. **Duplicate middleware queries / polling** — `server.js:259` vendorShop lookup duplicates route shop fetch; `/vendor/orders/pending.json` polls every 5s even when page visible/hidden checks only `document.hidden`; move to socket/5s conditional or batch.

### Plain-English summary

The biggest reasons FlashFoods feels slow are: **no storefront caching + repeated per-request DB/populate work (with possible Render↔Atlas region RTT), an expensive uncached menu render with large unbounded HTML/image payloads, huge uncompressed background PNGs, and no pagination/skeleton feedback for lists**. Brotli is already active at the edge and HTTP/2 works, so compression is not the current bottleneck. The single highest-leverage fix is **add a short TTL server cache for home/shops/menu reads + cache the per-shop best-seller aggregate and shop list, then paginate/lazy-load the menu**, which should cut menu TTFB (currently median **0.695s**, max **0.924s**) and reduce DB round-trips (3–4 per menu, 5 per home, 4–12 across authenticated/admin pages) by roughly **50–70%** on repeated traffic; also replace/compress the 1.6MB PNG backgrounds and convert Cloudinary delivery URLs to `f_auto,q_auto` to cut first-load bytes substantially.
