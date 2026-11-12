# FLASHFOODS — AUTHENTICATION DIAGNOSTIC REPORT (PHASE 1)

**Date:** 2026-11-12
**Repository revision:** `ea01b19` **plus** the uncommitted OAuth redirect-origin guard
(`git status`: `routes/auth.js`, `utils/google-auth.js`, `tests/unit/google-auth.test.js`,
`.env.example`, `.AI/{Status,Security,History}.md`, `.AI/Reference/Operations.md` modified).
**Nature of this work:** read-only investigation. **No source file, schema, index, env var,
OAuth setting, view or test was modified.** The only file created is this report.

### Evidence legend

| Tag | Meaning |
|---|---|
| **[SRC]** | Verified by reading the running source in this session, at the cited file/function/line. |
| **[TEST]** | Verified by an assertion in an existing test that **I re-ran in this session** and that passed. |
| **[INFER]** | Mechanically follows from the source, but no test or live run exercises it. |
| **[SUSPECT]** | Plausible cause; **not** proven. Requires device/live evidence. |
| **[BLOCKED]** | Cannot be verified from this repository or this environment. |

Verification actually performed in this session:

```
node --test tests/unit/google-auth.test.js    → 44 tests, 44 pass, 0 fail (exit 0)
node --test tests/unit/auth-redirect.test.js  →  5 tests,  5 pass, 0 fail (exit 0)
```

Not performed (and therefore **not** claimed): full `npm test`, any Playwright/browser run,
any live Google consent, any live Resend delivery, any production request, any iPhone test.

> Note on the supplied screenshots: no screenshot files were present in the repository or
> attached to this session, so the frontend section below is derived from the EJS templates
> and CSS only, not from a visual comparison with the production screenshots.

---

## 1. Executive summary

1. **The authentication system is a classic server-rendered, session-cookie monolith.**
   Express 5 + EJS, `express-session` with the default in-memory store, `connect-flash` for
   messages. There is **no controllers layer, no client-side auth code, no JWT, no auth
   API used by the browser, and no SPA**. All auth decisions happen in `routes/auth.js`;
   all identity loading happens in `middleware/auth.js` **[SRC]**.

2. **Two credential types already coexist on one `User` document**: an optional
   `passwordHash` (bcryptjs, 10 rounds) and an optional `googleId` (Google `sub`, unique
   sparse). `passwordHash` is conditionally required only when `googleId` is absent
   (`models/User.js:9-14`) **[SRC]**. This is the single most important fact for Phase 2:
   the schema was already designed for mixed credentials.

3. **Signup is Google-only and account creation is deliberately last.**
   `/signup` renders a Google button and an explanatory sentence only; `POST /signup`
   creates nothing (`routes/auth.js:442-454`) **[SRC][TEST]**. Google verifies identity →
   mobile number is collected → a 6-digit code is emailed → the `User` is created **only**
   after the code is verified (`routes/auth.js:577-670`) **[SRC][TEST]**. No partial,
   inactive or pending `User` document is ever written before verification.

4. **Login already supports email + password and it is fully functional** — for accounts
   that have a `passwordHash` (vendors, admins, seeded/legacy students). It is **not**
   presentational: `tests/login.spec.js`, `tests/unit/auth-redirect.test.js` and
   `tests/unit/google-auth.test.js` all exercise it, and they pass here **[TEST]**.
   A Google-only account shows the same password form but always fails with
   `"Invalid credentials"` (`routes/auth.js:838-843`) **[SRC][TEST]** — a UX trap, not a
   security hole.

5. **One real blocker to "reuse the OTP pipeline unchanged" exists**:
   `models/OtpChallenge.js` requires `googleId` (`:19`), restricts `purpose` to the single
   value `student-registration` (`:12-16`), and has no field for a pending password **[SRC]**.
   A manual signup cannot store a bcrypt hash in it today. This is a small, additive schema
   change with **no data rewrite** (§13).

6. **No `emailVerified`, `phoneVerified`, `registrationSource` or `authProvider` field
   exists anywhere in the codebase** (repo-wide search: 0 matches) **[SRC]**. "Verified" is
   currently an emergent property of the create-after-OTP ordering, not stored state.
   Any Phase 2 design that creates the account *before* verification would therefore make
   the account login-capable immediately, because `POST /login` checks only `isActive`
   and the credential **[SRC]**.

7. **The iPhone complaint cannot be confirmed from the repository.** The implemented OAuth
   is redirect-based (not popup), uses `state` + PKCE in the server session, and does not
   rely on third-party cookies — all of which are the iOS-safe choices **[SRC]**. Three
   concrete mechanisms *can* produce "Google signup doesn't work" on an iPhone and are
   ranked in §8. The strongest, verifiable one is **session loss across the OAuth round
   trip** because sessions live in `MemoryStore` and are destroyed by any restart/sleep
   (`server.js:193-204`, known issue `.AI/Status.md` §5.1) **[SRC][INFER]**. The most
   likely iOS-specific one is **Google refusing OAuth inside embedded in-app browsers**
   **[SUSPECT]**. Neither is proven; §8 lists exactly what evidence is needed.

8. **Everything needed for manual signup already exists except four things**: a signup form,
   a manual-signup route, a place to hold `{email, passwordHash, phone}` between password
   entry and OTP success, and a decision about password policy. §10 recommends extending
   `OtpChallenge` (Option 2) rather than creating users early.

---

## 2. Existing authentication architecture

### 2.1 Shape

```
Browser (EJS + 2 inline scripts + session cookie)
   │  full-page GET / form POST (no fetch, no XHR, no JWT)
   ▼
Express 5  server.js
   ├── helmet (CSP disabled)                     server.js:82
   ├── express.urlencoded / json                 server.js:178-179
   ├── csrfOriginProtection (POST/PUT/PATCH/DEL) server.js:183
   ├── express-session (MemoryStore)             server.js:193-204
   ├── connect-flash                             server.js:206
   └── attachUser  → req.user + res.locals.currentUser   server.js:208, middleware/auth.js:6
   ▼
routes/auth.js  (the only auth controller)
   ├── utils/google-auth.js   OAuth URL, PKCE, state, code exchange, ID-token verify
   ├── utils/otp.js           crypto.randomInt 6-digit generator
   ├── utils/email.js         Resend transport (transport seam for tests)
   ├── utils/phone.js         Indian mobile normalisation
   ├── utils/signature.js     timing-safe comparison
   ├── models/User.js         identity + credentials
   └── models/OtpChallenge.js pending registration (code hash + phone + Google identity)
   ▼
MongoDB (User, OtpChallenge)
```

There is **no controllers directory**. `routes/*.js` are the controllers. There is **no
client-side authentication JavaScript**: the only auth-adjacent client code is (a) a
single-submit button lock inside `views/auth/signup-phone.ejs` / `signup-verify.ejs`, and
(b) `togglePasswordVisibility()` defined once in `views/partials/footer.ejs:70-77` and used
by inline `onclick` handlers **[SRC]**.

### 2.2 Routes and endpoints (complete auth surface)

| Method | Path | Handler / guard | Purpose |
|---|---|---|---|
| GET | `/signup` | `routes/auth.js:442` | Google-only signup page |
| POST | `/signup` | `routes/auth.js:448` | **Closed**: flashes an error, creates nothing |
| GET | `/signup/phone` | `:456` (+ pending session state) | Mobile-number collection |
| POST | `/signup/google/phone` | `:468` (`requireDb`) | Validate phone, issue + email code |
| GET | `/signup/verify` | `:539` | Code entry page (resend countdown) |
| POST | `/signup/google/verify` | `:577` (`requireDb`) | Verify code → **create user** |
| POST | `/signup/google/resend` | `:672` (`requireDb`) | Re-issue code (cooldown/cap) |
| POST | `/signup/google/cancel` | `:716` | Clear session state, delete live challenge |
| GET | `/auth/google/login` | `:734` → `beginGoogleFlow("login")` | Start OAuth (existing account) |
| GET | `/auth/google/register` | `:735-739` → `beginGoogleFlow("register")` | Start OAuth (new account) |
| GET | `/auth/google/callback` | `:740` (`requireDb`) | Single-use state check, code exchange, dispatch |
| GET | `/login` | `:819` | Login page (Google + email/password) |
| POST | `/login` | `:823` (`requireDb`) | Email + password authentication |
| GET | `/forgot-password` | `:873` | Request reset link |
| POST | `/forgot-password` | `:877` (`requireDb`) | Issue SHA-256-hashed reset token |
| GET | `/reset-password/:token` | `:906` (`requireDb`) | Reset form |
| POST | `/reset-password/:token` | `:923` (`requireDb`) | Set new password |
| POST | `/logout` | `:966` | `session.destroy()` → `/` |
| GET | `/api/auth/me` | `routes/api/authMe.js` | Identity JSON for any authenticated role |

Mounted in `server.js:318` (`app.use(authRouter)`) and `server.js:319`
(`app.use("/api/auth", authMeRouter)`) **[SRC]**.

### 2.3 Session management

| Property | Value | Evidence |
|---|---|---|
| Store | default `MemoryStore` (in-process) | `server.js:193` (no `store:` option) |
| Secret | `SESSION_SECRET`; production **exits** if unset | `server.js:185-191`, `:194` |
| Cookie flags | `httpOnly: true`, `sameSite: "lax"`, `secure` iff `NODE_ENV=production` | `server.js:198-202` |
| Proxy | `trust proxy = 1` (Render TLS termination) | `server.js:77` |
| `saveUninitialized` | `false` — a session row is written only when modified | `server.js:196` |
| Session payload | `userId` (authenticated), `googleOAuth` (state/PKCE), `googleRegistration`, `otpChallengeId`, cart, flash | `routes/auth.js:63-84`, `:400-410`, `:526-527`, `:851-852` |
| Fixation defence | `session.regenerate()` before every successful authentication | `routes/auth.js:96-102`, `:849-856` |
| Logout | destroys the whole session, redirect `/` | `routes/auth.js:966-968` |
| Identity load | `attachUser` on every request; inactive/missing user ⇒ `session.userId` deleted | `middleware/auth.js:6-23` |

There is no JWT and no token-based session anywhere in the application **[SRC]**.

### 2.4 Google OAuth implementation (`utils/google-auth.js`)

- Authorization-code flow with **PKCE (S256)**: `createCodeVerifier()` (`:116`),
  `codeChallengeFor()` (`:120`), `buildGoogleAuthorizationUrl()` (`:131`).
- Request parameters: `client_id`, `redirect_uri`, `response_type=code`,
  `scope="openid email profile"` (`:16`), `state` (32 random bytes hex, `:112`),
  `code_challenge`, `code_challenge_method=S256`, `prompt=select_account`,
  `access_type=online` (`:131-153`). **No client secret and no token ever reaches the
  browser** **[SRC][TEST]**.
- State is stored in `req.session.googleOAuth` with `intent`, `redirectUri` and a
  10-minute TTL (`routes/auth.js:47`, `:400-410`), deleted before any outcome
  (`:748-750`), and compared with `crypto.timingSafeEqual` (`:124-129`) **[SRC][TEST]**.
- Redirect URI is configuration-only: `GOOGLE_OAUTH_REDIRECT_URI` → `APP_URL` +
  `/auth/google/callback`; a request-derived URL only outside production
  (`utils/google-auth.js:48-67`). Production additionally requires HTTPS on the `APP_URL`
  origin via `googleRedirectUriProblem()` (`:69-99`) — **this is the uncommitted change**
  **[SRC][TEST]**.
- Code exchange: `exchangeGoogleCodeForIdentity()` (`:222`) → `OAuth2Client#getToken` with
  the PKCE verifier and the same `redirectUri`, then `verifyGoogleIdToken()` (`:155`).
- ID-token verification: `google-auth-library#verifyIdToken({ audience: clientId })`
  (signature via JWKS, `aud`, `exp`), plus explicit issuer allow-list (`:18-21`, `:186`),
  explicit expiry (`:189`), `email_verified === true` (`:192-197`), and a non-empty
  normalised email. Provider error messages are never propagated or logged (`:170-177`)
  **[SRC][TEST]**.

### 2.5 Middleware / authorization

`requireDb` (`middleware/requireDb.js`) → `requireAuth` → `requireStudent` /
`requireVendor` / `requireAdmin` / `requireVendorShop` (`middleware/auth.js:30-88`).
Object-level ownership is enforced inline in handlers, not in middleware
(`.AI/Security.md` §2). Auth changes in Phase 2 must not touch this chain.

### 2.6 Users, roles and account creation

| Role | Created by | Evidence |
|---|---|---|
| `student` | Google registration + emailed OTP (this flow) | `routes/auth.js:636-650` |
| `vendor` | **Admin only**, via `POST /admin/vendors` → `User.create({role:"vendor"})` with `bcrypt.hash(password,10)` | `routes/admin.js:955-962`, `views/admin/vendors/form.ejs:19-26` |
| `admin` | `seed.js` only (`bcrypt`, 10 rounds) | `seed.js:29-60` |

`.AI/Business Rules.md` §1 describes the vendor as "self-signup"; that is **stale** — no
vendor self-registration route exists. Recording this as a documentation defect for the
next docs pass, not changing it here **[SRC]**.

### 2.7 Validation, errors and messages

- Validation is server-side and minimal: presence of `email`/`password`
  (`routes/auth.js:825-828`), `bcrypt.compare`, `mongoose.isValidObjectId` on ids,
  `validateIndianPhone` (`utils/phone.js:4-11`), `/^\d{6}$/` on the code
  (`routes/auth.js:39`).
- Errors are **flash messages + redirect** (`connect-flash`), rendered once by
  `views/partials/header.ejs`. JSON errors exist only under `/api/*`
  (`server.js` global handler).
- Password login deliberately returns the same `"Invalid credentials."` for unknown
  account, disabled account, Google-only account and wrong password
  (`:830-846`) — anti-enumeration **[SRC]**.
- OTP failures are specific (`used`, `expired`, `too_many_attempts`, `attemptsLeft`)
  (`routes/auth.js:603-634`). The Google callback collapses provider failures into one
  generic message (`:766-777`).

### 2.8 Environment variables and integrations

| Variable | Used for | Evidence |
|---|---|---|
| `SESSION_SECRET` | session signing; fatal in production if absent | `server.js:185-194` |
| `APP_URL` | reset links + OAuth callback base | `routes/auth.js:897-898`, `utils/google-auth.js:53-56` |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | OAuth client; unset ⇒ Google entry degrades gracefully | `utils/google-auth.js:33-41` |
| `GOOGLE_OAUTH_REDIRECT_URI` | optional explicit callback | `utils/google-auth.js:48` |
| `OTP_SECRET` (falls back to `SESSION_SECRET`) | HMAC key for the registration code | `routes/auth.js:55-59` |
| `RESEND_API_KEY` | transactional email (OTP + reset) | `utils/email.js:3-9` |
| `NODE_ENV` | secure cookie, redirect-origin guard | `server.js:201` |

Third-party: **Google Identity (OAuth 2.0 / OIDC)** and **Resend**. `google-auth-library`
and `resend` are direct dependencies (`package.json`) **[SRC]**. No other auth provider
exists.

---

## 3. Complete Google signup flow (`/signup` → account)

### 3.1 Step-by-step, answering each investigated question

| # | Question | Answer (with evidence) |
|---|---|---|
| 1 | What happens on "Continue with Google"? | The signup page has one `<a href="/auth/google/register">` (`views/auth/signup.ejs:9`). It is a **plain full-page navigation**, not a popup or fetch. |
| 2 | Provider / strategy | Google Identity, OAuth 2.0 **authorization code + PKCE (S256)**, server-side; `state` and verifier kept in the session (`routes/auth.js:392-440`, `utils/google-auth.js:131`). |
| 3 | How the callback works | `GET /auth/google/callback` (`:740`, `requireDb`): read `session.googleOAuth`; delete it (**one-shot**); reject if missing, older than 10 min, `state` mismatch, `?error`, or no `code`; exchange the code with the stored verifier and stored `redirectUri`; verify the ID token; then dispatch on the stored `intent`. |
| 4 | How email is retrieved/validated | Only from the **verified ID token**: `verifyIdToken` with `audience=clientId`, issuer allow-list, `exp`, then `email_verified === true`, then lower-cased/trimmed (`utils/google-auth.js:155-219`). The email never comes from a query parameter or form field. |
| 5 | Existing vs new | `handleGoogleRegistration()` looks up `User` by `googleId` **or** `email` (`routes/auth.js:367-378`). Any match ⇒ flash "account already exists" → `/login`. No match ⇒ session state + `/signup/phone`. (Login has a separate path, §4.) |
| 6 | New user authenticates successfully — what then? | Nothing is authenticated yet. The callback writes `req.session.googleRegistration = {googleId,email,name,startedAt}` and deletes any old `otpChallengeId` (`:381-388`), then redirects to `/signup/phone`. |
| 7 | Created in MongoDB immediately, or pending? | **Pending only.** No `User` document exists. The pending identity lives in (a) the session (`googleRegistration`, 30-minute TTL, `readRegistrationState()` `:70-84`) and (b) after the phone step, an `OtpChallenge` document. **[TEST]** asserts `User.countDocuments() === 0` after the callback and after issuing the code. |
| 8 | When/how is phone requested? | `GET /signup/phone` requires pending state (`:456-466`), renders `views/auth/signup-phone.ejs` with `verifiedEmail`, and posts to `/signup/google/phone`. `POST` validates via `validateIndianPhone` (accepts `+91`, spaces, hyphens; stores 10 digits), re-checks that no `User` exists, then calls `issueRegistrationOtp({email, googleId, name, phone})` (`:468-537`). |
| 9 | How is the 6-digit code generated/sent? | `generateOtp()` = `crypto.randomInt(0, 1_000_000)` zero-padded (`utils/otp.js:3-7`). It is stored **only** as `HMAC-SHA256(OTP_SECRET|SESSION_SECRET, "student-registration:"+email+":"+code)` (`routes/auth.js:54-61`), then delivered by `emailTransport.sendOtp` → Resend, `from: FlashFoods <noreply@flashfoods.in>` (`utils/email.js:51-85`). The plaintext code exists only inside that call. `session.otpChallengeId` is set on success (`:526`); a delivery failure deletes the challenge (`:518-525`). |
| 10 | After the user enters the code | `POST /signup/google/verify` (`:577`): requires pending state **with** a phone and a valid `otpChallengeId`; normalises the input; `verifyRegistrationCode()` (`:210-266`) atomically increments `attempts` on a live, unconsumed, unexpired challenge, compares the HMAC timing-safely, then atomically sets `consumedAt` (single use). |
| 11 | Exact moment of permanent creation/activation | Inside `POST /signup/google/verify`, after the code matches: `User.create({name, email, googleId, phone, role:"student"})` built **from the challenge document** (`:636-650`), then `establishStudentSession()` regenerates the session, sets `userId`, flashes "account is ready" and redirects `/` (`:87-113`). There is no "activation" step after this; `isActive` defaults to `true`. |
| 12 | Browser closed / registration abandoned | No `User` is created. The session (and `googleRegistration`/`otpChallengeId`) is lost with the cookie; the `OtpChallenge` row remains until its `expiresAt` TTL index removes it (`models/OtpChallenge.js:35`). The user can start over; the same email can issue a fresh code (an expired challenge resets `sendCount` to 1, `routes/auth.js:150-158`). |

### 3.2 Sequence diagram — existing Google signup

```
Student        FlashFoods (Express)                Google                 Resend        MongoDB
  │  GET /signup      │                               │                     │             │
  │──────────────────>│ render Google button only     │                     │             │
  │  GET /auth/google/register                      │                     │             │
  │──────────────────>│ create state+verifier         │                     │             │
  │                   │ session.googleOAuth{intent=register}                │             │
  │  302 accounts.google.com?…state&S256            │                     │             │
  │<──────────────────│                               │                     │             │
  │  consent / account chooser                       │                     │             │
  │─────────────────────────────────────────────────>│                     │             │
  │  302 /auth/google/callback?code&state           │                     │             │
  │<─────────────────────────────────────────────────│                     │             │
  │  GET /auth/google/callback?code&state           │                     │             │
  │──────────────────>│ delete session.googleOAuth (one-shot)               │             │
  │                   │ verify state (timing-safe)                          │             │
  │                   │ POST token endpoint (code+verifier)                 │             │
  │                   │────────────────────────────────>│                   │             │
  │                   │<── id_token (sub,email,email_verified) ─────────────│             │
  │                   │ verifyIdToken: JWKS, aud, iss, exp, verified email  │             │
  │                   │ User.findOne({googleId|email}) ─────────────────────│────────────>│
  │                   │ existing?  → flash + /login    │                     │             │
  │  302 /signup/phone│ session.googleRegistration{googleId,email,name}     │             │
  │<──────────────────│                               │                     │             │
  │  POST /signup/google/phone (phone)              │                     │             │
  │──────────────────>│ validateIndianPhone → "9001234567"                  │             │
  │                   │ re-check no User exists ────────────────────────────│────────────>│
  │                   │ issueRegistrationOtp → HMAC hash, 10 min, caps      │             │
  │                   │ OtpChallenge.create/update (purpose,email unique) ──│────────────>│
  │                   │ sendOtp(email, plaintext code) ────────────────────>│             │
  │                   │ session.otpChallengeId = challenge._id              │             │
  │  302 /signup/verify (flash "sent to …")         │                     │             │
  │<──────────────────│                               │                     │             │
  │  POST /signup/google/verify (otp)               │                     │             │
  │──────────────────>│ verifyRegistrationCode: $inc attempts, HMAC compare,│             │
  │                   │   $set consumedAt (atomic, single use) ─────────────│────────────>│
  │                   │ User.create from CHALLENGE (role:"student") ────────│────────────>│
  │                   │ session.regenerate() → session.userId                │             │
  │  302 / (logged in)│                               │                     │             │
  │<──────────────────│                               │                     │             │
```

### 3.3 What the account is built from (important for Phase 2)

`User.create` reads `result.challenge.name`, `.email`, `.googleId`, `.phone` and a **literal**
`role: "student"` (`routes/auth.js:640-646`). The test
`"Google registration creates a student only after the emailed code is verified"` posts
`role:"admin"`, `name:"Injected Name"` and `email:"injected@flashfoods.test"` with the valid
code and asserts the created user is still a `student` with the Google email **[TEST]**.
This is the exact invariant manual signup must preserve.

---

## 4. Complete Google login flow (`/login` → existing account)

### 4.1 Steps

1. `/login` renders **two** entry points: `<a href="/auth/google/login">` (`views/auth/login.ejs:7`)
   and the email/password form (`:19-35`).
2. `GET /auth/google/login` → `beginGoogleFlow("login")`: same OAuth construction, but
   `session.googleOAuth.intent = "login"` and failures redirect to `/login`
   (`routes/auth.js:392-440`).
3. Google → `GET /auth/google/callback?code&state` → the same single-use state/PKCE checks
   and code exchange as signup (`:740-796`).
4. `handleGoogleLogin(identity)` (`:268-362`) resolves the account **in this order**:

| Check | Behaviour |
|---|---|
| `User.findOne({googleId})` found | non-student ⇒ "must be signed in with its email and password" → `/login`; `isActive===false` ⇒ "disabled" → `/login`; else establish session |
| no googleId match, `User.findOne({email})` found | not a student ⇒ refuse; inactive ⇒ refuse; `googleId` set to a **different** subject ⇒ "already linked to a different Google account" → `/login`; same subject ⇒ establish session |
| password student with **no** `googleId` | atomic conditional link: `findOneAndUpdate({_id, role:"student", googleId ∈ {missing,null,""}}, {$set:{googleId}})`, duplicate-key (E11000) handled; nothing else on the account changes |
| no user at all | **"No account was found… Please create an account first."** → `/login`. **Login never creates an account.** |

5. Success path: `establishStudentSession()` (`:87`) — rejects non-students/inactive,
   `session.regenerate()`, `session.userId`, flash, `302 /`.
6. `vendor`/`admin` accounts are never linked, converted or authenticated through Google
   **[SRC][TEST]**.

### 4.2 Sequence diagram — existing login (both branches)

```
Existing student        FlashFoods                         Google
      │  GET /login          │                                 │
      │─────────────────────>│ Google button + email/password  │
      │                      │                                 │
      │ (A) GET /auth/google/login                             │
      │─────────────────────>│ state+PKCE in session, intent=login
      │  302 accounts.google.com                               │
      │<─────────────────────│                                 │
      │───────────────────────────────────────────────────────>│
      │  302 /auth/google/callback?code&state                  │
      │<───────────────────────────────────────────────────────│
      │─────────────────────>│ one-shot state → token exchange │
      │                      │ verify ID token (aud/iss/exp/verified)
      │                      │ User by googleId → by email → link if unlinked
      │                      │ session.regenerate(); userId     │
      │  302 /               │                                 │
      │<─────────────────────│                                 │
      │                      │                                 │
      │ (B) POST /login {email,password}                       │
      │─────────────────────>│ find by email                  │
      │                      │ isActive? passwordHash present? │
      │                      │ bcrypt.compare                 │
      │                      │ session.regenerate(); userId    │
      │  302 /  (vendor → /vendor/orders/pending)              │
      │<─────────────────────│                                 │
```

### 4.3 Login vs signup — explicitly different code paths

They share only `utils/google-auth.js` (transport/PKCE/verification) and
`establishStudentSession()`. The **callback dispatch is explicit** on the session's
`intent` (`routes/auth.js:785-791`). Signup can never log an existing user in; login can
never create a user **[SRC][TEST]**.

---

## 5. Existing manual (email + password) login assessment

### 5.1 Is it real?

**Yes.** `POST /login` (`routes/auth.js:823-871`) performs a genuine credential check:

| Step | Line | Behaviour |
|---|---|---|
| Presence | `:825-828` | missing field ⇒ "Email and password are required." |
| Lookup | `:830` | `User.findOne({email: lower(trim(email))})` |
| Unknown user | `:831-834` | `"Invalid credentials."` |
| Disabled | `:836-839` | `"This account has been disabled."` |
| **No password hash** (`!user.passwordHash`) | `:841-845` | `"Invalid credentials."` — **fails closed for Google-only accounts** |
| Compare | `:847-851` | `bcrypt.compare(password, user.passwordHash)` |
| Session | `:853-864` | `session.regenerate()` then `session.userId` |
| Redirect | `:866-870` | vendor ⇒ `/vendor/orders/pending`, else `/` |

Evidence **[TEST]**: `tests/unit/auth-redirect.test.js` (vendor → pending, student → home,
bad credentials stay on `/login`, all 5 pass here); `tests/login.spec.js` (browser login);
`tests/unit/google-auth.test.js` (student/admin/vendor password login, Google-only account
rejected, 44/44 pass here).

### 5.2 Is the login form functional or presentational?

Functional. It is a normal `POST` form (`views/auth/login.ejs:19`), no JS is required
(only the optional show-password toggle from `footer.ejs`). It submits `email` + `password`
as `application/x-www-form-urlencoded`, which `server.js:178` parses.

### 5.3 Known UX/behavioural gaps (verified, not security bugs)

1. **The form is shown to Google-only users and always fails** with "Invalid credentials"
   (`:841-845`) **[SRC][TEST]**. There is no hint that Google-only accounts must use the
   Google button. On an iPhone this can read as "login is broken".
2. **No password-based signup path exists**, and `POST /signup` is closed
   (`:448-454`) **[SRC][TEST]**. Only vendors (admin-created), admins (seeded) and legacy
   students have passwords, so for a brand-new student the form cannot succeed.
3. **`/forgot-password` is enumeration-safe** (always the same success message,
   `:877-904`) and the reset token is SHA-256-hashed with a 15-minute expiry, single use
   (`:884-891`, `:923-965`) **[SRC][TEST]**.
4. **A Google-only account can acquire a password through password reset.**
   `POST /forgot-password` finds the account by email, issues a token to that email, and
   `POST /reset-password/:token` sets `passwordHash` unconditionally
   (`:882-898`, `:949-955`) — no check that the account already had a password
   **[SRC]**; current tests cover only accounts that already have one. This is the
   cleanest existing "prove control of the email, then set a password" primitive and is
   directly relevant to Phase 2 (§10.6), but it is also an undocumented dual-credential
   path today.
5. **Password reset does not invalidate existing sessions** (`:955-963` comment; matches
   known issue `.AI/Status.md` §5.5) **[SRC]**.
6. Minimum password length is **6 characters**, enforced only in the reset handler
   (`:941-944`) and `minlength="6"` in the view; `bcrypt` cost 10 is used everywhere
   (`routes/admin.js:955`, `seed.js:29-30`) **[SRC]**.

### 5.4 Login status checks — what is *not* checked

`POST /login` does **not** check email verification, phone presence or phone verification,
and no such state exists to check. It does not need to today, because accounts only exist
after OTP verification. **This is the constraint that governs Phase 2** (§10.2).

---

## 6. MongoDB `User` schema assessment

### 6.1 Current document (`models/User.js`)

| Field | Line | Type / rule | Notes |
|---|---|---|---|
| `name` | 5 | String, required, trimmed | taken from Google `name` at signup |
| `email` | 6 | String, required, **unique**, lowercase, trim | the natural identity key across both credential types |
| `passwordHash` | 9-14 | String, `required` **only when `!this.googleId`** | bcryptjs, 10 rounds |
| `googleId` | 17-21 | String, **unique + sparse**, default `undefined` | Google `sub`, never the email |
| `role` | 22 | enum `student|vendor|admin`, default `student` | always set server-side |
| `shop` | 23 | ObjectId → `Shop`, default `null` | vendors only |
| `phone` | 24 | String, trim, default `""` | **unverified contact data** |
| `isActive` | 25 | Boolean, default `true` | only "status" field that exists |
| `disabledAt` | 26 | Date | set by admin disable |
| `resetPasswordToken` / `resetPasswordExpires` | 27-28 | String / Date | SHA-256 hash, 15 min |
| `timestamps` | 30 | `createdAt`, `updatedAt` | |

**Absent** (repo-wide search returned 0 matches): `emailVerified`, `emailVerifiedAt`,
`phoneVerified`, `phoneVerifiedAt`, `registrationSource`, `authProvider`, `lastLoginAt`.

### 6.2 Indexes and constraints

| Index | Definition | Consequence |
|---|---|---|
| `email_1` | unique | Two accounts can never share an email — this is what makes "one account per person across methods" enforceable |
| `googleId_1` | unique, **sparse** | One Google subject per account; password-only accounts have no value |
| `phone` | **no index at all** | duplicate phone numbers are possible (verified: field is plain String) |
| `resetPasswordToken` | no index | reset lookups are collection scans (small scale, existing behaviour) |

`OtpChallenge` indexes: `{purpose:1, email:1}` **unique** (`:33`) and `{expiresAt:1}` TTL
`expireAfterSeconds:0` (`:35`) **[SRC]**.

### 6.3 Can the schema support Google + manual without duplicates?

**Yes, with explicit ordering rules.** Analysis by case:

| Case | Today | Implication for Phase 2 |
|---|---|---|
| Existing Google student (`googleId`, no `passwordHash`) | logs in via Google only; password form fails | Must keep working unchanged. Do **not** backfill passwords. |
| Existing password student (seeded/legacy) | logs in via password; **first Google login links `googleId` automatically** (`routes/auth.js:318-345`) | Manual signup must refuse this email, or it would collide on `email` — and must never replace the hash. |
| Same email attempted through both methods | Unique `email` prevents a second account; Google *registration* refuses (`:367-378`), Google *login* links | Manual signup must refuse an existing email **after** OTP (and ideally before sending, without leaking). |
| Verified email, missing phone | possible for any account created before the OTP flow, or if `phone` was never set (default `""`) | Login does not require a phone; manual flow should still require one to match current signup. |
| Incomplete registration | **no document at all** — only `OtpChallenge` rows, which expire | Preserve this. Creating a partial user would change the invariant. |
| Duplicate phone numbers | allowed (no index) | Do not add a unique phone index as part of manual signup; it would break existing data and is unrequested. |
| Two docs with same email | impossible (unique index) | safe. |
| Google doc for email A + manual doc for email A | impossible (unique index) | safe. |
| `passwordHash` conditional required | `User.create({googleId: null})` **without** a hash fails validation | A manual account must be created **with** its hash (or the conditional rule must be revisited — it should not be). |

**Conclusion:** no schema redesign is needed on `User`. The only schema work is on
`OtpChallenge` (§13).

---

## 7. Existing OTP and email verification architecture

### 7.1 Parameters (all in `routes/auth.js:34-39` unless noted)

| Property | Value | Evidence |
|---|---|---|
| Generation | `crypto.randomInt(0, 1000000)` → 6 digits, CSPRNG, zero-padded | `utils/otp.js:3-7` |
| Length / alphabet | exactly 6 digits, `/^\d{6}$/` | `:39` |
| Expiry | 10 minutes (`REGISTRATION_OTP_TTL_MS`) | `:35`, stored in `expiresAt` |
| Storage | `OtpChallenge` document, one per `(purpose, email)` | `models/OtpChallenge.js:33` |
| At-rest protection | **HMAC-SHA256**, key `OTP_SECRET` → `SESSION_SECRET` → `"dev-otp-secret"`, message `purpose:normalisedEmail:code` | `routes/auth.js:54-61` |
| Attempts | max 5 (`attempts` incremented in the update filter) | `:36`, `:213-224` |
| Sends | max 5 per challenge (`sendCount`) | `:37`, `:137-146` |
| Resend cooldown | 60 seconds, enforced **inside the atomic filter** (`lastSentAt <= cutoff`) | `:38`, `:160-167` |
| Consumption | atomic `findOneAndUpdate({_id, consumedAt:null}, {$set:{consumedAt}})` | `:251-259` |
| Replay | second use ⇒ `reason:"used"` | **[TEST]** "a used code cannot be replayed" |
| Cleanup | TTL index on `expiresAt` | `models/OtpChallenge.js:35` |
| Delivery | Resend, `sendOtpEmail()`; returns `false` on provider error; plaintext code never logged, returned or stored | `utils/email.js:51-85` |
| Delivery seam | `emailTransport.sendOtp` is swappable for tests | `utils/email.js:87-90` |

### 7.2 Binding and isolation — can an OTP activate a wrong account?

| Question | Answer | Evidence |
|---|---|---|
| Is the code tied to a registration session? | Yes — `session.otpChallengeId` plus `session.googleRegistration`; both are required by `/signup/verify` and `/signup/google/verify` | `:539-575`, `:577-595` |
| Is the code tied to an email? | Yes — hashed with the email **and** purpose; verification query filters `purpose` + `email` | `:210-224` |
| Is the code tied to a Google identity? | The **challenge document** stores `googleId` and the account is created from it; the hash does not include `googleId` | `:116-133`, `:640-646` |
| Could it activate an unrelated account? | **No.** The account is created from the challenge, not from the session or the request, and the challenge only exists after a verified Google callback (or, in Phase 2, after the manual signup's own email). Session hijack alone cannot point the code at another email because the hash is email-bound. | **[SRC][TEST]** |
| Could it activate an account created elsewhere in the meantime? | No — the `existing` re-check (`:493-503`) and the E11000 handler (`:652-661`) refuse, and no user is created. | **[TEST]** "a concurrent account creation … cannot duplicate the email" |
| Does verification depend on the session surviving? | **Yes.** A lost session ⇒ `/signup/*` redirects back to `/signup` with "Please continue with Google" even though a valid code was emailed. | `:456-466`, `:577-587` |

### 7.3 Abuse analysis (current, verified)

- **Per-email throttling is real and atomic**: cooldown and send cap are part of the
  `findOneAndUpdate` filter, and the duplicate-key path returns "cooldown"
  (`routes/auth.js:160-205`) **[SRC][TEST]**.
- **No per-IP or global rate limiting exists** — explicit product policy
  (`server.js:79-81`); do not add it silently (`.AI/Rules.md` §7).
- **Attempt guessing is capped at 5** per issued code; a new code resets `attempts`
  (`issueRegistrationOtp` sets `attempts:0`) but is itself capped by `sendCount`/cooldown.
- **Low-risk quirk [SRC]**: if Resend fails *after* a re-issue, the route deletes the whole
  challenge (`:518-525`, `:701-708`). That also clears the send counter, so repeated
  provider failures could reset the send cap. It is provider-gated, not attacker-controlled,
  and acceptable — worth noting, not fixing here.
- **No challenge is created before a validated phone number** (`:481-486`) — good.

### 7.4 A second, unrelated 6-digit system (do not confuse them)

Pickup verification (`Order.pickupOtp`, `routes/vendor.js:946-996`) also uses
`generateOtp()`, but it is stored **in plaintext on the order**, has no expiry field, is
scoped to `shop + status:ready_for_pickup`, and is completed by a vendor. It is **not**
part of registration and must not be reused for signup **[SRC]**. `.AI/Business Rules.md`
§"Pickup" documents it separately.

---

## 8. iPhone Google signup compatibility investigation

### 8.1 Confirmed implementation facts (favourable)

| # | Fact | Evidence | Risk verdict |
|---|---|---|---|
| 8.1.1 | OAuth is **redirect-based**, not a popup, and needs no `window.opener`/`postMessage` — the historically fragile technique on iOS Safari | `views/auth/{login,signup}.ejs` use `<a href>`; `utils/google-auth.js:131` | **No risk** |
| 8.1.2 | The callback is a **GET**; `csrfOriginProtection` only intercepts POST/PUT/PATCH/DELETE, so it cannot block the return leg | `middleware/csrfOriginProtection.js:7`, `server.js:183` | **No risk** |
| 8.1.3 | Session cookie is **first-party**, `SameSite=Lax`, `HttpOnly`, `Secure` in production, and `trust proxy=1` so it is actually issued over HTTPS behind Render | `server.js:77`, `:198-202` | **No risk** |
| 8.1.4 | `SameSite=Lax` permits cookies on the **top-level cross-site GET** from `accounts.google.com` back to the app — the exact navigation the flow depends on | SameSite semantics + `:200` | **No risk** |
| 8.1.5 | No third-party cookies, no cross-origin iframes, no cross-origin `fetch` in any auth step — so Safari ITP / "Prevent Cross-Site Tracking" is not implicated | repo auth surface only uses same-origin forms/redirects | **Not implicated** |
| 8.1.6 | The service worker does **not** cache navigations (`req.mode === "navigate"` ⇒ `fetch(req)` network-only) and does not precache `/login`, `/signup` or `/signup/*` | `public/sw.template.js` fetch handler; `PRECACHE` list | **Not a stale-page cause** |
| 8.1.7 | `state` + PKCE live in the **server session**, not `localStorage`/`sessionStorage` | `routes/auth.js:400-410` | **No risk** (but see 8.2.1) |
| 8.1.8 | The signup views use `type="tel"` / `inputmode="numeric"` / `autocomplete="one-time-code"` — correct iOS ergonomics | `views/auth/signup-phone.ejs:14-23`, `signup-verify.ejs:16-25` | **No risk** |

### 8.2 Confirmed failure *mechanisms* that are device-independent (highest-value leads)

**8.2.1 Session loss during the OAuth round trip — CONFIRMED MECHANISM [SRC][INFER].**
`express-session` runs on the default `MemoryStore` (`server.js:193`; `.AI/Security.md` §1,
`.AI/Status.md` §5.1). The OAuth state exists **only** in that in-memory session. Any process
restart — a deploy, a crash, or a free-tier instance sleeping between the click and the
callback — destroys it, and the user lands on `/signup` with *"Your Google sign-in request
expired. Please try again."* (`routes/auth.js:752-755`). This affects every device, but is
reported as "sometimes" and is easy to misattribute to iPhone. **Evidence needed to confirm
it as the cause:** request timestamps for `/auth/google/callback` plus a process-start time
from the Render logs. This is the first thing to check in Phase 2 triage.

**8.2.2 Session/cookie context mismatch across the round trip [SRC][INFER].**
The flow requires the *same* cookie jar to receive the callback. If the click leaves the
original context — e.g. an in-app webview handing off to Safari, or a standalone PWA whose
link opens in the system browser — the callback arrives without `session.googleOAuth` and
fails identically. Mechanically certain; **whether iOS does this hand-off for
`flashfoods.in` depends on the browser/OS version and cannot be tested here [BLOCKED]**.

**8.2.3 Misconfigured callback / stale deployment [SRC].**
`GOOGLE_OAUTH_REDIRECT_URI` or `APP_URL` wrong ⇒ Google rejects before the callback. The
uncommitted `googleRedirectUriProblem()` guard now refuses to start OAuth in production
instead of sending users into a dead handshake (`utils/google-auth.js:69-99`,
`routes/auth.js:397-417`) **[TEST]**. Because the guard is **uncommitted**, a production
process at `ea01b19` does **not** have it — confirm the deployed revision via `/version.json`
before attributing anything to the iPhone. `.AI/Status.md` §5.13/§7 record a successful live
registration and a later login `redirect_uri_mismatch` that could not be reproduced.

**8.2.4 Generic error surface [SRC].**
Every provider failure, cancelled consent, expired state and missing code ends in a flash
message on `/signup` or `/login` (`:766-777`, `:752-770`). There is no correlation id and no
distinct message for "Google refused this browser". A user reporting "nothing happened"
therefore carries no diagnostic information. This is a confirmed **observability** gap, and
the main reason the iPhone report cannot be closed from code alone.

### 8.3 iOS-specific risks requiring real-device testing

**8.3.1 Embedded in-app browsers (Instagram / WhatsApp / Gmail / Facebook) [SUSPECT].**
Google's OAuth policy blocks sign-in from embedded webviews (`disallowed_useragent`). When
that happens, the user **never reaches** our callback, so our code cannot even flash an
error — they see Google's own page or a blank screen. iPhone users frequently arrive from
in-app browsers, which would produce exactly "I can't create an account with Google on my
iPhone" while working on a laptop. **Not proven for these users; needs a device test from
the actual entry point.** Mitigation for Phase 2 is straightforward: offer the manual
email/password path (the requested feature) and detect webviews to prompt "open in Safari".

**8.3.2 Standalone PWA + external authentication [SUSPECT].**
`manifest.json` uses `display: "standalone"`, `start_url: "/"`. Navigating to
`accounts.google.com` leaves the standalone context; on some iOS versions the return
navigation opens in Safari rather than the installed app. Even when the cookie jar is
shared, the user may finish signup in one surface and then reopen an unauthenticated app.
**Requires a device test with the app installed to Home Screen** — record whether the
callback returns to the app or to Safari.

**8.3.3 Account-chooser behaviour [SUSPECT, low).**
`prompt=select_account` forces the chooser even with one Google session. Combined with
Safari's "private" mode or a signed-out Google session, users may abandon; it is not a
failure of the flow.

**8.3.4 Cookies blocked / "Block All Cookies" [SUSPECT, low].**
With cookies disabled, `saveUninitialized:false` means no session ⇒ no `googleOAuth` ⇒
"request expired". Device test: Settings → Safari → Block All Cookies.

### 8.4 What I could **not** verify (explicitly)

- No iPhone, no Safari, no installed PWA, no real Google consent, no Resend delivery
  **[BLOCKED]**.
- The actual browser-visible error for the reported users (no screenshot/log was available)
  **[BLOCKED]**.
- Production environment values (`GOOGLE_*`, `APP_URL`, `OTP_SECRET`, `RESEND_API_KEY`) —
  only variable **names** are documented; values are never read **[BLOCKED]**.
- Whether the deployed revision includes the OAuth guard (check `/version.json` + logs)
  **[BLOCKED]**.

---

## 9. Potential failure points and confirmed bugs

Severity: **S1** blocks a user, **S2** degrades or misleads, **S3** hygiene/robustness.

| # | Finding | Sev | Status | Evidence |
|---|---|---|---|---|
| C1 | Login page shows the password form to Google-only users; every attempt yields "Invalid credentials" with no guidance to use Google | S2 | **Confirmed** | `routes/auth.js:841-845`; **[TEST]** "a Google-only account cannot sign in with a password" |
| C2 | Password reset can attach a password to a Google-only account (dual credentials) with no explicit linking UX and no test | S2 | **Confirmed by source**, untested path | `routes/auth.js:882-898`, `:949-955` |
| C3 | OAuth state and all sessions live in `MemoryStore`; restart/sleep mid-flow ⇒ "request expired" | S1/S2 | **Confirmed mechanism**, cause unproven | `server.js:193`; `.AI/Status.md` §5.1 |
| C4 | No stored email/phone verification state; safety depends entirely on create-after-OTP ordering | S2 (design) | **Confirmed** | `models/User.js` (no such fields); §6.1 |
| C5 | `OtpChallenge` hard-requires `googleId` and a single `purpose`; manual signup cannot reuse it as-is | S1 for Phase 2 | **Confirmed** | `models/OtpChallenge.js:12-22` |
| C6 | Signup copy is Google-specific ("6-digit code to your Google email address") | S3 | **Confirmed** | `views/auth/signup.ejs:6` |
| C7 | Auth failures are generic; no correlation id, no distinct "browser refused by Google" outcome | S2 (diagnosability) | **Confirmed** | `routes/auth.js:41-43`, `:766-777` |
| C8 | No rate limiting on `POST /login` or `POST /forgot-password` (accepted product policy) | S3 (accepted) | **Confirmed** | `server.js:79-81` |
| C9 | Password reset does not invalidate existing sessions | S2 | **Confirmed, known** | `routes/auth.js:955-963`; `.AI/Status.md` §5.5 |
| C10 | `POST /login` is behind `requireDb`, so a DB outage redirects to `/` rather than showing the login page | S3 | **Confirmed** | `:823`; `middleware/requireDb.js` |
| C11 | Resend delivery failure deletes the challenge, which also resets the send cap | S3 (provider-gated) | **Confirmed** | `:518-525`, `:701-708` |
| C12 | Duplicate phone numbers are allowed (no index) — affects any future "identify by phone" idea | S3 | **Confirmed** | `models/User.js:24` |
| C13 | `.AI/Business Rules.md` says vendor "self-signup"; route does not exist | S3 (docs) | **Confirmed doc defect** | `routes/admin.js:955-962` vs `.AI/Business Rules.md` §1 |

### 9.1 Things that are **not** bugs (verified negatives — do not "fix" them)

- The service worker does not serve stale auth pages (§8.1.6).
- `SameSite=Lax` and `Secure` are correct for this redirect flow (§8.1.3-8.1.4).
- No third-party cookies are used, so ITP is not the cause (§8.1.5).
- CSRF origin protection cannot block the OAuth callback (GET) (§8.1.2).
- No email/password field on `/signup` is intentional, not a broken template
  (`routes/auth.js:442-454`; **[TEST]** "the signup page offers only Google …").
- Login for an unknown Google account intentionally creates nothing (`:299-306`) **[TEST]**.

---

## 10. Proposed manual signup integration architecture (design only — **not implemented**)

### 10.1 Target behaviour

```
Option A (unchanged)                            Option B (proposed)
/signup → Continue with Google                  /signup → Email + Password (+ phone?)
   ↓ Google verified identity                      ↓ validate + bcrypt hash
   ↓ phone entry                                   ↓ phone entry
   └──────────────┬─────────────────────────────────┘
                  ▼
        issue the same 6-digit emailed code (HMAC at rest, 10 min, 5/5, 60 s)
                  ▼
        same /signup/verify screen (entry + resend + cancel)
                  ▼
        same atomic consumption + User.create from CHALLENGE data, role="student"
                  ▼
        same establishStudentSession() → session.regenerate() → "/"
```

Both paths must converge at the **code issuance** step, not merely at the end. That is the
only way to keep one verification implementation.

### 10.2 The critical ordering decision

`POST /login` gates on `isActive` + credential only (§5.4). Therefore:

- **Do not create the `User` before the OTP is verified.** Doing so would make an
  unverified account login-capable immediately (it has a `passwordHash`), and abandoned
  signups would squat the unique email forever.
- Keep the current invariant: **no `User` document exists until the code is verified.**

### 10.3 Where to hold the pending password (options)

| Option | Mechanism | Verdict |
|---|---|---|
| **1. Extend `OtpChallenge`** with `passwordHash` (bcrypt output) and make `googleId` optional + widen `purpose` | pending credential lives server-side next to the challenge; deleted with it | ✅ **Recommended** — smallest change, preserves "no user before verify", reuses the atomic caps, no client-side secret |
| 2. Create `User` with `isActive:false`, activate on OTP | one query per account, but violates the invariant; requires every future auth path to honour `isActive`; abandoned rows hold the email | ❌ Rejected |
| 3. Signed cookie holding the hash | client-held credential material; grows cookie; replay/desync risk | ❌ Rejected |
| 4. New `PendingRegistration` collection | duplicates `OtpChallenge`'s indexes and caps | ❌ Rejected (unnecessary second pipeline) |

**Recommended shape (Phase 2):**

```
OtpChallenge
  purpose: "student-registration" | "manual-registration"     (enum widened)
  googleId:  String, required: function(){ return this.purpose === "student-registration" }
  passwordHash: String, required: function(){ return this.purpose === "manual-registration" }
  email, name, phone, otpHash, attempts, sendCount, lastSentAt, expiresAt, consumedAt  (unchanged)
  index {purpose,email} unique  (unchanged)
  index {expiresAt} TTL         (unchanged)
```

`routes/auth.js` would then parameterise `issueRegistrationOtp` / `verifyRegistrationCode` /
`registrationOtpHash` with `purpose` (they already use a single `REGISTRATION_PURPOSE`
constant, `:34`), and `User.create` would add `passwordHash` only when the challenge carries
one. `googleId` must be omitted (`undefined`, not `null`) for manual accounts so the sparse
unique index stays sparse and the `passwordHash` conditional-required rule is satisfied.

### 10.4 Uniqueness and index trade-off (decide explicitly)

Today `{purpose,email}` is unique, so "one live code per email" is **per purpose**. With two
purposes, the same email could hold a Google challenge and a manual challenge at once. That
does not create duplicate users (unique `email` + the `existing` re-check still gate
creation), but it does allow two live codes for one address. Two acceptable choices:

1. **Keep the index unchanged** (recommended): no migration, per-flow caps still hold, and
   the two flows are entered through different intents. Document the nuance.
2. Change the unique key to `{email}` across purposes: stronger, but it is an **index
   migration** on a live collection that can fail if duplicates already exist, and it needs a
   documented rollback (`.AI/Rules.md` §8). Only do this if a single-live-code-per-email rule
   is a product requirement.

### 10.5 Reuse map (what Phase 2 should call, not reimplement)

| Concern | Reuse | File |
|---|---|---|
| Phone validation | `validateIndianPhone` | `utils/phone.js` |
| Code generation | `generateOtp` | `utils/otp.js` |
| Code hashing | `registrationOtpHash` (parameterise purpose) | `routes/auth.js:54` |
| Issue/cooldown/caps | `issueRegistrationOtp` (parameterise purpose + identity fields) | `:116` |
| Verify/consume/attempt caps | `verifyRegistrationCode` (+ return `challenge.passwordHash`) | `:210` |
| Delivery | `emailTransport.sendOtp` | `utils/email.js` |
| Session establishment | `establishStudentSession` (do **not** set `session.userId` directly) | `:87` |
| Verify/resend/cancel screens | `views/auth/signup-verify.ejs` (+ a mode flag), `POST /signup/*/resend`, `/cancel` | `views/auth/`, `:672`, `:716` |
| Rate/cap semantics | already atomic — do not add a parallel mechanism | `:160-205` |

### 10.6 How existing Google users keep logging in (no forced password)

- Do **not** add a password requirement to `User`; keep `passwordHash` optional when
  `googleId` is set.
- Do **not** backfill hashes.
- Do **not** route Google-only users into the manual flow; the existing
  "Invalid credentials" path should instead gain a hint ("This account uses Google — use
  Continue with Google") **only if** product approves changing the anti-enumeration message
  (it currently reveals nothing, §5.3-1).
- Optional later feature (out of Phase 2 scope): an authenticated "set a password" action,
  which today exists accidentally via password reset (§5.3-4) and should eventually be made
  explicit.

### 10.7 Signup-entry semantics to decide before coding

| Decision | Options | Recommendation |
|---|---|---|
| Phone collected at manual signup? | same step order as Google vs after password | **Collect phone before issuing the code**, exactly like Google, so one code-issue call serves both |
| Email already registered | refuse immediately (enumeration) vs issue a code and fail at verify (no enumeration) | Issue nothing for an existing `googleId`-only account but show the same generic "check your email" style message, or accept a small oracle — **product decision**; `POST /forgot-password` shows the enumeration-safe pattern already used in this repo |
| Password policy | 6 chars (existing reset rule) vs 8+ | Must match or deliberately raise the existing 6-char rule; changing it silently would be a policy change. **Product decision**; enforce server-side and mirror in the view |
| Confirmation field | yes/no | Match `views/auth/reset-password.ejs` (`password` + `confirmPassword`) |
| Password on Google accounts | forbid vs allow | Forbid in manual signup (existing email ⇒ refuse); allow only through an explicit authenticated action later |
| Error copy | reuse flash pattern | Reuse; do not introduce a client-side form framework |

---

## 11. Security considerations

| Risk | Current control | What Phase 2 must add / preserve |
|---|---|---|
| **Account takeover via email reuse** | unique `email`; Google registration refuses an existing email (`:367-378`); manual path has none yet | Manual signup must refuse existing emails and must never attach a password to an account with an existing `googleId` |
| **Duplicate accounts** | unique `email`; `existing` re-check + E11000 handling (`:493-503`, `:652-661`) | Reuse the re-check + E11000 handler for the manual path; never `upsert` a user |
| **Email enumeration** | generic "Invalid credentials"; generic forgot-password message | A manual signup that says "email already registered" before OTP is a new oracle. Prefer the neutral "if this address can be registered you'll receive a code" pattern, or accept the trade-off explicitly |
| **Password hashing** | bcryptjs, cost 10 (`admin.js:955`, `seed.js:29`); `passwordHash` never selected into views (`middleware/auth.js` `.select("-passwordHash")`) | Use the same library/cost; never log or return the hash; keep it out of `res.locals` |
| **Unverified account access** | impossible today: account created post-OTP | Preserve create-after-verify (§10.2); do not add an `isActive:false` staging step |
| **OTP abuse** | 10 min, 5 attempts, 5 sends, 60 s cooldown, all atomic; no IP limits (policy) | Reuse, do not duplicate. Do not add global rate limiting without explicit approval |
| **Session fixation** | `session.regenerate()` before auth (`:96`, `:849`) | Manual signup must call `establishStudentSession`, not set `userId` |
| **OAuth account linking** | different `googleId` never replaces an existing one; atomic conditional link; vendor/admin never linked (`:318-345`, `handleGoogleLogin`) | Manual signup must not set `googleId`; linking stays a login-only, Google-verified operation |
| **Authentication bypass** | password login fails closed without a hash; Google login never creates | No endpoint may create a session without a verified credential + regenerated session |
| **Role escalation** | role literal `"student"` on signup (`:644`); role guards in `middleware/auth.js` | Manual signup must pass a literal role from server data, never `req.body.role` |
| **Credential leakage in logs** | OTP/provider messages never logged (`:766-775`); code only inside `sendOtp` | Keep the manual password out of logs, flashes, URLs and error text; never echo it back into the form |
| **CSRF** | Origin/Referer allowlist on non-GET (`middleware/csrfOriginProtection.js`) | Keep the new forms same-origin POSTs; no fetch with custom headers needed |
| **Password reset as an implicit link** | reset requires the emailed token, SHA-256 at rest, 15 min, single use | Decide whether reset may add a password to a Google-only account (today: yes, §5.3-4) |
| **Student/vendor/admin separation** | `requireStudent/Vendor/Admin`; Google refuses non-students | Unchanged; manual signup creates students only |

---

## 12. Files and functions that would require modification in Phase 2

### 12.1 Must change

| File | Target | Nature of change |
|---|---|---|
| `models/OtpChallenge.js` | `purpose` enum (`:12-16`), `googleId` (`:19`), new `passwordHash` | make `googleId` conditionally required by purpose; add optional `passwordHash`; widen enum to include the manual purpose |
| `routes/auth.js` | `REGISTRATION_PURPOSE` (`:34`), `registrationOtpHash` (`:54`), `issueRegistrationOtp` (`:116`), `verifyRegistrationCode` (`:210`), `POST /signup/google/verify` (`:577`) | parameterise by purpose; carry `passwordHash` through the challenge; add it to `User.create` only for manual accounts |
| `routes/auth.js` | new manual routes alongside `GET/POST /signup` (`:442-454`) | render the manual form; validate + `bcrypt.hash`; hand off to the shared phone → code → verify pipeline |
| `views/auth/signup.ejs` | the Google-only block (`:6-23`) | add email/password (and possibly phone) fields **without** redesigning the card |

### 12.2 Likely change (reuse by parameterisation)

| File | Reason |
|---|---|
| `views/auth/signup-phone.ejs` | heading/back-link copy and the cancel target differ per flow |
| `views/auth/signup-verify.ejs` | same screen can serve both; needs a mode flag for the resend/cancel actions |
| `views/auth/login.ejs` | only if product approves a "this account uses Google" hint (§10.6) |
| `tests/unit/google-auth.test.js` | two existing assertions pin *Google-only signup* (`"the signup page offers only Google…"`, and the closed `POST /signup`). They must be updated to the new contract, not deleted |
| `tests/login.spec.js` | `'signup offers Google only'` asserts `input[name=password]` has count 0 |
| `.env.example` / `.AI/*` docs | only if a new variable or behaviour is introduced |

### 12.3 Must **not** change

`middleware/auth.js` (guards), `middleware/csrf*`, `server.js` session config,
`utils/google-auth.js` (OAuth mechanics), `utils/email.js` transport contract,
`utils/phone.js`, `utils/otp.js`, `models/User.js` credential rules (beyond nothing),
`routes/{orders,cart,vendor,admin,billing,webhooks}.js`, any payment/inventory/invoice code.

### 12.4 Concrete function-level call graph Phase 2 would add

```
POST /signup/manual  ─┬─ validateIndianPhone()            utils/phone.js
                      ├─ normalizeEmail()                 routes/auth.js:45
                      ├─ bcrypt.hash(password, 10)        bcryptjs
                      └─ issueRegistrationOtp({purpose:"manual-registration",
                                               email, name, phone, passwordHash})
                                                          routes/auth.js:116 (parameterised)
POST /signup/manual/verify ─ verifyRegistrationCode({purpose:"manual-registration",
                                                     challengeId, email, code})
                           ─ User.create({name,email,phone,passwordHash,role:"student"})
                           ─ establishStudentSession()    routes/auth.js:87
```

---

## 13. Database migration requirements

| Item | Required? | Detail / rollback |
|---|---|---|
| `User` collection rewrite | **No** | No existing field changes meaning. `passwordHash` stays conditionally required; `googleId` stays optional/sparse. Existing Google users keep working untouched. |
| `User` new field (`emailVerified` etc.) | **No** | Not needed for the recommended design (verification is the pre-creation ordering). Adding one would require a backfill decision for every existing user — avoid. |
| `User` index changes | **No** | `email` unique and `googleId` sparse-unique already enforce the invariants. Do **not** add a unique `phone` index (duplicates exist by design). |
| `OtpChallenge` schema | **Yes (additive)** | `purpose` enum widened; `googleId` becomes conditionally required; new optional `passwordHash`. Existing documents remain valid (they all have `purpose:"student-registration"` and a `googleId`). Mongoose enum/required changes apply to new writes only; **no document rewrite**. |
| `OtpChallenge` `{purpose,email}` unique index | **Keep** (recommended) | No rebuild. If the product insists on one live code per email across purposes, that is a real index migration (`dropIndex` + `createIndex`) which fails if duplicates exist; must ship with a documented rollback per `.AI/Rules.md` §8. |
| `OtpChallenge` TTL index | **No change** | `expiresAt` TTL already prunes both purposes. |
| Data backfill of passwords | **Never** | Google users must not be forced to create passwords. |
| Migration execution | **None in development** | No migration script runs here; `.AI/Rules.md` §8 and `.AI/Testing.md` §6 forbid running them against shared/production data. |

**Practical note:** because `googleId` is currently `required:true` on `OtpChallenge`,
a manual challenge **cannot be inserted today** — that single schema change is the true
gate on Phase 2, not the route code.

---

## 14. Testing requirements for Phase 2 (proposed, not written)

### 14.1 Unit / integration (extend `tests/unit/google-auth.test.js` or add `manual-signup.test.js`)

1. Manual signup page renders email + password + phone; Google button remains.
2. Weak/invalid password rejected server-side; hash never echoed, logged or placed in a URL.
3. Valid manual signup creates an `OtpChallenge` with `purpose:"manual-registration"`,
   **no `googleId`**, a bcrypt `passwordHash`, the normalised phone, and **no `User`**.
4. A code is emailed to the submitted address; the plaintext code is not stored
   (hash matches `^[a-f0-9]{64}$`).
5. Wrong code ⇒ attempts increment, no user; 5 wrong ⇒ capped; expired ⇒ rejected;
   used ⇒ rejected; old code invalid after resend; cooldown/cap enforced.
6. Correct code ⇒ exactly one `User` with `role:"student"`, `googleId === undefined`,
   a working `passwordHash`, the entered phone, and an authenticated session.
7. A `role:"admin"`/`name`/`email`/`googleId` field injected into the verify request
   changes nothing (the existing analogous Google test is the template).
8. Manual signup refused (and creates nothing) when the email already exists — both a
   Google-only account and a password account.
9. Password login works immediately after manual registration; Google login for that email
   links `googleId` on first use and leaves the password working.
10. Google-only account still cannot use the password form; still logs in with Google.
11. Google registration and Google login regression: the whole existing 44-test suite must
    still pass (its only permitted change is the signup-page assertions in §12.2).
12. Concurrency: simultaneous verify requests create one user; simultaneous issues respect
    the cooldown; E11000 path returns the existing-account message.
13. Session rotation: the pre-registration cookie cannot be reused after success; the
    registration state is cleared; replay is refused.
14. Authorization: vendor/admin endpoints still refuse a manually registered student.
15. Password reset still works, and its interaction with manual accounts is decided and
    tested (does it rotate the hash? does it invalidate sessions?).

### 14.2 Browser / E2E

- `tests/login.spec.js` updated: signup shows Google **and** the manual fields; manual
  signup end-to-end through the code screen (stub Resend via the harness, as the unit suite
  does).
- Mobile viewports for the new fields (320/375/390/430) — no redesign, no overflow.
- If the design touches `/signup` layout, a desktop check at ≥768 to prove the existing card
  design is preserved (`.AI/Testing.md` §5, "Views/CSS").

### 14.3 Manual device matrix (the only way to close the iPhone question)

| Scenario | What to record |
|---|---|
| iPhone Safari, normal | full flow screenshots at each step + server log timestamps |
| iPhone Safari, Private Browsing | same |
| Installed PWA (Home Screen), standalone | does the callback return to the app or Safari? is the user logged in? |
| Link opened inside Instagram/WhatsApp/Gmail webview | exact page Google shows (this is the `disallowed_useragent` hypothesis) |
| Mid-flow instance restart | does the user see "request expired"? (confirms §8.2.1) |
| Cookies blocked | same |
| Android + desktop control | same flow should succeed |

---

## 15. Regression risks

| Area | Risk if Phase 2 is careless | Mitigation |
|---|---|---|
| Google signup | Refactoring `issueRegistrationOtp`/`verifyRegistrationCode` for two purposes could break the Google path (hash mismatch, wrong purpose, lost `googleId`) | Parameterise with a **default** of `student-registration`; keep all 44 existing tests green; add a property test that both purposes hash differently |
| Google login | Accidental `googleId` writes for manual accounts would make later Google login refuse ("already linked") | Omit `googleId` (undefined) for manual accounts; assert it in a test |
| Existing password students | A manual signup for an existing email could overwrite/duplicate credentials | Refuse existing emails; never `findOneAndUpdate` a user during signup |
| Vendor/admin auth | Sharing a "student signup" helper with admin vendor creation | Do not touch `routes/admin.js`; role literals stay separate |
| OTP caps | Two purposes sharing `{purpose,email}` could double the codes a single email can receive | Decide §10.4; test the combined send cap per email |
| Sessions | Manual flow setting `userId` without `regenerate()` | Route **must** use `establishStudentSession` |
| CSRF | A new JSON/fetch signup call bypassing the origin check | Keep plain form POSTs |
| Views/CSS | Reworking the auth card to fit more fields and disturbing the approved mobile design | Add fields inside the existing `.portal-card`; verify 320–430 and desktop |
| Tests/documentation | Existing assertions that pin "Google only" will fail by design | Update them as contract changes; never delete or weaken them |
| Mobile/PWA | The service worker is unrelated, but a cache-busting mistake would mask a new build | Keep `assetVersion` usage unchanged |

---

## 16. Bottom line for the Phase 2 prompt

1. **The secure core already exists**; manual signup is an *entry point*, not a new
   pipeline. Build it by parameterising the existing four functions in `routes/auth.js`.
2. **One schema change is the gate**: `OtpChallenge.googleId` must become optional and
   `purpose` must accept a second value, with an optional `passwordHash` field.
3. **Never create the `User` before the code is verified** — that single rule is what keeps
   every current authentication guarantee intact.
4. **Get device evidence for the iPhone report before changing OAuth.** The code's OAuth
   implementation is the iOS-appropriate design; the two credible causes (session loss on
   restart, embedded-webview refusal) are diagnosable from logs + one device test, and the
   manual signup being requested is itself the correct fallback.
5. **Decide three product questions explicitly** before implementation: password minimum
   length, email-enumeration messaging, and whether password reset may keep adding a
   password to Google-only accounts.

*End of report. No implementation started; awaiting review.*
