import test, { before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { chromium } from "@playwright/test";

import { User } from "../../models/User.js";
import { Shop } from "../../models/Shop.js";
import { MenuItem } from "../../models/MenuItem.js";
import { Order } from "../../models/Order.js";
import { InventoryReset } from "../../models/InventoryReset.js";
import { shopsRouter } from "../../routes/shops.js";
import { cartRouter } from "../../routes/cart.js";
import { ordersRouter, buildOrderItemsFromCart } from "../../routes/orders.js";
import { menuRouter } from "../../routes/menu.js";
import { vendorRouter } from "../../routes/vendor.js";
import { vendorInventoryRouter } from "../../routes/vendor-inventory.js";
import {
  LOW_STOCK_THRESHOLD,
  getStockState,
  parsePrepTimeMinutes,
  summarizeInventory,
  updateMenuItemInventory,
} from "../../utils/inventory.js";
import {
  businessDateFor,
  minutesOfDayFor,
  runDueInventoryResets,
  runInventoryReset,
  validateResetTime,
} from "../../utils/inventory-reset.js";
import {
  confirmOrderWithInventory,
  restoreInventoryForOrder,
} from "../../utils/inventory.js";
import { initSocket } from "../../socket/index.js";
import { formatLocalDateTime, formatPickupTime, getPickupUrgency } from "../../utils/time.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");

let mongo;
let server;
let baseUrl;
let browser;
let activeUser = null;
let lastFlash = null;

let vendor;
let otherVendor;
let student;
let shop;
let otherShop;
let trackedItem; // 12 current / 50 default / 8 min prep
let lowItem; // 3 current / 3 default
let outItem; // 0 current / 10 default
let untrackedItem; // unlimited, default 5

const savedEnv = {};

before(async () => {
  for (const key of ["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"]) {
    savedEnv[key] = process.env[key];
    process.env[key] = "test";
  }

  mongo = await MongoMemoryServer.create();
  const memoryUri = mongo.getUri();
  // Fail-closed isolation proof: this suite may only run against the ephemeral
  // in-memory server created above. It never reads MONGODB_URI/MONGO_URI, and if
  // the URI is not a local mongodb-memory-server instance the tests abort before
  // touching any database. The fixtures use the `testing` slug for checkout
  // rules only — that slug is never used as evidence of isolation.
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
  app.use(session({ secret: "vendor-inventory-test", resave: false, saveUninitialized: false }));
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
      ? { id: activeUser._id, role: activeUser.role, name: activeUser.name, phone: activeUser.phone || "" }
      : null;
    res.locals.vendorShop = activeUser?.role === "vendor"
      ? { name: shop?.name || "Shop", slug: shop?.slug || "testing" }
      : null;
    res.locals.cartCount = 0;
    res.locals.flash = { success: [], error: [] };
    res.locals.env = { RAZORPAY_KEY_ID: undefined };
    res.locals.firebaseConfig = null;
    res.locals.appVersion = { version: "test", buildId: "test", buildTimestamp: null };
    res.locals.assetVersion = "test";
    res.locals.formatPickupTime = formatPickupTime;
    res.locals.formatLocalDateTime = formatLocalDateTime;
    res.locals.getPickupUrgency = getPickupUrgency;
    next();
  });

  app.use(shopsRouter);
  app.use(cartRouter);
  app.use(ordersRouter);
  app.use(menuRouter);
  app.use(vendorRouter);
  app.use(vendorInventoryRouter);

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  initSocket(server);
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  if (browser) await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  // Teardown only ever stops the in-memory instance this file created; no
  // configured/shared database is touched even if setup failed part-way.
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}),
    Shop.deleteMany({}),
    MenuItem.deleteMany({}),
    Order.deleteMany({}),
    InventoryReset.deleteMany({}),
  ]);
  activeUser = null;
  lastFlash = null;

  shop = await Shop.create({
    name: "Inventory Canteen",
    slug: "testing",
    isOpen: true,
    isActive: true,
    inventoryResetTime: "00:00",
    timezone: "Asia/Kolkata",
  });
  otherShop = await Shop.create({
    name: "Other Canteen",
    slug: "other-canteen",
    isOpen: true,
    isActive: true,
  });
  vendor = await User.create({
    name: "Inventory Vendor",
    email: "inventory-vendor@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: shop._id,
  });
  otherVendor = await User.create({
    name: "Other Vendor",
    email: "other-vendor@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: otherShop._id,
  });
  student = await User.create({
    name: "Inventory Student",
    email: "inventory-student@flashfoods.test",
    passwordHash: "hash",
    role: "student",
  });
  await Shop.updateOne({ _id: shop._id }, { $set: { vendor: vendor._id } });
  await Shop.updateOne({ _id: otherShop._id }, { $set: { vendor: otherVendor._id } });

  trackedItem = await MenuItem.create({
    shop: shop._id,
    name: "Badam Milk",
    price: 40,
    category: "Drinks",
    available: true,
    manualAvailable: true,
    inventoryEnabled: true,
    inventoryStock: 12,
    defaultStock: 50,
    prepTimeMinutes: 8,
    variants: [{ label: "Regular", price: 40 }],
  });
  lowItem = await MenuItem.create({
    shop: shop._id,
    name: "Masala Tea",
    price: 15,
    category: "Drinks",
    available: true,
    manualAvailable: true,
    inventoryEnabled: true,
    inventoryStock: 3,
    defaultStock: 25,
    prepTimeMinutes: 3,
    variants: [{ label: "Regular", price: 15 }],
  });
  outItem = await MenuItem.create({
    shop: shop._id,
    name: "Veg Sandwich",
    price: 50,
    category: "Snacks",
    available: false,
    manualAvailable: true,
    inventoryEnabled: true,
    inventoryStock: 0,
    defaultStock: 10,
    variants: [{ label: "Regular", price: 50 }],
  });
  untrackedItem = await MenuItem.create({
    shop: shop._id,
    name: "Fresh Juice",
    price: 35,
    category: "Drinks",
    available: true,
    manualAvailable: true,
    inventoryEnabled: false,
    inventoryStock: null,
    defaultStock: 5,
    variants: [{ label: "Regular", price: 35 }],
  });
});

afterEach(() => {
  activeUser = null;
});

async function request(pathname, { method = "GET", user = null, body, form, accept = "text/html,application/json" } = {}) {
  activeUser = user;
  const init = { method, redirect: "manual", headers: { Accept: accept } };
  if (form !== undefined) {
    init.headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(form).toString();
  } else if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return fetch(`${baseUrl}${pathname}`, init);
}

// ---------------------------------------------------------------------------
// Validation rules
// ---------------------------------------------------------------------------

test("preparation time accepts whole minutes 1-240 and rejects zero, fractions and overflow", () => {
  assert.deepEqual(parsePrepTimeMinutes("8"), { ok: true, value: 8 });
  assert.deepEqual(parsePrepTimeMinutes(240), { ok: true, value: 240 });
  assert.deepEqual(parsePrepTimeMinutes(""), { ok: true, value: null });
  assert.deepEqual(parsePrepTimeMinutes(undefined), { ok: true, value: null });

  for (const invalid of ["0", 0, "-1", "2.5", 2.5, "241", "abc", "1e3", Infinity]) {
    assert.equal(parsePrepTimeMinutes(invalid).ok, false, `expected rejection for ${invalid}`);
  }
});

test("low-stock classification uses one threshold and reset times are validated", () => {
  assert.equal(LOW_STOCK_THRESHOLD, 5);
  assert.equal(getStockState(trackedItem), "in");
  assert.equal(getStockState(lowItem), "low");
  assert.equal(getStockState(outItem), "out");
  assert.equal(getStockState(untrackedItem), "untracked");

  const summary = summarizeInventory([trackedItem, lowItem, outItem, untrackedItem].map((item) => item.toObject()));
  assert.deepEqual(summary, {
    total: 4,
    tracked: 3,
    unlimited: 1,
    inStock: 2,
    lowStock: 1,
    outOfStock: 1,
  });

  assert.deepEqual(validateResetTime("05:30"), { ok: true, value: "05:30" });
  assert.equal(validateResetTime("25:00").ok, false);
  assert.equal(validateResetTime("").ok, false);
});

test("business date and local minutes are computed in the shop timezone", () => {
  const instant = new Date("2026-05-01T18:40:00Z"); // 00:10 IST on 2 May
  assert.equal(businessDateFor(instant, "Asia/Kolkata"), "2026-05-02");
  assert.equal(minutesOfDayFor(instant, "Asia/Kolkata"), 10);
  assert.equal(businessDateFor(instant, "UTC"), "2026-05-01");
  assert.equal(businessDateFor(instant, "America/New_York"), "2026-05-01");
  // Unknown timezone falls back to IST, never to the host timezone.
  assert.equal(businessDateFor(instant, "Not/AZone"), "2026-05-02");
});

// ---------------------------------------------------------------------------
// Page + authorization
// ---------------------------------------------------------------------------

test("inventory page renders metrics and every item for the owning vendor", async () => {
  const response = await request("/vendor/inventory", { user: vendor });
  assert.equal(response.status, 200);
  const html = await response.text();

  assert.match(html, /Manage product stock, daily quantities and preparation times/);
  assert.match(html, /Total items/);
  assert.match(html, /Low stock/);
  assert.match(html, /data-stat="in">2</);
  assert.match(html, /data-stat="low">1</);
  assert.match(html, /data-stat="out">1</);
  assert.match(html, /Badam Milk/);
  assert.match(html, /Masala Tea/);
  assert.match(html, /Veg Sandwich/);
  assert.match(html, /Fresh Juice/);
  assert.match(html, /data-inv-stock/);
  assert.match(html, /data-inv-default/);
  assert.match(html, /data-inv-prep/);
  // Preparation time and stock snapshots are on the page.
  assert.match(html, /value="8"/);
  assert.match(html, /value="50"/);
});

test("inventory page and updates are vendor-only and shop-scoped", async () => {
  const studentPage = await request("/vendor/inventory", { user: student });
  assert.equal(studentPage.status, 302);
  assert.equal(studentPage.headers.get("location"), "/");

  const anonymous = await request("/vendor/inventory");
  assert.equal(anonymous.status, 302);

  // Another vendor's item id must not be readable or writable.
  const foreign = await request(`/vendor/inventory/${trackedItem._id}`, {
    method: "PATCH",
    user: otherVendor,
    body: { quantity: 999 },
    accept: "application/json",
  });
  assert.equal(foreign.status, 404);
  assert.equal((await MenuItem.findById(trackedItem._id).lean()).inventoryStock, 12);

  const otherPage = await request("/vendor/inventory", { user: otherVendor });
  const html = await otherPage.text();
  assert.doesNotMatch(html, /Badam Milk/);
});

// ---------------------------------------------------------------------------
// Default vs current stock
// ---------------------------------------------------------------------------

test("current stock, default stock and preparation time are independent fields", async () => {
  const stockOnly = await request(`/vendor/inventory/${trackedItem._id}`, {
    method: "PATCH",
    user: vendor,
    body: { quantity: 3 },
    accept: "application/json",
  });
  assert.equal(stockOnly.status, 200);
  let body = await stockOnly.json();
  assert.equal(body.item.inventory.physicalQuantity, 3);
  assert.equal(body.item.defaultStock, 50, "stock edit must not change the default");
  assert.equal(body.item.prepTimeMinutes, 8);
  assert.equal(body.item.stockState, "low");

  const defaultOnly = await request(`/vendor/inventory/${trackedItem._id}`, {
    method: "PATCH",
    user: vendor,
    body: { defaultStock: 80 },
    accept: "application/json",
  });
  assert.equal(defaultOnly.status, 200);
  body = await defaultOnly.json();
  assert.equal(body.item.defaultStock, 80);
  assert.equal(body.item.inventory.physicalQuantity, 3, "default edit must not change current stock");

  const prepOnly = await request(`/vendor/inventory/${trackedItem._id}`, {
    method: "PATCH",
    user: vendor,
    body: { prepTimeMinutes: 12 },
    accept: "application/json",
  });
  assert.equal(prepOnly.status, 200);
  body = await prepOnly.json();
  assert.equal(body.item.prepTimeMinutes, 12);
  assert.equal(body.item.inventory.physicalQuantity, 3);
  assert.equal(body.item.defaultStock, 80);

  const cleared = await request(`/vendor/inventory/${trackedItem._id}`, {
    method: "PATCH",
    user: vendor,
    body: { prepTimeMinutes: null },
    accept: "application/json",
  });
  assert.equal((await cleared.json()).item.prepTimeMinutes, null);

  const stored = await MenuItem.findById(trackedItem._id).lean();
  assert.equal(stored.inventoryStock, 3);
  assert.equal(stored.defaultStock, 80);
  assert.equal(stored.prepTimeMinutes, null);
});

test("negative, fractional and oversized quantities and prep times are rejected without writes", async () => {
  const cases = [
    { body: { quantity: -1 }, field: "quantity" },
    { body: { quantity: "2.5" }, field: "quantity" },
    { body: { defaultStock: -3 }, field: "defaultStock" },
    { body: { prepTimeMinutes: "0" }, field: "prepTimeMinutes" },
    { body: { prepTimeMinutes: "241" }, field: "prepTimeMinutes" },
    { body: { prepTimeMinutes: "4.5" }, field: "prepTimeMinutes" },
  ];
  for (const { body } of cases) {
    const response = await request(`/vendor/inventory/${trackedItem._id}`, {
      method: "PATCH",
      user: vendor,
      body,
      accept: "application/json",
    });
    assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(body)}`);
  }

  const stored = await MenuItem.findById(trackedItem._id).lean();
  assert.equal(stored.inventoryStock, 12);
  assert.equal(stored.defaultStock, 50);
  assert.equal(stored.prepTimeMinutes, 8);
});

test("zero current stock makes the item unorderable while availability stays manual", async () => {
  const zeroed = await request(`/vendor/inventory/${trackedItem._id}`, {
    method: "PATCH",
    user: vendor,
    body: { quantity: 0 },
    accept: "application/json",
  });
  const body = await zeroed.json();
  assert.equal(body.item.available, false);
  assert.equal(body.item.manualAvailable, true);
  assert.equal(body.item.outOfStock, true);

  const restocked = await request(`/vendor/inventory/${trackedItem._id}`, {
    method: "PATCH",
    user: vendor,
    body: { quantity: 4 },
    accept: "application/json",
  });
  const restockedBody = await restocked.json();
  assert.equal(restockedBody.item.available, true);
  assert.equal(restockedBody.item.stockState, "low");
});

// ---------------------------------------------------------------------------
// Reset engine
// ---------------------------------------------------------------------------

test("manual reset restores current stock to each configured default and records an audit row", async () => {
  const response = await request("/vendor/inventory/reset", {
    method: "POST",
    user: vendor,
    accept: "application/json",
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.itemsReset, 3); // trackedItem, lowItem, outItem
  assert.equal(body.itemsUnchanged, 0);

  const stored = await MenuItem.findById(trackedItem._id).lean();
  assert.equal(stored.inventoryStock, 50);
  assert.equal(stored.defaultStock, 50);
  assert.equal(stored.available, true);

  const out = await MenuItem.findById(outItem._id).lean();
  assert.equal(out.inventoryStock, 10);
  assert.equal(out.available, true, "restocked item becomes orderable again");

  const untracked = await MenuItem.findById(untrackedItem._id).lean();
  assert.equal(untracked.inventoryStock, null, "untracked items are never reset");

  const resets = await InventoryReset.find({ shop: shop._id }).lean();
  assert.equal(resets.length, 1);
  assert.equal(resets[0].trigger, "manual");
  assert.equal(resets[0].status, "completed");
  assert.equal(resets[0].businessDate, businessDateFor(new Date(), "Asia/Kolkata"));
  assert.equal(resets[0].itemsReset, 3);
});

test("scheduled reset runs at most once per shop and business date", async () => {
  const now = new Date("2026-05-01T18:31:00Z"); // 00:01 IST, 2 May
  const first = await runInventoryReset({ shopId: shop._id, trigger: "scheduled", now });
  assert.equal(first.ran, true);
  assert.equal(first.businessDate, "2026-05-02");

  const second = await runInventoryReset({ shopId: shop._id, trigger: "scheduled", now });
  assert.equal(second.ran, false);
  assert.equal(second.reason, "already_reset");
  assert.equal(await InventoryReset.countDocuments({ shop: shop._id }), 1);

  // Stock sold after the reset is not re-reset by a duplicate execution.
  await MenuItem.updateOne(
    { _id: trackedItem._id },
    { $set: { inventoryStock: 44, inventoryUpdatedAt: new Date(now.getTime() + 1000) } },
  );
  const third = await runInventoryReset({ shop: shop._id, trigger: "scheduled", now });
  assert.equal(third.ran, false);
  assert.equal((await MenuItem.findById(trackedItem._id).lean()).inventoryStock, 44);
});

test("due sweep waits for the shop reset time and catches up a missed day", async () => {
  await Shop.updateOne({ _id: shop._id }, { $set: { inventoryResetTime: "23:59" } });
  const morning = new Date("2026-05-01T04:00:00Z"); // 09:30 IST
  const early = await runDueInventoryResets({ now: morning });
  assert.equal(early.resetsRun, 0);
  assert.equal(await InventoryReset.countDocuments({ shop: shop._id }), 0);

  // Due after the configured time on the same business date.
  await Shop.updateOne({ _id: shop._id }, { $set: { inventoryResetTime: "00:00" } });
  const due = await runDueInventoryResets({ now: morning });
  assert.equal(due.resetsRun, 1);

  // A second sweep on the same day is a no-op.
  const repeat = await runDueInventoryResets({ now: morning });
  assert.equal(repeat.resetsRun, 0);
  assert.equal(repeat.skipped >= 1, true);

  // Next business date: the reset runs again (catch-up after downtime too).
  const tomorrow = new Date(morning.getTime() + 24 * 60 * 60 * 1000);
  const next = await runDueInventoryResets({ now: tomorrow });
  assert.equal(next.resetsRun, 1);
  assert.equal(await InventoryReset.countDocuments({ shop: shop._id }), 2);
});

test("a purchase or edit during the reset window is preserved, not overwritten", async () => {
  const now = new Date("2026-05-01T18:31:00Z");
  // Simulate a sale that lands after the reset started: newer timestamp.
  await MenuItem.updateOne(
    { _id: trackedItem._id },
    { $set: { inventoryStock: 9, inventoryUpdatedAt: new Date(now.getTime() + 5000) } },
  );

  const result = await runInventoryReset({ shopId: shop._id, trigger: "scheduled", now });
  assert.equal(result.ran, true);
  assert.equal(result.itemsSkipped, 1);
  assert.equal((await MenuItem.findById(trackedItem._id).lean()).inventoryStock, 9);
  // Other items still reset.
  assert.equal((await MenuItem.findById(lowItem._id).lean()).inventoryStock, 25);
});

test("reset is scoped to one shop and ignores items without a default", async () => {
  await MenuItem.create({
    shop: shop._id,
    name: "No Default",
    price: 10,
    available: true,
    manualAvailable: true,
    inventoryEnabled: true,
    inventoryStock: 4,
    defaultStock: null,
    variants: [{ label: "Regular", price: 10 }],
  });
  const foreign = await MenuItem.create({
    shop: otherShop._id,
    name: "Foreign Item",
    price: 20,
    available: true,
    manualAvailable: true,
    inventoryEnabled: true,
    inventoryStock: 2,
    defaultStock: 99,
    variants: [{ label: "Regular", price: 20 }],
  });

  const result = await runInventoryReset({ shopId: shop._id, trigger: "manual" });
  assert.equal(result.ran, true);
  assert.equal(result.itemsSkipped, 1, "item without default stock is skipped");
  assert.equal((await MenuItem.findOne({ name: "No Default" }).lean()).inventoryStock, 4);
  assert.equal((await MenuItem.findById(foreign._id).lean()).inventoryStock, 2);
});

test("reset time endpoint validates and persists the shop schedule", async () => {
  const invalidJson = await request("/vendor/inventory/reset-time", {
    method: "POST",
    user: vendor,
    body: { resetTime: "99:99" },
    accept: "application/json",
  });
  assert.equal(invalidJson.status, 400);

  const invalid = await request("/vendor/inventory/reset-time", {
    method: "POST",
    user: vendor,
    form: { resetTime: "99:99" },
    accept: "text/html",
  });
  assert.equal(invalid.status, 302);
  assert.equal(lastFlash.type, "error");
  assert.equal((await Shop.findById(shop._id).lean()).inventoryResetTime, "00:00");

  const valid = await request("/vendor/inventory/reset-time", {
    method: "POST",
    user: vendor,
    form: { resetTime: "05:30" },
    accept: "text/html",
  });
  assert.equal(valid.status, 302);
  assert.equal((await Shop.findById(shop._id).lean()).inventoryResetTime, "05:30");
});

// ---------------------------------------------------------------------------
// Prep time data flow + order history
// ---------------------------------------------------------------------------

test("preparation time is snapshotted onto order lines and survives later menu edits", async () => {
  const built = await buildOrderItemsFromCart(
    { shopId: shop._id, items: [{ menuItemId: trackedItem._id, quantity: 2, variantId: 0 }] },
    shop,
    "dinein",
  );
  assert.equal(built.orderItems[0].prepTimeMinutes, 8);

  const order = await Order.create({
    customer: student._id,
    shop: shop._id,
    items: built.orderItems,
    total: built.total,
    pickupOtp: "123456",
    status: "paid",
    paymentNote: "test",
  });

  await updateMenuItemInventory({
    shopId: shop._id,
    itemId: trackedItem._id,
    prepTimeMinutes: 15,
  });

  const stored = await Order.findById(order._id).lean();
  assert.equal(stored.items[0].prepTimeMinutes, 8, "historical order keeps its snapshot");

  const rebuilt = await buildOrderItemsFromCart(
    { shopId: shop._id, items: [{ menuItemId: trackedItem._id, quantity: 1, variantId: 0 }] },
    shop,
    "dinein",
  );
  assert.equal(rebuilt.orderItems[0].prepTimeMinutes, 15);
});

test("deleting a menu item never corrupts historical order lines", async () => {
  const built = await buildOrderItemsFromCart(
    { shopId: shop._id, items: [{ menuItemId: lowItem._id, quantity: 1, variantId: 0 }] },
    shop,
    "dinein",
  );
  const order = await Order.create({
    customer: student._id,
    shop: shop._id,
    items: built.orderItems,
    total: built.total,
    pickupOtp: "654321",
    status: "completed",
    paymentNote: "test",
  });

  const response = await request(`/vendor/menu/${lowItem._id}`, {
    method: "DELETE",
    user: vendor,
    accept: "application/json",
  });
  assert.equal(response.status, 200);
  assert.equal(await MenuItem.findById(lowItem._id), null);

  const stored = await Order.findById(order._id).lean();
  assert.equal(stored.items[0].name, "Masala Tea");
  assert.equal(stored.items[0].price, 15);
  assert.equal(stored.items[0].prepTimeMinutes, 3);
});

test("cancellation still restores direct stock after the reset features are added", async () => {
  const order = await Order.create({
    customer: student._id,
    shop: shop._id,
    items: [{ menuItem: trackedItem._id, name: "Badam Milk", price: 40, quantity: 3, prepTimeMinutes: 8 }],
    total: 120,
    pickupOtp: "111222",
    status: "pending_payment",
    paymentNote: "pending",
  });

  const confirmed = await confirmOrderWithInventory({ orderId: order._id, shopId: shop._id });
  assert.equal(confirmed.order.status, "paid");
  assert.equal((await MenuItem.findById(trackedItem._id).lean()).inventoryStock, 9);

  await Order.updateOne({ _id: order._id }, { $set: { status: "cancelled" } });
  const restored = await restoreInventoryForOrder({ orderId: order._id, shopId: shop._id });
  assert.equal(restored.ok, true);
  assert.equal(restored.changed, true);
  assert.equal((await MenuItem.findById(trackedItem._id).lean()).inventoryStock, 12);
});

// ---------------------------------------------------------------------------
// Browser verification (isolated in-memory database, bundled Chromium)
// ---------------------------------------------------------------------------

test("inventory page works at desktop and mobile widths, persists edits and resets stock", async () => {
  activeUser = vendor;
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));

  try {
    await page.goto(`${baseUrl}/vendor/inventory`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("[data-inv-card]");

    assert.equal((await page.locator("[data-stat='total']").innerText()).trim(), "4");
    assert.equal((await page.locator("[data-stat='in']").innerText()).trim(), "2");
    assert.equal((await page.locator("[data-stat='low']").innerText()).trim(), "1");
    assert.equal((await page.locator("[data-stat='out']").innerText()).trim(), "1");
    const desktopOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    assert.ok(desktopOverflow <= 1, `desktop horizontal overflow: ${desktopOverflow}px`);

    const card = page.locator(`[data-inv-card][data-item-id="${trackedItem._id}"]`);

    // Current stock autosaves and persists across reload.
    const stockInput = card.locator("[data-inv-stock]");
    await stockInput.fill("4");
    await stockInput.blur();
    await page.waitForFunction(
      (id) => document.querySelector(`[data-inv-card][data-item-id="${id}"] [data-inv-feedback]`)?.textContent === "Saved",
      String(trackedItem._id),
    );
    await page.reload({ waitUntil: "domcontentloaded" });
    let refreshed = page.locator(`[data-inv-card][data-item-id="${trackedItem._id}"]`);
    assert.equal(await refreshed.locator("[data-inv-stock]").inputValue(), "4");
    assert.match(await refreshed.locator("[data-inv-badge]").innerText(), /Low stock · 4 left/);

    // Default stock edit does not touch the current quantity.
    const defaultInput = refreshed.locator("[data-inv-default]");
    await defaultInput.fill("20");
    await defaultInput.blur();
    await page.waitForFunction(
      (id) => document.querySelector(`[data-inv-card][data-item-id="${id}"] [data-inv-feedback]`)?.textContent === "Saved",
      String(trackedItem._id),
    );
    await page.reload({ waitUntil: "domcontentloaded" });
    refreshed = page.locator(`[data-inv-card][data-item-id="${trackedItem._id}"]`);
    assert.equal(await refreshed.locator("[data-inv-stock]").inputValue(), "4");
    assert.equal(await refreshed.locator("[data-inv-default]").inputValue(), "20");

    // Preparation time persists too.
    const prepInput = refreshed.locator("[data-inv-prep]");
    await prepInput.fill("9");
    await prepInput.blur();
    await page.waitForFunction(
      (id) => document.querySelector(`[data-inv-card][data-item-id="${id}"] [data-inv-feedback]`)?.textContent === "Saved",
      String(trackedItem._id),
    );
    await page.reload({ waitUntil: "domcontentloaded" });
    refreshed = page.locator(`[data-inv-card][data-item-id="${trackedItem._id}"]`);
    assert.equal(await refreshed.locator("[data-inv-prep]").inputValue(), "9");

    // Search and exclusive stock filters.
    await page.locator("[data-inventory-search]").fill("Tea");
    assert.equal(await page.locator("[data-inv-card]:visible").count(), 1);
    await page.locator("[data-inventory-search]").fill("");
    await page.locator("[data-stock-filter='out']").click();
    assert.equal(await page.locator("[data-inv-card]:visible").count(), 1);
    assert.match(await page.locator("[data-inv-card]:visible").innerText(), /Veg Sandwich/);
    await page.locator("[data-stock-filter='all']").click();
    assert.equal(await page.locator("[data-inv-card]:visible").count(), 4);

    // Add item through the real multipart route (no image file).
    await page.locator("[data-inv-add-open]").click();
    const addForm = page.locator("[data-inv-add]");
    await addForm.locator("input[name='name']").fill("Paneer Roll");
    await addForm.locator("input[name='category']").fill("Snacks");
    await addForm.locator("input[name='price']").fill("75");
    await addForm.locator("input[name='prepTimeMinutes']").fill("6");
    await addForm.locator("input[name='initialStock']").fill("15");
    await addForm.locator("input[name='defaultStock']").fill("30");
    await Promise.all([
      page.waitForNavigation({ waitUntil: "domcontentloaded" }),
      addForm.locator("button[type='submit']").click(),
    ]);
    await page.waitForSelector("[data-inv-card]");
    const newCard = page.locator("[data-inv-card]", { hasText: "Paneer Roll" }).first();
    assert.equal(await newCard.locator("[data-inv-stock]").inputValue(), "15");
    assert.equal(await newCard.locator("[data-inv-default]").inputValue(), "30");
    assert.equal(await newCard.locator("[data-inv-prep]").inputValue(), "6");

    // Manual reset via the confirmation modal restores defaults.
    page.on("dialog", (dialog) => dialog.accept());
    await page.locator("[data-reset-open]").click();
    // The page reloads ~700ms after a successful reset so the UI shows the
    // server's authoritative stock values; wait for that navigation.
    await Promise.all([
      page.waitForNavigation({ waitUntil: "domcontentloaded" }),
      page.locator("[data-reset-confirm]").click(),
    ]);
    await page.waitForSelector("[data-inv-card]");
    const afterReset = page.locator(`[data-inv-card][data-item-id="${trackedItem._id}"]`);
    assert.equal(await afterReset.locator("[data-inv-stock]").inputValue(), "20");
    const resetRows = await InventoryReset.countDocuments({ shop: shop._id, trigger: "manual" });
    assert.equal(resetRows, 1);

    // Delete with confirmation, then verify the menu item is gone.
    const deletable = page.locator("[data-inv-card]", { hasText: "Paneer Roll" }).first();
    await deletable.locator("[data-inv-delete]").click();
    await page.waitForFunction(() => !document.body.innerText.includes("Paneer Roll"));
    assert.equal(await MenuItem.countDocuments({ shop: shop._id, name: "Paneer Roll" }), 0);

    // Mobile layout: no horizontal overflow and 44px touch targets.
    await page.setViewportSize({ width: 375, height: 812 });
    await page.waitForTimeout(200);
    const mobile = await page.evaluate(() => {
      const card = document.querySelector("[data-inv-card]");
      const rect = (selector) => {
        const el = card.querySelector(selector);
        return el ? Math.round(el.getBoundingClientRect().height) : 0;
      };
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        stepperButton: rect("[data-inv-dec]"),
        stockInput: rect("[data-inv-stock]"),
        avail: rect("[data-inv-availability]"),
        filters: Math.round(document.querySelector("[data-stock-filter]").getBoundingClientRect().height),
      };
    });
    assert.ok(mobile.overflow <= 1, `mobile horizontal overflow: ${mobile.overflow}px`);
    assert.ok(mobile.stepperButton >= 44, `stepper touch target ${mobile.stepperButton}px`);
    assert.ok(mobile.stockInput >= 44, `stock input ${mobile.stockInput}px`);
    assert.ok(mobile.avail >= 44, `availability control ${mobile.avail}px`);
    assert.ok(mobile.filters >= 44, `filter chip ${mobile.filters}px`);

    // 320px is the narrowest supported width.
    await page.setViewportSize({ width: 320, height: 640 });
    await page.waitForTimeout(200);
    const narrow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    assert.ok(narrow <= 1, `320px horizontal overflow: ${narrow}px`);

    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});
