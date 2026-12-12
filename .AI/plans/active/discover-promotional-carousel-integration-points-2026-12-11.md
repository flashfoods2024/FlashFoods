# Implementation plan: Discover promotional carousel integration points

- Plan id: `discover-promotional-carousel-integration-points-2026-12-11`
- Task: `T-20261211-24`
- Created: 2026-12-11T22:32:50.024Z
- Status: discovered (read-only phase — no application code changed)

## Requirement

Map the exact integration points for an admin-managed promotional carousel
(image upload, scheduling, click tracking, student rendering) and produce a
step-by-step build plan.

## Existing components to reuse (verified paths)

| Concern | File | What it gives us |
| --- | --- | --- |
| Cloudinary client + storages | `config/cloudinary.js` | `cloudinary` v2 config from `CLOUDINARY_*` env, `isCloudinaryConfigured()`, `menuImageStorage` (500×500 fill), `shopImageStorage` (900×600 fill) |
| Multer wiring | `middleware/upload.js` | `imageFileFilter` (image mime only), 5 MB limit, `handleImageUpload(upload, redirectPath)` with JSON/flash error split, `handleShopImageUpload(pathOrFn)` pattern already parameterised by path |
| Admin router | `routes/admin.js` (2453 lines) | `adminRouter.use(requireDb, requireAuth, requireAdmin)`; shops CRUD is the template (`GET /shops`, `GET /shops/new`, `POST /shops`, `GET /shops/:id/edit`, `POST /shops/:id/edit`, `POST /shops/:id/toggle`, `POST /shops/:id/delete`) |
| Admin views | `views/admin/*`, `views/admin/partials/{layout-start,layout-end,sidebar}.ejs` | Page shell with `activeSection`; sidebar currently lists Dashboard/Shops/Vendors/Manage Menus/Orders/Students/Analytics |
| Router mounting | `server.js` lines ≈322–333 | `app.use("/admin", adminRouter)` last; public routers mounted before |
| Student landing page | `server.js` lines ≈280–320 | `app.get("/")` builds `featuredItems` + `activeOrder`, then `res.render("home", { pageTitle, featuredItems, activeOrder })` |
| Home view | `views/home.ejs` | Hero section, then `Instant Counter Express`, then `Why FlashFoods?` — carousel slot goes between hero and express |
| Global styles | `public/styles.css` (4293 lines, cache-busted by `assetVersion` in `views/partials/header.ejs`) | Add `.promo-carousel` rules here; no new CSS build step |
| Client JS | `public/js/*` (e.g. `menu-table.js`) | Plain ESM/IIFE scripts loaded per view; no bundler |
| Model style | `models/MenuItem.js`, `models/PickupSlotBooking.js`, `models/Shop.js` | ESM mongoose schemas, `{ timestamps: true }`, snake-free camelCase fields, compound indexes declared after the schema |
| IST time helpers | `utils/shop-hours.js` (`istMinutesOfDay`, `istDateString`, `formatTimeLabel`), `utils/time.js`, `utils/admin.js` (`startOfIstDay`, `startOfIstWeek`) | Parse/format IST; `datetime-local` strings must be interpreted as IST, never server-local |
| Validation style | `utils/category-timings.js`, `utils/discount.js`, `utils/pickup-slots.js` | Pure `validate*(input) -> { ok, error, value }` helpers, unit-tested separately |
| CSRF | `middleware/csrfOriginProtection.js` | Origin-based only — no hidden token needed in forms |
| Test harness | `tests/unit/category-timings.test.js` | Express app + `MongoMemoryServer` + `fetch`, stubbed session via a fake auth middleware; admin requests need a user with `role: "admin"` |

Nothing exists yet for promotions: `grep -ri "carousel|promo"` over `views/` and `public/styles.css` returns no matches.

## Target design

### 1. `Promotion` model — `models/Promotion.js` (new)

```text
title            String   required, trim (admin label + image alt text)
subtitle         String   default ""
imageUrl         String   required (Cloudinary secure URL)
imagePublicId    String   default "" (for cleanup on replace/delete)
linkUrl          String   default "" (relative path or absolute URL)
ctaLabel         String   default "Order now"
sortOrder        Number   default 0, min 0
isActive         Boolean  default true
startsAt         Date     default null (null = live now)
endsAt           Date     default null (null = no end)
clicks           Number   default 0, min 0
createdBy        ObjectId ref "User" (admin who created it)
timestamps: true
index: { isActive: 1, sortOrder: 1, startsAt: 1, endsAt: 1 }
```

No denormalised click history; a single atomic counter is enough for the
reported requirement. If per-day reporting is needed later, add a
`PromotionClick` ledger — out of scope now.

### 2. Validation helper — `utils/promotions.js` (new)

- `normalizePromotionInput(body)` → `{ ok, error, value }` for title, link, CTA,
  sort order, active flag, `startsAt`/`endsAt` (IST `datetime-local` parsing via
  the same offset helper `utils/admin.js` uses).
- `activePromotionQuery(now = new Date())` → the Mongo filter for live slides:
  `isActive: true` and (`startsAt` null or `<= now`) and (`endsAt` null or `> now`).
- `isPromotionLive(promo, now)` for templates/tests, mirroring the query so the
  menu/carousel never disagree.
- `safePromotionLink(value)` → rejects `javascript:`/`data:`, allows `/…`
  paths and `http(s)://` URLs; returns `"/shops"` fallback. This is the
  open-redirect guard for the click endpoint.

Unit-testable with no DB, same style as `utils/category-timings.js`.

### 3. Cloudinary image handling — extend two existing files

`config/cloudinary.js`:

- Add `promotionImageStorage` — folder `fast-food/promotions`,
  `allowed_formats: ["jpg","jpeg","png","webp"]`, `resource_type: "image"`,
  `transformation: [{ width: 1200, height: 600, crop: "fill", gravity: "auto", quality: "auto", fetch_format: "auto" }]`.
- Export `cloudinary` (currently only the storages are exported) or add
  `destroyPromotionImage(publicId)` so the admin route can delete replaced
  images; guard the call with `isCloudinaryConfigured()` and swallow/log
  failures — image cleanup must never block the DB write.

`middleware/upload.js`:

- Add `uploadPromotionImage` (same filter + 5 MB limit) and
  `handlePromotionImageUpload(redirectPath)` reusing `handleImageUpload`.
- `req.file.path` is the Cloudinary secure URL; `req.file.filename` is the
  public id. Persist both. Upload is optional on edit (keep existing image
  when no file is sent). When Cloudinary env is missing, the existing helper
  already flashes the setup message and redirects — no new branch needed.

### 4. Admin CRUD — `routes/admin.js` + `views/admin/promotions/*` (new views)

Routes (all behind the existing admin guard, POST-redirect-GET, flash messages):

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/admin/promotions` | List: thumbnail, title, window, active tag, click count, order |
| GET | `/admin/promotions/new` | Form (create) |
| POST | `/admin/promotions` | `handlePromotionImageUpload("/admin/promotions/new")`, validate, require image, create |
| GET | `/admin/promotions/:id/edit` | Form (edit) |
| POST | `/admin/promotions/:id/edit` | Optional new image, validate, save, destroy replaced public id |
| POST | `/admin/promotions/:id/toggle` | Flip `isActive` |
| POST | `/admin/promotions/:id/delete` | Delete + best-effort Cloudinary destroy |

Views:

- `views/admin/promotions/index.ejs`, `form.ejs` — copy the shell from
  `views/admin/shops/{index,form}.ejs` (`header` → `layout-start` →
  `layout-end`), `enctype="multipart/form-data"`, `type="file" name="image"`,
  `datetime-local` inputs for `startsAt`/`endsAt`, preview of the current image.
- `views/admin/partials/sidebar.ejs` — add a "Promotions" link with
  `activeSection === "promotions"`.
- Reuse `normalizeQuery` and `toHexId` already in `routes/admin.js`; add
  `formatMoney` is not needed here.

### 5. Student landing page — `server.js` + `views/home.ejs` + assets

- In `app.get("/")`, after `featuredItems`: load live promotions for the
  student (`role === "student"` branch only):
  `Promotion.find(activePromotionQuery()).sort({ sortOrder: 1, createdAt: -1 }).limit(8).lean()`.
  Wrap in the existing `try/catch` so a promotion query failure keeps the old
  home page. Pass `promotions` to `res.render`.
- `views/home.ejs`: insert `<%- include("partials/promo-carousel", { promotions }) %>`
  after the hero card; the partial renders nothing when the list is empty.
  Markup: `<section class="promo-carousel" aria-label="Offers">` with a
  scroll-snap track, each slide an `<a>` to `/promotions/<id>/click`
  (target `_blank` + `rel="noopener"` only for absolute links), image with
  `width/height` and `loading="lazy"`, title/subtitle/CTA, and dot buttons.
- `public/js/promo-carousel.js` (new, plain JS, no dependency): dot clicks
  scroll the track, auto-advance optional and disabled under
  `prefers-reduced-motion`; wire from a single `<script defer>` in the partial.
- `public/styles.css`: append `.promo-carousel*` rules using existing glass
  tokens; keep the hero untouched.
- Guest visitors keep the current home page (no promotions), matching the
  student-only `featuredItems` rule.

### 6. Click-tracking endpoint — `routes/promotions.js` (new router)

- `GET /promotions/:id/click`, mounted in `server.js` next to `menuRouter`
  (public, no auth — guests and students both follow the slide).
- Validate `mongoose.isValidObjectId` → 404 for bad/gone ids.
- Re-check liveness server-side with the same query (`_id` + `activePromotionQuery()`);
  a slide scheduled off must not count or redirect. 404 when not live.
- Atomic increment `Promotion.updateOne({ _id, ...liveFilter }, { $inc: { clicks: 1 } })`;
  ignore errors but never redirect to an unvalidated target.
- Redirect `302` to `safePromotionLink(promo.linkUrl)`; never echo the query
  string into the destination.
- Optional impression counter: skip in v1 to avoid a write on every page load;
  the admin list can show `clicks` only.

### 7. Tests — `tests/unit/promotion.test.js` (new)

Same harness as `tests/unit/category-timings.test.js` (Express + MongoMemoryServer
+ `fetch`, injected user):
1. `normalizePromotionInput` accepts/rejects windows and times (IST).
2. `safePromotionLink` blocks `javascript:`/`data:` and off-site input.
3. Admin CRUD: create with stubbed upload, edit, toggle, delete; student role → 403.
4. Upload path: Cloudinary unconfigured → flash + redirect, no document created.
5. Home render shows only live promotions, ordered by `sortOrder`; expired and
   future ones are absent; click link points at `/promotions/<id>/click`.
6. Click endpoint increments once, 302 to the stored link, 404 when inactive/expired.
7. Existing suite untouched — no changes to cart/orders/auth.

## Risks

- **Open redirect** — the click endpoint is the risky part; mitigate with
  `safePromotionLink` plus a test.
- **Image orphan** — replacing/deleting a promotion must destroy the old
  Cloudinary asset best-effort; failure is logged, never fatal.
- **HOME performance** — one indexed query, `limit(8)`, inside the existing
  try/catch; no N+1 (no populate needed).
- **Timezone** — `datetime-local` values are IST; use the existing offset
  helpers, do not use `new Date(value)` directly.
- **Cross-vendor data leak** — promotions are platform-wide, not shop-scoped,
  so no shop-scoping rule applies; only admins can write.

## Task breakdown for the build phase (no code written now)

1. `models/Promotion.js` + `utils/promotions.js` + unit tests.
2. `config/cloudinary.js` + `middleware/upload.js` promotion storage/upload.
3. Admin routes + `views/admin/promotions/*` + sidebar link.
4. `server.js` home query + `views/partials/promo-carousel.ejs` +
   `public/js/promo-carousel.js` + `public/styles.css`.
5. `routes/promotions.js` click endpoint + mount in `server.js`.
6. Tests, `verify --full`, Status/History update.

> Planning only. No application code was modified to produce this plan.
