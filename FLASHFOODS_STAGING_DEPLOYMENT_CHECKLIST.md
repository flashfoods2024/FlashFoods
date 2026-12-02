# FlashFoods — Staging Deployment Readiness Checklist

**Purpose:** prepare a controlled staging deployment to verify that customers stay logged in
across inactivity, browser/PWA restarts and application restarts. **Nothing was deployed,
pushed, committed or run against production data while producing this document.**

**Current revision:** `23703e9` plus the session-persistence changes committed on branch
`staging/session-persistence` (`config/session.js`, `server.js`, tests, docs). Deploy only a
committed revision.

**Evidence base:** `config/session.js`, `server.js`, `config/db.js`, `package.json`,
`tests/unit/session-persistence.test.js`, `tests/fixtures/session-persistence-worker.mjs`,
`.AI/Security.md`, `.AI/Reference/Operations.md`.

---

## 0. Verdict

**NOT READY for immediate deployment — environment not yet provisioned or verified.**

The application code and test suite are ready: 679/679 unit tests pass, including a real
SIGKILL/restart persistence test, and the session implementation is correct. The blockers are
environmental and procedural, not code:

- No staging Render service or staging MongoDB database is recorded in the repository (there is
  no `render.yaml`; deployment is dashboard-configured).
- The session changes are uncommitted, so there is no deployable revision yet.
- Staging `NODE_ENV`, Node version, Atlas index permission, `APP_URL` and Google credentials
  are unconfirmed.
- `/health` does not exist; a health-check path must be chosen deliberately.

Complete §2–§5 and record the values; the verdict becomes **STAGING READY** when every required
box is checked and the automated smoke tests pass on the staging URL.

---

## 1. Scope and non-goals

In scope: session persistence verification in staging (password login, roles, seven-day rolling
cookie, Mongo store/TTL, restart survival, logout, mobile/PWA).

Out of scope: production deployment, production settings, payment/E2E journeys, production
data, rotating secrets, deleting the `sessions` collection, schema changes.

---

## 2. Environment checklist

Do not paste secret values into tickets, chat, CI logs or this document. Record only
**set / not set** and a fingerprint if needed.

### 2.1 Required

| Variable | Staging requirement | Why / source |
|---|---|---|
| `NODE_ENV` | `production` | Enables `Secure` cookies and production gating. Any other value means the session cookie is **not** `Secure`, so staging would not mirror production. |
| `SESSION_SECRET` | **Set**, unique to staging, ≥32 random bytes, stable across deploys and all instances | Signs `connect.sid`; also the OTP HMAC fallback. Startup **exits** if `NODE_ENV=production` and it is unset (`server.js:189-194`). Changing it invalidates every session and pending OTP. Never log or print it. |
| `MONGODB_URI` | **Set**, staging-only database, includes the database name | Single authoritative URI (`config/db.js:10-41`). Wins over `MONGO_URI`; if both are set and differ, a warning names the variables. In production, missing both exits instead of falling back to localhost. |
| `APP_URL` | `https://<staging-host>` (no trailing slash) | Password-reset links and the Google callback base (`utils/google-auth.js:49-56`). |
| `PORT` | Let Render inject it | App listens on `process.env.PORT` or 3000 (`server.js:382`). |

Set `MONGO_URI` to the same value or leave it unset. Do **not** set two different URIs in one
service — `MONGODB_URI` silently wins and the log will warn.

### 2.2 Expected behaviour to confirm

- **`SESSION_SECRET`:** production startup refuses to run without it; all instances must share
  the same value; rotating it is a logout-everyone event, never a routine rollback step.
- **`MONGODB_URI` / `MONGO_URI`:** `MONGODB_URI` wins. The connected database name is printed
  at boot (`MongoDB connected: <host> - <db>`), never the URI. Staging must show the staging
  database, not the production one.
- **`NODE_ENV=production`:** `Secure` cookie on; static assets get 1-day caching; dev-only
  diagnostics are suppressed; `BILLING_STORAGE_DIR` warning is promoted to production wording.
- **Trust proxy:** `app.set("trust proxy", 1)` is unconditional (`server.js:78-81`). Render
  terminates TLS, so this is what makes `req.secure` true and lets express-session issue the
  `Secure` cookie. Do not change it per environment. If an additional proxy is placed in front
  of Render, confirm the topology matches production before interpreting cookie failures.
- **Cookie/session config:** `httpOnly`, `sameSite: "lax"`, `secure` iff production,
  `maxAge` seven days, `rolling: true`, `resave: false`, `saveUninitialized: false`, Mongo store
  in the `sessions` collection (`config/session.js:43-70`). No `MemoryStore` fallback.
- **Optional feature variables** (set only if those flows are tested):
  `OTP_SECRET` (otherwise falls back to `SESSION_SECRET`), `GOOGLE_CLIENT_ID`,
  `GOOGLE_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI`, `RESEND_API_KEY`, `MAIL_FROM`,
  `BILLING_STORAGE_DIR`, Firebase/Cloudinary/Razorpay/Easebuzz/PhonePe/Gemini staging values.
  Use staging/test credentials — never production payment keys or production Firebase service
  accounts.

### 2.3 Database separation (required)

- [ ] Staging uses a **different database** from production. Preferred: a separate Atlas
      project/cluster. Acceptable: the same cluster with a dedicated database such as
      `flashfoods_staging` and a database-scoped user.
- [ ] The staging database user has `readWrite` on that database only, which includes
      `createIndexes`. It must not be an organisation owner or `readWriteAnyDatabase`.
- [ ] No production `users`, `orders`, `shops` or `sessions` documents are copied into staging.
- [ ] `SESSION_SECRET` is not reused from production.
- [ ] Google OAuth uses either a staging client or the production client with the staging
      callback added; no production callback is removed.

### 2.4 Node runtime

- [ ] Node **≥ 20.8.0** (required by `connect-mongo@6.0.0`; repository has no `engines`
      field). Prefer pinning `NODE_VERSION=22` in Render or using the current production
      major, and record it.
- [ ] `npm ci` succeeds from a clean checkout and runs `postinstall` (`build:version`,
      `vendor:liquidgl`, `vendor:pdfjs`).
- [ ] `npm test` passes on the deployed revision (679/679 on the current tree).

---

## 3. MongoDB readiness

The store is created from the **existing mongoose connection**
(`clientPromise: mongoose.connection.getClient()`, `config/session.js:21-49`), so there is no
second application pool. `connect-mongo` creates the TTL index on first store use.

Run these from a trusted shell where `MONGODB_URI` is already exported. The commands are
read-only and never print the URI, session IDs or session payloads. They assume the URI
includes the staging database name.

```bash
mongosh "$MONGODB_URI" --quiet --eval '
const d = db;
print("database: " + d.getName());
print("collections: " + d.getCollectionNames().sort().join(", "));

const ttl = d.sessions.getIndexes().find((i) => i.key && i.key.expires === 1);
if (!ttl || ttl.expireAfterSeconds !== 0) {
  print("TTL INDEX PROBLEM: " + JSON.stringify(ttl || "missing"));
} else {
  print("expires TTL OK: name=" + ttl.name + " expireAfterSeconds=" + ttl.expireAfterSeconds);
}

print("live sessions: " + d.sessions.countDocuments({ expires: { $gt: new Date() } }));
const next = d.sessions.find({}, { _id: 0, expires: 1 }).sort({ expires: 1 }).limit(1).toArray()[0];
print("earliest live expiry: " + (next ? next.expires.toISOString() : "none"));
'
```

Expected:

- database name is the staging database;
- `sessions` appears after the first session write (boot alone may be enough: the store starts
  index creation at startup);
- `expires_1` exists with `expireAfterSeconds: 0`;
- live session count increases after a login and the earliest expiry is roughly seven days
  ahead.

Additional checks:

- [ ] **All instances use the same database.** Render gives every instance the same env. Confirm
      each instance's boot log shows the same `MongoDB connected: <host> - <db>`. With two
      instances, an authenticated request must succeed regardless of which instance serves it.
- [ ] **No unmanaged pool.** From a clean checkout:
      `grep -rn "MongoStore.create\|mongoose.connect\|createConnection\|new MongoClient" config server.js routes`
      should show only `config/db.js` and `config/session.js` for the runtime. `scripts/` may
      use their own clients by design; they are not part of the server process.
- [ ] **TTL is not the primary expiry check.** `connect-mongo#get` filters documents whose
      `expires` is in the past, so an expired session is rejected even if Atlas's TTL monitor
      has not deleted the document yet (the monitor runs about once a minute).
- [ ] Do **not** manually drop `expires_1` or the `sessions` collection to “clean up”. Expired
      documents are removed automatically.

If `createIndexes` is not authorised, the store's background index creation rejects. The app
logs an unhandled rejection (see §4.5) and every session read/write fails; fix the Atlas role
rather than adding a fallback.

---

## 4. Render configuration

There is **no `render.yaml`** in the repository: the production service is configured in the
Render dashboard. Create a **separate staging web service**; never reuse or edit production
settings.

| Setting | Staging target | Notes |
|---|---|---|
| Service | New Web Service, separate from production | Prefer a separate Render project/environment |
| Repository / branch | Owner-selected branch containing the reviewable commit | Current changes are uncommitted; commit first (owner action) |
| Runtime | Node 20.8+; pin `NODE_VERSION=22` (or match production) | `connect-mongo` engine requirement |
| Build command | `npm ci` | `postinstall` generates `public/version.json`, `public/sw.js` and vendor bundles |
| Start command | `npm start` | `prestart` regenerates `version.json`; then `node server.js` |
| Health check path | `/version.json` (recommended) or leave TCP-only | No `/health` endpoint exists; `/version.json` proves the HTTP process, not Mongo |
| Instance count | 1 initially; scale to 2 only for the shared-session test | Sessions are shared via Mongo; Socket.IO has no adapter (out of scope) |
| Auto-deploy | Off during verification | Deploy explicitly so the tested buildId is known |
| Persistent disk | Only if billing/invoice flows are tested | Session correctness does not need disk |

### 4.1 Health-check behaviour

- No application health endpoint exists (documented known gap). `/version.json` returns 200
  from the process without touching Mongo.
- The process only starts listening after `connectDb()` succeeds (`server.js:356-364`), so a TCP
  or `/version.json` success proves Mongo was reachable **at boot**. It does not prove Mongo is
  reachable now; the login smoke test does.
- Avoid `/` as the health path if possible: an anonymous request runs `connect-flash` and
  creates a short-lived guest session document on every check.
- If Render's health check is left unset, Render's port check is the only liveness signal.

### 4.2 Expected deployment logs

Successful build/start should include:

```text
Generated public/version.json — version=... buildId=<hash>-<timestamp>
Generated public/sw.js — buildId=<hash>-<timestamp>
MongoDB URI source: MONGODB_URI
MongoDB connected: <host> - <staging-db>
[firebase-admin] ... FCM disabled        # unless configured
Server running on http://localhost:<port>
```

Also expected (non-fatal): `GEMINI_API_KEY: SET|MISSING`, `RESEND_API_KEY: SET|MISSING`, and a
`[billing] WARNING` when `BILLING_STORAGE_DIR` is unset in production mode.

Confirm the running build with:

```bash
curl -fsS https://<staging-host>/version.json
```

The `buildId`/`commit` must match the deployed revision. Do not trust the dashboard alone.

### 4.3 Session-store initialization errors

There is no “session store ready” log. Treat these as failures:

| Signal | Meaning |
|---|---|
| `FATAL: SESSION_SECRET must be set when NODE_ENV=production.` then exit | Missing secret |
| `Server not started because MongoDB could not connect.` then exit | Bad/unreachable staging URI |
| `MongoDB URI source:` / `MongoDB connected:` shows the **wrong database** | Staging pointed at production — stop and fix before any login |
| `=== UNHANDLED PROMISE REJECTION ===` with `MongoServerError`, `not authorized ... createIndexes`, or `IndexOptionsConflict` | TTL index creation failed; sessions will 500 |
| `=== GLOBAL EXPRESS ERROR HANDLER ===` on `/login` or any page, stack in `connect-mongo`/`MongoStore` | Session read/write failed |
| Login returns 500 or redirects to `/login` with no `Set-Cookie` | Store write failed; do not continue |
| Repeated restarts / Render “service unhealthy” | Boot exit; read the fatal line above |

For temporary diagnosis only, `DEBUG=connect-mongo` makes connect-mongo log store operations.
Remove it after diagnosis — it is noisy and unnecessary in steady state.

### 4.4 Cookie expectations

On HTTPS staging with `NODE_ENV=production`, `connect.sid` must show:

- `Path=/`
- `Expires` ≈ **7 days ahead** (express-session sends `Expires`, not `Max-Age`)
- `HttpOnly`
- `Secure`
- `SameSite=Lax`
- no `Domain` (host-only)

The value is a signed session ID — **do not print or share it**. To inspect attributes safely:

```bash
curl -sS -D headers.txt -o /dev/null -c cookies.txt \
  -X POST -H 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode 'email=staging-student@example.test' \
  --data-urlencode 'password=<staging-only-password>' \
  https://<staging-host>/login

sed -E 's/(connect\.sid=)[^;]+/\1<redacted>/' headers.txt | grep -i '^set-cookie'
```

Expected: `302` to `/` (student) or `/vendor/orders/pending` (vendor), with one `connect.sid`
cookie. `cookies.txt` is a credential — keep it local and delete it after testing.

---

## 5. Deployment sequence

1. **Owner gate:** review and commit the session changes; record the commit SHA. (This task did
   not commit.) Confirm `npm test` on that commit.
2. **Provision staging MongoDB:** create the staging database and a database-scoped user; record
   the URI only in Render.
3. **Create the staging Render service** using §4. Do not copy production env values.
4. **Set environment variables** from §2. Generate a fresh `SESSION_SECRET`
   (`openssl rand -hex 32`) and keep it only in Render.
5. **Deploy manually**; watch build and start logs (§4.2).
6. **Verify build identity:** `/version.json` matches the commit.
7. **Verify Mongo:** run §3; confirm database, `sessions`, TTL index `expireAfterSeconds: 0`.
8. **Create staging accounts:** either register through the app (requires working email) or run
   `npm run seed` **against staging only**. The seed deletes/reseeds the fixed demo accounts and
   the `testing` shop and prints demo credentials to logs — keep staging private and never run
   it against production or a shared database. For a public staging URL, change the demo
   passwords immediately or create non-default accounts.
9. **Run the automated smoke tests** in §6.1.
10. **Run the manual tests** in §6.2 on real devices.
11. **Record results** (date, commit, buildId, database name, pass/fail per item) and keep the
    session documents for the seven-day inactivity observation.

**First-deploy expectation:** all existing browser sessions from a previous MemoryStore build
cannot be migrated; every tester logs in once.

---

## 6. Staging verification checklist

### 6.1 Automated (terminal or browser devtools)

Use dedicated staging-only accounts. Never use real customer credentials.

| # | Check | How | Expected |
|---|---|---|---|
| 1 | Password login | `curl` POST `/login` with cookie jar (see §4.4) | 302 to `/` (student) or `/vendor/orders/pending` (vendor); `connect.sid` set |
| 2 | Cookie expiry horizon | redacted `Set-Cookie` header / DevTools | `Expires` ≈ now + 7 days; `HttpOnly; Secure; SameSite=Lax` |
| 3 | Session document created | §3 `live sessions` before/after login | count increases; earliest expiry ≈ 7 days ahead |
| 4 | Authenticated student route | `curl -b cookies.txt /profile` | 200 |
| 5 | Student denied vendor/admin route | `curl -b cookies.txt /vendor/menu` and `/admin` | 302 to `/` |
| 6 | Vendor role | vendor jar `GET /vendor/menu`, `GET /vendor/orders/pending` | 200 |
| 7 | Admin role | admin jar `GET /admin` | 200 |
| 8 | Cross-role denial | vendor jar `GET /profile`, admin jar `GET /profile` | redirects, never 200 |
| 9 | Rolling renewal | login, capture `Expires`; wait ~5 s; `GET /profile`; inspect new `Set-Cookie` | new `Expires` is later than the captured one |
| 10 | Logout | `curl -b cookies.txt -X POST /logout`, then `GET /profile` | logout 302 to `/`; next request 302 to `/login`; session count decreases |
| 11 | Server restart | keep jar; restart/redeploy staging from Render; wait healthy; `GET /profile` | 200 with the same cookie, no re-login |
| 12 | Restart with a real process kill | Render “Restart service” or deploy same commit | same result; session document unchanged |
| 13 | Expired session (staging-only simulation) | log in with a dedicated account; from DevTools copy only that session `_id`; set `expires` in the past for that one document; request `/profile` | 302 to `/login`; document may remain until TTL monitor runs but is already rejected |
| 14 | Multi-instance (optional) | scale staging to 2 instances; repeat login + authenticated request several times | every request 200; both instance logs show the same DB |
| 15 | Guest request | `curl -I https://<staging-host>/` | 200; a guest session document may appear (connect-flash), which is pre-existing and TTL-bounded |

Example role checks:

```bash
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -b cookies.txt https://<staging-host>/profile
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -b cookies.txt https://<staging-host>/vendor/menu
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -b cookies.txt -X POST https://<staging-host>/logout
```

### 6.2 Manual (real browser/device — cannot be fully automated)

| # | Check | Steps | Expected |
|---|---|---|---|
| 16 | Inactivity (short) | Log in desktop, leave the tab open 30–60 min, navigate | Still authenticated |
| 17 | Seven-day inactivity | Log in, make no requests for 7 days, return | Redirected to `/login` |
| 18 | Close/reopen browser | Log in, quit the browser completely, relaunch within minutes | Still authenticated |
| 19 | Browser restart after long idle | Quit browser, wait hours, relaunch | Still authenticated (cookie has `Expires`) |
| 20 | Mobile browser background | Android Chrome: log in, background 10–30 min, reopen | Still authenticated |
| 21 | Mobile force-stop | Force-stop Chrome/Safari, reopen the site | Still authenticated |
| 22 | Installed PWA | Install/Add to Home Screen, log in, close the PWA, reopen | Still authenticated |
| 23 | iOS PWA/Safari | Same flow; check cookie survives process eviction | Still authenticated within 7 days |
| 24 | Logout on mobile | Log out, close, reopen | Logged out; `/profile` redirects |
| 25 | Re-login after expiry | After item 13/17 | Login works normally and issues a fresh 7-day cookie |

Notes for manual testing:

- Do not clear site data between steps; that deletes the cookie and invalidates the test.
- Use separate browser profiles for student/vendor/admin so cookies do not overwrite.
- For PWA tests, the service worker serves navigation network-only, so a stale cache must not
  mask an authentication result.
- Safari/iOS may evict cookies under storage pressure; a single pass is evidence, not proof for
  every device. Record device, OS and browser versions.

### 6.3 Google login (conditional)

Only if staging has `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and the staging callback
registered:

```bash
curl -sI https://<staging-host>/auth/google/login | grep -i '^location'
```

The `redirect_uri` in the `Location` header must be
`https://<staging-host>/auth/google/callback`, and the callback must be authorised on the OAuth
client. Complete the consent flow in a browser; the student lands authenticated with a session
cookie. If Google is not configured, mark this check **N/A** and record why — do not claim it
passed. Google login does not replace the password-login session test.

---

## 7. Rollback plan

**Never delete the `sessions` collection and never rotate `SESSION_SECRET` as a rollback step.**

1. In Render, open the staging service → **Deploys** → select the last known-good deploy →
   **Rollback** (or deploy the previous commit). This swaps the application build only.
2. Watch the start logs for the `Server running` line and confirm `/version.json` shows the
   rolled-back buildId.
3. Smoke-test `/login` and one protected page.

What happens to sessions:

- **Rollback to a build that also uses the MongoDB store (current line):** sessions remain
  valid if the database and `SESSION_SECRET` are unchanged. Testers stay logged in.
- **Rollback to a pre-Mongo-session build (MemoryStore):** the new build ignores the Mongo
  session documents, so every tester is logged out after the deploy and again on each restart —
  the original bug returns. The documents remain in `sessions` and expire via TTL within seven
  days; leave them alone. They become usable again if the session build is redeployed with the
  same secret and database.
- **Changing `SESSION_SECRET`** invalidates all cookies in every direction. Do not do it unless
  the secret is actually compromised; expect a global re-login.
- No database migration or schema change needs reversing. The `sessions` collection and TTL
  index are additive and harmless to older builds.
- Rollback affects staging only; production settings are untouched.

---

## 8. Known limitations and risks

- **No `/health` endpoint.** Health checks only prove HTTP/process liveness; use the login smoke
  test for real session/DB health.
- **Render config is dashboard-only.** There is no `render.yaml` to review or diff; record the
  staging service settings so they can be recreated and audited.
- **Uncommitted changes.** A staging deploy must reference a committed revision; this document
  does not commit or push.
- **Node version is not pinned in `package.json`.** Verify Render's runtime is ≥20.8.0
  (`connect-mongo` requirement) or pin `NODE_VERSION`.
- **Seed credentials are public defaults.** `npm run seed` is staging-only and prints its demo
  passwords; do not expose a seeded staging URL publicly without changing them.
- **Guest sessions exist.** `connect-flash` initialises a session for anonymous visitors, so
  `sessions` grows even without logins. TTL bounds it at seven days; this is pre-existing
  behaviour, not a leak of authentication.
- **TTL cleanup is not instant.** Atlas removes expired documents about once a minute;
  `connect-mongo` already refuses expired sessions before deletion.
- **Seven days is an inactivity window, not an absolute lifetime.** Continuous activity keeps
  rolling it forward.
- **Password reset still does not revoke other sessions.** Documented known gap, unchanged by
  this work.
- **Multiple instances:** sessions are shared, but Socket.IO has no adapter and no auth; do not
  treat a two-instance staging pass as Socket.IO validation.
- **Staging email/payment/Firebase flows** depend on their own staging credentials; session
  testing must not require production payment keys.
- **Deploying the session change logs everyone out once.** Old in-memory sessions cannot be
  migrated; this is expected on the first staging (and later production) deploy.

---

## 9. Final gate

Mark **STAGING READY** only when all of the following are true:

- [ ] Session changes are committed and the commit SHA is recorded.
- [ ] Staging Render service exists, separate from production, with §4 settings.
- [ ] Staging MongoDB database exists, is separate from production, and has index permission.
- [ ] `NODE_ENV=production`, unique `SESSION_SECRET`, staging `MONGODB_URI`, staging `APP_URL`
      are set.
- [ ] Deploy logs show the staging database and `Server running`, with no fatal or session-store
      errors.
- [ ] `/version.json` matches the deployed revision.
- [ ] `sessions` collection and `expires_1` TTL index with `expireAfterSeconds: 0` are verified.
- [ ] Automated checks 1–15 pass (or are explicitly N/A with a reason).
- [ ] Manual checks 16–25 are scheduled/recorded with device details.
- [ ] Rollback owner and last-known-good deploy are recorded.

Until then: **NOT READY**.
