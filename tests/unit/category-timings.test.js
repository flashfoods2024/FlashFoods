import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";

import { Shop } from "../../models/Shop.js";
import { User } from "../../models/User.js";
import { MenuItem } from "../../models/MenuItem.js";
import { vendorRouter } from "../../routes/vendor.js";
import { shopsRouter } from "../../routes/shops.js";
import { cartRouter } from "../../routes/cart.js";
import { buildOrderItemsFromCart } from "../../routes/orders.js";
import { decorateMenuItem, isMenuItemOrderable } from "../../utils/inventory.js";
import {
  categoryTimingState,
  getCategoryWindow,
  isWithinCategoryWindow,
  normalizeCategoryTimings,
} from "../../utils/category-timings.js";
import { formatTimeLabel, istMinutesOfDay } from "../../utils/shop-hours.js";
import {
  formatLocalDateTime,
  formatPickupTime,
  getPickupUrgency,
} from "../../utils/time.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");

// ---------------------------------------------------------------------------
// Pure logic
// ---------------------------------------------------------------------------

test("normalizeCategoryTimings canonicalises times and skips blank rows", () => {
  const result = normalizeCategoryTimings([
    { category: " Breakfast ", startTime: "8:00", endTime: "11:30" },
    { category: "", startTime: "", endTime: "" },
    { category: "", startTime: "", endTime: "" },
  ]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.timings, [
    { category: "Breakfast", startTime: "08:00", endTime: "11:30" },
  ]);
  assert.deepEqual(normalizeCategoryTimings([]), { ok: true, timings: [] });
});

test("normalizeCategoryTimings rejects bad, duplicate and incomplete rows", () => {
  assert.equal(normalizeCategoryTimings([{ category: "Tea", startTime: "25:00", endTime: "18:00" }]).ok, false);
  assert.equal(normalizeCategoryTimings([{ category: "Tea", startTime: "10:00", endTime: "" }]).ok, false);
  assert.equal(normalizeCategoryTimings([{ category: "", startTime: "10:00", endTime: "11:00" }]).ok, false);
  assert.equal(normalizeCategoryTimings([{ category: "Tea", startTime: "10:00", endTime: "10:00" }]).ok, false);
  assert.equal(
    normalizeCategoryTimings([
      { category: "Tea", startTime: "10:00", endTime: "11:00" },
      { category: "tea", startTime: "12:00", endTime: "13:00" },
    ]).ok,
    false,
  );
});

// 2026-12-11T05:00:00Z = 10:30 IST.
const TEN_THIRTY_IST = new Date("2026-12-11T05:00:00.000Z");

function istAt(hours, minutes) {
  return new Date(Date.UTC(2026, 11, 11, hours, minutes) - 330 * 60 * 1000);
}

test("isWithinCategoryWindow handles same-day windows", () => {
  const window = { start: 9 * 60, end: 11 * 60 };
  assert.equal(isWithinCategoryWindow(window, TEN_THIRTY_IST), true);
  assert.equal(isWithinCategoryWindow({ start: 11 * 60, end: 12 * 60 }, TEN_THIRTY_IST), false);
  // Start is inclusive, end is exclusive.
  assert.equal(isWithinCategoryWindow({ start: 10 * 60 + 30, end: 12 * 60 }, TEN_THIRTY_IST), true);
  assert.equal(isWithinCategoryWindow({ start: 9 * 60, end: 10 * 60 + 30 }, TEN_THIRTY_IST), false);
});

test("isWithinCategoryWindow handles windows that cross midnight", () => {
  const window = { start: 22 * 60, end: 8 * 60 };
  assert.equal(isWithinCategoryWindow(window, TEN_THIRTY_IST), false);
  // 2026-12-11T18:30:00Z = 00:00 IST next day.
  assert.equal(isWithinCategoryWindow(window, new Date("2026-12-11T18:30:00.000Z")), true);
});

test("categoryTimingState same-day before/open/closed boundaries", () => {
  const timing = { startTime: "09:00", endTime: "11:00" };
  assert.equal(categoryTimingState(timing, istAt(8, 59)), "before");
  assert.equal(categoryTimingState(timing, istAt(9, 0)), "open");
  assert.equal(categoryTimingState(timing, istAt(10, 59)), "open");
  assert.equal(categoryTimingState(timing, istAt(11, 0)), "closed");
  assert.equal(categoryTimingState(timing, istAt(23, 0)), "closed");
  // Same timing shifted to the next IST day is before/open again.
  assert.equal(
    categoryTimingState(timing, new Date(istAt(8, 0).getTime() + 24 * 60 * 60 * 1000)),
    "before",
  );
});

test("categoryTimingState past-midnight window uses midpoint gap split", () => {
  const timing = { startTime: "22:00", endTime: "02:00" };
  assert.equal(categoryTimingState(timing, istAt(21, 59)), "before");
  assert.equal(categoryTimingState(timing, istAt(22, 0)), "open");
  assert.equal(categoryTimingState(timing, istAt(23, 30)), "open");
  assert.equal(categoryTimingState(timing, istAt(0, 0)), "open");
  assert.equal(categoryTimingState(timing, istAt(1, 59)), "open");
  assert.equal(categoryTimingState(timing, istAt(2, 0)), "closed");
  assert.equal(categoryTimingState(timing, istAt(3, 0)), "closed");
  assert.equal(categoryTimingState(timing, istAt(11, 59)), "closed");
  assert.equal(categoryTimingState(timing, istAt(12, 0)), "before");
});

test("categoryTimingState returns none for invalid or missing timing", () => {
  assert.equal(categoryTimingState(null, TEN_THIRTY_IST), "none");
  assert.equal(categoryTimingState({ startTime: "nope", endTime: "12:00" }, TEN_THIRTY_IST), "none");
  assert.equal(categoryTimingState({ startTime: "10:00", endTime: "10:00" }, TEN_THIRTY_IST), "none");
});

test("an untimed or invalid category is never restricted", () => {
  const timings = [
    { category: "Tea", startTime: "10:30", endTime: "12:30" },
    { category: "Broken", startTime: "nope", endTime: "12:00" },
  ];
  assert.equal(getCategoryWindow(timings, "Lunch", TEN_THIRTY_IST), null);
  assert.equal(getCategoryWindow(timings, "Broken", TEN_THIRTY_IST), null);
  const window = getCategoryWindow(timings, "tea", TEN_THIRTY_IST);
  assert.equal(window.state, "open");
  assert.equal(window.label, "10:30 AM – 12:30 PM");
});

test("decorateMenuItem exposes pickup window before/open and blocks only closed", () => {
  const timings = [{ category: "Breakfast", startTime: "09:00", endTime: "11:00" }];
  const item = {
    name: "Idli",
    category: "Breakfast",
    price: 40,
    manualAvailable: true,
    inventoryEnabled: true,
    inventoryStock: 5,
  };
  const before = decorateMenuItem(
    { ...item },
    { categoryTimings: timings, now: istAt(8, 0) },
  );
  assert.equal(before.available, true);
  assert.equal(before.categoryClosed, false);
  assert.equal(before.categoryPickupWindow, "9:00 AM – 11:00 AM");

  const open = decorateMenuItem(
    { ...item },
    { categoryTimings: timings, now: istAt(10, 30) },
  );
  assert.equal(open.available, true);
  assert.equal(open.categoryClosed, false);
  assert.equal(open.categoryPickupWindow, "9:00 AM – 11:00 AM");

  const closed = decorateMenuItem(
    { ...item },
    { categoryTimings: timings, now: istAt(11, 0) },
  );
  assert.equal(closed.available, false);
  assert.equal(closed.categoryClosed, true);
  assert.equal(closed.categoryPickupWindow, null);
  assert.equal(closed.outOfStock, false);
  assert.equal(closed.inventory.quantity, 5);
  // The marker keeps later checks consistent without the shop context.
  assert.equal(isMenuItemOrderable(closed), false);

  const untimed = decorateMenuItem(
    { ...item, category: "Snacks" },
    { categoryTimings: timings, now: istAt(10, 30) },
  );
  assert.equal(untimed.available, true);
  assert.equal(untimed.categoryPickupWindow, null);

  const manualOff = decorateMenuItem(
    { ...item, manualAvailable: false },
    { categoryTimings: timings, now: istAt(10, 30) },
  );
  assert.equal(manualOff.available, false);
  assert.equal(manualOff.categoryClosed, false);
  assert.equal(manualOff.manualAvailable, false);
});

// ---------------------------------------------------------------------------
// Integration
// ---------------------------------------------------------------------------

let mongo;
let server;
let baseUrl;
let shop;
let vendor;
let student;
let activeUser = null;
let lastFlash = null;

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());

  const app = express();
  app.set("view engine", "ejs");
  app.set("views", VIEWS_DIR);
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(session({ secret: "category-timings-test", resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => {
    if (activeUser) req.session.userId = String(activeUser._id);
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
      ? { id: activeUser._id, role: activeUser.role, name: activeUser.name, createdAt: activeUser.createdAt }
      : null;
    res.locals.vendorShop =
      activeUser && activeUser.role === "vendor" && activeUser.shop
        ? { name: "nav shop", slug: "nav-shop" }
        : null;
    res.locals.cartCount = 0;
    res.locals.flash = { success: [], error: [] };
    res.locals.env = { RAZORPAY_KEY_ID: undefined };
    res.locals.firebaseConfig = null;
    res.locals.appVersion = { version: "test", buildId: "test", buildTimestamp: null };
    res.locals.formatPickupTime = formatPickupTime;
    res.locals.formatLocalDateTime = formatLocalDateTime;
    res.locals.getPickupUrgency = getPickupUrgency;
    next();
  });
  app.use(vendorRouter);
  app.use(shopsRouter);
  app.use(cartRouter);

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([Shop.deleteMany({}), User.deleteMany({}), MenuItem.deleteMany({})]);
  activeUser = null;
  lastFlash = null;

  shop = await Shop.create({ name: "Timed Canteen", slug: "timed-canteen", isOpen: true, isActive: true });
  vendor = await User.create({
    name: "Timed Vendor",
    email: "timed-vendor@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: shop._id,
  });
  student = await User.create({
    name: "Timed Student",
    email: "timed-student@flashfoods.test",
    passwordHash: "hash",
    role: "student",
  });
  await Shop.updateOne({ _id: shop._id }, { $set: { vendor: vendor._id } });
});

async function request(pathname, { method = "GET", user = null, form, accept } = {}) {
  activeUser = user;
  const init = { method, redirect: "manual", headers: { Accept: accept || "text/html,application/json" } };
  if (form !== undefined) {
    init.headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(form).toString();
  }
  return fetch(`${baseUrl}${pathname}`, init);
}

function hhmm(minutes) {
  const m = ((minutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

function windowAroundNow(deltaStart, deltaEnd) {
  const nowMin = istMinutesOfDay();
  return { startTime: hhmm(nowMin + deltaStart), endTime: hhmm(nowMin + deltaEnd) };
}

function closedWindowNow() {
  const nowMin = istMinutesOfDay();
  if (nowMin === 0) return { startTime: "23:00", endTime: "00:00" };
  return { startTime: "00:00", endTime: hhmm(nowMin) };
}

function beforeWindowNow() {
  const nowMin = istMinutesOfDay();
  const start = nowMin + 1;
  const end = nowMin + 2;
  if (start >= 1440) return { startTime: "23:59", endTime: "00:00" };
  return { startTime: hhmm(start), endTime: hhmm(end) };
}

test("the Shop settings page renders a row per timing plus blank rows", async () => {
  await Shop.updateOne(
    { _id: shop._id },
    { $set: { categoryTimings: [{ category: "Breakfast", startTime: "08:00", endTime: "11:00" }] } },
  );
  const response = await request("/vendor/menu", { user: vendor });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Category Timings/);
  assert.match(html, /timings\[0\]\[category\]/);
  assert.match(html, /value="Breakfast"/);
  assert.match(html, /timings\[2\]\[category\]/);
});

test("a vendor saves category timings from the settings page", async () => {
  const response = await request("/vendor/menu/category-timings", {
    method: "POST",
    user: vendor,
    form: {
      "timings[0][category]": "Breakfast",
      "timings[0][startTime]": "8:00",
      "timings[0][endTime]": "11:00",
      "timings[1][category]": "Snacks",
      "timings[1][startTime]": "15:00",
      "timings[1][endTime]": "18:00",
      "timings[2][category]": "",
      "timings[2][startTime]": "",
      "timings[2][endTime]": "",
    },
  });
  assert.equal(response.status, 302);
  const stored = await Shop.findById(shop._id).lean();
  assert.deepEqual(
    stored.categoryTimings.map((t) => ({ ...t })),
    [
      { category: "Breakfast", startTime: "08:00", endTime: "11:00" },
      { category: "Snacks", startTime: "15:00", endTime: "18:00" },
    ],
  );
});

test("an invalid timing is rejected and the stored list does not change", async () => {
  await Shop.updateOne(
    { _id: shop._id },
    { $set: { categoryTimings: [{ category: "Breakfast", startTime: "08:00", endTime: "11:00" }] } },
  );
  const response = await request("/vendor/menu/category-timings", {
    method: "POST",
    user: vendor,
    form: {
      "timings[0][category]": "Breakfast",
      "timings[0][startTime]": "25:00",
      "timings[0][endTime]": "11:00",
    },
  });
  assert.equal(response.status, 302);
  assert.equal(lastFlash?.type, "error");
  const stored = await Shop.findById(shop._id).lean();
  assert.equal(stored.categoryTimings.length, 1);
  assert.equal(stored.categoryTimings[0].startTime, "08:00");
});

test("the Remove checkbox deletes a timing", async () => {
  await Shop.updateOne(
    { _id: shop._id },
    {
      $set: {
        categoryTimings: [
          { category: "Breakfast", startTime: "08:00", endTime: "11:00" },
          { category: "Snacks", startTime: "15:00", endTime: "18:00" },
        ],
      },
    },
  );
  await request("/vendor/menu/category-timings", {
    method: "POST",
    user: vendor,
    form: {
      "timings[0][category]": "Breakfast",
      "timings[0][startTime]": "08:00",
      "timings[0][endTime]": "11:00",
      "timings[1][category]": "Snacks",
      "timings[1][startTime]": "15:00",
      "timings[1][endTime]": "18:00",
      "timings[1][remove]": "true",
      "timings[2][category]": "",
      "timings[2][startTime]": "",
      "timings[2][endTime]": "",
    },
  });
  const stored = await Shop.findById(shop._id).lean();
  assert.deepEqual(stored.categoryTimings.map((t) => t.category), ["Breakfast"]);
});

test("the student menu marks a closed category unavailable and keeps sorting", async () => {
  const active = windowAroundNow(-1, 2);
  const closed = closedWindowNow();
  await Shop.updateOne(
    { _id: shop._id },
    {
      $set: {
        categoryTimings: [
          { category: "Breakfast", startTime: active.startTime, endTime: active.endTime },
          { category: "Lunch", startTime: closed.startTime, endTime: closed.endTime },
        ],
      },
    },
  );
  await MenuItem.create({
    shop: shop._id,
    name: "Idli",
    category: "Breakfast",
    price: 40,
    available: true,
    manualAvailable: true,
    variants: [{ label: "Regular", price: 40 }],
  });
  await MenuItem.create({
    shop: shop._id,
    name: "Thali",
    category: "Lunch",
    price: 10,
    available: true,
    manualAvailable: true,
    variants: [{ label: "Regular", price: 10 }],
  });

  const response = await request("/shops/timed-canteen?sort=price_asc", { user: student });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Idli/);
  assert.match(html, /Thali/);
  // The cheaper item is closed today, so it stays after the available item
  // despite the price sort.
  assert.match(html, /Unavailable today/);
  assert.ok(html.indexOf("Idli") < html.indexOf("Thali"));
  const thaliRow = html.slice(html.indexOf("Thali") - 2000, html.indexOf("Thali") + 2000);
  assert.match(thaliRow, /data-available="false"/);
});

test("a direct cart add for a before-window item succeeds and closed is rejected 403", async () => {
  const before = beforeWindowNow();
  await Shop.updateOne(
    { _id: shop._id },
    { $set: { categoryTimings: [{ category: "Lunch", startTime: before.startTime, endTime: before.endTime }] } },
  );
  const item = await MenuItem.create({
    shop: shop._id,
    name: "Thali",
    category: "Lunch",
    price: 120,
    available: true,
    manualAvailable: true,
    variants: [{ label: "Regular", price: 120 }],
  });

  const allowed = await request("/cart/add", {
    method: "POST",
    user: student,
    accept: "application/json",
    form: { menuItemId: String(item._id), quantity: "1" },
  });
  assert.equal(allowed.status, 302);

  const closed = closedWindowNow();
  await Shop.updateOne(
    { _id: shop._id },
    { $set: { categoryTimings: [{ category: "Lunch", startTime: closed.startTime, endTime: closed.endTime }] } },
  );
  const response = await request("/cart/add", {
    method: "POST",
    user: student,
    accept: "application/json",
    form: { menuItemId: String(item._id), quantity: "1" },
  });
  assert.equal(response.status, 403);
  const body = await response.json();
  assert.match(body.error, /available again tomorrow/);
  assert.match(body.error, /Pickup only/);
});

test("a cart add inside the window still succeeds", async () => {
  const active = windowAroundNow(-90, 90);
  await Shop.updateOne(
    { _id: shop._id },
    { $set: { categoryTimings: [{ category: "Breakfast", startTime: active.startTime, endTime: active.endTime }] } },
  );
  const item = await MenuItem.create({
    shop: shop._id,
    name: "Idli",
    category: "Breakfast",
    price: 40,
    available: true,
    manualAvailable: true,
    variants: [{ label: "Regular", price: 40 }],
  });

  const response = await request("/cart/add", {
    method: "POST",
    user: student,
    accept: "application/json",
    form: { menuItemId: String(item._id), quantity: "1" },
  });
  assert.equal(response.status, 302);
});

test("checkout building refuses a closed category item already in the cart and allows before", async () => {
  const closed = closedWindowNow();
  await Shop.updateOne(
    { _id: shop._id },
    { $set: { categoryTimings: [{ category: "Lunch", startTime: closed.startTime, endTime: closed.endTime }] } },
  );
  const item = await MenuItem.create({
    shop: shop._id,
    name: "Thali",
    category: "Lunch",
    price: 120,
    available: true,
    manualAvailable: true,
    variants: [{ label: "Regular", price: 120 }],
  });
  const shopDoc = await Shop.findById(shop._id).lean();
  const built = await buildOrderItemsFromCart(
    { shopId: shop._id, items: [{ menuItemId: String(item._id), quantity: 1 }] },
    shopDoc,
    "dinein",
  );
  assert.deepEqual(built, { unavailableItems: ["Thali"] });

  const before = beforeWindowNow();
  await Shop.updateOne(
    { _id: shop._id },
    { $set: { categoryTimings: [{ category: "Lunch", startTime: before.startTime, endTime: before.endTime }] } },
  );
  const shopBefore = await Shop.findById(shop._id).lean();
  const beforeBuilt = await buildOrderItemsFromCart(
    { shopId: shop._id, items: [{ menuItemId: String(item._id), quantity: 1 }] },
    shopBefore,
    "dinein",
  );
  assert.equal(beforeBuilt.orderItems.length, 1);
  assert.deepEqual(beforeBuilt.pickupCategories, ["Lunch"]);
  assert.equal(beforeBuilt.totalPaise, 12000);
});
