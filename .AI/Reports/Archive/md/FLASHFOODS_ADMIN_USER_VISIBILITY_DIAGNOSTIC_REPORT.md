# FLASHFOODS — ADMIN PANEL USER VISIBILITY DIAGNOSTIC REPORT

**Date:** 2026-11-13
**Revision:** `d92ce4f` plus pre-existing uncommitted work
**Nature:** read-only diagnosis. No source, test, schema, environment, database record or admin query was modified.
**Only artifact created:** this report.

---

## 1. Executive summary

**No repository-level defect was found that excludes Google-created students from the Admin Panel.**

The current source proves all of the following:

1. Google registration creates a normal `User` document in the `users` collection only after phone + emailed-code verification.
2. That document has `role: "student"`, name, email, verified phone, `googleId`, default `isActive: true`, and timestamps.
3. It deliberately has no `passwordHash`.
4. The Admin Students route queries **only** `User.find({ role: "student" })`; it does **not** require a password, Google field, email verification, phone, active status, date range or any other field.
5. Admin and authentication import the **same** `models/User.js` model and use the single Mongoose connection created by `config/db.js`.
6. The Admin UI renders every returned student with no JavaScript filtering, pagination or cache.
7. An isolated render of the real `/admin/students` and `/admin/vendors` routes displayed both a Google-only synthetic student and a password-based synthetic student, plus an admin-created vendor.

The reported symptom therefore falls into one of these categories:

- **The registration was not actually completed** — Google OAuth approval is not account creation; the account is created only after the phone and OTP steps.
- **The Admin Panel is viewing a different deployment or database** from the one where registration completed — the code cannot detect this from one repository checkout.
- **The account is in the list but not discoverable** — Admin has no search, no status/role filter and no pagination; the list is sorted only by name.
- **The expected account is a vendor** — Google registration always creates a student; vendors are admin-created only and cannot use Google registration.

No production database inspection was performed. Consequently, the actual presence of the reported accounts in the production `users` collection remains **BLOCKED — REQUIRES PRODUCTION OR DATABASE VALIDATION**.

---

## 2. Existing Google student registration flow

### Source path

`routes/auth.js`:

- `GET /auth/google/register` → `beginGoogleFlow(OAUTH_INTENT_REGISTER)`
- `GET /auth/google/callback` → identity verification and intent dispatch
- `handleGoogleRegistration()` — creates only pending session state
- `registrationPhoneHandler("google")` — validates phone and issues email OTP
- `registrationVerifyHandler("google")` — consumes OTP and creates the user
- `establishStudentSession()` — rotates the session and logs in

`utils/google-auth.js`:

- `buildGoogleAuthorizationUrl()` — state + PKCE
- `verifyGoogleIdToken()` — signature/audience/issuer/expiry/verified-email checks
- `exchangeGoogleCodeForIdentity()` — code exchange

`models/OtpChallenge.js`:

- one pending challenge per `(purpose, email)`
- stores `googleId`, `name`, `phone`, keyed OTP hash, caps and expiry

### Actual sequence

1. Google returns a verified identity:
   - `googleId = payload.sub`
   - lowercase verified `email`
   - trimmed `name`
2. `handleGoogleRegistration` checks for an existing `_id` by **either** `googleId` or `email`.
3. If either exists, registration is refused and the user is redirected to `/login`. No duplicate is created.
4. Otherwise it writes only `req.session.googleRegistration`:
   ```js
   {
     googleId,
     email,
     name: identity.name || email.split("@")[0],
     startedAt
   }
   ```
   It deletes any old `otpChallengeId` and redirects to `/signup/phone`.
5. **No `User` document exists at this point.** Google consent alone is not registration.
6. The phone handler validates a 10-digit Indian number, rechecks email/googleId, and issues an `OtpChallenge` containing:
   - `purpose: "student-registration"`
   - `email`
   - `googleId`
   - `name`
   - normalized `phone`
   - keyed `otpHash`
   - attempts/send caps/expiry
7. The code is emailed. No user exists yet.
8. The verification handler atomically consumes the challenge.
9. It rechecks that the email has not been claimed meanwhile.
10. It validates that the challenge has a Google ID.
11. It creates the user:
    ```js
    user = await User.create({
      name: result.challenge.name,
      email,
      phone: result.challenge.phone,
      role: "student",
      googleId: String(result.challenge.googleId),
    });
    ```
12. `establishStudentSession` requires `role === "student"` and `isActive !== false`, regenerates the session, sets `session.userId`, and redirects `/`.

### Exact creation operation

**`routes/auth.js`, `registrationVerifyHandler("google")`, `User.create(...)`.**

- Collection: Mongoose model `User` → default collection **`users`**.
- Fields explicitly written: `name`, `email`, `phone`, `role: "student"`, `googleId`.
- `passwordHash`: absent (correct; password is required only when `googleId` is absent).
- `isActive`: schema default `true`.
- `createdAt`/`updatedAt`: Mongoose `timestamps: true`.
- `shop`: schema default `null`.
- `disabledAt`: schema default `null`.
- No client-supplied role/name/email/phone is used; role is literal server-side.

### Sequence diagram

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant A as routes/auth.js
    participant G as Google
    participant O as OtpChallenge
    participant DB as MongoDB users
    participant ADM as Admin Panel

    B->>A: GET /auth/google/register
    A->>G: Redirect with state + PKCE
    G-->>A: Callback code
    A->>G: Exchange code; verify ID token
    G-->>A: Verified sub, email, name
    A->>A: handleGoogleRegistration()
    A->>DB: Find by googleId OR email
    alt Existing account
        A-->>B: /login (no new user)
    else No account
        A-->>B: /signup/phone (NO USER YET)
        B->>A: POST phone
        A->>O: Create/refresh challenge with googleId/name/phone
        A-->>B: /signup/verify (email OTP)
        B->>A: POST 6-digit code
        A->>O: Atomic consume
        A->>DB: User.create(role=student, googleId, phone)
        A->>A: establishStudentSession()
        A-->>B: / (authenticated)
    end

    ADM->>DB: User.find({ role: "student" }).sort({ name: 1 })
    DB-->>ADM: All students, including Google-only documents
    ADM-->>B: EJS Students table
```

---

## 3. Vendor account creation and provisioning flow

### Supported workflow

Vendors are **admin-created**, not self-registered and not Google-created.

`routes/admin.js`:

- `GET /admin/vendors/new`
- `POST /admin/vendors`
- `GET/POST /admin/vendors/:id/edit`
- `POST /admin/vendors/:id/toggle`
- `POST /admin/vendors/:id/delete`

Creation at `POST /admin/vendors`:

```js
const passwordHash = await bcrypt.hash(password, 10);
const vendor = await User.create({
  name,
  email,
  passwordHash,
  role: "vendor",
  isActive: true,
});
```

No phone, Google ID or shop is required at creation. The optional shop is then assigned through `syncVendorShopLink`.

### Google and vendors

- `/auth/google/register` always creates a **student** (literal `role: "student"`).
- `handleGoogleLogin` refuses any account whose role is not `student` with:
  “This account must be signed in with its email and password.”
- There is no Google vendor registration, no Google vendor linking, and no role conversion.
- A vendor document manually given a `googleId` would still be refused at Google login because of the student-only role check.
- Admin-created vendors use email/password and are queried by `role: "vendor"`.

### Vendor lifecycle diagram

```mermaid
flowchart TD
    A[Admin signs in] --> B[/admin/vendors/new]
    B --> C[POST /admin/vendors]
    C --> D[User.create role=vendor passwordHash isActive=true]
    D --> E[Optional shop assignment]
    E --> F[Vendor item in users collection]
    F --> G[Admin /admin/vendors query role=vendor]
    F --> H[Vendor email/password login]
    G --> I[Vendor table/card]

    J[Google /auth/google/register] --> K[role=student only]
    H2[Existing vendor attempts Google login] --> L[Refused: must use email/password]
```

### Conclusion for vendors

There is no code path by which a Google registration creates a vendor. If the reported missing “vendor” was expected to appear because the person used Google, that expectation does not match the implemented product. Vendors must be created through the Admin Panel with a password and optionally assigned a shop.

---

## 4. User model and schema assessment

`models/User.js`:

| Field | Definition | Notes |
|---|---|---|
| `_id` | Mongo ObjectId | default |
| `name` | String, required, trim | from OTP challenge |
| `email` | String, required, unique, lowercase, trim | unique index |
| `passwordHash` | String, required only when no `googleId` | Google users omit it |
| `googleId` | String, sparse unique index, default undefined | Google `sub` |
| `role` | enum `student|vendor|admin`, default `student` | exact values |
| `shop` | ObjectId ref `Shop`, default null | vendor assignment |
| `phone` | String, trim, default `""` | not unique |
| `isActive` | Boolean, default true | disable flag |
| `disabledAt` | Date, default null | admin toggle timestamp |
| `resetPasswordToken` | String | password reset |
| `resetPasswordExpires` | Date | password reset |
| `createdAt`/`updatedAt` | timestamps | automatic |

### Role consistency

- Schema enum: `student`, `vendor`, `admin`.
- Admin role guard: `req.user.role !== "admin"`.
- Admin student query: `{ role: "student" }`.
- Admin vendor query: `{ role: "vendor" }`.
- Google creation: literal `"student"`.
- Admin vendor creation: literal `"vendor"`.
- No capitalization, plural or alternate role naming exists in these paths.

### Indexes and uniqueness

- `email`: unique, lowercase.
- `googleId`: unique sparse.
- `phone`: not unique.
- No compound indexes on role/status/createdAt.
- No soft-deletion field; deletion of vendors is a hard `deleteOne`.
- `isActive`/`disabledAt` are the disable mechanism, not deleted/archived.

### Critical finding

There is **no password-presence filter** anywhere in Admin user retrieval. The absence of `passwordHash` on Google accounts is expected and does not affect the query.

---

## 5. Google versus manual user document comparison

| Field/Behaviour | Google Student | Manual Student | Admin-created Vendor |
|---|---|---|---|
| User document created | Yes, after OTP | Yes, after OTP | Yes, immediate admin POST |
| MongoDB collection | `users` | `users` | `users` |
| Email persisted | Yes, verified/lowercased | Yes, validated/lowercased | Yes, lowercased |
| Name persisted | Yes, Google name or email local part | Yes, email local part | Yes, admin-entered |
| Phone persisted | Yes, normalized body phone | Yes, normalized body phone | No (schema default `""`) |
| Password hash | Absent | Present (bcrypt) | Present (bcrypt) |
| Google ID | Present (`sub`) | Absent | Absent |
| Role | `student` literal | `student` literal | `vendor` literal |
| `isActive` | schema default `true` | schema default `true` | explicit `true` |
| Created timestamp | Mongoose timestamps | Mongoose timestamps | Mongoose timestamps |
| Appears in Admin query | Yes: `{role:"student"}` | Yes: `{role:"student"}` | Yes: `{role:"vendor"}` |
| Appears in Admin UI | Yes (verified in isolated render) | Yes (verified in isolated render) | Yes (verified in isolated render) |

### Differences that are real but harmless

- Google accounts have no `passwordHash`; manual accounts have no `googleId`.
- Google name comes from Google; manual name is the email local part.
- Admin vendors have no phone by default.
- Admin students and vendors are displayed on separate tabs; there is no unified “All users” page.

### Differences that would matter

None found in the admin retrieval path. It does not read `passwordHash`, `googleId`, `phone`, `emailVerified`, `createdAt`, or `isActive` as inclusion criteria.

---

## 6. Admin Panel user listing architecture

Mounting and guards:

- `server.js:328` — `app.use("/admin", adminRouter)`
- `routes/admin.js:50` — `adminRouter.use(requireDb, requireAuth, requireAdmin)`

Routes:

| Route | Query |
|---|---|
| `GET /admin` | `User.countDocuments({ role:"vendor" })`, `User.countDocuments({ role:"student" })` |
| `GET /admin/vendors` | `User.find({ role:"vendor" }).sort({name:1}).populate("shop").lean()` |
| `GET /admin/students` | `User.find({ role:"student" }).sort({name:1}).lean()` |
| `GET /admin/students/:id` | `User.findOne({_id:id, role:"student"}).lean()` |
| `GET /admin/vendors/:id` | `User.findOne({_id:id, role:"vendor"}).populate("shop").lean()` |
| `POST /admin/students/:id/toggle` | `User.findOne({_id:id, role:"student"})` then save |
| `POST /admin/vendors/:id/toggle` | `User.findOne({_id:id, role:"vendor"})` then save |

All use the same `User` model imported from `models/User.js`.

### Query-feature audit

| Question | Answer |
|---|---|
| Model/collection | `User` / `users` for both |
| Role filter | `role: "student"` or `role: "vendor"` |
| `isActive` required | **No** |
| Google users excluded | **No** |
| Email/phone verification fields required | **No** |
| Date filters | **No** |
| Deleted/archived exclusion | **No soft-delete field**; no filter |
| Pagination | **No pagination**; all rows returned |
| Search | **No server search**; routes ignore `req.query` |
| Sorting | `{ name: 1 }` only |
| Aggregation for list | No; simple `find`; order stats use `Order.aggregate` only |
| Missing fields break query | **No** |

### Student listing code

`routes/admin.js:1166-1191`:

```js
const [students, orderStats] = await Promise.all([
  User.find({ role: "student" }).sort({ name: 1 }).lean(),
  loadStudentOrderStats(),
]);
const rows = students.map((student) => {
  const stats = orderStats.get(toHexId(student._id)) || {
    totalOrders: 0,
    lastOrderDate: null,
  };
  return {
    ...student,
    totalOrders: stats.totalOrders,
    lastOrderDate: stats.lastOrderDate,
    statusLabel: student.isActive === false ? "Disabled" : "Active",
  };
});
return res.render("admin/students/index", { students: rows, ... });
```

The Google document has `_id`; `orderStats.get()` returns the no-orders fallback. It cannot be omitted.

### Vendor listing code

`routes/admin.js:901-924`:

```js
User.find({ role: "vendor" })
  .sort({ name: 1 })
  .populate("shop", "name slug isActive isOpen vendor")
  .lean()
```

A Google-created **student** will not appear here because its role is `student`, not because of Google. That is the correct tab behavior.

---

## 7. Student listing query investigation

- Exact query: `User.find({ role: "student" }).sort({ name: 1 }).lean()`.
- No `isActive: true`.
- No `passwordHash: { $exists: true }`.
- No `googleId: { $exists: false }`.
- No `createdAt` range.
- No `select(...)` exclusion.
- No query parameters read.
- No database-specific collection override.
- No role string mismatch.
- No tenant/owner filter for students (admin is global by design).

The dashboard count and the Students list use the same role predicate, so a Google student affects both or neither.

**Result: NO ISSUE FOUND in the student query.**

---

## 8. Vendor listing query investigation

- Exact query: `User.find({ role: "vendor" }).sort({ name: 1 }).populate("shop", ...).lean()`.
- No `isActive` filter.
- No password/Google/date filter.
- `shop` is populated only for display; an unassigned vendor still renders.
- Admin-created vendors have `role: "vendor"`, `passwordHash`, no Google ID, and an optional shop.
- A Google-created account has `role: "student"` and therefore is not expected in this list.
- Google registration cannot create a vendor, so there is no valid “Google vendor” document from the supported workflow.

**Result: NO ISSUE FOUND in the vendor query. The only role-related exclusion is intentional and matches the role.**

---

## 9. Frontend rendering investigation

`views/admin/students/index.ejs`:

- Server-rendered EJS only; no AJAX/fetch, no client-side filtering.
- Iterates `students.forEach`.
- Uses `student.name`, `student.email`, `student.totalOrders`, `student.lastOrderDate`, `student.isActive`, `student._id`.
- Does not access `passwordHash`, `googleId`, `phone` or verification fields.
- Empty state only when `students.length === 0`.
- No pagination controls.
- No search input.
- No role/status filter.

`views/admin/students/show.ejs`:

- Uses `_id`, name, email, `isActive`, `disabledAt`, `createdAt`, orders.
- All fields exist/default on Google-created users; `disabledAt` default null.
- No password/Google field required.

`views/admin/vendors/index.ejs` and `show.ejs`:

- Use name, email, `shop`, `isActive`, completion count and `_id`.
- Admin vendors have these; unassigned shops render “Unassigned”.
- No Google user expected here.

`views/admin/partials/sidebar.ejs`:

- Separate links: Vendors and Students.
- No “All users” tab.

**Result: NO ISSUE FOUND in rendering. Missing password/phone does not break Student cards.**

---

## 10. Search, filter and pagination investigation

This is a real usability limitation, though not an exclusion bug.

- Admin Students route ignores query parameters entirely.
- Admin Vendors route ignores query parameters entirely.
- No search box exists on either list.
- No status filter exists; disabled and active accounts are shown together.
- No pagination exists; all matching users are rendered.
- Sorting is `{ name: 1 }`, not `createdAt: -1`.
- There is no client-side search/filter code on these pages.

Consequences:

- A newly created account can be anywhere in a long alphabetical list.
- There is no way to search by email, name, Google ID or creation date in the Admin Panel.
- There is no “recently registered” view.
- A newly registered account is not omitted by pagination because there is no pagination, but it can be hard to locate manually.
- The dashboard shows total counts but no recent-user list.

**Classification: CONFIRMED PRE-EXISTING UX/OPERATIONAL GAP — contributing to “cannot be found,” not a database or query exclusion.**

---

## 11. Production/local MongoDB configuration assessment

### Repository configuration

`config/db.js`:

- Resolves exactly one URI.
- `MONGODB_URI` wins over `MONGO_URI`.
- Both defined and different → warning; only `MONGODB_URI` is used.
- Production with no URI → throws; no localhost fallback.
- Development with no URI → local `mongodb://127.0.0.1:27017/canteen_orders`.
- `mongoose.connect(uri)` creates the single default connection.
- Logs host/database name, not credentials.

`server.js`:

- Calls `connectDb()` once at startup.
- Mounts `authRouter` and `adminRouter` on the same Express app.
- All models use the same default Mongoose connection.

### What this means

Within one running deployment, Google registration and Admin Panel reads necessarily use the same database. There is no second connection, no admin-specific database, and no collection override.

However:

- Two different deployments (for example local development and Render production) can use different MongoDB URIs.
- The prior authentication diagnostic documented a local/Render split in OAuth callback configuration; it did not fingerprint the databases.
- If a Google account was created on localhost and the Admin Panel is opened on the production host, the account will correctly be absent from production.
- If `MONGODB_URI` and `MONGO_URI` differ across environments, the same effect occurs.

### Classification

**BLOCKED — REQUIRES PRODUCTION OR DATABASE VALIDATION.** The repository cannot establish which deployment/database the reported registrations used.

No connection string, credential, production database or record was accessed.

---

## 12. Safe database verification results, if available

### Production database

**Not inspected.** No approved read-only production connection was used, and no credentials were read or printed. Therefore production user counts and the actual presence of the reported Google accounts remain unverified.

### Isolated in-memory verification

An ephemeral in-memory MongoDB harness rendered the real `/admin/students` and `/admin/vendors` routes with synthetic records:

```json
{
  "counts": {
    "totalUsers": 4,
    "students": 2,
    "vendors": 1,
    "googleStudents": 1,
    "passwordStudents": 1
  },
  "rendered": {
    "googleStudent": true,
    "manualStudent": true,
    "vendor": true
  }
}
```

The synthetic dataset contained:

- one Google-only student (no `passwordHash`)
- one password student
- one admin-created vendor
- one admin account

The rendered Students table included both students, including the Google-only one. The Vendors table included the admin-created vendor.

This proves the actual query and EJS rendering accept Google-created students. It does not prove what exists in the reported production environment.

---

## 13. Authorization and security assessment

`adminRouter.use(requireDb, requireAuth, requireAdmin)` protects all admin routes.

- `attachUser` loads the admin and clears sessions for missing/inactive users.
- `requireAdmin` accepts only `role === "admin"`.
- Admin listing has no object-level restriction because admin is global by design.
- The target Google student is not required to be authenticated or active to be displayed; the query does not depend on those states.
- No API endpoint exposes user listings; these are HTML pages.
- No password hash is selected in admin `find` queries; `lean()` returns the whole document, so `passwordHash` could be present in server memory for admin vendor lists, but it is not rendered or sent to the browser. This is pre-existing and not the visibility cause.

No authorization regression or role-based exclusion of Google users was found.

---

## 14. Confirmed root cause

### Confirmed finding

**There is no confirmed code-level root cause in the repository for Google-created students being excluded from Admin user management.**

The full tested dataflow is:

```text
Google identity verified
        ↓
phone + emailed OTP completed
        ↓
User.create({ role:"student", googleId, email, phone, name })
        ↓
MongoDB `users` collection
        ↓
Admin User.find({ role:"student" })
        ↓
EJS Students table
```

Every stage after a completed registration supports the account. The Admin query has no password/Google/status/date condition that can omit it.

### Consequences

- Account persistence is **not** the cause on current source.
- Admin query exclusion is **not** the cause on current source.
- Frontend rendering is **not** the cause on current source.
- Role mismatch is **not** the cause on current source.
- Missing `passwordHash` is **not** the cause on current source.

---

## 15. Contributing factors

### C1 — Google OAuth approval is not account creation

`handleGoogleRegistration` creates only session state. A `User` is created after the phone number and emailed 6-digit code are verified. If the registration stopped at Google consent, at the phone page, or before OTP success, no Admin user should exist.

**Classification: CONFIRMED FLOW BEHAVIOUR — possible cause of a perceived successful signup.**

### C2 — Admin has no user search, filters or recent-first view

Students and vendors are sorted by name and rendered in full. A new user is not surfaced at the top or by email search. A large list makes a successfully created account difficult to find.

**Classification: CONFIRMED PRE-EXISTING UX GAP — contributing factor, not exclusion.**

### C3 — The panel separates Students from Vendors and has no All Users page

A Google-created account appears only under **Students**. If an operator checks **Vendors**, it will not appear, because its role is `student`.

**Classification: CONFIRMED PRODUCT BEHAVIOUR — can create a false “missing user” impression.**

### C4 — Google cannot create or link a vendor

Vendors are admin-created with a password. Google registration always creates a student; Google login refuses vendor/admin roles. An operator expecting a “Google vendor” will not find one because that workflow does not exist.

**Classification: CONFIRMED PRODUCT LIMITATION — not a Google persistence bug.**

### C5 — Different deployment/database is possible

The code uses one connection per process, so a Google registration completed on one host cannot appear in an Admin Panel backed by another host/database. The prior auth diagnostic already documented local/production deployment divergence in OAuth configuration.

**Classification: SUSPECTED OPERATIONAL CAUSE — BLOCKED pending production/database fingerprinting.**

---

## 16. Potential additional issues

1. **No Admin user-list test coverage.** No unit or E2E test exercises `/admin/students` or `/admin/vendors`; route regressions would be invisible.
2. **Unbounded user lists.** Both pages load every matching user, which will degrade with growth.
3. **No search endpoint or query handling.** `/admin/students?q=...` still returns the complete list; an operator may believe search is broken.
4. **Name-only ordering.** New accounts are not ordered by registration date and are not highlighted.
5. **Admin vendor list selects full documents, including password hashes, into server memory.** They are not rendered, but a field projection would reduce exposure.
6. **No environment fingerprint in the UI.** An operator cannot tell which database/deployment the Admin Panel is reading.
7. **Vendor phone is blank by default.** If an operator expects phone visibility, admin-created vendors do not collect it.
8. **No unified user view.** Students, vendors and admins are separate management surfaces.

None of these is confirmed as the reported exclusion; they are follow-up risks.

---

## 17. Relevant files and functions

| File | Relevance |
|---|---|
| `models/User.js` | `users` collection, role enum, `passwordHash` conditional, `googleId`, `isActive`, timestamps |
| `models/OtpChallenge.js` | Pending Google/manual registration; Google ID/name/phone |
| `routes/auth.js` | `handleGoogleRegistration`, `registrationPhoneHandler`, `registrationVerifyHandler`, `User.create`, `establishStudentSession`, `handleGoogleLogin` |
| `utils/google-auth.js` | Google token verification, PKCE/code exchange |
| `routes/admin.js` | `GET /admin`, `GET /admin/students`, `GET /admin/students/:id`, `GET /admin/vendors`, vendor/admin creation, `loadStudentOrderStats` |
| `middleware/auth.js` | `attachUser`, `requireAuth`, `requireAdmin` |
| `middleware/requireDb.js` | Database-ready gate |
| `config/db.js` | Single URI resolution and one Mongo connection |
| `server.js` | Single app, `connectDb()`, `/admin` mount |
| `views/admin/students/index.ejs` | Full student table, no search/pagination |
| `views/admin/students/show.ejs` | Student profile |
| `views/admin/vendors/index.ejs` | Full vendor table, no search/pagination |
| `views/admin/vendors/show.ejs` | Vendor profile |
| `views/admin/partials/sidebar.ejs` | Separate Students/Vendors tabs, no All Users |
| `tests/unit/google-auth.test.js` | Google account creation evidence |
| `tests/unit/manual-signup.test.js` | Manual account creation evidence |
| `tests/unit/auth-redirect.test.js` | Role guard coverage |

---

## 18. Tests executed and results

### Existing tests

```text
node --test tests/unit/google-auth.test.js \
  tests/unit/manual-signup.test.js \
  tests/unit/auth-redirect.test.js
→ 66 tests, 66 pass, 0 fail, exit 0
```

```text
npm test
→ 599 tests, 599 pass, 0 fail, exit 0
→ 45 test files
```

The Google suite specifically asserts the created document has:

- `role: "student"`
- Google name, email and normalized phone
- `googleId` set
- `passwordHash` undefined
- no injected role/email/name from the request
- exactly one persisted user

### Isolated admin-route verification

The real `adminRouter` was mounted against an in-memory MongoDB with synthetic users. The rendered `/admin/students` HTML included both Google-only and password-based students; `/admin/vendors` included the admin-created vendor. No persistent database was touched.

### Not executed

- No production database query.
- No destructive Playwright global setup.
- No live Google/Resend round-trip.
- No browser session against the deployed Admin Panel.
- No test file was added or changed.

---

## 19. Testing limitations

- There is **no existing focused test** for Admin student/vendor listing, counts, search, filters or pagination.
- The in-memory render proves source behavior, not production data.
- Production database and deployment identity are unavailable in this session.
- The actual reported account(s) could not be inspected because that requires an approved read-only production connection.
- No screenshots or live Admin Panel session were available.
- The prior OAuth/deployment observations are historical evidence, not proof that the current production database differs from local.
- The full suite was run against in-memory MongoDB and Chromium unit harnesses only; it is not production verification.

---

## 20. Recommended Phase 2 implementation approach

Do not change account creation or admin queries until the environment question is resolved.

### Step 1 — Establish environment identity

In the **same environment** where a missing account was registered:

- record `GET /version.json` (build/commit);
- record the MongoDB host/database name using the existing server log line, not the URI;
- record total `User` count and `role` counts with a read-only aggregate;
- record the Admin dashboard Total Students count.

Do the same in the environment where the Admin Panel is viewed. Compare the database fingerprint and counts.

### Step 2 — Classify the result

- **Same database, account absent:** inspect the registration completion path for that email (was OTP consumed? was a user created? any duplicate-key error?).
- **Same database, account present but not visible:** add Admin search/recent sorting and test; the query itself is already correct.
- **Different database/fingerprint:** correct the Admin/signup environment configuration; no code query change is warranted.

### Step 3 — Minimal Admin improvements after diagnosis

- Add server-side search by name/email (case-insensitive, escaped).
- Sort Students/Vendors by `createdAt: -1` for a recent-first default, or add a “Newest” option.
- Add status filtering without excluding inactive users.
- Add pagination only if the list size requires it.
- Add a focused test that creates a Google-only user and asserts `/admin/students` includes it and `/admin/students/:id` opens it.
- Project explicit fields in admin queries to avoid returning `passwordHash`.

### Step 4 — Clarify product expectations

- Keep Google registration student-only unless vendor Google support is explicitly requested.
- Document that vendors are admin-created and that Google OAuth cannot create or link a vendor account.
- If an “All users” view is desired, implement it as a separate Phase 2 feature; it does not exist today.

### Do not do

- Do not relax or remove the role/authorization guards.
- Do not add a `passwordHash` requirement or a Google exclusion to Admin.
- Do not modify user records to “make them appear.”
- Do not switch databases or environments without operator approval.

---

## Final classification summary

| Finding | Classification |
|---|---|
| Google registration persists a `User` with role student after OTP | **NO ISSUE FOUND** |
| Admin student query excludes Google users | **NO ISSUE FOUND** |
| Admin vendor query excludes Google users | **NO ISSUE FOUND** (Google cannot create vendors) |
| Admin frontend drops users | **NO ISSUE FOUND** |
| Missing password/phone breaks Admin | **NO ISSUE FOUND** |
| No search/filter/recent-first view | **CONFIRMED PRE-EXISTING UX GAP** |
| Google consent before OTP leaves no user | **CONFIRMED FLOW BEHAVIOUR** |
| Google vendor self-registration | **CONFIRMED NOT SUPPORTED** |
| Local/production database divergence | **BLOCKED — REQUIRES PRODUCTION OR DATABASE VALIDATION** |
| Actual production account presence | **BLOCKED — NOT INSPECTED** |

**End of diagnostic report. No fix was implemented.**
