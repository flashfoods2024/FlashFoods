# Executive Summary — Order Fulfilment Diagnosis

Date: 2026-12-08
Revision investigated: `e681f46bc1d1881df267f017ddd5ce8a12400b19` (`feat(orders): add semi-automated order fulfilment`)
Deployed revision (verified from `GET /version.json`): `buildId: e681f46-2026-12-04T12-02-37-380Z`, `commit: e681f46…`
Mode: read-only. No application file, database record, configuration or deployment was changed.

**Evidence limitation, stated up front:** the three screenshots described in the brief are not present as files in the workspace (no image was attached to this session, and no matching image exists in the repository). Visual claims below are therefore derived from the written description of the screenshots plus the code and the live, read-only database state — not from pixel inspection. That does not affect the root causes, which are established from code and persisted data.

---

## The headline

**The scheduler is not broken. Auto-ready is running in production.**

Four independent evidence lines establish this:

1. The deployed build is exactly the commit under investigation.
2. The automation test suite passes 19/19 locally (including two-process races and SIGKILL restart).
3. A local boot of the real `server.js` against a throwaway Mongo transitioned an overdue accepted order on the boot sweep.
4. **Production data contains 9 unambiguous automatic transitions**: `Order.readyAt = Order.pickupTime + 11…18 s` with `pickupTime` on an exact `:00` slot boundary, under `orderAutomation.autoReadyAtPickupTime: true`, most recently on 2026-12-08. Manual clicks never land 11–18 s after a slot minute.

What actually fails is **eligibility, not execution**: the automation opt-in is persisted invisibly, and eligibility is frozen at *acceptance*.

| Issue | Root cause | Confidence | Severity | Proposed fix |
|---|---|---|---|---|
| Auto-ready "not working" | **Eligibility is silent and snapshot-locked.** (1) `Shop.orderAutomation.autoReadyAtPickupTime` is persisted correctly by the route, but only when the vendor clicks the one "Save Settings" button on that specific card; the switch is a bare checkbox with no JS, no auto-submit and no unsaved-state indicator, so the UI can show ON while MongoDB has no value (confirmed: `orderAutomation` is **absent** on 2 of 4 production shops). (2) Acceptance copies that value onto the order and it is never re-read, so every order accepted before the save — or accepted while the setting was off — is permanently ineligible (confirmed: 34 Well B + 18 testing-shop orders carry `false`/missing snapshots). Nothing in the vendor UI shows an order's snapshot, so the failure is indistinguishable from a scheduler fault. The screenshot cannot by itself prove which shop it shows or whether the save was pressed; both mechanisms are nevertheless confirmed to exist in production, and the same fix addresses both. | **CONFIRMED** (mechanism + production data). The scheduler itself is **exonerated**. | Medium — feature works when saved, but fails silently and is un-diagnosable by the vendor | Show persisted state + unsaved-change state on the settings card; surface the per-order eligibility badge on Pending Orders; log non-idle sweeps. Optional explicit "apply to already-accepted orders" action. No scheduler rewrite. |
| OTP UI still visible | **Two verification surfaces were kept and a third still exists; Complete Order was inserted above the legacy block rather than restructuring it.** The always-visible global "Pickup Verification" card (`pending-orders.ejs:300–317`), the per-order "Pickup code / Verify OTP" form (`:395–401`) and its JS re-creation (`cardHtml()`, `:494–503`) are all unconditional. A third OTP-only form survives on the order details page (`order-details.ejs:57`) with **no Complete Order at all**. `.Business Rules` §9 documents the multi-surface layout as intentional legacy. No CSS hides any of it at any breakpoint. | **CONFIRMED** (code + CSS, no production access needed) | Low–Medium — no data risk; costs clicks and clutters the primary workflow; one client-side pre-check can reject a valid OTP | Primary per card = Complete Order; move OTP/QR behind a native `<details>` "More verification options"; demote the global panel to one collapsed section (single QR scanner); add Complete Order to order details; keep all endpoints. |

---

## Answers to the ten verdict questions

1. **Why is auto-ready not working as expected?** Because "toggle ON" is not the same fact as "this order is eligible". The setting must be saved (it is not, on 2 of 4 shops), and eligibility is frozen onto the order *at acceptance*. Orders accepted earlier never become eligible, and the UI never shows which state an order is in.
2. **Where is the problem?** Setting persistence (UI affordance) and snapshot timing — **not** scheduler execution, dates, status names, atomicity, multi-instance or Render.
3. **Primary root cause:** the automation opt-in is persisted invisibly and eligibility is snapshotted at acceptance with no feedback.
4. **Contributing causes:** sweeps are silent unless they transition or throw (exceptions *are* logged; idle/conflict/data-shape no-ops are not); no per-order snapshot indicator; one production transition fired 288 s late (consistent with process sleep/restart; needs runtime logs — see open items).
5. **Why does OTP remain visible?** It was never removed: the global panel and per-order form are unconditional legacy UI, and the feature added Complete Order above them.
6. **Duplicated or intentional?** Both. Intentional per `.AI/Business Rules.md` §9 ("OTP bar, per-order OTP, QR scanner"), and duplicated in four places (global SSR, per-card SSR, per-card JS re-render, details page).
7. **Cleanest way to keep OTP/QR optional?** Progressive disclosure: primary Complete Order per card, secondary `<details>` containing the existing OTP form and a Scan-QR trigger; one collapsed global verification section for the shared QR scanner. Backend untouched.
8. **Files to change:** `views/vendor/pending-orders.ejs`, `views/vendor/order-details.ejs`, `views/partials/menu-manager.ejs`, `routes/vendor.js` (payload/flash only), `server.js` (logging only). Optional: `utils/order-readiness.js` (log-only, no logic).
9. **Tests that must pass:** see `TEST-PLAN.md`; minimum: existing `order-automation` + `vendor-manual-complete` + `f07-pickup` + full `npm test`, plus the new UI/eligibility assertions.
10. **Other issues found:** silent non-transition sweep summaries (exceptions *are* logged); a 288 s late transition; a snapshot of `true` can be stored with a `null` pickup time and never fire; no upper lateness bound; the global OTP form's client-side pre-check fails before the first poll; polling wipes a half-typed per-card OTP; OTP values are shipped in `pending.json` for every ready order; the details page cannot complete an order manually; no multi-instance Socket.IO adapter.

---

## Where the evidence lives

- `AUTO-READY-ROOT-CAUSE.md` — full seven-stage trace with the diagnostic matrix filled in.
- `OTP-UI-ROOT-CAUSE.md` — exact render sites, conditions, CSS, and handler mapping.
- `PROPOSED-FIXES.md` — file-by-file design, pseudocode, expected behaviour.
- `REGRESSION-RISK.md` — race and lifecycle analysis.
- `TEST-PLAN.md` — targeted verification.
- `EVIDENCE-AND-FILE-REFERENCES.md` — commands, queries, line numbers, reproduction, and the independent-review outcome.

## Verdict

**ROOT CAUSE CONFIRMED — READY FOR TARGETED IMPLEMENTATION.**
The original hypothesis ("the scheduler is not running / cannot find the order") is disproven. The remaining production-runtime question is a single 288-second-late transition, which the fix's logging requirement resolves without blocking implementation.
