# FlashFoods — Manual Email/Password Signup: Implementation Report

> Phase 2 of the authentication work. Diagnosed in
> `Build/Reports/FLASHFOODS_AUTHENTICATION_DIAGNOSTIC_REPORT.md`; implemented and verified in
> this session (2026-11-13, revision `ea01b19` plus the pre-existing uncommitted OAuth guard).
> No commit, push or deployment was performed.

---

## 1. Implementation summary

Student registration now has two entry points that converge on the **same** phone step, code
issuance, verification, account creation and session establishment:

- **Google** — unchanged OAuth redirect, PKCE/state, verified identity, `googleId` challenge.
- **Manual email + password** — new `POST /signup/manual` validates the address and password,
  stores only a bcrypt hash, then reuses `/signup/phone` → `/signup/verify`.

`OtpChallenge` was extended additively: a second `purpose`, conditional `googleId` /
`passwordHash`, same code hash, caps, TTL and indexes. No user document is created before the
emailed code is verified, and no plaintext password is written to the database, session, logs
or templates.

The iPhone Google issue was **not** touched or claimed fixed; the manual path is the fallback
the brief requested.

---

## 2. Files changed

| File | Change |
|---|---|
| `models/OtpChallenge.js` | exported the two purposes; `purpose` enum widened; `googleId` required only for `student-registration`; new `passwordHash` required only for `manual-registration`; indexes unchanged |
| `routes/auth.js` | purpose-parameterised hash/issue/verify; flow descriptor; shared phone/verify/resend/cancel factories mounted for both flows; new `POST /signup/manual`; removed the closed `POST /signup` placeholder; same account-creation and session logic for both |
| `views/auth/signup.ejs` | Google button retained; added "or sign up with email", email/password inputs, visibility toggle, min length, mobile-friendly autocomplete/input types, single-submit guard |
| `views/auth/signup-phone.ejs` | identity line and form action follow the active flow (`/signup/google/*` or `/signup/manual/*`) |
| `views/auth/signup-verify.ejs` | verify/resend/cancel actions follow the active flow |
| `views/auth/login.ejs` | static hint that Google-created accounts should use the Google button (no per-email disclosure) |
| `tests/unit/manual-signup.test.js` | **new**, 17 tests covering the manual flow and its edge cases |
| `tests/unit/google-auth.test.js` | updated the assertion that pinned "signup offers Google only"; the pre-existing uncommitted guard tests were preserved |
| `tests/login.spec.js` | updated the same "Google only" browser assertion to the new contract |
| `.AI/Security.md`, `.AI/Business Rules.md`, `.AI/Status.md` | corrected the now-stale "Google-only registration / closed POST /signup" statements |

No other file was modified. The user's pre-existing uncommitted changes (OAuth redirect-origin
guard and its docs/tests) are intact.

---

## 3. Database schema changes

Additive only; **no migration and no document rewrite**.

```
OtpChallenge
  purpose       enum: "student-registration" | "manual-registration"
  googleId      String, required only when purpose = "student-registration"
                (default undefined, so manual documents stay out of the sparse index)
  passwordHash  String, required only when purpose = "manual-registration"
                (bcrypt output; default undefined on Google documents)
  … email, name, phone, otpHash, attempts, sendCount, lastSentAt, expiresAt, consumedAt unchanged
  index { purpose, email } unique   unchanged
  index { expiresAt } TTL           unchanged
```

Existing Google challenge documents remain valid: they already carry
`purpose: "student-registration"` and `googleId`. `User` needed no change — `passwordHash` was
already conditionally required when `googleId` is absent, and `googleId` was already optional
sparse.

---

## 4. New registration dataflow

**Step 1 — `POST /signup/manual`**
normalise email → format check → password length ≥ 6 → existing-email check → `bcrypt.hash(…, 10)`
→ store `{email, name: local part, passwordHash, startedAt}` in the session → redirect
`/signup/phone`. No `User`, no challenge, no email yet.

**Step 2 — `POST /signup/manual/phone`**
validate with `validateIndianPhone` → re-check email uniqueness → `issueRegistrationOtp` with
`purpose: "manual-registration"` and the pending hash → Resend → session holds the challenge id
and phone → `/signup/verify`. The hash moves into the challenge; plaintext never leaves step 1.

**Step 3 — resend (`POST /signup/manual/resend`)** reuses the same issuer, cooldown, send cap
and HMAC; a new code replaces the old one.

**Step 4 — `POST /signup/manual/verify`**
atomic attempt increment → constant-time HMAC compare → atomic `consumedAt` claim → email
re-check → `User.create({name, email, phone, passwordHash, role: "student"})` (no `googleId`) →
`establishStudentSession` (session regeneration) → `/`.

**Cancel (`POST /signup/manual/cancel`)** clears both session slots and deletes the unconsumed
challenge.

---

## 5. Google registration compatibility

The Google routes are the same paths with the same behaviour, now served by the shared
factories:

- `/auth/google/register` → callback → `handleGoogleRegistration` → `/signup/phone`
- `POST /signup/google/phone` → challenge `purpose: "student-registration"` with `googleId`
- `POST /signup/google/verify` → `User.create` with `googleId`, no `passwordHash`
- `/signup/google/resend`, `/signup/google/cancel`

The OTP hash string for Google is byte-identical to before (`student-registration:email:code`),
so any challenge issued before deployment still verifies. OAuth mechanics, redirect guard,
cookies and Google login were not modified. **`tests/unit/google-auth.test.js` → 44/44 pass.**

---

## 6. Manual login compatibility

`POST /login` was not changed. A manual account has a bcrypt `passwordHash` and no `googleId`,
so the existing comparison, `isActive` check and session regeneration work unchanged. A
Google-only account still has no hash and still fails closed with "Invalid credentials"; the
login page now carries static guidance to use the Google button, which does not reveal whether
a given address exists. Password reset is untouched and still works for both account types.

A manual user who later signs in with Google is linked by the existing, unmodified
first-sign-in path, and the password keeps working (existing regression test).

---

## 7. OTP and security behaviour

Preserved exactly, not duplicated: 6-digit CSPRNG, HMAC-SHA256 at rest keyed by
`OTP_SECRET`/`SESSION_SECRET` and now bound to purpose + email, 10-minute expiry, 5 attempts,
5 sends, 60-second cooldown enforced in the atomic update filter, atomic single consumption.

Additional properties:

- The purpose is part of the challenge lookup and the HMAC input, so a Google code cannot
  verify a manual challenge (or vice versa), even for the same email.
- `passwordHash` is never selected into views, flashed, logged or placed in a URL; the code is
  only inside the delivery call.
- Role and identity come from the verified challenge; injected `role`, `email`, `name` or
  `googleId` fields are ignored.
- Concurrent verification cannot create two accounts: the `consumedAt` claim is atomic, the
  pre-create email re-check runs, and `User.email` remains unique with the E11000 handler.
- Account creation still happens **only** after successful verification.

---

## 8. Tests executed and results

| Command | Result |
|---|---|
| `node --test tests/unit/manual-signup.test.js` | **17/17 pass**, exit 0 |
| `node --test tests/unit/google-auth.test.js` | **44/44 pass**, exit 0 |
| `node --test tests/unit/auth-redirect.test.js` | **5/5 pass**, exit 0 |
| `npm test` (full unit suite) | **572/582 pass**, exit 1 — 10 failures |
| `node --check routes/auth.js models/OtpChallenge.js` | clean |
| EJS compile of `signup`, `signup-phone`, `signup-verify`, `login` | clean |
| `git diff --check` | clean |

The 10 full-suite failures are the pre-existing browser/UI checks in
`tests/unit/student-vendor-contact.test.js` (e.g. "contact target is 22px") and the vendor
order-search cases. `.AI/Status.md` records the identical 10 failures at the baseline revision
`5b220db`, and none of those files or behaviours were touched here. They are reported as
pre-existing, not as passes.

---

## 9. Tests not executed, and why

- **Playwright `tests/login.spec.js`** — updated but not run. `tests/global-setup.mjs` writes
  fixture changes to the configured `MONGO_URI` (shop `testing`, vendor linkage), so running it
  could mutate a non-test database, and `playwright.config.js` uses `headless: false` with no
  display in this environment.
- **Live Google OAuth / live Resend** — needs production credentials and a real inbox.
- **iPhone Safari, installed PWA, in-app webviews** — no device access; the manual form uses
  standard inputs, visible labels, `autocomplete="email"` / `"new-password"`, a native
  password toggle button and plain same-origin form posts, which is the iOS-safe shape, but
  that is a code property, not a device test.
- **Database migration** — none exists because the change is additive.

---

## 10. Known limitations

1. **No name field.** Manual accounts start with the email local part as `name` (the Google
   flow already does this when Google returns no display name). A profile edit can change it.
2. **Signup-time email enumeration.** Step 1 refuses an existing address with a clear message,
   matching the existing Google flow. Login responses remain generic.
3. **Duplicate phone numbers remain allowed** — by existing design; no unique phone index was
   added (the audit advised against it).
4. **One live code per email per purpose.** The `{purpose, email}` unique index was kept, so a
   Google and a manual challenge can coexist for one address. Account uniqueness is still
   enforced.
5. **Password maximum length is not enforced**, so bcrypt's 72-byte truncation applies, as it
   already does for password reset and admin-created accounts.
6. **MemoryStore sessions** still lose pending registration state on restart — pre-existing.
7. **Manual signup does not set `googleId`**; a later Google sign-in links it through the
   existing login path, preserving the password.

---

## 11. Deployment considerations

- No new environment variables and no dependency changes.
- No migration or index build. Deploying the new code against an existing database is safe;
  old Google challenge documents remain readable and verifiable.
- Rolling back the code while manual challenges exist leaves those documents to the existing
  TTL index; no account data is affected.
- `RESEND_API_KEY` and `OTP_SECRET`/`SESSION_SECRET` must be present, as before, or delivery
  and hashing fall back exactly as they did for Google registration.
- A deployed smoke test should register one Google account and one manual account, confirm the
  email arrives, verify the code, then log in with both methods.

---

## 12. Rollback considerations

1. Revert the six application files and the two updated tests; delete
   `tests/unit/manual-signup.test.js`.
2. No schema rollback is required: `purpose`, `googleId` and `passwordHash` are additive and
   older code ignores manual-purpose documents. Unconsumed manual challenges expire via TTL.
3. Manually registered users remain valid password accounts and can use password reset; deleting
   them is not necessary and was not done.
4. Restore the previous signup copy/tests if the two entry points must be withdrawn.

---

## 13. Convergence diagram

```
      Option A: Google                                   Option B: Email + password
 ┌──────────────────────────────┐                  ┌────────────────────────────────────┐
 │ GET /auth/google/register    │                  │ GET  /signup  (form)               │
 │  → Google consent (state+PKCE)│                 │ POST /signup/manual                │
 │  → GET /auth/google/callback │                  │  validate email + password (≥6)    │
 │  → verified {googleId,email} │                  │  reject existing email             │
 └──────────────┬───────────────┘                  │  bcrypt.hash → session only        │
                │                                  └───────────────┬────────────────────┘
                │  session: googleRegistration                     │ session: manualRegistration
                ▼                                                  ▼
        ┌───────────────────────────────────────────────────────────────────┐
        │ GET  /signup/phone        (shared screen, mode = google|manual)   │
        │ POST /signup/{google|manual}/phone                                │
        │   validateIndianPhone → re-check email → issueRegistrationOtp     │
        │   purpose + email + name + phone + {googleId | passwordHash}      │
        └───────────────────────────────┬───────────────────────────────────┘
                                        ▼
        ┌───────────────────────────────────────────────────────────────────┐
        │ Resend: same 6-digit CSPRNG code, HMAC(purpose:email:code) at rest│
        │ 10 min · 5 attempts · 5 sends · 60 s cooldown · atomic caps       │
        │ GET  /signup/verify  ·  POST /signup/{flow}/resend · .../cancel   │
        └───────────────────────────────┬───────────────────────────────────┘
                                        ▼
        ┌───────────────────────────────────────────────────────────────────┐
        │ POST /signup/{google|manual}/verify                               │
        │   atomic attempt increment → timing-safe compare → consume        │
        │   re-check email uniqueness → User.create from CHALLENGE data     │
        │     Google: { googleId }        Manual: { passwordHash }          │
        │     always role = "student", phone from challenge                 │
        │   establishStudentSession() → session.regenerate() → "/"          │
        └───────────────────────────────────────────────────────────────────┘

  No User document exists at any point above until the final verify step succeeds.
```

*End of report. No commit, push or deployment was performed; browser and live-provider checks
are reported as not run.*
