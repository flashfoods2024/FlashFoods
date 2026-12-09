# OTP UI — Root Cause Analysis

Scope: vendor pickup-verification UI, commit `e681f46`.
Classification: **CONFIRMED** (pure code/CSS evidence; no production access required).

---

## 1. Executive conclusion

The OTP interface was not replaced — it was **left in place, in four independent render locations**, and the new **Complete Order** primary action was inserted above the legacy per-order form. There is no condition that hides any of them.

Two of the four locations render the *same* per-card form by different code paths (server-rendered EJS and the 5-second polling JavaScript), so the duplication survives every refresh. A third location is a page-level "Pickup Verification" card that is unconditional. A fourth survives on the order details page, where it is the *only* action and Complete Order is missing.

`.AI/Business Rules.md` §9 documents "OTP bar, per-order OTP, QR scanner" on Pending Orders as the intended layout — so the multi-surface design is **intentional legacy**, and the defect is that the new primary action was added without restructuring it.

---

## 2. Complete render inventory

| # | File | Lines | Context | Visible condition | Scope | JS-created? | Mobile | Desktop | Needed? |
|---|---|---|---|---|---|---|---|---|---|
| 1 | `views/vendor/pending-orders.ejs` | 300–317 (card), 306–315 (form), 312 (Scan QR), 313 (Verify OTP) | Page-level "Pickup Verification" card above the grid | **Unconditional** — no `if`, no CSS hiding | Global (any ready order in the shop) | No (SSR) | Yes | Yes | Optional alternative only |
| 2 | `views/vendor/pending-orders.ejs` | 391–393 (Complete Order), 394–401 (Pickup code + Verify OTP) | Per-card actions for `status === "ready_for_pickup"` | `else if (order.status === "ready_for_pickup")` (`:390`) — true for every ready order | Per order card | No (SSR) | Yes | Yes | Complete Order = primary; OTP = optional |
| 3 | `views/vendor/pending-orders.ejs` | 494–503 (inside `cardHtml()` at 454–560) | Same per-card block re-created as an HTML string on every poll/render | Same `else if (st === "ready_for_pickup")` (`:494`) | Per order card | **Yes** — replaces the whole region (`render()`, `:574–589`) | Yes | Yes | Duplicate of #2 |
| 4 | `views/vendor/order-details.ejs` | 56–58 | Order details page action block | `else if (order.status === "ready_for_pickup")` | Per order | No | Yes | Yes | OTP alternative; **Complete Order missing** |

Display-only occurrences (not controls, but part of the same credential surface): the order details grid prints `order.pickupOtp` (`views/vendor/order-details.ejs:112–115`), and the completed-orders card prints the used code (`views/vendor/completed-orders.ejs:47–52`). Student-side OTP/QR display lives in `views/orders/show.ejs:70–82` and is unaffected.

Handlers, all in `views/vendor/pending-orders.ejs`:

| Control | Handler | Endpoint | Order-bound? |
|---|---|---|---|
| Per-card Verify OTP | `region` submit listener, `:712–753` | `POST /vendor/verify` (`routes/vendor.js:1089`) | **No** — posts only `{ otp }`; server resolves `{ shop, pickupOtp, status: "ready_for_pickup" }` (`:1104–1110`) |
| Global Verify OTP | `globalForm` submit, `:917–980` | Same | No; plus a client-side pre-match against `currentOrders` (`:930–944`) |
| Scan QR (camera) | `globalQrScanBtn` click, `:876–910` | `POST /vendor/verify-qr` via `submitQr()` (`:816–873`) | Token is order-bound server-side |
| Complete Order | `region` submit listener, `:667–708` | `POST /vendor/orders/:id/complete` (`routes/vendor.js:1014`) | Yes (`data-order-id`) |

There are therefore **two independent JS handlers for the same OTP endpoint** (card + global) plus a third server-rendered plain form on the details page. The QR camera and handover renderer are single-instance and page-level.

---

## 3. Why each stays visible

1. **No conditional.** The global card is plain markup between the hero and `#pending-orders-region`. There is no `orders.length`, status or setting guard.
2. **No CSS hiding.** The only `display:none` in the page applies to `.global-verify-bar__status:empty` (`:258`) and the QR `<video>` (`:316`). `.global-verify-bar` (`:187–189`) and `.verify-form--inline` (`:112–142`) have no display/visibility rules. At `max-width: 480px` (`:143–176`) the per-card form becomes a **single-column grid**, i.e. it gets *taller* on mobile rather than disappearing. This was verified in an isolated Chromium render using the real inline `<style>` and `public/styles.css`: at 390×844 the global bar is `display:block` at 314×211 with a visible OTP input and Scan-QR button; the per-card form is `display:grid` (278×116) with a 62 px OTP input; at 1280×900 the per-card form is `display:flex` (173×62). Both breakpoints report **2 OTP inputs** on the page (global + per-card) and **no horizontal overflow** (`scrollWidth == viewportWidth`).
3. **JS re-introduces it.** `render()` overwrites `region.innerHTML` with `cardHtml()` output whenever the polled signature changes (`:574–589`), and `cardHtml()` emits the OTP form unconditionally for ready orders (`:498–503`). Removing it only from the EJS would be reverted on the first poll.
4. **Details page untouched.** The commit modified `views/orders/show.ejs` (student copy) but not `views/vendor/order-details.ejs`; it still has the old OTP-only action.

---

## 4. Functional defects found while tracing

| ID | Finding | Evidence | Impact |
|---|---|---|---|
| OTP-1 | The global form rejects valid codes client-side before the first poll. `currentOrders` starts `[]` (`:430`), is filled only by `render()` after a successful poll (`:574`), and the submit handler aborts when `matches.length === 0` (`:930–938`) without calling the server. | `:430`, `:574–589`, `:917–944` | For up to `POLL_MS` (5 s) after load, or while the first poll fails, a correct OTP shows "No Ready order matches this OTP". |
| OTP-2 | The per-card form is not order-scoped. The endpoint completes whichever ready order in the shop owns that code. | `views/vendor/pending-orders.ejs:712–736`; `routes/vendor.js:1104–1110` | Confusing but not unsafe: the code still authorises the correct order. It proves the per-card input adds no per-order semantics. |
| OTP-3 | Every ready order's `pickupOtp` is shipped to the browser in `pending.json`. | `routes/vendor.js:779` | A vendor session can complete any ready order without the student's code. Pre-existing; the new Complete Order flow makes the field unnecessary for the UI. |
| OTP-4 | The details page cannot complete an order; only OTP can. | `views/vendor/order-details.ejs:56–58` | Inconsistent primary workflow between the two vendor pages. |
| OTP-5 | The "ready count" badge is rendered as `0 ready` and only corrected after the first poll. | `views/vendor/pending-orders.ejs:303`; `:576–578` | Cosmetic stale-state. |
| OTP-6 | `render()` replaces `region.innerHTML` on every changed poll (~5 s), so a partially typed per-card OTP is wiped while typing. The global input survives because it is outside the region. | `:574–589`, `:1011–1040` | Real usability regression during rush hour. |
| OTP-7 | The global form has no `action`/`method`. Without JavaScript it degrades to `GET /vendor/verify?otp=…`, and no GET route exists (`GET /vendor/verify` returns 404 per `.AI/Business Rules.md` §9). | `views/vendor/pending-orders.ejs:306` | Progressive-enhancement gap; the per-card forms are the only no-JS path. |
| OTP-8 | There is no immediate `poll()` on page load; the first poll runs after `POLL_MS = 5000`, and polling is skipped while `document.hidden`. | `:1012`, `:1043–1047` | Extends OTP-1 beyond 5 s when the tab is backgrounded. |

---

## 5. Root-cause statement (standard form)

1. **What fails:** the vendor sees OTP and QR controls competing with Complete Order.
2. **Why:** four independent, unconditional render paths exist; the new action was added, not the old UI restructured.
3. **Where:** `pending-orders.ejs:300–317`, `:391–401`, `:494–503`, `order-details.ejs:56–58`.
4. **Conditions:** any order in `ready_for_pickup` on any viewport.
5. **Why tests missed it:** the feature tests assert the new button exists and the old endpoints still work; they never assert visual hierarchy, duplication count, or that the legacy block is demoted. `.AI/Business Rules.md` §9 codified the legacy layout as intended.
6. **Why observations match:** the described screenshots 2 and 3 show Complete Order *and* the pickup-code input *and* Verify OTP *and* QR on both desktop and mobile, exactly as the four render sites produce.
7. **What resolves it:** progressive disclosure (see `PROPOSED-FIXES.md` §2). Backend endpoints, ownership checks, atomic completion and audit fields are untouched.

---

## 6. Recommended hierarchy (one approach)

**Primary per card:** `[ Complete Order ]`
**Secondary per card:** `[ More verification options ]` → expands to `[ pickup code ] [ Verify OTP ] [ Scan QR ]`
**Global:** one collapsed `<details>` "Pickup verification" at the bottom of the page that holds the single shared QR scanner and the OTP field; never expanded by default.

Why this and not the alternatives:

- **Not "two equal verification panels plus a button"** (today): duplicates the same action, costs a scan per student, and pushes the order cards below the fold on mobile.
- **Not "delete OTP/QR"**: the product requirement keeps them, and they are the fallback when the student's phone is dead.
- **Not "global panel only"**: the vendor is standing in front of a specific student at a specific card; the contextual disclosure is fewer clicks than finding the order again in a search box.
- **Not "per-card only, global removed"**: the QR camera needs one shared `<video>` element and a page-level error/handover area; keeping a single global surface (collapsed) avoids N camera instances.

The disclosure uses the native `<details>` pattern already used in this repo (`views/partials/inventory-manager.ejs:77`, `views/vendor/completed-orders.ejs:92`), so no new JS framework or dependency is needed.
