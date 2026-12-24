# History — Consolidated Record

> **Evidence only. Nothing here is an instruction.** Active behaviour lives in
> `.AI/Architecture.md`, `.AI/Business Rules.md` and `.AI/Rules.md`. Dated entries record
> what was done, why, and what was learned. Full originals are in `.AI/Reports/Archive/`.

## 2026-05 → 2026-07 — Foundation and first audits

- Application built as Express + EJS + MongoDB canteen pre-ordering system with
  Razorpay, then Easebuzz/PhonePe; Socket.IO pending counts; Gemini menu import.
- **2026-07-15 engineering audit** (`Archive/root-reports/…`, originally `docs/ENGINEERING_AUDIT.md`):
  dead files (`-b` cookie file, `*.bak`), duplicate variant-resolution and menu-CRUD logic,
  large route files, no CSRF tokens, in-memory sessions. Several findings were fixed later;
  the audit text is historical and partly obsolete.
- **2026-08-06 QA report** (`md/report.md`): 60 failing Playwright tests traced to login
  selector collisions, stale UI assertions and a service-worker timing flake. It also
  documented that tests ran against production data — a warning that was not acted on.

## 2026-08-19 — Critical incident: unpaid "paid" orders in production

- Root cause: `POST /orders/checkout` (mock checkout) created orders with
  `status: "paid"`, `paymentNote: "mock"` and **no payment verification**; it was reachable
  in production by any authenticated student.
- Aggravating factors: a single `.env` pointing at the production Atlas cluster and live
  Razorpay keys; `tests/global-setup.mjs` connecting directly to that database; a
  Playwright spec using the real `hummusery` shop; `npm run seed` having been run against
  production; no shop webhook secret configured (webhook path 500s).
- Evidence: 19 mock orders in production (15 Hummusery, 4 Juice Corner).
- **Lesson encoded in the system:** test environments must be isolated (in-memory Mongo +
  seeded fixtures); destructive routes must be environment-gated; never run `npm run seed`
  or the default Playwright config against shared data.
- Later mitigation: mock checkout is now gated to the `testing` shop slug (403 otherwise).

## 2026-09-19 — Stage 0 security hardening (PASS)

- Scope: Razorpay-only gateway; auth, refunds, OTP, sessions, order transitions.
- Fixed: open redirect on `/cart/add` (`safeRedirect()`); webhook dedup race by moving
  `webhookEventId: { $ne: … }` into the atomic precondition.
- Verified sound without changes: raw-body constant-time webhook signature with fail-closed
  secret; gateway re-fetch and exact-paise capture check before `paid`; atomic refund
  single-flight on `amountChargedPaise`; OTP expiry-before-completion and atomic
  `ready_for_pickup` precondition; atomic vendor transitions; session anti-fixation.
- Carried forward (not blockers for Razorpay-only): login rate limiting, Socket.IO auth,
  MemoryStore sessions, Easebuzz path, analytics-cache dead code.

## 2026-09-20 — Stage 1 features F01–F07 (PASS)

| ID | Feature | Note |
|---|---|---|
| F01 | Student profile | approved-field editing only |
| F02 | Vendor profile + analytics | Today/Week/Month/Custom, shop isolation |
| F03 | Shop open/close hours | overnight windows, boundary handling |
| F04 | Pickup slots | atomic capacity (10 concurrent vs 3 → 3 succeed) |
| F05 | Vendor discounts | server-authoritative, food-only, single rounding |
| F06 | FCM migration | per-vendor tokens, hijack 409, pruning |
| F06.5 | Student order-ready push | only on `accepted → ready_for_pickup` |
| F07 | QR pickup | vendor scans student QR; OTP backup; `completed` terminal |

## 2026-09-24 — QA and regression passes

- QA verdict PASS (68/68 live checks); regression re-check of the QR shop-segment bug,
  content-negotiation bug and F07 invariants.
- Known gap recorded: Playwright fixture vendor missing from the DB blocked the shared suite.

## 2026-10-07 — F08 student portal UI standardization (mobile only)

- Applied the Student Home visual language to shops, menu, cart, orders, profile, login,
  signup at ≤767 px; desktop frozen; new `.portal-*` classes and `student-bottomnav.ejs`.
- Lesson: keep throwaway browser scripts outside the repo (`nodemon` watches `temp/`).

## 2026-10-29 — Documentation consolidation and cleanup

- `docs/` pruned and rewritten; `TECH_DEBT.md` merged the 2026-07-15 audit; `TESTING.md`
  rewritten (24 unit files, 13 Playwright specs); `STATUS.md` reduced to a dated snapshot;
  `SYSTEM_MAP.md` corrected against the real tree; empty `docs/pilot bugs.md` removed.
- Route/React migration reports merged into `md/MIGRATION_ASSESSMENT.md`; the React/V2
  migration was assessed and **never executed**.
- Scratch cleanup (~73 MB) completed; `graphify-out/` was cleared during that cleanup.

## 2026-10-29 — F09 Phase 1 baseline (navigation)

- Measured full-document navigation: 536.6 ms mean click→load; server handling 29.3 ms,
  EJS render 11.0 ms; navbar blinking fix verified intact (opacity 1 throughout).
- No persistent shell, DOM navigation controller or fragment response was implemented.
  Phases 2–6 remain pending and dependency-locked. Plan preserved in
  `.AI/Reports/Archive/ai/goal.md` and `roadmap.md`.

## 2026-10-30 → 2026-11-01 — Custom billing template system (F10–F16)

- **F10**: `pdf-lib` + `@pdf-lib/fontkit` + local `pdfjs-dist`; Roboto (licence shipped);
  private `storage/` (gitignored); `InvoiceTemplate`/`Invoice`/`InvoiceCounter`; 10 MB PDF
  upload with signature/parse/encryption/page gates; PDF.js preview + coordinate mapping;
  atomic shop-scoped numbering; idempotent issuance on both OTP and QR completion;
  student/vendor download; default order bill preserved when no template is active.
- Defects fixed during verification (selection): async `latestVersion()`, right-aligned
  `maxWidth`, preview invalidated on identical re-save, missing issuance wiring, `NaN`
  lineHeight, null `#billing-activate` binding, continuation page off-by-one, field-level
  overflow diagnostics, legacy 24 pt right-margin widths, wrapped text overlapping rows.
- **F11/F12-era hardening** (same system): named reasons instead of a collapsed
  `no_active_template`, invoice file verification (size/`%PDF-`/SHA-256), `?download=1`,
  structured PII-free storage logging, `BILLING_STORAGE_DIR` warnings.
- **F13 (2026-10-31)**: production symptoms A/B separated; diagnosis tool
  `scripts/diagnose-production-billing.mjs` added. Production root cause **not proven**
  (no access). No deploy, no production mutation.
- **F14**: amount-in-words suffix dedupe and singular/plural, item serial numbers, persisted
  parcel charge reconciliation on dine-in, tax neutrality audit.
- **F15**: vendor "Reset Template" — archived revisions, guarded directory sweeps, invoice
  records and numbers untouched.
- **F16**: measured header positions (`utils/invoice/header-measure.js`) so generated
  columns align with the template's static headings.
- **F17 (2026-11-01)**: investigation of the manual item-table/column builder. Findings
  documented; implementation not started. **F19**: editor functionality audit, documented.

## 2026-11-03 — Graphify knowledge graph + AI context

- Built with graphify 0.9.86 over a curated corpus (238 files: 209 code, 29 docs); EJS
  views added semantically because there is no EJS AST extractor.
- Result: 1,275 nodes · 3,354 links · 68 communities · 98% extracted / 2% inferred ·
  0 broken links · 15 workflows (A–O) · commit `7ce7d00`.
- Produced `docs/AI_CONTEXT.md` (2,501 words) and `docs/AI_CONTEXT_INDEX.md` (288 words).
- **2026-11-03**: repository transformed into the `.AI/` + `Build/` system; the two context
  documents moved to `.AI/Graphify/`. Graph was **not** rebuilt during that transformation.

## 2026-11-04 — Inventory reservation accounting recovery

- Recovered the uncommitted inventory implementation: reservation snapshots on orders,
  atomic stock guards, pickup consumption, cancellation/payment/expiry release, vendor
  autosave and Socket.IO menu availability updates.
- A read-only audit of the configured remote database found `Badam Milk` with on-hand 2 and
  reserved 2. Both units belong to one order already marked `completed` with OTP pickup;
  the order reservation is still `reserved` and has no `consumedAt`. No stale pending-payment
  or paid holds were found.
- Root cause: the completed-order path that processed this record did not consume its
  inventory reservation. The recovered source routes both QR and OTP completion through
  `completeOrderWithInventory`, which atomically consumes the reservation; the focused
  inventory suite and full unit suite pass.
- No remote data was changed. Because the item was edited after completion, reconciliation
  remains an operator-reviewed plan in `Build/Findings.md`, not an automatic repair.

## 2026-11-04 — Direct-stock inventory migration

- Replaced active reservation accounting with direct `MenuItem.inventoryStock`: configured
  stock is the current purchasable quantity and legacy `inventoryReserved`/`inventoryReservation`
  data is retained only for audit.
- Added the `Order.inventoryDeduction` ledger. Verified payment/mock confirmation atomically
  deducts stock once; cancellation and paid-order adjustment restore only ledgered quantities;
  pickup completion no longer changes stock.
- Pending/failed payments and expiry no longer hold or release inventory. Razorpay and PhonePe
  attempt refunds when captured payment loses the stock race; Easebuzz is recorded for manual
  reconciliation because its refund flow is unsupported.
- Updated the compact vendor menu card, autosave behavior, student availability and Socket.IO
  snapshots/broadcasts to use direct quantity.
- No production data was changed. Focused inventory tests pass 22/22 and the full unit suite
  passes 422/422; final Graphify update is performed once after documentation is complete.

## 2026-11-04 — Menu food-type classification wired to the vendor forms

- `MenuItem.foodType` (`veg|non-veg|egg|unknown`) and the shared filter chips already existed,
  but the vendor/admin menu forms never collected the field, so every vendor-created item
  stayed `unknown` and was invisible to the Veg/Egg/Non-Veg chips.
- Added `utils/food-type.js` as the single taxonomy (values, labels, options, parsing); the model
  enum now imports it. Vendor and admin create/edit handlers validate and persist the value;
  PATCH writes it only when the field is present, and invalid values are rejected server-side.
  `serializeMenuItem` now exposes `foodType`/`foodTypeLabel` for in-place card updates.
- Add and Edit use a pill radio group matching the existing chip language; the menu card shows
  the saved classification. No second filter implementation was added — the existing chips in
  `views/partials/menu-table.ejs` already read the canonical field.
- Verified with 17 focused tests (including Chromium flows on `/vendor/menu` and the student
  storefront) and 481/481 unit tests. The browser test exposed a CSS specificity bug where
  `.vmc-edit-grid label input` stretched the visually hidden radio across the pill; the hidden
  input is now 1px and `pointer-events: none` under a two-class selector.

## 2026-11-05 — "Both" (Veg & Non-Veg) classification

- Extended the canonical taxonomy with `both`, labelled **Both**, for items sold in vegetarian
  and non-vegetarian variants. The model enum, `serializeMenuItem`, both forms and the vendor
  card inherit it from `utils/food-type.js`; the option carries a tooltip explaining the meaning.
- Added a fourth filter chip and matched it by exact value in `public/js/menu-table.js`, so Both
  is never folded into Veg or Non-Veg. Student badges render `Both` with its own violet style.
- Confirmed by 22 focused tests (add/edit persistence, preselect, filter independence, search
  composition, legacy records, ownership, in-session Veg → Egg → Both browser flow) and 486/486
  unit tests. No migration: existing values and unclassified records are untouched.

## 2026-11-05 — Menu import “Import All”

- Added a secondary **Import All (N)** action beside Import Ready on the extracted-items preview.
  The confirm route now supports `importMode=all`: every submitted row is written, including
  low-confidence, missing-food-type, unpriced and duplicate-flagged rows, and the response is a
  server-computed summary page instead of a flash message.
- Safety choices: an unpriced row is stored with price 0 and `available`/`manualAvailable` false
  (never a free purchasable item); absent/unknown food type stays `unknown`; duplicates are
  imported side by side without merging or overwriting; unnamed rows are reported as failures.
  Every extracted row in the session is accounted for in the summary.
- Hardening found during investigation: the confirm route never checked that the staged session
  belonged to the target shop, and had no double-submit protection. Added a shop-binding check
  and a synchronous single-flight claim with per-row progress, so a retry skips already written
  rows and a repeated submit cannot insert twice.
- Verified with 11 focused tests (including the Playwright confirmation accept/cancel flow) and
  497/497 unit tests. Import Ready keeps its historical rule (name + positive price).

## 2026-11-05 — Legacy Verify Pickup page removed

- Deleted the dedicated `GET /vendor/verify` page route and `views/vendor/verify.ejs`. The
  verification UI already existed on Pending Orders: global OTP bar, per-ready-order OTP
  form and the `BarcodeDetector` QR scanner with handover card.
- Removed the Verify pickup entry from `views/partials/vendor-nav.ejs` and the vendor
  shortcut on `views/home.ejs`. Unmatched `GET /vendor/verify` now returns Express's default
  404; no redirect alias was kept.
- Backend completion endpoints are untouched (`POST /vendor/verify`,
  `POST /vendor/verify-qr`): OTP/QR validation, shop ownership, atomic completion,
  inventory, invoice, Socket.IO and FCM behaviour stay the same. Their HTML fallbacks now
  flash and redirect to `/vendor/orders/pending` instead of rendering the deleted view.
- Shared assets kept: `.verify-form` CSS and `utils/qr-pickup.js` / `utils/otp.js`.
- Verified with focused unit suites (legacy 404, Pending Orders QR/OTP UI, OTP/QR success,
  invalid/replay/ownership) and the isolated vendor-profile Playwright suite.

## 2026-11-05 — Compact Discount & Parcel Packaging cards

- Replaced the tall `.card` + separate toggle rows for the vendor Discount and Parcel
  Packaging settings with a shared compact `.shop-settings-card` treatment in
  `views/partials/menu-manager.ejs`: cream background, subtle orange border, 14 px radius,
  36 px peach icon square, title/description + right-aligned native toggle, divider,
  desktop input/hint row, compact save button, and a peach "How it works" panel for parcel.
- Toggle is a styled native checkbox (orange on, grey off) — no new JS. Discount keeps the
  existing `enabled`/`percent` fields; parcel keeps `parcelChargeEnabled`/`parcelCharge`.
- No endpoint, schema, validation, CSRF or pricing change. The parcel card is shared with
  the admin menu page through the same partial.
- Verified at 320/360/375/390/414/768/1280: no horizontal overflow, aligned headers,
  stacked mobile controls, desktop shared row; toggle/percent/charge save + reload and
  invalid-discount rejection exercised in a browser. Added 4 focused unit tests (501 pass).

## 2026-11-05 — Global mobile shell

- The mobile portal presentation is now applied **globally** to every student portal route (`/`, `/shops`, `/shops/*`, `/orders`, `/cart`, `/profile`), not just the Home page.
- `header.ejs` now adds the `student-mobile-shell` body class on all student routes (mirroring the footer's `_isStudentPortalPath` guard). CSS in `public/styles.css` and `public/js/student-glass.js` are re-scoped from `.student-home-page` to `.student-mobile-shell`, so the same mobile presentation (stacked hero, two-up dish grid, single-column Why cards, 35% glass cards, photographic backdrop, floating four-item bottom nav with Liquid Glass, profile avatar header, no desktop nav links) is the only presentation at 320→1920 across all student portal pages.
- Verified with an isolated Playwright harness: 642 assertions pass at 320/375/390/414/766/1024/1280/1440/1920 across all five routes, identical chrome at every width. No desktop nav, no horizontal overflow, no new dependencies, no business-logic or schema changes.

## 2026-11-07 — Google authentication + Google-only student registration

- Student login now offers Google alongside the unchanged email/password form. Registration
  is Google-only: verified Google identity → 10-digit mobile → 6-digit code emailed to the
  verified Google address → account created with the server-assigned `student` role.
- `POST /signup` (the previous public manual registration) is closed and creates nothing.
  Admin-created students/vendors still use `routes/admin.js` unchanged.
- Google identity is stored as `User.googleId` (Google `sub`, unique sparse index) instead of
  email. A first sign-in links an existing password student with an atomic conditional
  update; name, phone, role, password hash, cart and orders are untouched. A different
  existing link is never replaced, duplicate-key races are handled, and vendor/admin accounts
  are refused rather than linked or converted. `passwordHash` is required only when
  `googleId` is absent.
- Verification uses `google-auth-library` (JWKS signature, audience, issuer, expiry) plus
  explicit issuer/expiry and `email_verified === true` assertions; OAuth uses state + PKCE
  with a configured redirect URI. OTPs are 6-digit CSPRNG values stored only as an
  HMAC-SHA256 hash bound to purpose + email, with 10-minute expiry, 5 attempts, 5 sends and a
  60-second resend cooldown enforced atomically; a verified code is consumed once.
- Session ids rotate on Google login and on registration; temporary OAuth/registration state
  is deleted. No migration was run: the new model/indexes are additive and no user document
  was rewritten.
- Verified with 39 focused tests (`tests/unit/google-auth.test.js`) and the full suite
  (530/540). Ten browser checks in `student-vendor-contact` and `vendor-completed-orders`
  fail identically in a clean worktree at `5b220db`, so they predate this change. Live Google
  OAuth and Resend delivery were not exercised — no credentials were used.
- Lesson: closing a UI is not closing a registration path; the public `POST /signup`
  endpoint had to be removed, not hidden.

## Lessons that still bind

1. Test isolation is a security control, not hygiene (2026-08-19).
2. Fail closed on missing webhook secrets and unverifiable payment amounts.
3. Atomic conditional updates for every status/capacity/refund transition.
4. Issued invoices are immutable; corrections are new documents.
5. Do not rebuild what F07/F10–F16 already shipped — extend it.
6. Documentation drifts faster than code; verify before acting.

## 2026-11-07 — Item prep priority, global fallback, student descriptions

- Added `utils/prep-time.js`: effective item prep = the item's own `prepTimeMinutes`
  when set, else `Shop.pickupSlots.durationMinutes` (default 15); order prep = MAX across
  order lines. Explicit null/undefined checks; malformed and legacy values fall back.
- `utils/pickup-slots.js` slot generation, resolution and availability accept the order's
  prep as the lead while keeping `durationMinutes` as the slot width. Free-form pickup
  (slots disabled) enforces the same lead; capacity/window/hours logic is unchanged.
- All four checkout paths compute the lead from DB-built order lines; the cart slot list
  and free-form pickup options use the same value. Client-submitted prep is ignored.
- Student menu renders the stored `MenuItem.description` (blank omitted) and `~N min prep`
  only when the item has its own prep time.
- Verified: `tests/unit/item-prep-time.test.js` 20/20; affected suites 173/173; full
  `npm test` 560 tests, 550 pass, 10 pre-existing failures. No schema change or migration.

## 2026-11-07 — Local Google OAuth configuration restored

- The local listener was a nodemon child started before the Google credentials were added to
  `.env`; `dotenv.config()` runs once at startup (`server.js:42`), so the process kept the
  unconfigured state and `/auth/google/{register,login}` redirected back with the “not
  configured” flash. A fresh process reported `configured=true`.
- A fresh load still resolved the callback from the production `APP_URL`. Added the explicit
  local `GOOGLE_OAUTH_REDIRECT_URI=http://localhost:3000/auth/google/callback` to `.env` and
  restarted, leaving `APP_URL` and all credentials untouched.
- Operational rule: after editing `.env`, restart the app. Nodemon does not reliably reload
  `.env`; a child can outlive the edit and keep serving stale configuration.

## 2026-11-10 — "Local frontend + Render backend" Google auth failure investigated

- Reported: Google auth worked only while `npm run dev` was running locally; with it stopped the
  flow failed. The brief assumed a localhost frontend talking to a Render backend.
- Proven from source: there is no frontend/backend split. `API_BASE_URL`/`VITE_*` do not exist,
  auth is `<a>`/`<form>` + server redirects, no CORS middleware, no proxy. Pages, `/auth/google/*`,
  callback and the in-memory session are all served by whichever process answers the origin.
- Proven from the local `.env` and the flow: `GOOGLE_OAUTH_REDIRECT_URI` is
  `http://localhost:3000/auth/google/callback`, so the authorization code returns to the local
  process; a callback delivered to a second process is rejected (`302 /login`, state not found).
- Proven from the live deployment (read-only): `https://flashfoods.in/version.json` reports build
  `5b220db` (commit `5b220db`), the revision **before** `ea01b19 google auth added`.
  `https://flashfoods.in/auth/google/login` returns 404 and its `/login` page has no Google button.
  Render therefore never had the feature; the "backend" was never in the browser's path.
- Root cause: the Google-auth code exists only in the local checkout (and on `origin/main`), and
  the local process serves the whole flow end to end. Stopping it leaves no server on `localhost:3000`
  (`ECONNREFUSED`) and nothing on Render to fall back to.
- Correction (code, minimal): in production, `authRouter` now refuses to start OAuth when the
  configured callback is not the HTTPS origin of `APP_URL` (`googleRedirectUriProblem`); development
  keeps the documented localhost callback. Deployment itself (deploy `ea01b19`, Render env, Google
  Cloud redirect URI) was not performed — no commit, push or deploy was authorized.
- Lesson: a local `.env` callback override makes the whole handshake local; never infer a
  frontend/backend split from the way a feature behaves — read the build identity the server reports.

## 2026-11-10 — Production audit: the deployed build caught up, the callback did not

- Re-checked the live service the same day: `/version.json` now reports
  `commit ea01b1998447f6b0e1ffb2d5fa8c27ae096ceee6`, built `2026-11-09T20:51Z` — Render is on
  `ea01b19`, matching `origin/main` and local `HEAD`. The earlier `5b220db`/404 finding is
  superseded; a deployment happened between audits.
- `/login` and `/signup` now render the Google buttons, and `/auth/google/{login,register}`
  return 302 to `accounts.google.com` with S256 PKCE — but the `redirect_uri` handed to Google
  is `http://localhost:3000/auth/google/callback`. `GOOGLE_OAUTH_REDIRECT_URI` wins over
  `APP_URL` in `resolveGoogleRedirectUri`, so the local value appears to have been copied into
  Render's environment; the two cannot be distinguished remotely.
- Consequence: Google delivers every authorization code to a developer machine. With the local
  server stopped the browser gets connection refused; with it running, that process has no
  matching state/session and redirects to `/login`. The uncommitted
  `googleRedirectUriProblem` guard is not in the deployed build, which is why the flow starts
  at all; once deployed it will refuse this configuration instead.
- Callback route confirmed live and one-shot: `/auth/google/callback` with a bogus state → 302
  `/login`. `/api/auth/me` → 401. `/shops` → 200 (Atlas reachable). Cookie remains
  `HttpOnly; Secure; SameSite=Lax`. No secrets or tokens were recorded; Render env is not
  remotely readable, so `GOOGLE_CLIENT_SECRET`, `OTP_SECRET` and `RESEND_API_KEY` stay unverified.
- Lesson: a rendered Google button and a 302 prove the code is deployed, not that the
  deployment is configured. Check the `Location` header's `redirect_uri`, and verify
  `/version.json` before believing either a build report or a stale audit.

## 2026-11-13 — Order UI and menu-ordering regressions repaired

- `5b220db`'s student-portal CSS rewrite deleted shared order-card/contact/toolbar rules.
  The result was vendor search counters that updated while every card stayed visible, 22px
  phone links, an 18px overflow at 320px, and unstyled order cards/toolbars. Restored only
  the missing component rules and the `[hidden]` guards; the rewrite itself was preserved.
- `d92ce4f`'s live menu sorter keyed rows by the post-partition `data-index`, so a restocked
  item could be appended after alphabetically later items. The server now records a
  pre-partition `menuOrder`, rendered as `data-menu-order`, and the client sorts by it.
- The student `?as=student` browser harness did not populate `res.locals.currentUser`, which
  hid the desktop search bar in test 494. This was a harness defect, not a product failure;
  the test now resolves the same session student for view locals.
- Verification: full unit suite 599/599; vendor completed orders 17/17; student/contact 9/9;
  menu availability 10/10; related inventory/menu/prep/cart 90/90. No commit or deploy.
- Lesson: a CSS rewrite must be diffed against every class still emitted by templates; an
  append-only UI block can contain the only rule that makes an unrelated `hidden` attribute
  work.

## 2026-11-13 — Documentation cleanup (documentation-only task)

- Performed comprehensive cleanup and organization of Markdown (`.md`) documentation
  across the FlashFoods repository following the AI Orchestrator-guided workflow.
- Classified all 91+ markdown files into categories: permanent project knowledge
  (`/.AI/`), current project status (`.AI/Status.md`), historical records
  (`.AI/History.md`, `Build/Reports/`, `.AI/Reports/Archive/`), temporary task
  documentation (`Build/`), and implementation/diagnostic reports.
- Verified all 599 unit tests continue passing with zero regressions after
  documentation changes (source code was not modified).
- Confirmed the vendor order-details page (`views/vendor/order-details.ejs`) has
  always been display-only by design; action controls reside on the Pending Orders
  page, consistent with the committed HEAD behavior.
- Razorpay integration and all payment gateway sections remain utterly untouched.
- Preserved all historical information: no original reports or historical records
  were deleted or overwritten. `Build/Reports/` files retained as task artifacts.
- Updated `Build/Task Tracker.md` to reflect task completion.
- Record: documentation reorganization did not alter any runtime behaviour, API
  contracts, or data schemas. All institutional memory retained in `.AI/` and
  `Build/Reports/` archives.

**Categories established:**
- `.AI/Architecture.md`, `.AI/Rules.md`, `.AI/Business Rules.md`, `.AI/Security.md`,
  `.AI/Testing.md`, `.AI/Orchestrator.md`, `.AI/Status.md`, `.AI/History.md`,
  `.AI/Reference/` — permanent project knowledge, retained indefinitely
- `.AI/Status.md` — authoritative current state snapshot (2026-11-13)
- `.AI/History.md` — chronological record of important project events
- `Build/Goal.md`, `Build/Task Tracker.md`, `Build/Implementation Plan.md`,
  `Build/Decision Log.md`, `Build/Test Plan.md` — task-specific working documents
- `Build/Reports/FLASHFOODS_*.md` (12 files) — implementation and diagnostic reports,
  preserved as historical records with unique information
- `.AI/Reports/Archive/` — billing template archives and prior work documentation

**No source code, test files, payment integrations, CSS, or EJS templates were modified.**

## 2026-11-14 — Payment reliability: captured payments can no longer be lost

**Trigger.** A ₹88 Razorpay payment (Paytm, iPhone, slow link) was captured on 2026-11-13
while the order stayed `pending_payment`; the vendor never saw it and the operator refunded
manually. Read-only root cause: `Build/Reports/FLASHFOODS_PAYMENT_FAILURE_ROOT_CAUSE_AUDIT.md`.
Cause: the only configured confirmation channel was the browser `POST /verify-payment` (no
webhook was registered), that single unguarded `fetch` did not complete, and nothing server-side
reconciled; the 60-minute sweep then cancelled the order on age alone and a later
`payment.captured` would have been swallowed without a refund.

**What changed.**
- `utils/payment-confirmation.js` — one idempotent confirmation service used by the browser
  route, the webhook and reconciliation. Verifies captured status, order id, currency and exact
  paise; confirms through `confirmOrderWithInventory`; notifies the vendor only after the
  database commit. Adds late-capture handling: recover (reopen → re-reserve pickup slot →
  confirm) when the pickup time is at most 30 minutes past and stock/capacity allow, otherwise
  refund with a single-flight guard and an `amount_refunded` check; non-recoverable
  cancellations become tracked manual-review cases.
- `utils/payment-reconciliation.js` — 2-minute sweep via `orders.fetchPayments`, per-order
  backoff (30 s → 10 min, 8 attempts, 24 h escalation), single-flight, refund retries, and a
  late-capture scan over recently expired orders. `collectPendingPaymentHoldIds()` is the
  expiry guard: `server.js` now reconciles before cancelling and skips held orders.
- `routes/webhooks.js` — `payment.captured` + `order.paid` (captured entity only),
  `payment.authorized` explicitly ignored, payload amount/currency verified, `payment.failed`
  cannot downgrade a paid order.
- `routes/orders.js` — `/verify-payment` resolves the order and its shop credentials instead of
  the session cart, distinguishes retryable pending from terminal outcomes, and the status
  endpoints expose `paymentState`; the plaintext `RAZORPAY CRED DEBUG` block was removed.
- `views/cart/index.ejs` — request timeout via `AbortController`, 4 attempts with exponential
  backoff, `modal.ondismiss`, `payment.failed`, three visible payment states, session-storage
  recovery by Razorpay order id, and an explicit "do not pay again" path.
- `models/Order.js` — `paymentConfirmedVia`, `paymentRecovery`, `paymentReconciliation`
  (additive; no migration needed).

**Deliberate limits.** No checkout/gateway/price change, no new dependency, no key rotation, no
deploy, no dashboard change, no real payment or refund in tests. FlashFoods has no admin alert
channel, so a manual-review case is a durable order record plus a structured `[payment]` error
log — documented as a limitation rather than inventing an email/Slack destination.

**Verification.** `npm test` 633/633 (new `payment-reliability` 34/34); focused payment /
inventory / cancel / adjust / notification suites 59/59; `stage1-comprehensive` 10/10.
Browser checkout was not exercised (needs a live gateway).

**Lesson.** A payment confirmation channel is not "implemented" because the handler exists: it
is only active once it is registered and its delivery is proven. Until then every confirmation
must assume the customer's browser can vanish at any moment.

## 2026-11-14 — `payment.failed` is an attempt, not a cancelled order

**Problem found in review.** The webhook cancelled the whole order, stamped the failed payment
id into `paymentNote` and released the pickup slot on a single `payment.failed` event. Razorpay
allows another attempt against the same Razorpay order id and UPI retries routinely emit
`payment.failed` followed by `payment.captured`, so a successful retry arrived at a cancelled
order and fell through late-capture recovery into `manual_review` (its cancellation reason
matched none of the recoverable ones). Side effect of the same write: `routes/admin.js` maps a
non-`mock` `paymentNote` to "Captured", so a failed attempt made a pending order look captured
in the admin list.

**Fix.** `payment.failed` now only appends an attempt to the new `Order.paymentAttempts`
(payment id, status, event timestamp, error code/safe description, webhook event id; `$slice`
keeps the last 10, `paymentAttempts.eventId` + `webhookEventId` make redelivery idempotent).
The order keeps `pending_payment`, its `paymentNote`, its pickup slot and its stock, so the
next `payment.captured` on the same Razorpay order confirms it through
`confirmCapturedRazorpayPayment` and the vendor is notified after the database commit. A `paid`
order is never downgraded by a delayed failure. Late-capture recovery also treats legacy rows
cancelled by the old handler (`cancellationActor: "system"` + `pay_…`/`failed` in
`paymentNote`) as recoverable, so existing stranded orders can still be healed.

**Tests.** The old assertion that `payment.failed` cancels was replaced by seven scenarios:
failed attempt keeps order payable and slot reserved, failed→captured confirms once and shows
in the vendor pending query, delayed failed never downgrades a paid order, several failed
attempts create one payable order and no duplicate, duplicate failed delivery records one
attempt, failed attempts do not block the expiry lifecycle, and a legacy cancelled-on-failure
order is recovered by a capture. `payment-reliability` 40/40; full `npm test` 639/639.

**Lesson.** A gateway event describes a *payment attempt*; the order's payment state belongs to
the application. Cancelling an order on an attempt-level event converts a recoverable retry
into a manual refund.

## 2026-11-14 — Same-order checkout retry and browser-independent recovery

**Problem.** `views/cart/index.ejs` called `forgetPendingOrder()` inside the Razorpay
`payment.failed` handler and stored the Razorpay order id only from the success handler, so a
failed attempt erased the only browser-side pointer to an order that was still payable. The
customer's next tap created a *second* FlashFoods order (second pickup slot, second pending
row), and after a reload there was nothing to recover with.

**Fix.** The reference is written immediately after `/create-razorpay-order` succeeds, kept
through `payment.failed` and through checkout dismissal (nothing was charged in the dismissal
case either), and cleared only on a verified terminal outcome or a confirmation. A new
`POST /api/payments/razorpay/retry` is the single way to start a second attempt: authenticated
student, ownership, `pending_payment` inside the 60-minute window, no `manual_review`, the shop's
own keys, and a fresh `orders.fetchPayments` check that refuses a captured payment (confirming
it instead) or an authorized/pending one. It creates no order, slot or inventory hold, so
multiple failed attempts still end in exactly one `paid` order and one deduction. A known
failure offers **Retry payment**; an unknown outcome offers **Check payment status** and never a
second charge. Legacy `paymentNote` values holding a failed attempt's id are no longer labelled
"Captured" in admin (`utils/admin.js#paymentStatusLabel`, `paymentReference`), and a cancelled
vendor order reads "Not Paid" instead of "Payment Confirmed".

**Tests.** New in `payment-reliability`: retry authorisation returns the shop configuration and
creates nothing; retry then capture confirms one order with one deduction and one vendor-visible
order; a gateway-side capture is confirmed instead of charging twice; authorized payment and
paid/cancelled/expired/manual-review orders are refused; gateway outage refuses safely;
reload-then-recover by Razorpay id; duplicate submissions confirm once; legacy labels. Full
`npm test` 649/649.

**Lesson.** Recovery state that lives only in a success callback disappears exactly when it is
needed. Store the reference when the order is created, and let the server — not the browser
session — decide whether another charge is allowed.

## 2026-11-16 — Vendor-controlled bill generation; students become read-only

**Problem.** The custom invoice route for students called `ensureInvoiceForOrder(order._id)`
without a read-only option, so any student could create an invoice for their own completed
order by opening `/orders/:id/invoice`. The vendor route already existed and was shop-scoped,
but Completed Orders and the completed order-details page offered no way to reach it.

**Decision.** Generation is vendor-only. Students keep downloading invoices already issued for
their own orders. Automatic issuance at pickup remains enabled because it is triggered by the
vendor's own pickup action and is already idempotent.

**Change.** `ensureInvoiceForOrder(orderId, { allowCreate = true })` returns
`invoice_not_issued` after the existing-invoice branch when creation is disallowed; the student
route passes `{ allowCreate: false }` and flashes a friendly message. A completed-only
`<details>` disclosure in each Completed Orders card and a button on the completed details page
link to `/vendor/orders/:id/invoice?download=1`; the vendor route reuses the same resolver, so
it generates when missing and reuses when present. `streamPdf` gained an optional disposition
so `?download=1` is an attachment. No model, schema, dependency, numbering, storage, PDF
engine, editor or pickup flow changed.

**Tests.** New `tests/unit/billing-access.test.js` (12): student no-create, student own/foreign
download, vendor generate/reuse, cross-shop and non-completed denial, missing payment/collection
and template, six concurrent requests → one invoice, pickup auto-issuance followed by reuse,
unauthenticated redirect. Completed-order render/browser tests now assert the action exists only
for completed orders and is clickable at 360/1280 px. Invoice-view E2E (4/4) downloads the bill
from the vendor card. Full `npm test` 664/664. The isolated billing-template E2E still fails at
its editor-update assertion (spec line 458) identically on clean `bd76d43`; it is pre-existing
and unrelated to this change.

**Lesson.** A download URL is not a permission to create the artifact. Separate "produce" from
"read" at the resolver boundary, and keep the authorization decision on the server while the UI
only exposes the vendor's entry point.

## 2026-11-16 — GST-inclusive breakdown fills the mapped CGST/SGST fields

**Problem.** Vendors had mapped CGST and SGST in the template editor, but generated invoices
left both blank. `buildTax` only ran for `taxMode: "inclusive_breakdown"` with declared rates;
the editor defaulted every mapping to `taxMode: "none"` and offered no tax control, so the
breakdown never ran. Separately, the `subtotal` field printed the food subtotal, not the
taxable value the breakdown produced.

**Decision.** GST is a fixed product rule: the persisted order total is GST-inclusive at 5%
(CGST 2.5% + SGST 2.5%), and no vendor configuration is involved. The breakdown applies
whenever the template maps CGST and/or SGST; templates without tax fields are untouched.

**Change.** `utils/invoice/invoice-data.js#buildTax` now computes the breakdown in integer
paise: `taxable = round(total / 1.05)`, `totalGST = total - taxable`,
`CGST = round(totalGST / 2)`, `SGST = totalGST - CGST`. Deriving one component from the rounded
total guarantees `taxable + CGST + SGST === total`, including odd paise. The mapped Subtotal
renders `taxableBaseText` (`utils/invoice/invoice-generator.js`). The payable total, order
document, snapshots of issued invoices, numbering, storage and PDF engine are unchanged.

**Tests.** `invoice-data.test.js` covers ₹790 (₹752.38 / ₹18.81 / ₹18.81), ₹355, vendor-rate
override, every payable from 1 to 500 paise for reconciliation, zero total failing closed, and
templates without tax fields staying blank. `invoice-render.test.js` extracts text from a
generated PDF and asserts the three amounts print. Full `npm test` 671/671; focused
invoice/billing set 100/100; invoice-view E2E 4/4. Billing-template E2E still stops at its
pre-existing editor assertion (spec line 458), unrelated.

**Lesson.** Data only reaches the PDF if the mapped field is a reason to compute it. Tie the
calculation to the template's mapped fields, not to a configuration flag nothing sets.

## 2026-12-02 — Persistent sessions: MongoDB store and a seven-day rolling window

**Problem.** Production users were logged out after roughly five to ten minutes of inactivity.
The investigation (`FLASHFOODS_AUTH_LOGOUT_ROOT_CAUSE.md`) found no time-based expiry at all:
sessions lived in the default `express-session` MemoryStore (lost on any restart, deploy,
crash or second instance) and `connect.sid` had no `Expires`, so the browser/PWA could discard
it whenever its web process ended. Inactivity was the window in which one of those losses
happened, not the cause.

**Decision.** Sessions now live in the app database's `sessions` collection via
`connect-mongo`, with an explicit seven-day `cookie.maxAge` and `rolling: true`. The store
reuses the mongoose connection (`clientPromise` resolves on the connection's `connected`
event, because `server.js` builds the middleware before `connectDb()` and
`mongoose.connection.asPromise()` resolves immediately at that point). `autoRemove: "native"`
creates the TTL index `expires_1` (`expireAfterSeconds: 0`); a rolling request touches the
document, so cookie and server expiry move together. `touchAfter` was deliberately not set:
it would skip store touches and let the TTL lapse during activity. A second `mongoUrl`
connection was rejected in favour of the existing pool; a MemoryStore fallback was rejected
because it would reproduce the bug silently.

**Change.** `config/session.js` (new) exposes `SESSION_TTL_MS`, `createSessionStore()` and
`sessionMiddleware()`; `server.js` uses it unchanged otherwise. `connect-mongo@^6.0.0` added.
Login/regeneration, logout, role guards, CSRF, cart and payment flows were not modified.

**Tests.** `tests/unit/session-persistence.test.js` (8 tests) covers the seven-day cookie and
store expiry, restart survival, two-instance sharing (including cart state), rolling renewal,
expired-session rejection, logout deletion, password login on role-protected routes, and
`saveUninitialized: false` for anonymous requests. Full `npm test` 679/679. A
production-shaped boot (`node server.js` against in-memory Mongo) served `/` and created the
TTL index. Google login session establishment is unchanged and still covered by
`google-auth.test.js` (stubbed provider, MemoryStore harness).

**Lesson.** A session that only exists in one process is a session that disappears; the
cookie's missing `Expires` was the second half of the same failure.

## 2026-12-02 — Session tests stabilized; process restart proven

**Problem.** The follow-up audit flagged two session-persistence tests that failed once under
full-suite load, and noted that the "restart" test only recreated the Express app inside one
Node.js process.

**Diagnosis.** Two teardown defects were reproduced, both load-sensitive:
- A `fetch` response whose body was never read kept its keep-alive socket open. Measured
  `server.close()` waiting **3006 ms** in that state vs **0 ms** with `Connection: close` or
  after draining the body, so every app teardown leaked a connection for ~3 s.
- At file shutdown, `mongoose.disconnect()` raced connect-mongo's background TTL index
  creation and threw `MongoClientClosedError: Operation interrupted because client was
  closed`, crashing the test process.
The two named failures themselves did not reproduce (10 consecutive focused runs and repeated
full-suite runs); no assertion was weakened or skipped.

**Change.** `tests/unit/session-persistence.test.js` now sends `Connection: close`, drains
login bodies, uses `server.closeAllConnections()`, waits for every store's `collectionP`
before disconnecting, and names the test database explicitly. The role test reuses one app
instead of restarting three. The restart test now spawns
`tests/fixtures/session-persistence-worker.mjs` twice: process A writes a real session (user
plus cart), is terminated with SIGKILL, and process B authenticates the original
`connect.sid` against the same in-memory MongoDB. Both workers use `config/session.js`.
Production code was not changed.

**Tests.** Three consecutive full `npm test` runs 679/679; the focused file passed 8/8 in 10
consecutive runs; no worker processes leaked. Test file duration fell from ~14 s to ~2.5 s.

## 2026-12-04 — Semi-automated fulfilment: automatic readiness + manual completion

**Problem.** Every order needed two vendor clicks (`accept`, then `ready`) plus a QR/OTP scan
at handover. A vendor whose counter was busy could leave a prepared order in `accepted`, so
students waited for a ready push that never came, and a handover without a working phone or
QR was impossible to close.

**Decision.** Keep the vendor in control of acceptance and cancellation, and add two small
capabilities instead of a workflow engine:
- a per-shop **Auto Mark Ready at Pickup Time** setting, default OFF, snapshotted onto each
  order at acceptance;
- an explicit **Complete Order** action for a `ready_for_pickup` order.

The existing `Order.pickupTime` is the only schedule. No `autoReadyAt`, queue, lease,
outbox, migration or processed flag was added: `accepted` is the unprocessed state and the
atomic `accepted → ready_for_pickup` update is the claim. This keeps multi-instance safety
and restart catch-up without new infrastructure.

**Change.** `models/Shop.js` and `models/Order.js` gain
`orderAutomation.autoReadyAtPickupTime` (Boolean, false), with an
`Order {status, opt-in, pickupTime}` index. `utils/order-readiness.js` owns the shared
transition (`markOrderReady`), the bounded sweep (`runDueAutomaticReadyOrders`) and its
single-flight wrapper; only the atomic winner emits the pending count and dispatches the
student ready push. `server.js` sweeps at boot and every 30 s (`unref`ed).
`routes/vendor.js` adds the validated setting route, snapshots the setting in the same
`paid → accepted` update, routes vendor readiness through the shared service, and adds
`POST /vendor/orders/:id/complete` — atomic, owning-shop only, server-stamped
`collectedAt`/`pickupMethod: "manual"`, reusing `completeOrderWithInventory` and
`issueInvoiceBestEffort`. The pending-orders cards render Complete Order as the primary
action with OTP/QR as secondary controls; the student order page no longer claims a code was
used for manual handovers. `pickupMethod` gains `"manual"`.

**Tests.** New `order-automation.test.js` (19) and `vendor-manual-complete.test.js` (19);
`billing-access` grew to 13 with real manual invoice issuance/reuse; `f07-pickup` and
`discount` were updated because the product requirement supersedes the old
"no vendor pickup-confirm button" rule, while every OTP/QR assertion was retained.
Full `npm test` **730/730**. Two tests spawn real Node.js workers against the in-memory
database: one SIGKILLs a worker mid-catch-up and proves a fresh process finishes the sweep
without duplicate notifications; the other races two fresh processes for the same order and
proves exactly one winner. Isolated Chromium checks 71/71 at 320/375/390/768/1280/1440.

**Lesson.** Persisting the schedule on the order and letting the state transition itself be
the claim is enough for correctness. The guaranteed delivery of the push is one attempt per
successful transition, not crash-durable exactly-once FCM — documented rather than pretended.

## 2026-12-08 — Fulfilment eligibility, pickup UI, and scheduled shop status

**Problem.** The auto-ready scheduler was running, but the vendor could not tell whether the
shop setting had been submitted or whether an accepted order's immutable snapshot was eligible.
Complete Order had been added above unconditional global and per-order OTP controls, and
`pickupOtp` was returned in the pending-order poll payload. Student and vendor pages calculated
hours-aware effective availability only during render; open pages did not update at closing or
opening boundaries.

**Decisions.**
- Preserve the acceptance-time snapshot and existing atomic 30-second readiness sweep. Snapshot
  true only when the shop preference is enabled and a valid pickup Date exists at acceptance.
  Never rewrite old accepted orders or backfill legacy shops; all legacy/new-shop defaults stay
  OFF.
- Keep `Shop.isOpen` as vendor manual preference and keep `getShopAvailability()` as the one
  effective-availability calculation. Scheduled boundaries never mutate the manual flag.
- Add a process-local, read-only availability sweep per app instance and a separate public
  Socket.IO room. Students never join the vendor pending-count room. Reconnect/PWA resume
  receives a current snapshot; no derived DB field, adapter or dependency was added.
- Make Complete Order primary, OTP a per-order native disclosure, and keep one collapsed global
  QR scanner. Remove OTP from the pending JSON payload after removing the client-side comparison.

**Change.** Settings display persisted ON/OFF plus unsaved-change and navigation feedback.
Accepted cards show `AUTO-READY AT PICKUP` or `MANUAL READY ONLY` from the saved order snapshot.
Readiness sweep outcome logs include timestamp, PID, duration and counters for non-idle/error
outcomes. Vendor status controls distinguish effective availability from manual preference;
shop list/menu refresh from a public status room, and vendor/admin hours/status writes publish
immediately. Versioned status snapshots reject stale events and deletion tombstones; student
menus remove individual deletions, admin resets and deleted shops, including after reconnect.
All four
new-order initiation paths keep their server-side hours guard; payment confirmation,
paid/accepted order management, stock, billing and order readiness are unchanged.

**Tests.** Added `utils/shop-availability.js` and isolated domain/process tests; expanded
automation, F07, and shop-hours browser integration coverage for save UX, snapshot eligibility,
IST/overnight boundaries, manual-preference preservation, multi-process service sweeps and
real server boot/30-second/restart, shop-close acceptance/auto-ready, student/vendor versioned
socket status, pageshow resync, menu delete/reset resync, all order initiation guards, six
responsive widths, polling with a focused OTP, simulated camera QR, and no-JS OTP/manual
completion. `npm run build` passed. Full `npm test` passed **752/752** after its script capped
test-file concurrency at four to avoid MongoMemoryServer/Chromium startup pressure on this host.
No production DB write, migration, payment, deployment or environment setting was performed.

## 2026-12-08 — Global pickup verification recovery

**Problem.** The reliability work had moved OTP into a per-order disclosure and the shared QR
scanner below the cards, regressing the intended pickup workflow. Rolling back would also have
restored browser comparison against `pickupOtp` in polling JSON.

**Change.** Restored the prior global `Pickup Verification` panel and identifiers above the
cards, with an always-visible six-digit input, ready count, Scan QR and Verify OTP. Reused the
current authenticated `/vendor/verify` server flow and handover response, added native POST
fallback, removed duplicate per-card controls, and kept the panel outside the polled card DOM.
The QR button now supports close/reopen while retaining signed server verification, duplicate
scan prevention, deferred rendering and track cleanup. No backend, schema, inventory, invoice,
readiness, availability or payment module changed.

**Tests.** Added wrong-code, wrong-shop and non-ready OTP rejection coverage plus real Chromium
checks for panel hierarchy, 320/375/390/768/1280/1440 layouts, polling during typing and an
in-flight verification, QR close/reopen/track cleanup, native OTP/manual fallback and console/
page errors. Focused tests passed 36/36, related suites 190/190, and full `npm test` 760/760.
The first full run had three unrelated browser timeouts; those files passed 52/52 sequentially
and the clean full rerun passed. Screenshots are in `QA/Pickup-Verification-Recovery/`.

## 2026-12-09 — Vendor shop slider follows effective availability

**Problem.** The vendor slider track stayed green when the shop was outside its configured
hours while the manual preference was still OPEN. The text and main button were correct, but
two CSS selectors keyed the green track and thumb transform to `data-shop-open`, which is the
persisted manual preference, not effective availability.

**Change.** Removed only those two selectors from `views/partials/shop-status-toggle.ejs`; the
existing `.shop-status__button--open` class already follows the backend-provided
`availability.available`. Dimensions, transition, responsive layout and all manual/toggle
behavior are unchanged. No backend, scheduler, schema, hours calculation, socket or database
code changed.

**Tests.** Extended the scheduled-closure Chromium test to assert the red track and closed
thumb at 320/375/390/768/1280, scheduled-open green, reload persistence and unchanged manual
preference; the manual toggle test now checks both colours at all five widths. Focused suites
passed **60/60**; full `npm test` passed **760/760**.

## 2026-12-09 — Toggle follows effective state; manual override expires at midnight

**Problem.** Two leaks remained after the slider-track fix: `aria-pressed` was bound to the
persisted manual preference (assistive tech read On while the shop was effectively CLOSED), and
`Shop.isOpen` was a bare boolean with no timestamp, so a manual close set yesterday still blocked
the shop today.

**Change.** Toggle paint (border, track, thumb, action text) and `aria-pressed` are now exclusively
a function of effective `available`, in both the EJS SSR (`shop-status-toggle.ejs`) and the
`render()` repaint (`public/js/shop-status.js`); the manual value survives only for toggle intent
(`intendedOpen`) and the "Manual preference on/off" hint. New `Shop.manualOverrideAt` stamps each
vendor/admin toggle; `effectiveManualOpen()`/`isManualOverrideExpired()` in `utils/shop-hours.js`
ignore overrides from a previous IST calendar day, and `shopAvailabilityPayload` reasons off the
effective manual value. Legacy documents without a stamp keep historical always-persist behaviour.
The 30-second sweep picks the midnight flip up automatically (payload signature changes); no
scheduler write, schema migration, hours-math or socket change.

**Tests.** New midnight-expiry unit coverage (expired/ same-day/legacy), override-stamp route test,
pending-state `aria-pressed` aligned to the effective-paint rule, and `aria-pressed` assertions at
all five widths in both Chromium flows. Focused shop suites **62/62**; full `npm test` **762/762**.

## 2026-12-10 — Vendor analytics dashboard (+ orchestration system)

**Problem.** The vendor profile had period KPIs and a quantity-ranked top-5 but
no prior-period comparison, no sales graph, no revenue ranking, no business
insights and no export. A parallel mandate required a persistent,
agent-independent orchestration system (`.AI/` knowledge base, CLI, `AGENTS.md`).

**Change.** Extended the existing analytics stack instead of replacing it:
`utils/vendor-analytics.js` gained IST `$dateTrunc` series pipelines (hourly /
daily / weekly with JS zero-fill), previous-window comparison (null change on
zero baseline), one-round-trip hour/weekday insight aggregates gated on
traffic (≥7 orders for weekday claims), revenue-sortable best sellers and an
aggregates-only CSV builder. `routes/vendor-profile.js` passes `sort` through
and adds `GET /vendor/profile/analytics/export` under the same session-derived
shop guards. `views/vendor/profile.ejs` reuses the admin page's Chart.js 4.4.0
pattern for the metric-switchable graph plus deltas, insights, sort toggle and
export link. Methodology verified against source (completed-only, `total`
already reflects adjustments, removed lines excluded, attempts are not
orders). No schema, migration, dependency or index change. New durable
contract: `.AI/Reference/Analytics.md`. Orchestration: `scripts/orchestrator.mjs`
(9 commands, allowlisted verify, JSON state), compat `.AI/` docs, expanded
`AGENTS.md`, `tests/unit/orchestrator.test.js`.

**Tests.** Analytics suite 28 → 40 pure unit tests (buckets, zero-fill,
comparison, insights gating, CSV escaping); vendor-profile 45/45 incl. new
pipelines against in-memory Mongo and IDOR/query-ignored isolation checks;
orchestrator suite 11/11; full `npm run test:unit` **785/785** via
`verify --full`; `git diff --check` clean; graph rebuilt (2204 nodes).
Implementation report: `.AI/reports/implementation/
vendor-analytics-dashboard-2026-12-10-2026-12-10.md`.

## 2026-12-10 — Production-safe repository cleanup

**Problem.** Clutter audit: 429 tracked files plus large ignored local
artifacts; `.gitignore` had duplicate rules and no sections.

**Change.** Deleted 3 proven-junk tracked files (`fix_docs.py`,
`~/fix_docs.py` + empty `~` dir, `public/js/billing-template-editor.js.backup`;
one-shot/superseded, zero references) — staged via `git rm`, not committed.
Reorganized `.gitignore` into sections, deduped, added local-only tool dirs.
Kept everything uncertain or referenced (temp/storage contents, QA + Build
reports, all deps import-traced, all 55 EJS includes verified, fonts + license
files). `sales-query/` and the user's pre-existing report deletions untouched.
Report: `.AI/reports/audits/repository-cleanup-report.md`.

**Tests.** Post-cleanup `test:unit`: first run 784/785 (one transient assertion
flake, test name lost to truncation), then 785/785 twice consecutively on the
identical tree — recorded as environmental, matching the documented
browser-flake history. `git diff --check` clean, EJS 55/55, orchestrator
`verify` pass.

## 2026-12-10 — Full E2E QA audit (release readiness)

**Problem.** Post-cleanup + analytics release needed production-readiness
evidence across runtime, journeys, analytics, payments, security and
responsive behaviour.

**Blockers (environmental, not app defects).** `server.js` and `seed.js` are
absent from the working tree (user uncommitted deletions) — the app cannot
boot, so runtime smoke and all browser E2E were stopped before execution.
`.env` `MONGO_URI` points at Atlas, so the shared Playwright config (which
mutates the `testing` shop) was not run either. No unsafe test executed.

**What was verified.** Full `test:unit` 784/785 — the single failure is the
spawn-`server.js` test failing on the missing file, explained, not a
regression. Static: all-JS syntax clean, EJS 55/55, 0 missing asset refs,
boot-import audit 30/30 present, secrets scan clean. Analytics dedicated
regression green (40/40 + 45/45 vendor-profile incl. IDOR/400 cases).
Reports: `flashfoods-{full-e2e-qa,smoke-test-results,regression-results}-2026-12-10.md`.
Nothing committed, pushed or deployed; user state preserved.

## 2026-12-11 — Global vendor new-order redirect

**Problem.** Vendors only saw the pending-order ringtone and pending count on
`/vendor/orders/pending`; `NotificationManager` was instantiated by that page
alone, and Socket.IO had no event marking a *new* order (only `pending-count`,
which also moves when a vendor accepts/rejects).

**Change.** Added `emitNewOrder(shopId, orderId)` to `socket/index.js`, emitting
`new_order` to `shop:<id>` (safe no-op before `initSocket`). It is fired exactly
on new captured orders — Easebuzz/Razorpay-Post/PhonePe confirmations and mock
checkout in `routes/orders.js`, plus `notifyVendor` in
`utils/payment-confirmation.js` — never on status transitions. The client
`NotificationManager` now instantiates once per vendor page from the global
`header.ejs` (it already loaded the script everywhere), listens to `new_order`
and redirects to `/vendor/orders/pending` only when the path starts with
`/vendor/` and is not already the pending page. The pending page keeps its
instantiation as a guarded fallback. Ringtone logic is untouched: after the
reload the new manager re-syncs `pending-count` and rings from the existing
path. One unit test added for the new no-op helper.

**Tests.** Orchestrator `verify --full` PASS — `npm test` 866/866, syntax
checks clean; focused `fcm.test.js` 17/17 and vendor order-page suite 63/63
after a byte-exact line-ending fix. Not committed, pushed or deployed.

## 2026-12-11 — Vendor "Manage menu" page reduced to shop settings

**Problem.** `/vendor/menu` mixed shop settings with a full menu item manager
(add-item form, item grid, availability pill, inventory toggles). Items are now
owned by `/vendor/inventory`, so two editing surfaces disagreed over the same
documents.

**Change.** `views/vendor/menu.ejs` no longer passes `menuItems`, `createAction`,
`foodTypeOptions`, `apiUrl` or `toggleApiUrl`, and the hero now says "Shop
settings". The shared partial `views/partials/menu-manager.ejs` renders the
add-item card, the item grid and the item script only when both `menuItems` and
`createAction` are supplied, so the admin vendor menu page is unchanged.
`GET /vendor/menu` in `routes/vendor.js` no longer queries `MenuItem` and passes
no item locals; the now-unused `decorateMenuItem` and `FOOD_TYPE_OPTIONS` imports
were dropped. `POST /vendor/menu` (create item via the removed form) was deleted;
item creation continues on `/vendor/inventory` and `/admin/vendors/:id/menu`.
No schema, model, inventory route or storefront change.

**Tests.** `verify --full` PASS — `npm test` 865/865, 0 fail. `menu-food-type`
now creates items through the admin menu route and checks preselect/edit on the
Inventory page; the browser flow edits the classification from Inventory and
asserts the settings page lists no items. `vendor-inventory` and `inventory`
suites assert the settings page shows no item rows. One obsolete test for the
removed vendor-page inventory panel was removed; its mobile overflow check was
replaced with the settings-page equivalent.

## 2026-12-11 — Inventory add form can classify food type; nav renamed

**Problem.** Item creation moved to `/vendor/inventory`, but its add form had no
food-type control, so every new item started as `unknown` and needed a second
edit. The vendor nav still called `/vendor/menu` "Manage menu" after that page
became shop settings only.

**Change.** The add form in `views/partials/inventory-manager.ejs` now shows the
same Veg / Egg / Non-Veg / Both pill selector as the edit form (`name="foodType"`,
no default). The food-type CSS selectors now cover both `.inv-add` and
`.inv-edit`. `createMenuItemFromForm` (`utils/menu-item-create.js`) validates the
submitted value with `parseFoodType` and saves it; a blank value still stores
`unknown`, and an invalid value is rejected before any write. `vendor-nav.ejs`
now labels the link "Shop Settings". No route URL, model or schema change.

**Tests.** `verify --full` PASS — `npm test` 869/869, 0 fail. Four new
`menu-food-type` tests cover the four radio options, a create with `both`, a
create without a type (stored `unknown`) and rejection of an invalid type. The
nav text has no test assertion, so the rename broke nothing.

## 2026-12-11 — Home page vendor button renamed; changes committed

**Change.** The vendor button on `views/home.ejs` that links to `/vendor/menu` now
reads "Shop Settings", matching the vendor nav. No URL or logic change.

**Tests.** `verify --full` PASS — `npm test` 869/869, 0 fail. No test asserts that
button text.

**Commit.** The Inventory food-type add control, the nav/home renames and their
docs were committed and pushed to `origin/main`.

## 2026-12-11 — Per-shop category timings

**Problem.** Vendors need "Breakfast" or "Snacks" to accept orders only in a
daily window. The menu had no category-level time control.

**Change.** `Shop.categoryTimings` is a new additive array of
`{ category, startTime, endTime }` ("HH:MM" in IST). `utils/category-timings.js`
validates rows (`normalizeCategoryTimings`), matches categories
case-insensitively, and evaluates same-day and overnight windows with the
existing IST helpers. The Shop settings page renders one row per timing plus two
blank rows; a blank row or the Remove checkbox deletes, and
`POST /vendor/menu/category-timings` saves the list. `decorateMenuItem(item,
{ categoryTimings, now })` sets `categoryWindow` and `categoryTimedOut`, so
`isMenuItemOrderable` returns false outside the window without touching stock.
`/shops/:slug` decorates before any sort, so the price / best-seller /
availability partitions and filter chips keep working; a timed-out item shows
"Unavailable" plus its window label.

**Cart and checkout.** `POST /cart/add` loads the shop first and rejects a
timed-out item with 403 JSON (or a flash message for the form path) before the
cart changes. `buildOrderItemsFromCart` applies the same windows, so a cart
filled inside the window cannot check out after it closes; the item is reported
as unavailable. Items with no timing behave exactly as before.

**Tests.** `verify --full` PASS — `npm test` 880/880, 0 fail. New
`category-timings.test.js` (11) covers validation, both window shapes, the
decorated marker, saves, rejection, removal and a price-sorted student render.
## 2026-12-11 — Admin promotional carousel on the student home page

**What.** Admins can create banner promotions for the student landing page:
title, subtitle, Cloudinary image, link, button label, display order, active
toggle, and an optional IST start/end window. The home page shows live slides in
a scroll-snap carousel with dot navigation; each slide is a normal link to
`/promotions/:id/click`.

**Model and helpers.** `models/Promotion.js` stores the banner URL plus its
Cloudinary public id, the schedule as absolute Dates (`null` = no boundary),
`clicks`, and `createdBy`; one compound index covers the live query.
`utils/promotions.js` validates the admin form (`normalizePromotionInput`),
parses and formats `datetime-local` values as IST with the same fixed +330
offset the admin date helpers use, mirrors the live filter
(`activePromotionQuery` / `isPromotionLive`), and guards redirect targets
(`isSafePromotionLink` / `safePromotionLink`). An unchecked checkbox means off.

**Images.** `config/cloudinary.js` adds `promotionImageStorage` (folder
`fast-food/promotions`, 1200x600 fill) and `destroyCloudinaryImage` (best-effort
delete, never throws). `middleware/upload.js` adds `uploadPromotionImage` and
`handlePromotionImageUpload`, reusing the existing 5 MB / image-only pipeline and
its "Cloudinary not configured" flash. Replacing or deleting a promotion removes
the old public id after the database write succeeds; a rejected form removes the
just-uploaded orphan.

**Admin UI.** `routes/admin.js` gains `/admin/promotions` list, new, edit,
toggle and delete routes behind the existing admin guard, with
`views/admin/promotions/{index,form}.ejs` and a sidebar link.

**Student rendering.** The `/` route loads up to eight live promotions for
signed-in users inside the existing try/catch, so a promotion failure cannot
break the home page. `views/partials/promo-carousel.ejs` renders nothing when no
slide is live, marks absolute links `target="_blank" rel="noopener"`, and
`public/js/promo-carousel.js` adds dot navigation without a dependency.
`public/styles.css` gains the carousel rules.

**Click tracking.** `GET /promotions/:id/click` is public. It validates the id,
runs one atomic `findOneAndUpdate` with the same live filter (so an expired or
disabled slide never counts), and redirects 302 to `safePromotionLink`, falling
back to `/shops` for unsafe stored values. Unknown or non-live ids return 404.

**Tests.** `verify --full` PASS — `npm test` 901/901, 0 fail. New
`promotion.test.js` (18) covers validation, IST round-trips, link guards,
liveness, admin list/form/edit/reject/toggle/delete, the student 403, click
counting, scheduled-off 404s, the carousel partial and the live query. The actual
Cloudinary upload is not exercised without credentials; only its unconfigured
failure path is tested.

## 2026-12-15 — Delivery Pipeline Phase 1: shop delivery settings

**Schema.** `models/Shop.js` gains `deliveryEnabled` (Boolean, default false)
and `deliveryFeePaise` (Number, default 0, min 0, integer paise). Additive;
existing shops read the defaults.

**Route.** `POST /vendor/menu/delivery` in `routes/vendor.js` mirrors
`/vendor/menu/parcel-charge`: vendor-shop scoped from the session, converts the
rupee form input with `toPaise`, rejects negative/non-numeric fees without
overwriting the stored fee, and keeps the fee when delivery is disabled.

**UI.** `views/partials/menu-manager.ejs` renders a "Delivery" settings card
(toggle + fee in ₹) only when `locals.deliveryAction` is set;
`views/vendor/menu.ejs` passes `deliveryAction: "/vendor/menu/delivery"`. Admin
pages stay unchanged.

**Tests.** New `tests/unit/delivery-settings.test.js` (8 tests: defaults, card
render, save/reload, disable keeps fee, zero fee, invalid fees, student denial,
per-shop ownership). `tests/unit/discount.test.js` card count updated 3 → 4.
Focused run: 29/29 pass. `verify --full`: 907/909 pass; the 2 failures are
pre-existing Category Timings horizontal overflow at 320/390 px, reproduced on
clean HEAD (commit 9a1eb36) with the same numbers.

## 2026-12-15 — Delivery Pipeline Phase 2: cart delivery + address + order creation

**Schema.** `models/Order.js` gains `fulfillmentType` ("pickup" | "delivery",
default "pickup"), `deliveryFeePaise` (integer paise, default 0) and
`deliveryAddress` ({ lat, lng, landmark, addressLabel?, source }). `pickupOtp`
stays required; delivery orders get a generated-but-unused pickup OTP (least
invasive path, no schema/index changes).

**Validation and fee.** New `utils/delivery.js`: delivery requires
`shop.deliveryEnabled === true` and a non-empty landmark; coordinates are
optional, paired and range-checked; no coordinates -> `source: "text"`
(text-only fallback accepted); fee is `shop.deliveryFeePaise` in integer paise,
never from client input. All four checkout flows (`/create-razorpay-order`,
`/easebuzz/initiate`, `/phonepe/initiate`, `/orders/checkout`) validate before
gateway calls. Delivery orders skip pickup-slot reservation and store
`pickupTime: null`.

**Cart.** `views/cart/index.ejs` renders a Pickup/Delivery selector (Delivery
only when `shop.deliveryEnabled`), delivery fee row, and an address module with
"📍 Use my location" (`navigator.geolocation`), lazy-loaded Leaflet/OpenStreetMap
draggable pin (CDN, only for delivery), hidden lat/lng inputs, required
House/Flat/Landmark field and a manual text-only fallback.

**Invoice.** `utils/invoice/invoice-data.js` adds a "Delivery fee" line and
`deliveryFeePaise`/`deliveryFeeText` totals; order type label shows Delivery.
Order detail/list pages show Delivery and the fee.

**Tests.** New `tests/unit/delivery-checkout.test.js` (14 tests: validation,
fee math, cart render on/off, delivery order + invoice, text fallback,
geolocation source, pickup default, pickup slot skip, rejections on all
gateway APIs, client fee ignored, pickupOtp generated). Focused run: 43/43 pass
(delivery-checkout + delivery-settings + discount); named pair 29/29 pass.
`verify --full`: 923 tests, 921 pass, 2 pre-existing Category Timings overflow
failures only (same as clean HEAD), zero new failures.

## 2026-12-15 — Delivery Pipeline Phase 3: lifecycle, handover, customer view, recovery, cancel guard

**Lifecycle.** `models/Order.js` status enum gains `out_for_delivery`.
Delivery lifecycle is `paid → accepted → out_for_delivery → completed`.
`POST /vendor/orders/:id/out-for-delivery` performs the atomic
`accepted → out_for_delivery` conditional update for delivery orders only
(shop-scoped). `utils/inventory.js` completion filter accepts
`ready_for_pickup` (pickup, unchanged) or `out_for_delivery` +
`fulfillmentType: "delivery"`; direct `accepted → completed` for delivery is
rejected. `utils/order-readiness.js` (`markOrderReady`) excludes delivery so
delivery orders cannot enter `ready_for_pickup`; pickup path is unchanged.
A repo-wide status-list audit is recorded in the Phase 3 plan.

**Vendor handover.** Pending query/JSON now include `out_for_delivery` and
delivery fields (`fulfillmentType`, `deliveryFeePaise`, `deliveryAddress`).
Accepted delivery cards render "Out for Delivery"; out_for_delivery cards show
customer name/phone, items/qty, total, delivery fee, address, View Location
(`https://maps.google.com/?q=lat,lng`), manual Complete Order, OTP form and
Scan QR entry. `/vendor/verify` OTP matching also accepts delivery
`out_for_delivery`; `/vendor/verify-qr` reuses the atomic completion path for
valid delivery tokens. Daily-number path remains pickup-only.

**Customer and recovery.** `views/orders/show.ejs` shows "Out for Delivery",
delivery progress steps and delivery code/QR for `out_for_delivery`;
`GET /orders/:id` generates the QR for delivery out_for_delivery too.
`views/vendor/completed-orders.ejs` and `order-details.ejs` retain the
delivery address and View Location after completion.

**Cancel guard.** `/vendor/orders/:id/cancel` and `/retry-refund` reject
delivery orders in `out_for_delivery` with "Delivery order is out for delivery
and cannot be cancelled." Delivery orders in `paid` and `accepted` still
cancel/refund the full total including delivery fee (`cancelOrderPaid` gains
`allowAcceptedDelivery`, default false; pickup paid-only cancellation is
byte-identical). Refund mechanics are unchanged.

**Tests.** New `tests/unit/delivery-lifecycle.test.js` (7 tests),
`tests/unit/delivery-vendor-handover.test.js` (6), `tests/unit/delivery-customer-view.test.js` (2),
`tests/unit/delivery-cancel-guard.test.js` (6). `node scripts/check-goal.mjs`
→ `pass 13 / fail 0 / not-implemented 0 / total 13`, exit 0.
`node scripts/orchestrator.mjs verify --full` → tests 944, pass 942, fail 2,
and the 2 failures are exactly the deferred `tests/unit/inventory.test.js:658`
and `tests/unit/shop-hours.test.js:1621`. Phase 3 app/tests committed as
`0bd835c`.

**Deep verification and hardening (2026-12-15).** Added
`tests/unit/delivery-browser-flow.test.js` (5 Playwright tests) covering the
student delivery cart with geolocation checkout, server fee/invoice line,
vendor accept → Out for Delivery → manual/OTP/QR handover with wrong-OTP and
invalid-QR rejections, customer page OTP+QR rendering, cancel guard states,
XSS escaping, long-address wrapping and no horizontal overflow at
320/375/390/768. Exposed and fixed the delivery card OTP form posting to the
JSON branch (now submits as JSON via the pending-page handler so wrong codes
show inline without leaving the page). Added `tests/unit/delivery-hardening.test.js`
(7 tests) for admin labels/filters, fee edges, address validation, invalid
transitions, adjust rejection, mid-order delivery disable, concurrent
completion race and zombie paid cancel refund total. Hardened customer order
list/admin status labels plus global `.delivery-address-block` wrapping
touched files committed as `12bfd62` and `94c1754`. Final verification:
`node scripts/check-goal.mjs` → 13 pass / 0 fail, exit 0;
`node scripts/orchestrator.mjs verify --full` → tests 956, pass 954, fail 2
(exactly the deferred `tests/unit/inventory.test.js:658` and
`tests/unit/shop-hours.test.js:1621`). Follow-ups logged, not changed per
scope constraints: socket layer has no order-status broadcast (customer page
polls `/api/orders/:id/status` every 5s and reloads); `utils/payment-confirmation.js`
`CONFIRMED_STATUSES`/`describePaymentState` do not include `out_for_delivery`
(payment/webhook logic intentionally untouched); stock is deducted at payment
confirmation, not completion (existing pickup inventory semantics preserved);
there is no customer-initiated cancel endpoint (vendor cancel route only).

**Delivery map tiles switched to keyless Esri World Street Map (2026-12-16).**
`views/cart/index.ejs` now uses the Esri World Street Map tile template
`https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}`
with `maxZoom: 19` and `attribution: "&copy; Esri"` instead of CARTO, removing the
"API KEY REQUIRED" watermark without adding any key. The existing `tileerror`
fallback and all geolocation/pin behaviour are unchanged.
`tests/unit/delivery-browser-flow.test.js` asserts the Esri URL and attribution
(7/7 pass). `node scripts/check-goal.mjs` → 13/13. `verify --full` → 956/958,
only the 2 deferred Category Timings failures (`inventory.test.js:658`,
`shop-hours.test.js:1621`). Real-device tile rendering not viewed here.

**Delivery Timings (2026-12-16).** Added an optional daily delivery window to
the Shop Delivery card: additive `Shop.deliveryStartTime` / `deliveryEndTime`
("HH:MM" IST, default ""). `utils/delivery.js` adds validation plus same-day
and past-midnight IST matching (start inclusive, end exclusive; empty, partial
or invalid window = unrestricted) and enforces it in `validateDeliveryRequest`
(all four checkout paths already call it; pickup returns before the check).
`POST /vendor/menu/delivery` validates the window first and rejects partial,
invalid or equal times without saving anything; blank both clears the window.
The cart hides Delivery and shows "Delivery available <window>" when outside
the window; cart hint/layout and pickup flow are otherwise unchanged. Tests
extended: `delivery-settings.test.js` 14/14, `delivery-checkout.test.js` 20/20,
`delivery-browser-flow.test.js` 9/9. `verify --full` 972 tests, 970 pass,
2 fail (the same deferred `inventory.test.js:658` and
`shop-hours.test.js:1621`). `check-goal.mjs` 13/13.

**Promo carousel restyle + auto-rotate (2026-12-16).** `views/partials/promo-carousel.ejs`
now renders a horizontal split card: text panel left (title, italic subtitle,
orange gradient pill CTA) and image right inside one `/promotions/:id/click`
link; `public/styles.css` styles the 55/45 split, rounded 20px card, warm
cream/orange surface and stacks text above image under 480px. Dots stay
orange-pill/grey and only render for 2+ slides. `public/js/promo-carousel.js`
adds 5s auto-rotate with wrap, pauses on hover, touch, hidden tab and
prefers-reduced-motion, while keeping dot-click and swipe. New
`tests/unit/promo-carousel-browser.test.js` boots the real server on in-memory
Mongo, seeds 2 live promos, logs in as student and verifies split structure,
2 dots, dot switch, click increment, no overflow at 320/375/390/768, mobile
stacking and auto-rotate. `promotion.test.js` stays 18/18; `verify --full`
973 tests / 971 pass / 2 fail (same deferred Category Timings failures);
`check-goal.mjs` 13/13. Guests still see no promos because home query stays
inside `if (req.user)` (unchanged, noted only).

**Vendor TWA push notification reliability hardening (2026-12-24).** Read-only
audit found the TWA relies on Chrome Web Push (no native Firebase Messaging
service), vendors lacked an explicit permission/token prompt, `header.ejs` did
not expose vendor FCM endpoints, order notifications deep-linked to the pending
queue, and FCM Android messages used `ttl: 0` (dropped while offline).
Added a vendor Pending Orders notification opt-in card
(`views/partials/vendor-notifications-prompt.ejs` +
`public/js/vendor-notifications-prompt.js`) that requests permission on click
and registers immediately through `window.__FCM_RETRY__`, with blocked/permission
states; removed the old silent page-load permission request in
`views/vendor/pending-orders.ejs`. `views/partials/header.ejs` now sets vendor
FCM register/unregister URLs explicitly. `utils/notification-dispatch.js` sets
vendor `click_action` to `/vendor/orders/:id` and Android `ttl: 3600`.
`tests/unit/vendor-notifications.test.js` added; all affected FCM suites and
new tests pass (49/49 focused). Service-worker and foreground handling now keep
vendor new-order alerts persistent/prominent while student order-ready uses a
normal sound+popup with short vibration and no looping ringtone; vendor
new-order payloads carry `data.type = "new_order"`. Full `npm test`: 1017 tests,
1015 pass, 2 fail — exactly the documented deferred
`tests/unit/inventory.test.js:658` and `tests/unit/shop-hours.test.js:1621`.
No payment/webhook/auth/DB changes, no Render env changes, no APK rebuild or
deployment. Real TWA device verification still requires Render
`FIREBASE_*`/VAPID configuration and an on-device test (force-stop cannot
receive FCM by Android policy).
Follow-up same day: `webpush.fcmOptions.link` was a relative path, which FCM
Web Push rejects; `utils/notification-dispatch.js#absoluteClickUrl` now emits
absolute `https://flashfoods.in/...` links (relative path remains in `data`
for the service worker). Focused notification tests 38/38 pass.

**Notification/ring verification and VAPID recovery (2026-12-24/25).** Live
Render had a mismatched `FIREBASE_VAPID_KEY` (local dev project key) while
serving `flashfoods-production`; FCM `fcmregistrations` returned 401 with
`applicationPubKey`, and a test push to the stale subscription failed
`THIRD_PARTY_PERMISSION_DENIED`. Client now ignores the env VAPID key, uses the
FCM SDK default key, performs a one-time `sdk-default-v1` migration (clears
Firebase IndexedDB + unsubscribes the old wrong-key PushSubscription), and
auto-recovers once on `token-subscribe-failed`. Verified on the vivo:
migration marker set, vendor token `cbeJNOn7…` (142 chars) registered/cached,
and production-service-account test pushes returned `successCount:1` for both
vendor (`flags=0x8`, no auto-cancel) and student order-ready payloads. Added a
first-gesture audio unlock in `views/vendor/pending-orders.ejs` that primes the
shared ringtone Audio (skips priming while already playing) and shows a visible
“Enable sound” prompt on `NotAllowedError`; SW now fetches FCM client JS
`no-store`; notification opt-in prompt auto-hides after token registration.
`vendor-notifications.js` prompt timer tests extended (52 focused pass).
`check-goal.mjs` 13/13 PASS; `verify --full` 1021 tests, 1019 pass, exactly the
2 documented deferred failures (`inventory.test.js:658`,
`shop-hours.test.js:1621`). Device verification still limited by no second
student device/login; verified delivery via production service-account test push.

**Vendor killed-state looping ringtone (2026-12-24/25).** TWA notification
delegation (`DelegationService`) now overrides
`onNotifyNotificationWithChannel`: vendor `new_order` posts on HIGH channel
`flashfoods_vendor_new_order_v2` with `R.raw.ringing_sound.mp3`,
`USAGE_NOTIFICATION_RINGTONE`, `FLAG_INSISTENT` + `FLAG_AUTO_CANCEL`, clears
`FLAG_ONLY_ALERT_ONCE`, and skips replacing an already-active same tag/id;
student `order_ready` falls through to default one-shot. Added raw sound
resource and debug versionCode 4 / versionName 3.1; APK rebuilt/installed on
vivo. Killed-state device test (TWA swiped from recents) with production
service-account push (`successCount:1`): one in.flashfoods.app notification,
`flags=0x14`, MediaPlayer looping active >17s; tap opened
`/vendor/orders/pending` and removed notification. Student push one-shot
MediaPlayer 0.74s, `flags=0x8`, no INSISTENT. SW template + legacy SW now skip
`onBackgroundMessage` display when SDK already displays `payload.notification`
to avoid duplicate alerts. Temporary device test toggles restored. Focused
tests 53/53; `check-goal` 13/13; `verify --full` 1022 tests, 1020 pass, exactly
the two deferred failures. Delegation on the phone required temporarily
approving the debug TWA domain and disabling the Chrome WebAPK for that origin
(restored after test); production requires a verified TWA or uninstalling the
conflicting Chrome WebAPK.

**Stale vendor FCM token cleanup (2026-12-24/25).** `firebase-client.js` now
intercepts `/logout` form submits, posts the stored device token to the
role-specific unregister endpoint (1.5s deadline), clears the local token /
`fcm_vendor` binding, then submits logout. `/api/fcm/student/register` now
releases/migrates a token already bound to a vendor on the same shared device
to the logged-in student (keeping another student's token as 409). Added
focused client logout + route migration tests. `check-goal` 13/13; `verify
--full` 1022 tests, 1020 pass, exactly the 2 deferred failures.
