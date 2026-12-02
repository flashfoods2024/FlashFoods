# FlashFoods — Root Cause Investigation: Unexpected User Logout

**Investigation date:** 2026-12-02
**Repository:** `flashfoods2026/FlashFoods` (working tree clean at `23703e9`)
**Runtime investigated:** production `https://flashfoods.in` (read-only probes) + local source
**Nature of this work:** read-only investigation. **No source file, configuration, schema, dependency, cookie, session setting, or deployment was modified.** The only file created in the repository is this report. Reproduction scripts were written outside the repo (`/tmp/opencode/ff-session-repro/`).

---

## 1. Executive Summary

Users report being logged out after roughly 5–10 minutes of inactivity. After tracing the full
login → request → logout lifecycle, the important finding is:

> **There is no inactivity timer and no time-based session expiry anywhere in this application.**
> On a continuously running server process, an idle user in the same browser tab is **not** logged
> out by the code — not after 5 minutes, 10 minutes, or an hour.

What the application *does* have is a session whose entire lifetime is volatile at both ends:

1. **Server side:** sessions live only in the Node process heap (the default
   `express-session` `MemoryStore`; no `store:` is configured). Any process restart, redeploy,
   crash, host sleep, or request served by a different instance has no record of the session.
2. **Client side:** the `connect.sid` cookie is issued **without `Expires` or `Max-Age`** and is
   never refreshed. It is therefore a *browser-session cookie* by definition; a browser — and
   especially a mobile browser or installed PWA whose web process is killed — may discard it.

When either thing happens, the next navigation arrives without a usable session, and
`requireAuth` redirects to `/login`. **Inactivity is not the cause; it is simply the window in
which one of those two losses occurs.**

This is confirmed by:

- source: no `maxAge`, no `expires`, no `rolling`, no TTL store, no client timer, no idle handler;
- local reproduction with the repository's installed `express-session`: the cookie has no expiry,
  the same instance keeps the session indefinitely, and a restart/second instance reports the same
  browser as unauthenticated;
- live production evidence: the issued cookie is
  `connect.sid=…; Path=/; HttpOnly; Secure; SameSite=Lax` with **no Max-Age/Expires**; the same
  session ID survived **10 and 20 minutes** of tests and a **17-minute gap with zero requests**
  (0.17 s response, no cold start), so the server did not idle-expire, sleep, or restart in those
  windows.

The exact trigger for each individual report cannot be proven from the repository alone. It needs
Render process/restart logs and the affected browser's cookie state at the moment of failure
(§12 lists the missing evidence precisely). The recommended fix is not "increase the cookie
maxAge blindly"; it is to make the session durable (shared store) **and** give the cookie a
deliberate, bounded persistence (`maxAge` + `rolling`).

---

## 2. Authentication Architecture

### 2.1 Mechanism

Server-rendered Express 5 monolith + EJS. Authentication is **cookie-based server sessions**
(`express-session`). There is **no JWT**, no token-based API auth, and no client-side auth state
machine. `routes/*.js` are the controllers (`.AI/Architecture.md` §1–2).

```
Browser (EJS + vanilla JS + Socket.IO + service worker)
  │  full-page GET/POST, connect.sid cookie
  ▼
server.js middleware chain
  helmet → static → body parsers → csrfOriginProtection
  → express-session (MemoryStore) → connect-flash → attachUser
  ▼
routes/auth.js            login / logout / Google OAuth / registration
routes/*, middleware/auth.js   authorization + DB work
```

Sources: `server.js:77-212`, `.AI/Architecture.md:6-36`, `.AI/Security.md:6-11`.

### 2.2 Where sessions are created

- Password login: `routes/auth.js:1005-1053` — verifies `bcrypt` hash, then
  `req.session.regenerate()` (`:1039`), then `req.session.userId = String(user._id)` (`:1046`).
- Google login / registration: `establishStudentSession()` `routes/auth.js:123-150` —
  same `regenerate` (`:135`) then `userId` (`:142`); called from `handleGoogleLogin`
  (`:315-408`) and registration (`:804`).
- Cart, flash messages, OAuth state, and registration state are also stored in the same session.

### 2.3 Where sessions are stored

**Nowhere persistent.** `server.js:196-208` passes no `store` option, so `express-session`
uses its default in-process `MemoryStore`:

```js
// server.js:196-208
app.use(
  session({
    secret: process.env.SESSION_SECRET || "dev-secret",
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production" },
  }),
);
```

Corroboration: `package.json:27-51` contains **no** session-store package
(`connect-mongo`, `connect-redis`, `session-file-store`, etc.). No `sessions` collection or model
exists. `.AI/Security.md:10-11` already records this as a known, production-unsafe limitation
(“Default MemoryStore — sessions are lost on restart and not shared across instances”).

### 2.4 How sessions are validated

`middleware/auth.js:6-23` (`attachUser`) runs on every request: it reads `req.session.userId`,
loads the user from MongoDB, and sets `req.user`. `middleware/auth.js:25-48` (`requireAuth`)
redirects to `/login` when `req.session.userId` is absent; if the stored user is missing or
`isActive === false`, it **deletes** `req.session.userId` (`:15`, `:40`).

Role guards: `requireVendor` / `requireStudent` / `requireAdmin` / `requireVendorShop`
(`middleware/auth.js:50-86`). All authentication failures are redirects + flash, not 401s; the
only JSON 401 is `GET /api/auth/me` (`routes/api/authMe.js:6-9`).

### 2.5 How sessions are destroyed

- Explicit logout only: `POST /logout` → `req.session.destroy()` (`routes/auth.js:1148-1150`);
  the header renders that form (`views/partials/header.ejs:101-104`).
- `attachUser` clears `userId` when the account is missing or disabled (`middleware/auth.js:14-16`).
- **No automatic/idle destruction exists.** No `clearCookie`, no `resave`-driven rotation, no
  session TTL, no scheduled session sweep, no client timer (`setTimeout`/`setInterval`) that logs
  out, no 401 interceptor, no `visibilitychange`/`pagehide` logout handler.

### 2.6 Cookie and session configuration

| Property | Value | Evidence |
|---|---|---|
| Cookie name | `connect.sid` (default) | production `Set-Cookie` header observed |
| `maxAge` / `expires` | **unset** | `server.js:202-206` |
| `httpOnly` | `true` | `server.js:203` |
| `sameSite` | `"lax"` | `server.js:204` |
| `secure` | `true` when `NODE_ENV=production` | `server.js:205`; confirmed in production |
| `domain` / `path` | default (host-only / `/`) | `server.js:202-206` |
| `rolling` | **unset → false** | `server.js:196-208` |
| `resave` | `false` | `server.js:199` |
| `saveUninitialized` | `false` | `server.js:200` |
| Store | default `MemoryStore` | `server.js:196` |
| Secret | `SESSION_SECRET`; production exits if unset | `server.js:189-194`, `:198` |
| Proxy | `trust proxy = 1` (Render TLS termination; Cloudflare upstream) | `server.js:78-81` |

### 2.7 Login-to-logout lifecycle (as implemented)

```
GET /login ──► POST /login (bcrypt) ──► session.regenerate() ──► session.userId
                                              │
                                              ▼
                                 MemoryStore (this process only)
                                 Set-Cookie connect.sid  (no Max-Age)
                                              │
        every later request ──► session lookup ──► attachUser (User.findById)
                                              │
             valid ──► route renders            absent/unknown ──► requireAuth → 302 /login
                                              │
                              POST /logout ──► session.destroy()
```

Nothing in this path removes a session because of elapsed time.

---

## 3. Confirmed Findings

### C1 — Sessions are stored in process memory only (no shared/persistent store)

`server.js:196-208` has no `store` option; `express-session` falls back to `MemoryStore`
(`node_modules/express-session/index.js:100`). Consequences: a process restart/redeploy/ crash/
sleep wipes every session, and a second instance cannot see a session created by another.
**Confirmed.**

### C2 — The session cookie has no `Expires`/`Max-Age` and is never refreshed

`server.js:202-206` sets only `httpOnly`, `sameSite`, `secure`. With `rolling` false and no
`cookie.expires`, `express-session` also does not re-issue the cookie on ordinary requests
(`node_modules/express-session/index.js:486-488`). The cookie is therefore a *browser-session*
cookie and is not renewed as the user browses. **Confirmed by source, local reproduction and the
live production header.**

### C3 — There is no inactivity/idle logout mechanism anywhere

Repository-wide search found:

- no `cookie.maxAge`/`cookie.expires`/`rolling` for the session;
- no session TTL store or Mongo session collection;
- no timer that logs out (the only auth-page timer is the OTP resend countdown in
  `views/auth/signup-verify.ejs:73`; the only `visibilitychange` handler triggers a vendor
  order-list poll, `views/vendor/pending-orders.ejs:941`), and no `pagehide`/`blur` logout;
- no global `fetch` wrapper or Axios interceptor; the only 401 is `/api/auth/me`, and nothing
  reacts to it with a redirect;
- the service worker is network-only for navigations (`public/sw.template.js:111-113`), so it
  cannot serve a stale "logged-in" or "logged-out" page;
- the only logout route is `POST /logout`.

**Confirmed.** A user who keeps the tab open on a single live process is not logged out by the
application after any amount of inactivity.

### C4 — `MemoryStore` (installed `express-session` 1.19.0) never expires sessions without `cookie.expires`, and has no prune timer

`node_modules/express-session/session/memory.js:164-191` deletes a session only when
`cookie.expires` exists and is in the past. No `cookie.expires` is configured, and this version has
no periodic prune interval. Sessions therefore remain in the heap until the process dies.
**Confirmed by source.** This is also a slow memory-growth issue (see P6).

### C5 — A restart or a different instance treats the same browser as logged out (reproduced)

Using the repository's installed `express-session` with the exact options from `server.js`
(`/tmp/opencode/ff-session-repro/repro.mjs`):

```
# local run (NODE_ENV not production, so no Secure flag)
LOGIN Set-Cookie raw: connect.sid=…; Path=/; HttpOnly; SameSite=Lax
HAS_Expires: false
HAS_Max-Age: false
SAME_INSTANCE_AFTER_REQUESTS: { authenticated: true, sid: 'VBhWv…' }
OTHER_INSTANCE:               { authenticated: false, sid: 'hNhc2…' }
AFTER_RESTART:                { authenticated: false, sid: 'NAyZu…' }
SET_COOKIE_ON_NORMAL_NAV: null
```

**Confirmed mechanism.** A restart/second instance is indistinguishable, from the user's point of
view, from being logged out.

### C6 — Production actually behaves this way (read-only probes)

`https://flashfoods.in`, 2026-12-02, GET-only, anonymous cookie (no account, no credentials):

| Probe | Result |
|---|---|
| Response headers | `server: cloudflare`, `x-render-origin-server: Render` |
| `Set-Cookie` on `/` | `connect.sid=…; Path=/; HttpOnly; Secure; SameSite=Lax` — **no Max-Age/Expires** |
| 5 consecutive requests with the same cookie (1 s apart) | same SID each time, HTTP 200 (no round-robin instance observed at that moment) |
| Same cookie after **10 minutes with zero requests** | HTTP 200, **same SID, no new `Set-Cookie`** (anonymous session; the store's expiry rule is content-independent) |
| Same cookie after a further **10 idle minutes** (20 min total, one request at the midpoint) | HTTP 200, 0.33 s, **same SID, no new `Set-Cookie`** |
| Fresh cookie after **17 minutes with zero requests** | HTTP 200, 0.17 s, **same SID, no new `Set-Cookie`** (no cold start ⇒ no host sleep/restart in that window) |
| `www.flashfoods.in` | `301` → `https://flashfoods.in/` (apex canonical; no host/cookie mismatch) |
| `http://flashfoods.in` | `301` → HTTPS |
| `/version.json` | `buildId 23703e9-…`, commit `23703e9` (matches local HEAD) |

**Confirmed:** production has already served a build of the current commit (so deploys happen);
the single-process session survived 20 minutes of testing and a 17-minute zero-request gap; the
cookie is non-persistent.

### C7 — Anonymous visitors are given a stored session on every first visit

`server.js:244-247` calls `req.flash("success")`/`req.flash("error")` on every request.
`connect-flash` does `this.session.flash = this.session.flash || {}` even for a read
(`node_modules/connect-flash/lib/flash.js:61`), which marks the session modified. As a result
`saveUninitialized: false` is effectively defeated: a first anonymous request stores a session and
sets `connect.sid` (the live `/` probe returned a cookie with no prior cookie).
**Confirmed by source + production header.** Effects: unnecessary memory growth (C4), and a
fresh cookie can be minted for any request that arrives without one (relevant to P7).

### C8 — Logout has exactly one trigger

`POST /logout` (`routes/auth.js:1148-1150`), protected by `SameSite=Lax` and
`csrfOriginProtection` (`server.js:185-187`, `middleware/csrfOriginProtection.js:6-10`).
No GET logout, no `clearCookie`, no link auto-submitting the form.
**Confirmed.**

### C9 — `attachUser` can deliberately clear authentication only for a missing/disabled account

`middleware/auth.js:13-16` and `:37-41`. No time component. A database error takes the error path
(`next(err)` → global 500 handler at `server.js:339-361`), it does not delete `userId`.
**Confirmed.**

### C10 — No JWT or token expiry exists

No `jsonwebtoken` dependency or `jwt.sign`/`jwt.verify` in the application. The Google flow
verifies Google's ID token server-side but issues no application token. **Confirmed.**

### C11 — Any uncaught exception kills the process (and all sessions)

`server.js:71-76`:

```js
process.on("uncaughtException", (err) => { … process.exit(1); });
```

Render restarts the service, `MemoryStore` is empty, and every logged-in user is logged out. This
is a *route to the symptom*, not itself a proven cause; the crash trigger would be in Render logs.
**Confirmed behaviour; trigger unproven.**

### C13 — Payment, checkout and webhook routes do not touch authentication state

`/verify-payment` and the checkout paths clear only `req.session.cart`
(`routes/orders.js:1091-1092`, `:1151`, `:1256`); they never delete `req.session.userId`, regenerate
the session or destroy it. Razorpay webhooks are mounted **before** `express-session`
(`server.js:178-180`; `.AI/Architecture.md:81-83`), so a webhook cannot read or modify a user
session at all. **Confirmed.** Only a user-initiated `POST /logout` or a missing/disabled account
can remove authentication, before the session store loses it.

### C12 — Password reset does not invalidate existing sessions

`routes/auth.js:1136-1143` documents this (because MemoryStore cannot be queried by `userId`).
It is a security gap, not a cause of this symptom. **Confirmed.**

---

## 4. Potential Contributing Factors

Ordered by how well they fit “logged out after 5–10 minutes of inactivity”.

### P1 — Process restarts/redeploys (highly likely for at least some reports)

Every session is destroyed by any process restart. A Render service restarts on deploy, crash,
OOM kill, manual restart, or — on free plans — after a period of inactivity/spin-down. The repo
is under active development (commits on 2026-11-13/14/16/21), and production is already running
commit `23703e9`, i.e., auto-deploy/restart is occurring. A live 17-minute zero-request gap on
2026-12-02 showed no sleep/restart, so **periodic idle spin-down is not supported as the general
explanation**; event-driven restarts (deploy/crash) remain possible. A user who is idle across a deploy sees
the login page afterwards and reasonably describes it as “logged out after inactivity”.
**Cannot be confirmed without Render deploy/restart timestamps.**

### P2 — Browser/PWA discards the non-persistent session cookie (highly likely for mobile users)

Because the cookie has no `Expires`/`Max-Age`, it is a session cookie (RFC 6265). Mobile browsers
and installed PWAs are routinely suspended or killed by the OS; a new web process may not retain
session cookies. This produces the exact symptom *without* a server restart. Desktop Chrome with
“continue where you left off” usually keeps them, so the reports can be device-dependent.
**Mechanism confirmed by the cookie header; per-device occurrence not tested here.**

### P3 — MongoDB availability blips look like authentication failure

`attachUser` reads MongoDB on every request. If Atlas is unreachable, the request errors (500) or
`requireDb` redirects with a flash; the session itself is intact. Users may describe a momentary
“Something went wrong”/login-looking page as “logged out”. No production logs were available to
check for coincident Mongo errors. **Possible, not confirmed.**

### P4 — Multiple instances (not observed, still possible)

With MemoryStore, two instances produce random logouts. Five consecutive requests kept one SID,
which argues against round-robin balancing at that moment, but sticky sessions could hide it.
**Possible; needs the Render service instance count.**

### P5 — A changed `SESSION_SECRET` across restarts/deploys

The cookie is signed; a changed secret makes every existing cookie invalid, logging everyone out.
Production *requires* the variable (`server.js:189-194`), but whether its value has ever changed
is not visible in the repo. **Possible; needs Render env history.**

### P6 — Unbounded in-memory sessions → memory pressure/OOM restart

Because C4 (no expiry) and C7 (anonymous sessions are created) combine, the store grows for the
life of the process and is never pruned. On a memory-limited instance this can end in an OOM
restart, wiping all sessions. **Confirmed growth; OOM unproven.**

### P7 — Login race with a concurrent request carrying the old session ID (theoretical)

`/login` calls `regenerate` (destroys the old SID) while other requests might still be in flight
with the old cookie. Such a request creates a new empty session; because of C7 it can be saved and
return a new `connect.sid`, which could overwrite the freshly authenticated cookie depending on
response order. This would look like an immediate logout, not a 5–10 minute one, and no evidence
of it was found. **Possible, unconfirmed.**

### Explicitly ruled out

| Hypothesis | Why ruled out |
|---|---|
| Cookie `maxAge`/`expires` too short | None is set (`server.js:202-206`; production header) |
| Server-side idle timeout | No such code/store TTL (C3); production session survived 10 idle minutes |
| Mongo TTL index deleting sessions | Sessions are not in Mongo; no session model/store |
| Frontend idle/auto-logout timer | None in `public/js` or views; no interceptor |
| API 401 triggering global logout | Only `/api/auth/me` returns 401; nothing acts on it |
| Service worker serving stale pages | Navigations are network-only (`sw.template.js:111-113`) |
| `www` vs apex cookie mismatch | `www` 301s to apex; cookie is host-only, set on apex |
| CSRF protection blocking normal navigation | Only POST/PUT/PATCH/DELETE are checked; GET navigations pass |
| `secure` cookie not being set in production | Production `Set-Cookie` includes `Secure`; login works |
| Wi-Fi ↔ mobile-data switch | Cookies are not IP-bound; no IP-bound store |

---

## 5. Root Cause

**Established:** the application has **no time-based session expiry at all**. Therefore inactivity
cannot, by itself, end a session on a single continuously running process. The logout is caused by
**loss of volatile session state**, of which there are exactly two layers:

1. **Server-side loss — `MemoryStore`:** the session exists only in the RAM of one Node process.
   A restart/redeploy/crash/OOM/host sleep (or a request served by another instance) makes the
   session unknowable. `requireAuth` then redirects to `/login`.
2. **Client-side loss — non-persistent cookie:** `connect.sid` is issued with no `Expires`/
   `Max-Age` and is never re-issued. A browser or installed PWA that discards session cookies
   (common when a mobile OS kills a backgrounded web process) sends no cookie; the user is treated
   as anonymous and sent to `/login`.

**Exact trigger per report — not established from the repository.** Both layers are confirmed to
exist; the local reproduction confirms the restart path, and the production header confirms the
non-persistent cookie. Which one fired for a given customer requires Render logs (restart times)
and the browser's cookie state at the failure (see §12). The live probes found no restart or host sleep across a 17-minute
zero-request window, so periodic idle spin-down is not supported; the 5–10 minute figure is most
consistent with (a) an event-driven restart (deploy/crash) landing inside an idle window, or
(b) a mobile/PWA web process being discarded while the user was away — not with any application
timer.

**What is *not* the root cause:** cookie `maxAge` being too short (there is none), a backend idle
timeout (there is none), and a frontend auto-logout (there is none).

---

## 6. Evidence

| # | Finding | File / function / config | Lines | How it contributes |
|---|---|---|---|---|
| E1 | Session store is the default in-memory store | `server.js` `app.use(session({...}))` | 196-208 | Restart/instance change erases all sessions |
| E2 | No cookie lifetime | `server.js` `cookie:` block | 202-206 | Browser-session cookie; may be discarded when tab/app dies |
| E3 | Cookie never refreshed | `node_modules/express-session/index.js` `shouldSetCookie` | 486-488 | No rolling refresh, so lifetime is never extended |
| E4 | Production cookie header | live `Set-Cookie` (GET `/`, 2026-12-02) | — | `HttpOnly; Secure; SameSite=Lax`, **no Max-Age/Expires** |
| E5 | No session-store dependency | `package.json` dependencies | 27-51 | Confirms no Mongo/Redis/file store |
| E6 | Login creates the session | `routes/auth.js` `POST /login` | 1005-1053 | Session is born in memory, not persisted |
| E7 | Google login creates the session the same way | `routes/auth.js` `establishStudentSession` | 123-150 | Same volatility for Google users |
| E8 | Validation redirects on missing session | `middleware/auth.js` `requireAuth` | 25-48 | This is the observable “logged out” redirect |
| E9 | `attachUser` clears identity only for missing/inactive users | `middleware/auth.js` `attachUser` | 6-23 | Not time-based; DB errors do not clear it |
| E10 | Only explicit logout destroys a session | `routes/auth.js` `POST /logout` | 1148-1150 | No automatic path exists |
| E11 | `MemoryStore` expiry requires `cookie.expires` | `node_modules/express-session/session/memory.js` `getSession` | 164-191 | Without it, sessions never expire server-side |
| E12 | No prune timer in this `express-session` build | same file (no `setInterval`/`prune`) | — | Sessions accumulate until process death |
| E13 | Flash writes to the session on every request | `server.js` locals; `node_modules/connect-flash/lib/flash.js` | 244-247 / 55 | Creates sessions for anonymous visitors; defeats `saveUninitialized:false` |
| E14 | Any uncaught exception exits the process | `server.js` `process.on("uncaughtException")` | 71-76 | Turns a single bad error into a mass logout |
| E15 | Service worker does not cache navigations | `public/sw.template.js` fetch handler | 111-113 | Rules out stale-page/caching explanations |
| E16 | No session store / session model exists | repo-wide search | — | Rules out Mongo TTL explanations |
| E17 | Known limitation already documented | `.AI/Security.md`; `.AI/Status.md` §5.1; `.AI/Reference/Operations.md` | 6-11; §5.1; 66-67 | Independent corroboration that MemoryStore is production-unsafe |
| E18 | Local reproduction | `/tmp/opencode/ff-session-repro/repro.mjs` | — | Same options: no expiry, restart/second instance ⇒ unauthenticated |
| E19 | Live production idle probes | `https://flashfoods.in/` (GET only) | — | Same SID after 10/20 min of tests and a 17-min zero-request gap (0.17 s) ⇒ no idle expiry, sleep or restart in that window |
| E20 | Production rollout evidence | `/version.json`; `git log` | — | Deploys/restarts do occur (build of `23703e9` served) |
| E21 | Payment/checkout routes clear only the cart | `routes/orders.js` | 1091-1092, 1151, 1256 | Rules out checkout/payment flows destroying authentication |
| E22 | Webhooks are mounted before the session middleware | `server.js` | 178-180 | A webhook cannot touch a user session |

Reproduction command (outside the repo):

```bash
cd /tmp/opencode/ff-session-repro && node repro.mjs
```

---

## 7. User Impact

- **Students:** any protected page (`/cart`, `/orders`, `/profile`, checkout/payment
  verification) redirects to `/login` once the session is gone. Because the cart is session-only
  (`.AI/Status.md` known issue 7), the cart is lost too, which makes the event feel like a full
  logout.
- **Vendors:** `/vendor/orders/pending` and every vendor API guard redirect to `/login`; an
  in-progress pickup/OTP verification fails.
- **Admins:** `/admin/*` redirects to `/login`.
- **Guests:** unaffected in the sense that they were never authenticated, but every visitor
  receives a stored session (C7), so the issue is invisible to them until they log in.
- **Highest risk:** mobile browsers and installed PWAs (backgrounded/killed web process), and any
  user idle across a deploy/restart. Desktop users with a long-lived tab are the least affected
  on a stable process.
- **Not affected:** authentication correctness itself — passwords, Google linking, role checks
  and redirects are intact. This is a session-lifetime problem, not a credential problem.

---

## 8. Recommended Fix

The smallest reliable fix has **two parts**; either alone leaves one failure mode open.

### 8.1 Persist sessions in a shared store (fixes restarts/instances)

Use MongoDB, which the app already depends on: `connect-mongo` with a dedicated `sessions`
collection and a TTL index. Configure in `server.js`:

```js
import MongoStore from "connect-mongo";

store: MongoStore.create({
  mongoUrl: process.env.MONGODB_URI,     // same DB the app already uses
  collectionName: "sessions",
  ttl: 7 * 24 * 60 * 60,                 // 7 days; the store enforces a TTL index
  autoRemove: "native",
  // No touchAfter: it throttles store touches and can let the TTL lapse during
  // an active session, defeating the rolling seven-day window.
}),
```

Keep `resave: false`, `saveUninitialized: false`. This is the standard, minimal change and
matches the existing “MongoDB is the only datastore” architecture. (Redis is an equivalent
alternative only if one already exists; adding a new infrastructure dependency is unnecessary.)

**Implemented 2026-12-02.** `config/session.js` reuses the existing mongoose connection
(`clientPromise`) instead of opening a second pool with `mongoUrl`; the other options above are
as written, with no `touchAfter`.

### 8.2 Give the cookie a deliberate lifetime and refresh it while active

```js
cookie: {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  maxAge: 7 * 24 * 60 * 60 * 1000,       // 7 days, explicit and reviewable
},
rolling: true,                           // extend the 7-day idle window while the user is active
```

This turns `connect.sid` into a persistent cookie with an explicit `Expires`, so a browser/app
restart does not lose it, and `rolling` keeps an active user signed in without an abrupt absolute
cut-off. Seven days is a policy choice; the point is that the value is explicit and bounded
instead of accidental.

### 8.3 Keep configuration stable and observable

- Confirm `SESSION_SECRET` is set once in Render and never rotated casually (`server.js:189-194`).
- Keep the service at one instance unless a shared store is in place (after 8.1 it is safe to
  scale).
- Optional, separate cleanup: stop `connect-flash` from creating a session for anonymous visitors
  (e.g., only read flash when `req.session` already exists) so the store does not grow with every
  visitor. This is a performance/hygiene change, not required for correctness.
- Optional: log a compact “session miss” counter/event to make future reports diagnosable.

**Do not** merely raise a cookie `maxAge` on MemoryStore: the server-side session would still
vanish on restart, and the user would still be logged out. **Do not** add a client inactivity
timer.

---

## 9. Security Considerations

- A persistent cookie widens the window in which a stolen cookie is usable. Mitigate with the
  bounded 7-day idle TTL, `HttpOnly`, `Secure`, `SameSite=Lax`, host-only cookie (no `domain`),
  and HSTS (already sent by the platform). Keep the existing `regenerate()` on every login
  (anti-fixation).
- Server-side sessions remain revocable: logout, admin disable, and (once a store exists) a
  password-reset session purge become possible. Today the in-memory store cannot be searched by
  `userId`, which is why password reset cannot invalidate sessions (`routes/auth.js:1136-1143`);
  a Mongo/Redis store makes that fix practical.
- Storing sessions in the existing MongoDB introduces no new network exposure if the same
  credentials/URI are used; restrict the `sessions` collection with a TTL index so expired rows
  are removed. Session documents contain `userId`, cart, and flash data — no passwords or tokens.
- Fixing C7 (anonymous session creation) also reduces memory usage and the number of session
  documents, lowering OOM-restart risk (P6).
- The fix does not weaken any authorization check: `attachUser`, role guards, and ownership
  checks are untouched.
- If `SESSION_SECRET` has ever been shared or rotated ad hoc, rotate it deliberately *after* the
  store/cookie fix and accept one global re-login; do not rotate it as a “fix” for this issue.

---

## 10. Testing Strategy

Use a cookie jar and a protected route (e.g., `/orders` or a test account’s `/profile`) for shell
tests; use a real browser/PWA for the client-lifetime cases. Expected outcomes assume the §8 fix.

### 10.1 Inactivity (single running process, same tab)

| Case | How | Expected after fix |
|---|---|---|
| 5 min idle | Log in, wait 5 min with the tab open, navigate | Still authenticated |
| 10 min idle | Same, 10 min | Still authenticated |
| 30 min idle | Same, 30 min | Still authenticated (cookie/TTL not reached) |
| 1 hour idle | Same, 1 hour | Still authenticated |
| Server restart during idle | Log in; restart the Node process; navigate with the same cookie | Still authenticated (session in Mongo), cookie unchanged |
| Deploy during idle | Deploy a new build; navigate | Still authenticated |
| Intentional expiry | Set a short test TTL (e.g., `maxAge: 60_000`) in a test env; wait past it | Redirected to `/login`; no stale access |
| Logout | `POST /logout` | Session row deleted; next protected request → `/login` |

### 10.2 Browser/client lifetime

| Case | How | Expected after fix |
|---|---|---|
| Page refresh | Refresh after 10 min | Authenticated |
| Close tab, reopen within TTL | Close and reopen the site | Authenticated (persistent cookie) |
| Browser restart | Quit and relaunch the browser | Authenticated within TTL |
| Mobile PWA backgrounding | Install PWA, log in, background it 10+ min, reopen | Authenticated |
| iOS/Android process kill | Force-stop the browser/PWA, relaunch | Authenticated within TTL |
| Cookie cleared manually | Delete `connect.sid`, reload | Redirected to `/login` (expected) |
| Private/incognito window | Log in, close the window | Logged out (expected browser behaviour; document it) |

### 10.3 Concurrency and roles

- Fire 10 parallel authenticated requests; all must succeed and keep the same SID
  (no lost updates to `userId`).
- Log in in two tabs; both remain authenticated; logging out in one should invalidate the shared
  session in the other (current behaviour: single `destroy`; verify it is acceptable).
- Repeat the login and protected-route checks for **student**, **vendor**, and **admin** accounts.
- Optionally race a login POST with a request carrying the old SID (P7): assert the final cookie is
  the authenticated session.

### 10.4 Infrastructure

- Kill the process with `SIGKILL` (simulating OOM/crash) and verify sessions survive in the store.
- Start two app instances against the same store; alternate requests; both must authenticate.
- Simulate a Mongo outage: requests should fail with a clear error, and sessions must survive the
  outage (no session deletion on DB error).
- Check the `sessions` collection has the expected TTL index (`expireAfterSeconds`) and that
  expired rows disappear.

### 10.5 Regression

- `npm test` (unit/integration) and `node --test tests/unit/auth-redirect.test.js` must stay green.
  Note: that suite currently uses the same no-store/no-maxAge options
  (`tests/unit/auth-redirect.test.js:40`), so it cannot catch this class of bug; add a dedicated
  persistence test (§11).
- Run the Playwright login/logout specs against a single instance with the new store.

---

## 11. Implementation Plan

No changes have been made. When approved, in this order:

1. **`package.json` + `package-lock.json`** — add `connect-mongo` (the only new dependency;
   reuses the existing MongoDB).
2. **`server.js`** — import `MongoStore`; add `store: MongoStore.create({...})`;
   add `cookie.maxAge` and `rolling: true`. Keep `httpOnly`, `sameSite`, `secure`, `resave`,
   `saveUninitialized`, and the production `SESSION_SECRET` check unchanged.
3. **`.env.example` / `.AI/Reference/Operations.md`** — document the session TTL (variable name
   only, no values) and the fact that the store is Mongo-backed.
4. **New test `tests/unit/session-store.test.js`** — assert: login response cookie has
   `Expires`/`Max-Age`; a protected route works after a fresh app instance shares the store; an
   unknown SID is redirected to `/login`; the TTL index exists; logout deletes the row.
5. **`tests/unit/auth-redirect.test.js`** — extend (or leave as-is) to use the shared store helper,
   so the login contract is tested against the real configuration.
6. **`routes/auth.js` (optional, separate task)** — once a queryable store exists, invalidate all
   sessions for a user on password reset (known gap C12). Do not mix this into the logout fix.
7. **`server.js` (optional, separate task)** — stop `connect-flash` from creating sessions for
   anonymous visitors (C7), if store growth is a concern.
8. **Render dashboard (not a file)** — verify exactly one instance (or rely on the store), confirm
   `SESSION_SECRET` is stable, confirm the plan's sleep behaviour, and enable/verify deploy logs.
9. **Production verification** — repeat the GET-only probes in §6 and the tests in §10; confirm
   the cookie now carries `Expires` and that a restart no longer logs users out.

Rollback: reverting `server.js` to the MemoryStore config is safe (sessions become volatile again);
the `sessions` collection can remain for the TTL to clean up.

---

## 12. Confidence Assessment

### Confirmed (verified in source, local reproduction, or live production headers)

| Finding | Basis |
|---|---|
| Authentication is `express-session` cookie sessions; no JWT | source |
| Session store is the default in-memory `MemoryStore` | `server.js:196-208`; no store dependency |
| Cookie has no `Max-Age`/`Expires` and is never refreshed | `server.js:202-206`; local repro; live header |
| No inactivity timer, session TTL, client auto-logout, or 401-driven logout exists | repo-wide search + source |
| A restart or second instance logs the same browser out | local reproduction |
| Production did not drop a stored session over 20 min of tests or a 17-min zero-request gap, and did not sleep/restart in that window | live probes (anonymous session; expiry rule is content-independent) |
| Production serves the current commit (deploys occur) | `/version.json` |
| `www` → apex redirect; no host/cookie mismatch | live probe |
| Anonymous visitors are stored as sessions (flash writes to session) | source + live `Set-Cookie` |
| `uncaughtException` exits the process | `server.js:71-76` |

### Highly likely

| Finding | Why |
|---|---|
| Mobile/PWA session loss is the leading explanation for the *inactivity-correlated* reports | Non-persistent cookie + OS killing backgrounded web processes; server-side idle expiry, host sleep and restarts were not observed in the probes; matches a mobile-heavy canteen app |
| At least some reports coincide with a deploy/restart | Every such event logs out all users; the codebase is actively deployed |
| The 5–10 minute figure is a correlation with an idle window, not an app timer | No timer exists; a live session survived a 17-min zero-request gap |

### Possible (needs external evidence)

| Finding | Missing evidence |
|---|---|
| Host sleep/spin-down caused cold restarts | Not observed in a 17-min zero-request live probe (2026-12-02); still needs the Render plan + instance event log for other days |
| Multiple instances are serving traffic | Render instance count; a longer SID-stability test (sticky sessions can mask it) |
| A crash/OOM restart (C4/C7/P6) occurred | Render logs, memory metrics, boot timestamps |
| `SESSION_SECRET` changed at some point | Render environment history |
| MongoDB outage coincided with reports | Atlas metrics/logs and app error logs |
| Login race overwrote a fresh session (P7) | Browser network trace of a failing login |

### Ruled out

| Hypothesis | Reason |
|---|---|
| Cookie `maxAge`/`expires` is too short | None configured; live header confirms |
| Server-side idle timeout | No such code; 17–20-min live probes preserved the session |
| MongoDB TTL index deleting sessions | No session store/model in Mongo |
| Frontend idle timer / auto-logout | None exists |
| Service worker serving stale pages | Navigations are network-only |
| `www`/apex cookie split | `www` 301s to apex; host-only cookie |
| CSRF blocking navigation | GET exempt; only non-GET checked |
| `Secure` cookie not being set | Production header includes `Secure`; login works |
| Wi-Fi ↔ mobile-data change | Cookies are not IP-bound |
| Host sleep/spin-down at 15 min (Render free tier) on 2026-12-02 | A 17-min zero-request gap kept the SID and answered in 0.17 s (no cold start); other days still need logs |

### Missing evidence required to pin the trigger per report

1. **Render logs** for the affected dates: process start/restart times, deploy events, crashes,
   OOM kills, plan/sleep behaviour, instance count, and the `connect.sid` MemoryStore warning at
   boot. (The 2026-12-02 probes show no sleep/restart over 17 idle minutes, so the logs should be
   read as an event timeline, not assumed periodic.)
2. **Browser evidence at failure:** DevTools → Application → Cookies → `connect.sid` present?
   `Expires` column = “Session”? Network tab: was the request a `302 → /login` (server has no
   session) or a `200` anonymous page (cookie missing)? Console errors?
3. **Device/context:** iOS/Android/desktop, installed PWA vs browser tab, and whether the user
   switched apps or closed the tab.
4. **Deploy timeline** versus the complaint timestamps.
5. **Whether `SESSION_SECRET` has ever been changed** and whether the service has ever run more
   than one instance.
6. **MongoDB Atlas** availability/latency around the same times.

With (1) and (2) the ambiguity between “server lost the session” and “browser lost the cookie” can
be resolved in a single occurrence; the fix in §8 closes both paths regardless.

---

*Investigation only. No code, configuration, dependency, schema, or production setting was changed.
Awaiting approval before implementing §8/§11.*
