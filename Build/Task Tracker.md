# Task Tracker

- [x] Phase 0: re-read report, rules, orchestrator; verify findings against source; inspect Git state.
- [x] `OtpChallenge` additive schema change (two purposes, conditional identity fields).
- [x] Shared OTP issuance/verification parameterised by purpose.
- [x] `POST /signup/manual` (validation, uniqueness, bcrypt, pending hash only).
- [x] Shared phone / verify / resend / cancel handlers for both flows.
- [x] Account creation from verified challenge only; manual hash + no `googleId`.
- [x] Signup page offers both entry points; password toggle, autocomplete, input types.
- [x] Flow-aware phone/verify views; login hint for Google-created accounts.
- [x] `tests/unit/manual-signup.test.js` (17 tests, all pass).
- [x] Update `tests/unit/google-auth.test.js` and `tests/login.spec.js` to the new contract.
- [x] Google suite 44/44; redirect suite 5/5.
- [x] Full `npm test`: 572/582 (10 pre-existing UI failures per `.AI/Status.md`, non-auth).
- [x] `node --check`, EJS compile, `git diff --check`.
- [x] Docs corrected; implementation report written.
- [ ] Commit — deliberately not done (user did not ask).

---

# Task 2 — Student menu: available items first

- [x] Inspected the student menu path (`routes/shops.js` → `views/shops/menu.ejs` → partial).
- [x] Confirmed `MenuItem.available` from `decorateMenuItem` is the authoritative field; no new field.
- [x] Added stable availability partition in `utils/menu-sort.js` (non-mutating, order-preserving).
- [x] Applied it in `routes/shops.js` after the existing name sort.
- [x] Re-applied the same grouping on live `menu:availability` updates, keyed by `data-index`.
- [x] Added `tests/unit/menu-availability-sort.test.js` (9 tests).
- [x] New suite 9/9; related suites 104/104; full `npm test` 581/591 with the known 10 pre-existing vendor/UI failures.
- [x] Docs and `Build/Reports/FLASHFOODS_STUDENT_MENU_AVAILABILITY_SORT_REPORT.md` written.
- [x] Graph refreshed once (`utils/menu-sort.js` present; no `Build/` nodes).
- [ ] Commit — deliberately not done.
