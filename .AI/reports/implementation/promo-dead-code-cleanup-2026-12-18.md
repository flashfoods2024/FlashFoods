# Promo dead-code cleanup — 2026-12-18

Verdict: **CLEANUP DONE — 0 items removed, 9 items left alone (doubt), 0 tests broken, 0 admin/click-tracking behavior changed**

The promotion-carousel iterations already removed the dead text-slide CSS/markup. A repo-wide audit found no provably-unused CSS selectors, JS functions, EJS locals, or test helpers safe to remove under the conservative rules. No application code was modified.

## Removed items

None.

## Proof of zero usage / audit evidence

### 1. Dead text-slide CSS selectors (nothing in CSS/views/JS; only negative test assertions)

```text
$ grep -rn "promo-slide__\(body\|title\|sub\|cta\|overlay\)" --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=.AI .
./tests/unit/promotion.test.js:400:  assert.doesNotMatch(single, /promo-slide__body|promo-slide__title|promo-slide__sub|promo-slide__cta/);
./tests/unit/promotion.test.js:417:  assert.doesNotMatch(multiple, /promo-slide__body|promo-slide__title|promo-slide__sub|promo-slide__cta/);
./tests/unit/promo-carousel-browser.test.js:230:            hasBody: Boolean(slide.querySelector(".promo-slide__body")),
./tests/unit/promo-carousel-browser.test.js:231:            hasTitle: Boolean(slide.querySelector(".promo-slide__title")),
./tests/unit/promo-carousel-browser.test.js:232:            hasSub: Boolean(slide.querySelector(".promo-slide__sub")),
./tests/unit/promo-carousel-browser.test.js:233:            hasCta: Boolean(slide.querySelector(".promo-slide__cta")),
```

These occurrences are tests asserting absence, not live selectors. No CSS rule exists to remove.

### 2. Superseded dimension / full-bleed rules (none remain)

```text
$ grep -rn "5 / 2\|5/2\|min-height: 170px\|height: 150px\|height: 118px\|min-height: 150px" public/styles.css views --include='*.css' --include='*.ejs'
(no output)
```

```text
$ sed -n '4320,4405p' public/styles.css | grep -n "margin-inline"
51:    margin-inline: auto;
```

Only the live desktop `margin-inline: auto` remains. No negative inline margins, no mobile 5:2 rule, no orphan `@media` promo block.

### 3. `.promo-carousel` rule declarations (no duplicate/conflicting margin rules)

```text
$ grep -n "^\.promo-carousel {\|^  \.promo-carousel {\|^\.promo-slide {\|^  \.promo-slide {\|margin-inline" public/styles.css | tail -20
4327:.promo-carousel {
4345:.promo-slide {
4368:  .promo-carousel {
4370:    margin-inline: auto;
4373:  .promo-slide {
```

### 4. `public/js/promo-carousel.js` — all functions/handlers referenced

```text
setActive: 3
nearestSlide: 2
clearTimer: 6
scheduleNext: 6
goTo: 3
$ grep -n "cta\|button\|title\|subtitle\|promo-slide__body" public/js/promo-carousel.js
(no output)
```

No CTA/button handlers or dead markup references exist in promo JS.

### 5. Promo test helpers — all referenced within their own files

```text
getFreePort: 2
waitForServer: 2
promotionData: 3
newPage: 5
loginAsStudent: 4
assertNoOverflow: 2
request: 15
promotionData: 15
```

No dead helper/fixture found.

### 6. Home EJS local fields actually read

```text
views/partials/promo-carousel.ejs:8:        href="/promotions/<%= promo._id %>/click"
views/partials/promo-carousel.ejs:9:        <% if (/^https?:\/\//i.test(String(promo.linkUrl || ""))) { %>target="_blank" rel="noopener"<% } %>
views/partials/promo-carousel.ejs:13:          src="<%= promo.imageUrl %>"
views/partials/promo-carousel.ejs:14:          alt="<%= promo.title %>"
views/partials/promo-carousel.ejs:29:          aria-label="Slide <%= index + 1 %>: <%= promo.title %>"
```

## Left alone (doubt)

| Item | Location | Why left alone |
|---|---|---|
| `promo.subtitle` | Promotion model / route docs / admin views | Not read on student home, but read by admin form/list and tested; kept per rules. |
| `promo.ctaLabel` | Promotion model / admin form / normalizer / tests | Still edited/validated/tested in admin even though not displayed on home. |
| `promo.sortOrder` | Server home query `.sort()` / admin / model | Used to order promotions and admin list; live behavior. |
| `promo.isActive`, `startsAt`, `endsAt` | `activePromotionQuery()` / admin / model | Scheduling/liveness used by home query and admin CRUD. |
| `promo.clicks` | Model / click route / admin list | Click-tracking counter; must stay. |
| `promo.imagePublicId` | Model / admin delete+replace / cloudinary cleanup | Used by admin image lifecycle; must stay. |
| `promo.createdBy` | Model / admin create | Stored ownership metadata; schema field out of scope. |
| `Promotion.find(...)` full-document fetch | `server.js` home handler | Narrowing projection is a refactor/behavior change, not removal-only; model fields are admin-dependent. |
| `.promo-slide { color; text-decoration }` / `box-shadow` | `public/styles.css` | Selector is live; properties are not dead selectors and removing them would be an unrequested visual change. |

## Kept (admin/click-tracking/tests depend)

- `.promo-carousel`, `.promo-carousel__track`, `.promo-carousel__track::-webkit-scrollbar`, `.promo-carousel__dots`, `.promo-carousel__dot`, `.promo-carousel__dot.is-active`
- `.promo-slide`, `.promo-slide__img`
- Scoped `"Partnered with"` heading rules (`section[aria-label="Partnered with"] .section-head` / `.express-title`)
- Desktop `.promo-carousel { max-width: 900px; margin-inline: auto; }` and `.promo-slide { max-height: 300px; }`
- `public/js/promo-carousel.js` full dot/scroll-snap/auto-rotate/reduced-motion logic
- `models/Promotion.js`, `routes/promotions.js` click tracking, `routes/admin.js` CRUD, `views/admin/promotions/*`, `config/cloudinary.js` promotion storage
- All existing promotion tests and browser tests (including the newly added single-promotion no-dots test)
