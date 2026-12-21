# FlashFoods

College-canteen pre-ordering: students browse canteens, pay online and collect with a QR
code or OTP; vendors manage menu, stock, orders and refunds; admins manage shops, vendors,
students, analytics and per-shop payment credentials.

Server-rendered Express 5 + EJS + MongoDB monolith. No SPA, no client build step.

## Quick start

```bash
npm install          # installs deps and builds version + vendored assets
cp .env.example .env # fill in your own values (never commit .env)
npm run dev          # http://localhost:3000
```

Requires a reachable MongoDB. `npm run seed` loads demo data and **deletes** known demo
accounts/shops — never run it against shared or production data.

## Tests

```bash
npm test                          # unit/integration (in-memory Mongo)
npm run test:e2e:vendor-profile   # isolated Playwright suite
npm run test:e2e:billing
npm run test:e2e:invoice-view
```

`npm run test:e2e` (default config) connects with `MONGO_URI` and mutates data — only run
it in a proven isolated environment.

## Android TWA

The Bubblewrap Android project, Digital Asset Links configuration, signed
build script, and Play publishing steps are in
[android/flashfoods-twa/README.md](./android/flashfoods-twa/README.md). The TWA
loads the existing HTTPS site; it does not replace the website.

## Engineering knowledge base

This repository carries a persistent AI engineering system:

| Location | Contents |
|---|---|
| `.AI/Rules.md` | permanent engineering constraints |
| `.AI/Status.md` | current state, blockers, priorities |
| `.AI/History.md` | decisions, incidents, migrations, lessons |
| `.AI/Orchestrator.md` | the task lifecycle every agent follows |
| `.AI/Architecture.md`, `.AI/Business Rules.md`, `.AI/Security.md`, `.AI/Testing.md` | verified system knowledge |
| `.AI/Reference/*` | payments, billing, inventory, notifications, database, API, operations, UI standard, patterns |
| `.AI/Graphify/` | graph usage + compact AI context |
| `graphify-out/` | generated knowledge graph (gitignored) |
| `Build/` | temporary workspace for the current task only |

Start with `AGENTS.md`, then `.AI/Orchestrator.md`.

## Layout

```
server.js        entry point, middleware chain, mounts
routes/          controllers (auth, cart, orders, vendor, billing, admin, webhooks, api)
models/          Mongoose schemas
utils/           business services (money, inventory, slots, pickup, invoices, notifications)
views/           EJS templates
public/          static assets, client JS, service worker template
menu-import/     Gemini menu-import pipeline
tests/           unit (node:test) and Playwright suites
```
