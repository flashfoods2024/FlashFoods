import "./helpers/notification-modal-test-setup.js";
import test, { before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { chromium } from "@playwright/test";

import { User } from "../../models/User.js";
import { Shop } from "../../models/Shop.js";
import { MenuItem } from "../../models/MenuItem.js";
import { adminRouter } from "../../routes/admin.js";
import { getSession, setSession } from "../../menu-import/store.js";
import { isMenuItemOrderable } from "../../utils/inventory.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");

let mongo;
let server;
let baseUrl;
let browser;
let activeUser = null;
let lastFlash = null;

let admin;
let vendor;
let student;
let shop;
let otherShop;
let otherVendor;

before(async () => {
  mongo = await MongoMemoryServer.create();
  const memoryUri = mongo.getUri();
  // Fail-closed isolation proof: only the ephemeral in-memory server created
  // here is used; no configured/shared database is read or written.
  assert.match(memoryUri, /^mongodb:\/\/127\.0\.0\.1:\d+\/?$/, `unexpected test database URI: ${memoryUri}`);
  assert.notEqual(memoryUri, process.env.MONGODB_URI);
  assert.notEqual(memoryUri, process.env.MONGO_URI);
  await mongoose.connect(memoryUri);
  assert.equal(mongoose.connection.host, "127.0.0.1");

  const app = express();
  app.set("view engine", "ejs");
  app.set("views", VIEWS_DIR);
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(express.static(path.join(__dirname, "..", "..", "public")));
  app.use(session({ secret: "menu-import-all-test", resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => {
    if (activeUser) {
      req.session.userId = String(activeUser._id);
      req.user = activeUser;
    } else {
      delete req.session.userId;
      req.user = undefined;
    }
    lastFlash = null;
    req.flash = (type, message) => {
      if (message === undefined) return [];
      lastFlash = { type, message };
      return [];
    };
    next();
  });
  app.use((req, res, next) => {
    res.locals.currentPath = req.path;
    res.locals.currentUser = activeUser
      ? { id: activeUser._id, role: activeUser.role, name: activeUser.name, phone: "" }
      : null;
    res.locals.vendorShop = null;
    res.locals.cartCount = 0;
    res.locals.flash = { success: [], error: [] };
    res.locals.env = { RAZORPAY_KEY_ID: undefined };
    res.locals.firebaseConfig = null;
    res.locals.appVersion = { version: "test", buildId: "test", buildTimestamp: null };
    res.locals.assetVersion = "test";
    next();
  });

  // Harness-only route: renders the real preview template for a staged import
  // without calling the Gemini extractor.
  app.get("/test-preview/:importId", (req, res) => {
    const staged = getSession(req.params.importId);
    if (!staged) return res.status(404).send("Import session has expired.");
    const items = staged.visionResult?.items || [];
    return res.render("admin/vendors/menu-import-preview", {
      pageTitle: "Review Extracted Items",
      activeSection: "menus",
      vendor,
      shop,
      importId: req.params.importId,
      fileName: "menu.png",
      items,
      rawText: "",
      avgConfidence: 0.9,
      itemCount: items.length,
      visionError: null,
      provider: "gemini-vision",
    });
  });

  app.use("/admin", adminRouter);

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  if (browser) await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([User.deleteMany({}), Shop.deleteMany({}), MenuItem.deleteMany({})]);
  activeUser = null;
  lastFlash = null;

  shop = await Shop.create({ name: "Import Canteen", slug: "import-canteen", isActive: true, isOpen: true });
  otherShop = await Shop.create({ name: "Other Import Canteen", slug: "other-import-canteen", isActive: true, isOpen: true });
  vendor = await User.create({
    name: "Import Vendor",
    email: "import-vendor@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: shop._id,
  });
  otherVendor = await User.create({
    name: "Other Import Vendor",
    email: "other-import-vendor@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: otherShop._id,
  });
  admin = await User.create({
    name: "Import Admin",
    email: "import-admin@flashfoods.test",
    passwordHash: "hash",
    role: "admin",
  });
  student = await User.create({
    name: "Import Student",
    email: "import-student@flashfoods.test",
    passwordHash: "hash",
    role: "student",
  });
  await Shop.updateOne({ _id: shop._id }, { $set: { vendor: vendor._id } });
  await Shop.updateOne({ _id: otherShop._id }, { $set: { vendor: otherVendor._id } });
});

afterEach(() => {
  activeUser = null;
});

async function request(pathname, { method = "GET", user = null, form } = {}) {
  activeUser = user;
  const init = { method, redirect: "manual", headers: { Accept: "text/html" } };
  if (form !== undefined) {
    init.headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(form).toString();
  }
  return fetch(`${baseUrl}${pathname}`, init);
}

function extracted(name, price, { foodType = "veg", confidence = 0.95, variants } = {}) {
  return {
    name,
    category: "Test",
    description: "",
    foodType,
    confidence,
    variants: variants || [{ label: "Regular", price }],
  };
}

function formPayload(items) {
  const form = {};
  items.forEach((item, index) => {
    form[`items[${index}][name]`] = item.name ?? "";
    form[`items[${index}][category]`] = item.category ?? "";
    form[`items[${index}][description]`] = item.description ?? "";
    if (item.foodType !== undefined) form[`items[${index}][foodType]`] = item.foodType;
    (item.variants || []).forEach((variant, j) => {
      form[`items[${index}][variants][${j}][label]`] = variant.label || "Regular";
      form[`items[${index}][variants][${j}][price]`] = String(variant.price ?? 0);
    });
  });
  return form;
}

function seedImport({ items, shopId = shop._id } = {}) {
  const importId = randomUUID();
  setSession(importId, {
    filePath: "",
    fileName: "menu.png",
    fileSize: 10,
    mimeType: "image/png",
    vendorId: String(vendor._id),
    shopId: String(shopId),
    status: "ready",
    visionResult: { items, rawText: "", metadata: { itemCount: items.length } },
    errors: [],
  });
  return importId;
}

async function confirm({ importId, items, importMode = "all", user = admin, vendorId = String(vendor._id) }) {
  const form = { importId, ...formPayload(items) };
  if (importMode) form.importMode = importMode;
  return request(`/admin/vendors/${vendorId}/menu/import/confirm`, {
    method: "POST",
    user,
    form,
  });
}

// ---------------------------------------------------------------------------
// Existing Import Ready behaviour
// ---------------------------------------------------------------------------

test("Import Ready keeps its existing rule (name + positive price) and redirect", async () => {
  const items = [
    extracted("Ready Dish", 100),
    extracted("Low Confidence Dish", 80, { confidence: 0.3 }),
    extracted("Needs Review Dish", 90, { foodType: "unknown" }),
    extracted("No Price Dish", 0, { foodType: "egg", variants: [{ label: "Regular", price: 0 }] }),
  ];
  const importId = seedImport({ items });

  const response = await confirm({ importId, items, importMode: "ready" });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), `/admin/vendors/${vendor._id}/menu`);
  assert.equal(lastFlash?.type, "success");
  assert.match(lastFlash?.message || "", /3 menu item\(s\) imported successfully/);

  assert.equal(await MenuItem.countDocuments({ shop: shop._id }), 3);
  assert.equal(await MenuItem.countDocuments({ name: "No Price Dish" }), 0);
});

// ---------------------------------------------------------------------------
// Import All coverage
// ---------------------------------------------------------------------------

test("Import All imports ready, low-confidence, review, duplicate and unpriced rows", async () => {
  const items = [
    extracted("Ready Dish", 100),
    extracted("Low Confidence Dish", 80, { confidence: 0.3 }),
    extracted("Needs Review Dish", 90, { foodType: "unknown" }),
    extracted("No Price Dish", 0, { foodType: "egg", variants: [{ label: "Regular", price: 0 }] }),
    extracted("Duplicate Dish", 60),
    extracted("Duplicate Dish", 60),
    extracted("Both Combo", 200, { foodType: "both" }),
    { ...extracted("Missing Food Type Dish", 70), foodType: undefined },
  ];
  const importId = seedImport({ items });

  const response = await confirm({ importId, items });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Import summary/);
  assert.match(html, /Stored unavailable \(no price\)/);
  assert.match(html, /Missing food type/);
  assert.match(html, /Duplicate warnings/);

  assert.equal(await MenuItem.countDocuments({ shop: shop._id }), 8);

  const byName = async (name) => MenuItem.findOne({ shop: shop._id, name }).lean();
  assert.equal((await byName("Ready Dish")).foodType, "veg");
  assert.equal((await byName("Low Confidence Dish")).foodType, "veg");
  assert.equal((await byName("Needs Review Dish")).foodType, "unknown");
  assert.equal((await byName("Both Combo")).foodType, "both");
  assert.equal((await byName("Missing Food Type Dish")).foodType, "unknown");
  assert.equal((await byName("No Price Dish")).foodType, "egg");

  // Duplicate-flagged rows are both imported, not merged.
  assert.equal(await MenuItem.countDocuments({ shop: shop._id, name: "Duplicate Dish" }), 2);
});

test("a row without a price becomes unavailable and can never be ordered for free", async () => {
  const items = [
    extracted("Free Dessert", 0, { variants: [{ label: "Regular", price: 0 }] }),
  ];
  const importId = seedImport({ items });

  const response = await confirm({ importId, items });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Stored unavailable \(no price\)/);
  assert.doesNotMatch(html, /Could not be imported/);

  const stored = await MenuItem.findOne({ shop: shop._id, name: "Free Dessert" }).lean();
  assert.ok(stored, "unpriced row was dropped");
  assert.equal(stored.price, 0);
  assert.deepEqual(stored.variants, [{ label: "Regular", price: 0 }]);
  assert.equal(stored.available, false);
  assert.equal(stored.manualAvailable, false);
  assert.equal(isMenuItemOrderable(stored), false);
});

test("an unnamed row is reported as a failure instead of being silently dropped", async () => {
  const items = [extracted("", 50), extracted("Named Dish", 40)];
  const importId = seedImport({ items });

  const response = await confirm({ importId, items });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Could not be imported/);
  assert.match(html, /Missing item name/);
  assert.equal(await MenuItem.countDocuments({ shop: shop._id }), 1);
  assert.equal(await MenuItem.countDocuments({ name: "Named Dish" }), 1);
});

// ---------------------------------------------------------------------------
// Idempotency and partial failures
// ---------------------------------------------------------------------------

test("submitting the same import twice never inserts the records twice", async () => {
  const items = [extracted("Single Dish", 50), extracted("Second Dish", 60)];
  const importId = seedImport({ items });

  const first = await confirm({ importId, items });
  assert.equal(first.status, 200);
  assert.equal(await MenuItem.countDocuments({ shop: shop._id }), 2);

  const second = await confirm({ importId, items });
  assert.equal(second.status, 302);
  assert.equal(second.headers.get("location"), `/admin/vendors/${vendor._id}/menu`);
  assert.equal(await MenuItem.countDocuments({ shop: shop._id }), 2);
});

test("partial failures are reported and a retry skips already imported rows", async () => {
  const items = [extracted("First Dish", 100), extracted("Broken Dish", 120), extracted("Last Dish", 130)];
  const importId = seedImport({ items });

  const originalCreate = MenuItem.create.bind(MenuItem);
  MenuItem.create = async (doc) => {
    if (doc.name === "Broken Dish") throw new Error("database write failed");
    return originalCreate(doc);
  };

  try {
    const first = await confirm({ importId, items });
    assert.equal(first.status, 200);
    const html = await first.text();
    assert.match(html, /database write failed/);
    assert.match(html, /Broken Dish/);
    assert.equal(await MenuItem.countDocuments({ shop: shop._id }), 2);

    // Retry: the two successful rows are skipped, only the failure is attempted.
    const retry = await confirm({ importId, items });
    assert.equal(retry.status, 200);
    const retryHtml = await retry.text();
    assert.match(retryHtml, /already imported/);
    assert.match(retryHtml, /database write failed/);
    assert.equal(await MenuItem.countDocuments({ shop: shop._id }), 2);
  } finally {
    MenuItem.create = originalCreate;
  }
});

// ---------------------------------------------------------------------------
// Authorization and session isolation
// ---------------------------------------------------------------------------

test("non-admin users cannot execute Import All", async () => {
  const items = [extracted("Forbidden Dish", 90)];
  const importId = seedImport({ items });

  for (const user of [student, vendor]) {
    const response = await confirm({ importId, items, user });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), "/");
  }
  assert.equal(await MenuItem.countDocuments({ shop: shop._id }), 0);
});

test("a preview staged for another shop cannot be confirmed", async () => {
  const items = [extracted("Foreign Dish", 110)];
  const importId = seedImport({ items, shopId: otherShop._id });

  const response = await confirm({ importId, items });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), `/admin/vendors/${vendor._id}/menu`);
  assert.match(lastFlash?.message || "", /does not belong to this shop/);
  assert.equal(await MenuItem.countDocuments({ shop: shop._id }), 0);
  assert.equal(await MenuItem.countDocuments({ shop: otherShop._id }), 0);
});

// ---------------------------------------------------------------------------
// Existing preview UI is preserved
// ---------------------------------------------------------------------------

test("the preview page keeps its existing actions and adds Import All", async () => {
  const items = [extracted("Ready Dish", 100), extracted("Review Dish", 90, { foodType: "unknown" })];
  const importId = seedImport({ items });

  const response = await request(`/test-preview/${importId}`, { user: admin });
  assert.equal(response.status, 200);
  const html = await response.text();

  assert.match(html, /id="import-btn"/);
  assert.match(html, /id="review-btn"/);
  assert.match(html, /id="discard-btn"/);
  assert.match(html, /id="import-search"/);
  assert.match(html, /data-filter="veg"/);
  assert.match(html, /id="import-all-btn"/);
  assert.match(html, /name="importMode" value="all"/);
  assert.match(html, /Import All \(<span id="import-all-count">2<\/span>\)/);
  assert.match(html, /Import <span id="import-count">1<\/span> Items/);
});

// ---------------------------------------------------------------------------
// Browser confirmation
// ---------------------------------------------------------------------------

test("Import All requires confirmation and imports the session in the browser", async () => {
  const items = [
    extracted("Browser Ready", 100),
    extracted("Browser Low Conf", 70, { confidence: 0.3 }),
    extracted("Browser No Price", 0, { variants: [{ label: "Regular", price: 0 }] }),
  ];
  const importId = seedImport({ items });

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  let dialogText = "";
  page.on("dialog", async (dialog) => {
    dialogText = dialog.message();
    await dialog.accept();
  });

  try {
    activeUser = admin;
    await page.goto(`${baseUrl}/test-preview/${importId}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#import-all-btn");

    await Promise.all([
      page.waitForNavigation({ waitUntil: "domcontentloaded" }),
      page.locator("#import-all-btn").click(),
    ]);

    assert.match(dialogText, /Import all 3 extracted items/);
    assert.match(dialogText, /missing food types, low confidence and duplicate warnings/);
    assert.match(await page.locator("body").innerText(), /Import summary/);
    assert.equal(await MenuItem.countDocuments({ shop: shop._id }), 3);
  } finally {
    await context.close();
  }
});

test("cancelling the confirmation imports nothing", async () => {
  const items = [extracted("Cancelled Dish", 80)];
  const importId = seedImport({ items });

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on("dialog", (dialog) => dialog.dismiss());

  try {
    activeUser = admin;
    await page.goto(`${baseUrl}/test-preview/${importId}`, { waitUntil: "domcontentloaded" });
    await page.locator("#import-all-btn").click();
    await page.waitForTimeout(300);

    assert.equal(page.url(), `${baseUrl}/test-preview/${importId}`);
    assert.equal(await MenuItem.countDocuments({ shop: shop._id }), 0);
  } finally {
    await context.close();
  }
});
