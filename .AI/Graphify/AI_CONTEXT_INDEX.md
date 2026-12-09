# FlashFoods — AI Context Index

Quick routing table for AI sessions. Full context: `.AI/Graphify/AI_CONTEXT.md` · Graph: `graphify-out/graph.json` · Report: `graphify-out/GRAPH_REPORT.md`.
Permanent project memory: `.AI/Status.md` · `.AI/Architecture.md` · `.AI/Orchestrator.md`.

**Generated** 2026-12-08 · master reliability graph update.

| Need | Go to |
|---|---|
| Entry point / middleware order / route mounting | `server.js` |
| Routes registered | `server.js` (`app.use(...)`) → `routes/*.js` (named `*Router`); JSON APIs in `routes/api/` |
| Models | `models/` — `User`, `Shop`, `MenuItem`, `Order`, `PickupSlotBooking`, `FcmToken`, `Invoice`, `InvoiceCounter`, `InvoiceTemplate` |
| Controllers/services | No controllers layer: `routes/` = controllers, `utils/` = services |
| Student functionality | `routes/{shops,cart,orders,profile}.js`, `routes/auth.js`, `views/{home,shops,cart,orders,profile}/`, `views/partials/menu-table.ejs` |
| Vendor functionality | `routes/vendor.js`, `routes/vendor-profile.js`, `views/vendor/`, `views/partials/menu-manager.ejs` |
| Admin functionality | `routes/admin.js`, `views/admin/`, `menu-import/` |
| Payment logic | `routes/orders.js` (initiate/verify), `routes/webhooks.js` (Razorpay webhook), `config/{razorpay,easebuzz,phonepe}.js`, `utils/{payment-verification,webhook-signature,signature}.js` |
| Refunds / adjustments | `utils/order-cancel.js`, `utils/order-adjust.js`, `routes/vendor.js` |
| Inventory | `utils/inventory.js`, `utils/inventory-reset.js`, `models/InventoryReset.js`, `routes/vendor-inventory.js`, `models/MenuItem.js` (`inventoryEnabled`/`inventoryStock`/`defaultStock`/`prepTimeMinutes`), `models/Order.js` (`inventoryDeduction`, `items[].prepTimeMinutes`; legacy `inventoryReservation`), `utils/menu-reset.js`, `utils/prep-time.js` |
| Invoices / PDF | `utils/invoice/`, `models/Invoice*.js`, `routes/billing.js` |
| Realtime / push | `socket/index.js`, `utils/notification-dispatch.js`, `routes/api/fcm.js`, `public/js/{notification-manager,firebase-client}.js` |
| PWA / service worker | `public/sw.template.js`, `build-scripts/generate-version.js`, `public/js/update-manager.js`, `views/partials/update-banner.ejs` |
| Shared utilities | `utils/` (`money`, `pricing`, `discount`, `pickup-slots`, `prep-time`, `shop-hours`, `shop-availability`, `order-readiness`, `qr-pickup`, `otp`, `time`, `vendor-analytics`) |
| Middleware / security | `middleware/auth.js`, `middleware/requireDb.js`, `middleware/csrfOriginProtection.js`, `middleware/csrfConfig.js` |
| Tests | `tests/unit/` (52 node:test files, `npm test`); e2e: `tests/{e2e,mobile,instrumentation}/` with `playwright*.config.js` (`npm run test:e2e[:billing\|:invoice-view\|:vendor-profile]`) |
| DB config | `config/db.js` (needs `MONGODB_URI` or `MONGO_URI`) |
| Seed data | `seed.js` (`npm run seed`) |

**Graph usage:** don't re-scan the repo. Run `graphify query "<question>"`, `graphify explain "<node>"` or `graphify path "A" "B"`, then open only the cited files. Refresh after changes with `graphify update`.

**Cautions:** single-process locks/sessions; Socket.IO has no auth; refunds only Razorpay/PhonePe; the archived `docs/`-era material predates inventory + billing — trust the code.
