import express from "express";
import helmet from "helmet";
import { sessionMiddleware } from "./config/session.js";
import flash from "connect-flash";
import path from "path";
import { readFileSync } from "fs";
import { execSync } from "child_process";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import connectDb from "./config/db.js";
import { ensureCriticalIndexes } from "./utils/db-readiness.js";
import { Shop } from "./models/Shop.js";
import { MenuItem } from "./models/MenuItem.js";
import { Order } from "./models/Order.js";
import { Promotion } from "./models/Promotion.js";
import { activePromotionQuery } from "./utils/promotions.js";
import { isShopAvailable } from "./utils/shop-hours.js";
import { decorateMenuItem, isMenuItemOrderable, expireStalePendingPaymentOrders } from "./utils/inventory.js";
import { cloudinaryImageUrl } from "./utils/cloudinary-url.js";
import { getOrLoad } from "./utils/cache.js";
import {
  collectPendingPaymentHoldIds,
  reconcilePendingRazorpayPayments,
} from "./utils/payment-reconciliation.js";
import { sweepDueInventoryResets } from "./utils/inventory-reset.js";
import {
  automaticReadySweepLogRecord,
  shouldLogAutomaticReadySweep,
  sweepDueAutomaticReadyOrders,
} from "./utils/order-readiness.js";
import { attachUser } from "./middleware/auth.js";
import { csrfOriginProtection } from "./middleware/csrfOriginProtection.js";
import { authRouter } from "./routes/auth.js";
import { assetLinksRouter } from "./routes/asset-links.js";
import { authMeRouter } from "./routes/api/authMe.js";
import { mapsLinkRouter } from "./routes/api/maps-link.js";
import { shopsRouter } from "./routes/shops.js";
import { cartRouter } from "./routes/cart.js";
import { ordersRouter } from "./routes/orders.js";
import { billingRouter } from "./routes/billing.js";
import { webhooksRouter } from "./routes/webhooks.js";
import { vendorRouter } from "./routes/vendor.js";
import { vendorInventoryRouter } from "./routes/vendor-inventory.js";
import { menuRouter } from "./routes/menu.js";
import { promotionsRouter } from "./routes/promotions.js";
import { adminRouter } from "./routes/admin.js";
import { profileRouter } from "./routes/profile.js";
import { vendorProfileRouter } from "./routes/vendor-profile.js";
import {
  formatLocalDateTime,
  formatPickupTime,
  getPickupUrgency,
} from "./utils/time.js";
import { initSocket, emitMenuSnapshot, emitShopStatus } from "./socket/index.js";
import { synchronizeShopAvailability } from "./utils/shop-availability.js";
import { fcmRouter } from "./routes/api/fcm.js";
import "./config/firebase-admin.js";
import { storageConfig } from "./utils/invoice/storage.js";

dotenv.config();
console.log(
  "GEMINI_API_KEY:",
  process.env.GEMINI_API_KEY ? "SET" : "MISSING"
);

console.log(
  "RESEND_API_KEY:",
  process.env.RESEND_API_KEY ? "SET" : "MISSING"
);

// ---------------------------------------------------------------------------
// Global process-level error handlers
// ---------------------------------------------------------------------------
process.on("unhandledRejection", (reason, promise) => {
  console.error("=== UNHANDLED PROMISE REJECTION ===");
  console.error("Reason:", reason);
  if (reason instanceof Error) {
    console.error("Stack trace:", reason.stack);
  } else {
    console.error("(Reason is not an Error object; no stack trace available)");
  }
  console.error("Promise:", promise);
});

process.on("uncaughtException", (err) => {
  console.error("=== UNCAUGHT EXCEPTION ===");
  console.error("Error:", err.message);
  console.error("Stack trace:", err.stack);
  process.exit(1);
});
const app = express();
// Trust the first proxy hop (Render in production; Cloudflare sits further upstream)
// so req.secure/protocol reflect the X-Forwarded-Proto: https header. Required for
// express-session to issue the Secure cookie behind Render's TLS-terminating proxy.
app.set("trust proxy", 1);
// NOTE: FlashFoods has no rate limiting by product policy. Helmet, session,
// CSRF origin protection, and auth/authorization middleware below are the
// active protections; do not reintroduce throttling here.
app.use(
  helmet({
    contentSecurityPolicy: false,
  }),
);

const port = Number(process.env.PORT || 3000);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ---------------------------------------------------------------------------
// App version metadata — read at startup, injected into every response
// ---------------------------------------------------------------------------
let appVersion;
try {
  appVersion = JSON.parse(
    readFileSync(path.join(__dirname, "public", "version.json"), "utf-8"),
  );
} catch {
  appVersion = { version: "1.0.0", buildId: "dev", buildTimestamp: null };
}

// ---------------------------------------------------------------------------
// Asset version token for CSS cache-busting (?v=). Resolved once at startup:
// ASSET_VERSION env → BUILD_ID env → git short hash → package.json version.
// ---------------------------------------------------------------------------
function resolveAssetVersion() {
  if (process.env.ASSET_VERSION) return process.env.ASSET_VERSION;
  if (process.env.BUILD_ID) return process.env.BUILD_ID;
  try {
    return execSync("git rev-parse --short HEAD", { encoding: "utf-8" }).trim();
  } catch {
    /* not a git checkout or git unavailable — fall through */
  }
  try {
    return JSON.parse(
      readFileSync(path.join(__dirname, "package.json"), "utf-8"),
    ).version;
  } catch {
    return "dev";
  }
}
const assetVersion = resolveAssetVersion();

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

// Serve key PWA files with no-cache so browsers always fetch the latest version
app.get("/sw.js", (req, res) => {
  res.set("Content-Type", "application/javascript");
  res.set("Cache-Control", "no-cache");
  const swPath = path.join(__dirname, "public", "sw.js");
  const raw = readFileSync(swPath, "utf-8");
  const injected = raw
    .replace(/__FIREBASE_API_KEY__/g, process.env.FIREBASE_API_KEY || "")
    .replace(/__FIREBASE_AUTH_DOMAIN__/g, process.env.FIREBASE_AUTH_DOMAIN || "")
    .replace(/__FIREBASE_PROJECT_ID__/g, process.env.FIREBASE_PROJECT_ID || "")
    .replace(/__FIREBASE_STORAGE_BUCKET__/g, process.env.FIREBASE_STORAGE_BUCKET || "")
    .replace(/__FIREBASE_MESSAGING_SENDER_ID__/g, process.env.FIREBASE_MESSAGING_SENDER_ID || "")
    .replace(/__FIREBASE_APP_ID__/g, process.env.FIREBASE_APP_ID || "");
  res.send(injected);
});

app.get("/firebase-messaging-sw.js", (req, res) => {
  res.set("Content-Type", "application/javascript");
  res.set("Cache-Control", "no-cache");
  const swPath = path.join(__dirname, "public", "firebase-messaging-sw.js");
  const raw = readFileSync(swPath, "utf-8");
  const injected = raw
    .replace(/__FIREBASE_API_KEY__/g, process.env.FIREBASE_API_KEY || "")
    .replace(/__FIREBASE_AUTH_DOMAIN__/g, process.env.FIREBASE_AUTH_DOMAIN || "")
    .replace(/__FIREBASE_PROJECT_ID__/g, process.env.FIREBASE_PROJECT_ID || "")
    .replace(/__FIREBASE_STORAGE_BUCKET__/g, process.env.FIREBASE_STORAGE_BUCKET || "")
    .replace(/__FIREBASE_MESSAGING_SENDER_ID__/g, process.env.FIREBASE_MESSAGING_SENDER_ID || "")
    .replace(/__FIREBASE_APP_ID__/g, process.env.FIREBASE_APP_ID || "");
  res.send(injected);
});

app.get("/version.json", (req, res) => {
  res.set("Cache-Control", "no-cache, no-store, must-revalidate");
  res.sendFile(path.join(__dirname, "public", "version.json"));
});

// Notification client/migration scripts must always be fresh so stale
// Chrome/FCM state can self-heal without a manual cache clear.
app.get(
  [
    "/js/firebase-client.js",
    "/js/notif-enable-modal.js",
    "/js/firebase/firebase-app-compat.js",
    "/js/firebase/firebase-messaging-compat.js",
  ],
  (req, res) => {
    res.set("Cache-Control", "no-store");
    res.sendFile(path.join(__dirname, "public", req.path), { cacheControl: false });
  },
);

app.use("/.well-known", assetLinksRouter);

app.use(
  express.static(path.join(__dirname, "public"), {
    // Production keeps conditional caching; development revalidates everything.
    maxAge: process.env.NODE_ENV === "production" ? "1d" : 0,
    etag: process.env.NODE_ENV === "production",
    lastModified: process.env.NODE_ENV === "production",
  }),
);

// Server-rendered HTML (including shop availability) is authoritative and must
// never be reused from a browser or proxy cache after a status change.
app.use((req, res, next) => {
  if (req.method === "GET" && !path.extname(req.path)) {
    res.set("Cache-Control", "no-store");
  }
  next();
});

// Razorpay webhooks must be mounted BEFORE express.json() so the route-level
// express.raw() middleware receives the unparsed body for signature checks.
app.use(webhooksRouter);

app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// CSRF: require same-origin Origin/Referer on all non-GET requests
// (payment-gateway postbacks are exempted in middleware/csrfConfig.js).
app.use(csrfOriginProtection);

if (process.env.NODE_ENV === "production" && !process.env.SESSION_SECRET) {
  console.error(
    "FATAL: SESSION_SECRET must be set when NODE_ENV=production.",
  );
  process.exit(1);
}

app.use(
  sessionMiddleware({
    secret: process.env.SESSION_SECRET || "dev-secret",
    isProduction: process.env.NODE_ENV === "production",
  }),
);

app.use(flash());

app.use(attachUser);

app.use(async (req, res, next) => {
  res.locals.currentPath = req.path;

  res.locals.currentUser = req.user
    ? {
        id: req.user._id,
        role: req.user.role,
        name: req.user.name,
        phone: req.user.phone || "",
      }
    : null;

  res.locals.vendorShop = null;
  if (req.user?.role === "vendor" && req.user.shop) {
    try {
      res.locals.vendorShop = await Shop.findById(req.user.shop)
        .select("name slug")
        .lean();
    } catch {
      /* ignore */
    }
  }

  const cart = req.session?.cart;
  const items = cart && Array.isArray(cart.items) ? cart.items : [];
  res.locals.cartCount = items.reduce(
    (sum, line) => sum + (Number(line.quantity) || 0),
    0,
  );

  res.locals.flash = {
    success: req.flash("success"),
    error: req.flash("error"),
  };

  res.locals.env = {
    RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID,
  };

  res.locals.firebaseConfig = process.env.FIREBASE_API_KEY
    ? {
        apiKey: process.env.FIREBASE_API_KEY,
        authDomain: process.env.FIREBASE_AUTH_DOMAIN,
        projectId: process.env.FIREBASE_PROJECT_ID,
        storageBucket: process.env.FIREBASE_STORAGE_BUCKET,
        messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID,
        appId: process.env.FIREBASE_APP_ID,
        vapidKey: process.env.FIREBASE_VAPID_KEY || null,
      }
    : null;

  res.locals.appVersion = appVersion;
  res.locals.assetVersion = assetVersion;

  res.locals.formatPickupTime = formatPickupTime;
  res.locals.formatLocalDateTime = formatLocalDateTime;
  res.locals.getPickupUrgency = getPickupUrgency;
  res.locals.cloudinaryImageUrl = cloudinaryImageUrl;

  next();
});

app.get("/", async (req, res) => {
  // Vendors work from Pending Orders, never the marketing home (PWA
  // start_url, bookmarks, and direct visits all land here).
  if (req.user && req.user.role === "vendor") {
    return res.redirect("/vendor/orders/pending");
  }
  // Home express grid: up to 4 available items from currently-open shops,
  // plus the student's most recent active order for the pickup-ticket strip.
  // Guests and DB failures fall back to empty values; home never crashes.
  let featuredItems = [];
  let activeOrder = null;
  let promotions = [];
  if (req.user) {
    try {
      promotions = await getOrLoad("promos_live", 60_000, () =>
        Promotion.find(activePromotionQuery())
          .sort({ sortOrder: 1, createdAt: -1 })
          .limit(8)
          .lean(),
      );
      const homeData = await getOrLoad("home_featured", 60_000, async () => {
        const shops = await Shop.find({ isActive: { $ne: false } })
          .sort({ name: 1 })
          .lean();
        const shopIds = shops.map((shop) => shop._id);
        const items = shopIds.length
          ? await MenuItem.find({ shop: { $in: shopIds }, available: true })
              .sort({ name: 1 })
              .lean()
          : [];
        return { shops, items };
      });
      const shops = homeData.shops;
      const openIds = shops
        .filter((shop) => isShopAvailable(shop))
        .map((shop) => shop._id);
      if (openIds.length) {
        const openSet = new Set(openIds.map(String));
        const byId = new Map(shops.map((shop) => [String(shop._id), shop]));
        const items = homeData.items
          .filter((item) => openSet.has(String(item.shop)))
          .slice(0, 4);
        featuredItems = items.map(decorateMenuItem).filter(isMenuItemOrderable).map((item) => {
          const shop = byId.get(String(item.shop));
          return {
            ...item,
            shopName: shop?.name || "",
            shopAvailable: isShopAvailable(shop),
          };
        });
      }
      activeOrder = await Order.findOne({
        customer: req.user._id,
        status: { $in: ["pending_payment", "paid", "accepted", "ready_for_pickup"] },
      })
        .sort({ createdAt: -1 })
        .lean();
    } catch {
      featuredItems = [];
      activeOrder = null;
      promotions = [];
    }
  }
  res.render("home", { pageTitle: null, featuredItems, activeOrder, promotions });
});

app.use(authRouter);
app.use("/api/auth", authMeRouter);
app.use("/api", mapsLinkRouter);
app.use(shopsRouter);
app.use(cartRouter);
app.use(ordersRouter);
app.use(menuRouter);
app.use(promotionsRouter);
app.use(vendorRouter);
app.use(vendorInventoryRouter);
app.use(billingRouter);
app.use("/api/fcm", fcmRouter);
app.use("/admin", adminRouter);
app.use(vendorProfileRouter);
app.use(profileRouter);

// ---------------------------------------------------------------------------
// Global Express error handler (must be last app.use)
// ---------------------------------------------------------------------------
app.use((err, req, res, _next) => {
  console.error("=== GLOBAL EXPRESS ERROR HANDLER ===");
  console.error("Request:", req.method, req.originalUrl);
  console.error("Error:", err.message || err);
  if (err instanceof Error) {
    console.error("Stack trace:", err.stack);
  } else {
    console.error("(Error is not an Error instance)");
  }

  // Avoid sending HTML in API routes; fall back to generic 500 for page routes
  if (req.path.startsWith("/api/")) {
    return res.status(500).json({ error: "Internal server error." });
  }

  if (typeof req.flash === "function") {
    req.flash("error", "Something went wrong. Please try again.");
  }
  const fallback =
    req.headers.referer ||
    (req.user?.role === "admin" ? "/admin/dashboard" : "/");
  res.status(500).redirect(fallback);
});

try {
  await connectDb();
} catch (e) {
  console.error("Server not started because MongoDB could not connect.");
  console.error(
    "Fix your MONGODB_URI in .env (preferred) or MONGO_URI, then restart.",
  );
  process.exit(1);
}

// Fail closed when the indexes daily numbering and checkout idempotency
// depend on cannot be guaranteed: allocation and verification must never
// run without the partial-unique, sparse-unique and counter indexes.
try {
  await ensureCriticalIndexes();
} catch (e) {
  console.error("Server not started because critical indexes could not be ensured.");
  console.error(e?.message || e);
  process.exit(1);
}

// Billing PDFs are files behind BILLING_STORAGE_DIR. When that variable is not
// set the process relies on a relative "./storage" path that is ephemeral on
// most hosted platforms and is not shared between instances, which makes issued
// invoices unreadable after a restart or on another instance.
const billingStorage = storageConfig();
if (!billingStorage.configured) {
  const message =
    `BILLING_STORAGE_DIR is not set; billing PDFs are written to ${billingStorage.dir}. ` +
    "That path must be persistent across deploys and shared by every instance that serves invoices.";
  if (process.env.NODE_ENV === "production") {
    console.warn(`[billing] WARNING: ${message}`);
  } else {
    console.log(`[billing] ${message}`);
  }
}

const server = app.listen(port, "0.0.0.0", () => {
  console.log(`Server running on http://localhost:${port}`);
});

initSocket(server);

// Effective shop availability is derived from manual intent and IST hours.
// Each instance sweeps independently and only broadcasts changed snapshots to
// its own connected sockets; joins/reconnects always calculate a fresh snapshot.
const SHOP_AVAILABILITY_SWEEP_MS = 30 * 1000;
async function sweepShopAvailability() {
  const startedAt = Date.now();
  const at = new Date(startedAt).toISOString();
  try {
    const summary = await synchronizeShopAvailability({
      now: new Date(startedAt),
      onChange: (shop, payload, evaluatedAt) => emitShopStatus(shop, payload, evaluatedAt),
    });
    if (summary.emitted || summary.failed) {
      console.log("[shop] availability sync:", JSON.stringify({
        at,
        pid: process.pid,
        durationMs: Date.now() - startedAt,
        ...summary,
      }));
    }
  } catch (error) {
    console.error("[shop] availability sync failed:", JSON.stringify({
      at,
      pid: process.pid,
      durationMs: Date.now() - startedAt,
      error: error.message,
    }));
  }
}
sweepShopAvailability();
setInterval(sweepShopAvailability, SHOP_AVAILABILITY_SWEEP_MS).unref();

// Abandoned checkouts hold their pickup slot until this sweep runs. Before
// cancelling on age alone the sweep asks the payment reconciler whether the
// gateway may have captured the money: an order whose payment is confirmed, or
// whose gateway state cannot be verified, is never cancelled here.
async function sweepExpiredCheckouts() {
  try {
    const guard = await collectPendingPaymentHoldIds();
    if (!guard.ok) {
      console.error("[Inventory] expiry sweep skipped: payment guard unavailable");
      return;
    }
    const { expiredShops } = await expireStalePendingPaymentOrders({
      skipOrderIds: guard.holdOrderIds,
    });
    await Promise.all(expiredShops.map(emitMenuSnapshot));
  } catch (err) {
    console.error("[Inventory] expiry sweep failed:", err.message);
  }
}
sweepExpiredCheckouts();
setInterval(sweepExpiredCheckouts, 10 * 60 * 1000).unref();

// Independent payment reconciliation. Runs more often than the expiry sweep so a
// capture whose browser callback was lost is confirmed within minutes instead of
// waiting an hour. Bounded per sweep, per order, and single-flight.
function sweepPaymentReconciliation() {
  reconcilePendingRazorpayPayments()
    .then((summary) => {
      if (summary?.ok !== false && (summary?.confirmed || 0) + (summary?.refunded || 0) > 0) {
        console.log("[payment] reconciliation sweep:", JSON.stringify(summary));
      }
    })
    .catch((err) => console.error("[payment] reconciliation sweep failed:", err.message));
}
sweepPaymentReconciliation();
setInterval(sweepPaymentReconciliation, 2 * 60 * 1000).unref();

// Daily stock reset. Each shop's current stock returns to its configured
// default at its local reset time (Shop.inventoryResetTime in Shop.timezone).
// A unique scheduled-reset record per shop/business date makes repeated sweeps,
// restarts and multiple instances safe; a missed run is caught up on the next
// sweep because due-ness is derived from stored reset records, not tick counts.
function sweepDailyInventoryResets() {
  sweepDueInventoryResets()
    .then((result) => {
      if (result.resetsRun) {
        console.log("[Inventory] daily reset sweep:", JSON.stringify(result));
      }
    })
    .catch((err) => console.error("[Inventory] daily reset sweep failed:", err.message));
}
sweepDailyInventoryResets();
setInterval(sweepDailyInventoryResets, 60 * 1000).unref();

// Automatic readiness is derived from persisted acceptance snapshots and pickup
// dates, so boot and every later sweep catch up after downtime. The atomic
// accepted→ready transition prevents duplicate work across application instances.
const AUTO_READY_SWEEP_MS = 30 * 1000;
function sweepAutomaticReadyOrders() {
  const startedAt = Date.now();
  const at = new Date(startedAt).toISOString();
  sweepDueAutomaticReadyOrders()
    .then((summary) => {
      const record = automaticReadySweepLogRecord(
        summary,
        new Date(startedAt),
        new Date(),
      );
      if (shouldLogAutomaticReadySweep(summary)) {
        const log = summary.ok ? console.log : console.error;
        log("[orders] automatic ready sweep:", JSON.stringify(record));
      }
    })
    .catch((err) => console.error("[orders] automatic ready sweep failed:", JSON.stringify({
      at,
      pid: process.pid,
      durationMs: Date.now() - startedAt,
      error: err.message,
    })));
}
sweepAutomaticReadyOrders();
setInterval(sweepAutomaticReadyOrders, AUTO_READY_SWEEP_MS).unref();

// FCM hygiene: drop tokens that are both long-unseen and repeatedly failed.
// Live bindings re-register on every app open (lastSeenAt stays fresh), so
// this only ever removes abandoned rows. Runs at boot and daily after that.
import("./utils/notification-dispatch.js").then(({ pruneStaleTokens }) => {
  pruneStaleTokens().catch((err) => console.error("[FCM] startup prune failed:", err.message));
  setInterval(() => {
    pruneStaleTokens().catch((err) => console.error("[FCM] scheduled prune failed:", err.message));
  }, 24 * 60 * 60 * 1000).unref();
});
