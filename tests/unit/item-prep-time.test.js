import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";

import { User } from "../../models/User.js";
import { Shop } from "../../models/Shop.js";
import { MenuItem } from "../../models/MenuItem.js";
import { Order } from "../../models/Order.js";
import { PickupSlotBooking } from "../../models/PickupSlotBooking.js";
import { shopsRouter } from "../../routes/shops.js";
import { cartRouter } from "../../routes/cart.js";
import { ordersRouter, buildOrderItemsFromCart } from "../../routes/orders.js";
import { vendorRouter } from "../../routes/vendor.js";
import { vendorInventoryRouter } from "../../routes/vendor-inventory.js";
import {
  effectiveItemPrepTimeMinutes,
  effectiveOrderPrepTimeMinutes,
  globalPrepTimeMinutes,
  normalizePrepTimeMinutes,
} from "../../utils/prep-time.js";
import {
  generateSlotInstants,
  getSlotAvailability,
  resolvePickupSlot,
} from "../../utils/pickup-slots.js";
import { formatPickupTime, getPickupUrgency } from "../../utils/time.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");

// 2026-09-20 10:00 IST.
const NOW = new Date("2026-09-20T04:30:00.000Z");
const GLOBAL_PREP = 20;

function settings(overrides = {}) {
  return {
    enabled: true,
    startTime: "09:00",
    endTime: "12:00",
    durationMinutes: GLOBAL_PREP,
    capacity: 2,
    ...overrides,
  };
}

let mongo;
let server;
let baseUrl;

let vendorA;
let student;
let slotShop;
let otherShop;
let itemAvocado; // prep 10
let itemBadam; // no prep
let itemPaneer; // prep 30
let activeUser = null;
let currentUserId = null;
let seedCart = null;
let lastFlash = null;

const savedEnv = {};

// ---------------------------------------------------------------------------
// Effective preparation-time formula (no DB)
// ---------------------------------------------------------------------------

test("explicit item prep overrides the global value; unset falls back", () => {
  // Avocado 10 / global 20 -> 10; Badam unset / global 20 -> 20;
  // Paneer 30 / global 20 -> 30.
  assert.equal(effectiveItemPrepTimeMinutes(10, GLOBAL_PREP), 10);
  assert.equal(effectiveItemPrepTimeMinutes(null, GLOBAL_PREP), 20);
  assert.equal(effectiveItemPrepTimeMinutes(undefined, GLOBAL_PREP), 20);
  assert.equal(effectiveItemPrepTimeMinutes(30, GLOBAL_PREP), 30);
  // A configured 5 is never mistaken for "unset" by a truthiness check.
  assert.equal(effectiveItemPrepTimeMinutes(5, GLOBAL_PREP), 5);
});

test("order prep is the MAX of effective values, never the sum or first item", () => {
  const items = [
    { prepTimeMinutes: 10 }, // Avocado
    { prepTimeMinutes: null }, // Badam -> 20
    { prepTimeMinutes: 30 }, // Paneer
  ];
  assert.equal(effectiveOrderPrepTimeMinutes(items, GLOBAL_PREP), 30);
  assert.equal(
    effectiveOrderPrepTimeMinutes([{ prepTimeMinutes: 10 }, { prepTimeMinutes: 10 }], GLOBAL_PREP),
    10,
    "duplicate 10-minute items must not add up to 20",
  );
  assert.equal(
    effectiveOrderPrepTimeMinutes([{ prepTimeMinutes: 30 }, { prepTimeMinutes: 10 }], GLOBAL_PREP),
    30,
    "the first item must not decide the order",
  );
  assert.equal(effectiveOrderPrepTimeMinutes([], GLOBAL_PREP), 20);
  assert.equal(effectiveOrderPrepTimeMinutes([{}], GLOBAL_PREP), 20);
});

test("legacy items without the field use the shop fallback", () => {
  const legacy = { name: "Legacy Dosa", price: 60 };
  assert.equal(effectiveItemPrepTimeMinutes(legacy.prepTimeMinutes, GLOBAL_PREP), 20);
});

test("malformed prep values are unset, never NaN or negative", () => {
  for (const value of [0, -5, 4.5, "4.5", "abc", NaN, Infinity, 241, "  ", null, undefined]) {
    assert.equal(normalizePrepTimeMinutes(value), null, `expected ${String(value)} to be unset`);
  }
  assert.equal(normalizePrepTimeMinutes("5"), 5);
  assert.equal(normalizePrepTimeMinutes(240), 240);
  assert.equal(effectiveItemPrepTimeMinutes(0, GLOBAL_PREP), 20);
  assert.equal(effectiveItemPrepTimeMinutes(-5, GLOBAL_PREP), 20);
  assert.equal(effectiveItemPrepTimeMinutes(4.5, GLOBAL_PREP), 20);
});

test("missing or invalid global values use the application default", () => {
  assert.equal(globalPrepTimeMinutes({ pickupSlots: { durationMinutes: 20 } }), 20);
  assert.equal(globalPrepTimeMinutes({ pickupSlots: { durationMinutes: null } }), 15);
  assert.equal(globalPrepTimeMinutes({ pickupSlots: { durationMinutes: 0 } }), 15);
  assert.equal(globalPrepTimeMinutes({}), 15);
  assert.equal(globalPrepTimeMinutes(null), 15);
});

test("two shops keep independent global preparation times", () => {
  const shopA = { pickupSlots: { durationMinutes: 20 } };
  const shopB = { pickupSlots: { durationMinutes: 40 } };
  assert.equal(effectiveOrderPrepTimeMinutes([{}], globalPrepTimeMinutes(shopA)), 20);
  assert.equal(effectiveOrderPrepTimeMinutes([{}], globalPrepTimeMinutes(shopB)), 40);
  // An item's own value is unaffected by either shop's setting.
  assert.equal(effectiveOrderPrepTimeMinutes([{ prepTimeMinutes: 10 }], globalPrepTimeMinutes(shopA)), 10);
  assert.equal(effectiveOrderPrepTimeMinutes([{ prepTimeMinutes: 10 }], globalPrepTimeMinutes(shopB)), 10);
});

// ---------------------------------------------------------------------------
// Slot lattice uses the lead, keeps the global width
// ---------------------------------------------------------------------------

test("slot lattice anchors at effective prep and keeps the global slot width", () => {
  const ten = generateSlotInstants(settings(), NOW, 10);
  assert.equal(ten[0].start.toISOString(), "2026-09-20T04:40:00.000Z"); // 10:10 IST
  assert.equal(ten[0].end.toISOString(), "2026-09-20T05:00:00.000Z"); // 20-min slot width

  const thirty = generateSlotInstants(settings(), NOW, 30);
  assert.equal(thirty[0].start.toISOString(), "2026-09-20T05:00:00.000Z"); // 10:30 IST

  const fallback = generateSlotInstants(settings(), NOW);
  assert.equal(fallback[0].start.toISOString(), "2026-09-20T04:50:00.000Z"); // 10:20 global
});

test("resolvePickupSlot enforces the effective prep, not the global by default", () => {
  const shop = { _id: "s1", pickupSlots: settings() };
  assert.equal(resolvePickupSlot(shop, "2026-09-20T04:40:00.000Z", NOW, 10).ok, true); // 10:10
  assert.equal(resolvePickupSlot(shop, "2026-09-20T04:40:00.000Z", NOW, 30).ok, false); // too early
  assert.equal(resolvePickupSlot(shop, "2026-09-20T05:00:00.000Z", NOW, 30).ok, true); // 10:30
});

// ---------------------------------------------------------------------------
// Integration harness
// ---------------------------------------------------------------------------

before(async () => {
  for (const key of [
    "CLOUDINARY_CLOUD_NAME",
    "CLOUDINARY_API_KEY",
    "CLOUDINARY_API_SECRET",
  ]) {
    savedEnv[key] = process.env[key];
    process.env[key] = "test";
  }

  mongo = await MongoMemoryServer.create();
  const memoryUri = mongo.getUri();
  assert.match(memoryUri, /^mongodb:\/\/127\.0\.0\.1:\d+\/?$/);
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
  app.use(session({ secret: "item-prep-time-test", resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => {
    if (activeUser) {
      req.session.userId = String(activeUser._id);
      req.user = activeUser;
    } else {
      delete req.session.userId;
      req.user = undefined;
    }
    if (seedCart) req.session.cart = JSON.parse(JSON.stringify(seedCart));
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
    res.locals.vendorShop =
      activeUser?.role === "vendor" ? { name: "Slot Canteen", slug: "testing" } : null;
    res.locals.cartCount = 0;
    res.locals.flash = { success: [], error: [] };
    res.locals.env = { RAZORPAY_KEY_ID: undefined };
    res.locals.firebaseConfig = null;
    res.locals.appVersion = { version: "test", buildId: "test", buildTimestamp: null };
    res.locals.assetVersion = "test";
    res.locals.formatPickupTime = formatPickupTime;
    res.locals.getPickupUrgency = getPickupUrgency;
    next();
  });

  app.use(shopsRouter);
  app.use(cartRouter);
  app.use(ordersRouter);
  app.use(vendorRouter);
  app.use(vendorInventoryRouter);

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

beforeEach(async () => {
  await Promise.all([
    Shop.deleteMany({}),
    User.deleteMany({}),
    MenuItem.deleteMany({}),
    Order.deleteMany({}),
    PickupSlotBooking.deleteMany({}),
  ]);
  activeUser = null;
  currentUserId = null;
  seedCart = null;
  lastFlash = null;

  slotShop = await Shop.create({
    name: "Slot Canteen",
    slug: "testing",
    pickupSlots: {
      enabled: true,
      startTime: "00:00",
      endTime: "23:59",
      durationMinutes: GLOBAL_PREP,
      capacity: 2,
    },
  });
  otherShop = await Shop.create({
    name: "Other Canteen",
    slug: "other-canteen",
    pickupSlots: {
      enabled: true,
      startTime: "00:00",
      endTime: "23:59",
      durationMinutes: 40,
      capacity: 2,
    },
  });

  vendorA = await User.create({
    name: "Vendor A",
    email: "vendor.a@prep.test",
    passwordHash: "hash",
    role: "vendor",
    phone: "9000000011",
    shop: slotShop._id,
  });
  student = await User.create({
    name: "Student One",
    email: "student.one@prep.test",
    passwordHash: "hash",
    role: "student",
    phone: "9000000012",
  });
  await Shop.updateOne({ _id: slotShop._id }, { $set: { vendor: vendorA._id } });

  itemAvocado = await MenuItem.create({
    shop: slotShop._id,
    name: "Avocado On Toast",
    description: "Smashed avocado on toasted sourdough.",
    price: 120,
    prepTimeMinutes: 10,
    variants: [{ label: "Regular", price: 120 }],
  });
  itemBadam = await MenuItem.create({
    shop: slotShop._id,
    name: "Badam Milk",
    description: "   ",
    price: 40,
    prepTimeMinutes: null,
    variants: [{ label: "Regular", price: 40 }],
  });
  itemPaneer = await MenuItem.create({
    shop: slotShop._id,
    name: "Paneer Wrap",
    description: "",
    price: 90,
    prepTimeMinutes: 30,
    variants: [{ label: "Regular", price: 90 }],
  });
});

async function request(pathname, { method = "GET", user = null, body, form, accept } = {}) {
  activeUser = user;
  currentUserId = user ? user._id : null;
  const init = {
    method,
    redirect: "manual",
    headers: { Accept: accept || "text/html,application/json" },
  };
  if (form !== undefined) {
    init.headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(form).toString();
  } else if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return fetch(`${baseUrl}${pathname}`, init);
}

function slotAfter(minutes) {
  const at = Math.ceil((Date.now() + minutes * 60000) / 60000) * 60000;
  return new Date(at).toISOString();
}

function cartWith(...items) {
  return {
    shopId: String(slotShop._id),
    items: items.map((item) => ({
      menuItemId: String(item._id),
      quantity: 1,
      variantId: 0,
      variantName: "Regular",
    })),
  };
}

// ---------------------------------------------------------------------------
// Backend ordering
// ---------------------------------------------------------------------------

test("avocado (10 min) is bookable before the 20-minute global lead", async () => {
  seedCart = cartWith(itemAvocado);
  const cartPage = await request("/cart", { user: student, accept: "text/html" });
  assert.equal(cartPage.status, 200);
  const html = await cartPage.text();
  // The cart's effective prep is the item's own 10, not the global 20.
  assert.match(html, /"minPrepMinutes":10/);

  const res = await request("/orders/checkout", {
    method: "POST",
    user: student,
    form: { orderType: "dinein", pickupTime: slotAfter(11) },
  });
  assert.equal(res.status, 302);
  assert.match(res.headers.get("location"), /^\/orders\//);
  assert.equal(await Order.countDocuments({ shop: slotShop._id }), 1);
});

test("multi-item order uses the slowest item, not the first or the sum", async () => {
  seedCart = cartWith(itemAvocado, itemBadam, itemPaneer);
  const built = await buildOrderItemsFromCart(seedCart, slotShop, "dinein");
  assert.equal(
    effectiveOrderPrepTimeMinutes(built.orderItems, globalPrepTimeMinutes(slotShop)),
    30,
    "Avocado 10, Badam fallback 20, Paneer 30 -> MAX 30",
  );

  const early = await request("/orders/checkout", {
    method: "POST",
    user: student,
    form: { orderType: "dinein", pickupTime: slotAfter(21) },
  });
  assert.equal(early.status, 302);
  assert.equal(early.headers.get("location"), "/cart");
  assert.match(lastFlash.message, /valid pickup slot/i);
  assert.equal(await Order.countDocuments({ shop: slotShop._id }), 0);
  assert.equal(await PickupSlotBooking.countDocuments({}), 0);

  const goodIso = slotAfter(31);
  const good = await request("/orders/checkout", {
    method: "POST",
    user: student,
    form: { orderType: "dinein", pickupTime: goodIso },
  });
  assert.equal(good.status, 302);
  assert.match(good.headers.get("location"), /^\/orders\//);

  const order = await Order.findOne({ shop: slotShop._id }).lean();
  assert.equal(order.pickupTime.toISOString(), goodIso);
  assert.deepEqual(
    order.items.map((line) => line.prepTimeMinutes).sort((a, b) => a - b),
    [10, 30, null].sort((a, b) => a - b).map((v) => (v === null ? null : v)),
  );
});

test("pickup-slot capacity is still enforced after prep is satisfied", async () => {
  seedCart = cartWith(itemAvocado);
  const iso = slotAfter(20);

  for (let i = 0; i < 2; i += 1) {
    const res = await request("/orders/checkout", {
      method: "POST",
      user: student,
      form: { orderType: "dinein", pickupTime: iso },
    });
    assert.equal(res.status, 302);
    assert.match(res.headers.get("location"), /^\/orders\//);
  }

  const third = await request("/orders/checkout", {
    method: "POST",
    user: student,
    form: { orderType: "dinein", pickupTime: iso },
  });
  assert.equal(third.status, 302);
  assert.equal(third.headers.get("location"), "/cart");
  assert.match(lastFlash.message, /full/i);

  const booking = await PickupSlotBooking.findOne({
    shop: slotShop._id,
    slotStart: new Date(iso),
  }).lean();
  assert.equal(booking.booked, 2);
  assert.equal(await Order.countDocuments({ shop: slotShop._id }), 2);
});

test("slots disabled: free-form pickup still respects the effective prep", async () => {
  await Shop.updateOne({ _id: slotShop._id }, { $set: { "pickupSlots.enabled": false } });

  // Avocado's 10 overrides the global 20, so +11 is allowed.
  seedCart = cartWith(itemAvocado);
  const fast = await request("/orders/checkout", {
    method: "POST",
    user: student,
    form: { orderType: "dinein", pickupTime: slotAfter(11) },
  });
  assert.equal(fast.status, 302);
  assert.match(fast.headers.get("location"), /^\/orders\//);

  // Paneer's 30 overrides the global 20, so +21 is too early.
  seedCart = cartWith(itemPaneer);
  const tooEarly = await request("/orders/checkout", {
    method: "POST",
    user: student,
    form: { orderType: "dinein", pickupTime: slotAfter(21) },
  });
  assert.equal(tooEarly.status, 302);
  assert.equal(tooEarly.headers.get("location"), "/cart");
  assert.match(lastFlash.message, /at least 30 minutes/i);
});

test("an item that becomes unavailable blocks checkout and reserves no slot", async () => {
  seedCart = cartWith(itemAvocado);
  await MenuItem.updateOne(
    { _id: itemAvocado._id },
    { $set: { manualAvailable: false, available: false } },
  );

  const res = await request("/orders/checkout", {
    method: "POST",
    user: student,
    form: { orderType: "dinein", pickupTime: slotAfter(15) },
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/cart");
  assert.match(lastFlash.message, /Unavailable item/i);
  assert.equal(await Order.countDocuments({ shop: slotShop._id }), 0);
  assert.equal(await PickupSlotBooking.countDocuments({}), 0);
});

test("an item without its own prep uses the global fallback at checkout", async () => {
  seedCart = cartWith(itemBadam);

  const early = await request("/orders/checkout", {
    method: "POST",
    user: student,
    form: { orderType: "dinein", pickupTime: slotAfter(11) },
  });
  assert.equal(early.status, 302);
  assert.equal(early.headers.get("location"), "/cart");
  assert.match(lastFlash.message, /valid pickup slot/i);

  const good = await request("/orders/checkout", {
    method: "POST",
    user: student,
    form: { orderType: "dinein", pickupTime: slotAfter(21) },
  });
  assert.equal(good.status, 302);
  assert.match(good.headers.get("location"), /^\/orders\//);
});

test("an updated item prep time applies to the next student order", async () => {
  const updated = await request(`/vendor/inventory/${itemAvocado._id}`, {
    method: "PATCH",
    user: vendorA,
    body: { prepTimeMinutes: 45 },
  });
  assert.equal(updated.status, 200);
  assert.equal((await MenuItem.findById(itemAvocado._id).lean()).prepTimeMinutes, 45);

  seedCart = cartWith(itemAvocado);
  const early = await request("/orders/checkout", {
    method: "POST",
    user: student,
    form: { orderType: "dinein", pickupTime: slotAfter(31) },
  });
  assert.equal(early.status, 302);
  assert.equal(early.headers.get("location"), "/cart");

  const goodIso = slotAfter(46);
  const good = await request("/orders/checkout", {
    method: "POST",
    user: student,
    form: { orderType: "dinein", pickupTime: goodIso },
  });
  assert.equal(good.status, 302);
  assert.match(good.headers.get("location"), /^\/orders\//);
  const order = await Order.findOne({ shop: slotShop._id }).lean();
  assert.equal(order.pickupTime.toISOString(), goodIso);
  assert.equal(order.items[0].prepTimeMinutes, 45);
});

test("two shops with different globals keep their own fallback", async () => {
  const shopB = await Shop.findById(otherShop._id).lean();
  assert.equal(globalPrepTimeMinutes(shopB), 40);
  assert.equal(globalPrepTimeMinutes(slotShop), 20);

  const availabilityA = await getSlotAvailability(slotShop, NOW, 20);
  const availabilityB = await getSlotAvailability(shopB, NOW, 40);
  assert.equal(availabilityA.slots[0].startIso, "2026-09-20T04:50:00.000Z"); // 10:20
  assert.equal(availabilityB.slots[0].startIso, "2026-09-20T05:10:00.000Z"); // 10:40
});

// ---------------------------------------------------------------------------
// Student menu descriptions
// ---------------------------------------------------------------------------

test("student menu renders stored descriptions and omits blank ones", async () => {
  const res = await request("/shops/testing");
  assert.equal(res.status, 200);
  const html = await res.text();

  assert.ok(html.includes("Smashed avocado on toasted sourdough."));
  assert.ok(html.includes("~10 min prep"));
  // Only the item with a non-blank description renders a description node.
  // Match the element, not the stylesheet selector that defines the class.
  assert.equal((html.match(/class="menu-item-desc"/g) || []).length, 1);
  assert.ok(!html.includes("undefined"));
});

// ---------------------------------------------------------------------------
// Persistence and validation
// ---------------------------------------------------------------------------

test("price and description edits do not reset the item's prep time", async () => {
  const res = await request(`/vendor/menu/${itemAvocado._id}`, {
    method: "PATCH",
    user: vendorA,
    form: {
      name: "Avocado On Toast",
      description: "Now with chilli flakes.",
      category: "Snacks",
      price: "150",
    },
  });
  assert.equal(res.status, 200);
  const payload = await res.json();
  assert.equal(payload.item.prepTimeMinutes, 10);

  const stored = await MenuItem.findById(itemAvocado._id).lean();
  assert.equal(stored.price, 150);
  assert.equal(stored.description, "Now with chilli flakes.");
  assert.equal(stored.prepTimeMinutes, 10);
});

test("changing the global prep time does not overwrite item prep values", async () => {
  await Shop.updateOne(
    { _id: slotShop._id },
    { $set: { "pickupSlots.durationMinutes": 45 } },
  );
  const stored = await MenuItem.findById(itemAvocado._id).lean();
  assert.equal(stored.prepTimeMinutes, 10);
  assert.equal((await MenuItem.findById(itemBadam._id).lean()).prepTimeMinutes, null);
});

test("invalid prep input is rejected without changing the stored value", async () => {
  for (const invalid of ["0", "-3", "4.5", "abc"]) {
    const res = await request(`/vendor/inventory/${itemAvocado._id}`, {
      method: "PATCH",
      user: vendorA,
      body: { prepTimeMinutes: invalid },
    });
    assert.equal(res.status, 400, `expected rejection for ${invalid}`);
    const stored = await MenuItem.findById(itemAvocado._id).lean();
    assert.equal(stored.prepTimeMinutes, 10);
  }
});
