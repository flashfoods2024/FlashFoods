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
import { attachUser } from "../../middleware/auth.js";
import { vendorRouter } from "../../routes/vendor.js";
import { adminRouter } from "../../routes/admin.js";
import { mapsLinkRouter } from "../../routes/api/maps-link.js";
import {
  __resetMapsLinkRateLimitForTests,
  __setMapsLinkFetchForTests,
} from "../../routes/api/maps-link.js";
import { getOrLoad, bumpAll, _stats } from "../../utils/cache.js";
import {
  formatLocalDateTime,
  formatPickupTime,
  getPickupUrgency,
} from "../../utils/time.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");
const savedCloudinary = {
  CLOUDINARY_CLOUD_NAME: process.env.CLOUDINARY_CLOUD_NAME,
  CLOUDINARY_API_KEY: process.env.CLOUDINARY_API_KEY,
  CLOUDINARY_API_SECRET: process.env.CLOUDINARY_API_SECRET,
};

let mongo;
let server;
let baseUrl;
let admin;
let vendorA;
let vendorB;
let student;
let shopA;
let shopB;
let activeUser = null;
let currentUserId = null;
let lastFlash = null;

before(async () => {
  process.env.CLOUDINARY_CLOUD_NAME = "test";
  process.env.CLOUDINARY_API_KEY = "test";
  process.env.CLOUDINARY_API_SECRET = "test";

  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());

  const app = express();
  app.set("view engine", "ejs");
  app.set("views", VIEWS_DIR);
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(session({ secret: "test-secret", resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => {
    if (currentUserId) req.session.userId = String(currentUserId);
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
      ? {
          id: activeUser._id,
          role: activeUser.role,
          name: activeUser.name,
          phone: activeUser.phone || "",
          createdAt: activeUser.createdAt,
        }
      : null;
    res.locals.vendorShop =
      activeUser && activeUser.role === "vendor" && activeUser.shop
        ? { _id: activeUser.shop, name: "Nav shop", slug: "nav-shop" }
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
  app.use(attachUser);
  app.use("/api", mapsLinkRouter);
  app.use(vendorRouter);
  app.use("/admin", adminRouter);

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  __setMapsLinkFetchForTests(null);
  __resetMapsLinkRateLimitForTests();
  for (const [key, value] of Object.entries(savedCloudinary)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  __resetMapsLinkRateLimitForTests();
  __setMapsLinkFetchForTests(null);
  bumpAll();
  await Promise.all([Shop.deleteMany({}), User.deleteMany({})]);
  activeUser = null;
  currentUserId = null;
  lastFlash = null;

  shopA = await Shop.create({
    name: "Autosave Canteen",
    slug: "autosave-a",
    description: "Original description",
    isOpen: true,
    isActive: true,
    openingTime: "09:00",
    closingTime: "17:00",
    deliveryEnabled: false,
    deliveryFeePaise: 1000,
    deliveryStartTime: "18:00",
    deliveryEndTime: "22:00",
    parcelChargeEnabled: false,
    parcelCharge: 5,
    pickupSlots: {
      enabled: true,
      startTime: "09:00",
      endTime: "13:00",
      durationMinutes: 30,
      capacity: 5,
    },
    discount: { enabled: false, percent: 0 },
    shopLocation: { lat: 12.9716, lng: 77.5946 },
  });
  shopB = await Shop.create({
    name: "Other Canteen",
    slug: "autosave-b",
    isOpen: true,
    isActive: true,
  });
  admin = await User.create({
    name: "Admin",
    email: "autosave.admin@flashfoods.test",
    passwordHash: "hash",
    role: "admin",
  });
  vendorA = await User.create({
    name: "Vendor A",
    email: "autosave.vendor.a@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: shopA._id,
  });
  vendorB = await User.create({
    name: "Vendor B",
    email: "autosave.vendor.b@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: shopB._id,
  });
  student = await User.create({
    name: "Student",
    email: "autosave.student@flashfoods.test",
    passwordHash: "hash",
    role: "student",
  });
  await Shop.updateOne({ _id: shopA._id }, { $set: { vendor: vendorA._id } });
  await Shop.updateOne({ _id: shopB._id }, { $set: { vendor: vendorB._id } });
});

async function request(pathname, { method = "GET", user = null, body, form, accept } = {}) {
  activeUser = user;
  currentUserId = user ? user._id : null;
  const init = {
    method,
    redirect: "manual",
    headers: { Accept: accept || "text/html,application/json" },
  };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  } else if (form !== undefined) {
    init.headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(form).toString();
  }
  return fetch(`${baseUrl}${pathname}`, init);
}

const savedEnv = {
  NODE_ENV: process.env.NODE_ENV,
  NODE_TEST_CONTEXT: process.env.NODE_TEST_CONTEXT,
  CACHE_DISABLED: process.env.CACHE_DISABLED,
};

// ---------------------------------------------------------------------------
// Vendor autosave endpoint: partial updates + validation
// ---------------------------------------------------------------------------

test("vendor autosave saves only the field(s) present and leaves other fields untouched", async () => {
  const res = await request("/vendor/shop/autosave", {
    method: "POST",
    user: vendorA,
    body: { deliveryFee: "25.50" },
  });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.saved.deliveryFee, "25.50");

  const a = await Shop.findById(shopA._id).lean();
  assert.equal(a.deliveryFeePaise, 2550);
  assert.equal(a.deliveryEnabled, false);
  assert.equal(a.deliveryStartTime, "18:00");
  assert.equal(a.deliveryEndTime, "22:00");
  assert.equal(a.openingTime, "09:00");
  assert.equal(a.closingTime, "17:00");
  assert.equal(a.parcelCharge, 5);
  assert.equal(a.pickupSlots.capacity, 5);
  assert.deepEqual(a.shopLocation, { lat: 12.9716, lng: 77.5946 });
});

test("vendor autosave updates a single grouped field using the existing other value", async () => {
  const res = await request("/vendor/shop/autosave", {
    method: "POST",
    user: vendorA,
    body: { openingTime: "10:00" },
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).saved.openingTime, "10:00");
  const a = await Shop.findById(shopA._id).lean();
  assert.equal(a.openingTime, "10:00");
  assert.equal(a.closingTime, "17:00", "closingTime must not be overwritten");
});

test("vendor autosave rejects invalid values with 400 and writes nothing", async () => {
  const before = await Shop.findById(shopA._id).lean();
  for (const [payload, pattern] of [
    [{ deliveryFee: "-1" }, /delivery fee/i],
    [{ deliveryFee: "abc" }, /delivery fee/i],
    [{ parcelCharge: "-5" }, /parcel charge/i],
    [{ openingTime: "25:00" }, /valid time/i],
    [{ openingTime: "09:00", closingTime: "09:00" }, /cannot be the same/i],
    [{ shopLocationLat: "91" }, /between -90 and 90/i],
    [{ enabled: true, startTime: "12:00", endTime: "11:00", durationMinutes: "30", capacity: "5" }, /after the slot start/i],
    [{ enabled: true, percent: "150" }, /discount percentage/i],
  ]) {
    const res = await request("/vendor/shop/autosave", {
      method: "POST",
      user: vendorA,
      body: payload,
    });
    assert.equal(res.status, 400, JSON.stringify(payload));
    const json = await res.json();
    assert.match(json.error, pattern, JSON.stringify(payload));
    const after = await Shop.findById(shopA._id).lean();
    assert.deepEqual(after, before, `invalid payload must not change shop: ${JSON.stringify(payload)}`);
  }
});

test("vendor section handlers accept JSON partial payloads and keep form POST flash+redirect", async () => {
  let res = await request("/vendor/shop/hours", {
    method: "POST",
    user: vendorA,
    body: { openingTime: "08:30" },
  });
  assert.equal(res.status, 200);
  let json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.saved.openingTime, "08:30");
  let a = await Shop.findById(shopA._id).lean();
  assert.equal(a.openingTime, "08:30");
  assert.equal(a.closingTime, "17:00");

  res = await request("/vendor/shop/hours", {
    method: "POST",
    user: vendorA,
    form: { openingTime: "07:00", closingTime: "16:00" },
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/vendor/menu");
  assert.equal(lastFlash?.type, "success");
  a = await Shop.findById(shopA._id).lean();
  assert.equal(a.openingTime, "07:00");
  assert.equal(a.closingTime, "16:00");

  res = await request("/vendor/menu/delivery", {
    method: "POST",
    user: vendorA,
    body: { deliveryFee: "12.50" },
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).saved.deliveryFee, "12.50");
  a = await Shop.findById(shopA._id).lean();
  assert.equal(a.deliveryFeePaise, 1250);
  assert.equal(a.deliveryStartTime, "18:00");
});

test("vendor JSON partial cannot touch another vendor's shop and students are blocked", async () => {
  let res = await request("/vendor/shop/autosave", {
    method: "POST",
    user: vendorB,
    body: { deliveryFee: "99" },
  });
  assert.equal(res.status, 200);
  const a = await Shop.findById(shopA._id).lean();
  const b = await Shop.findById(shopB._id).lean();
  assert.equal(a.deliveryFeePaise, 1000);
  assert.equal(b.deliveryFeePaise, 9900);

  res = await request("/vendor/shop/autosave", {
    method: "POST",
    user: student,
    body: { deliveryFee: "1" },
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/");
});

// ---------------------------------------------------------------------------
// Admin autosave endpoint: partial updates + validation + JSON/form modes
// ---------------------------------------------------------------------------

test("admin autosave saves only present fields; empty string clears only that field", async () => {
  let res = await request(`/admin/shops/${shopA._id}/autosave`, {
    method: "POST",
    user: admin,
    body: { description: "Updated description" },
  });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.saved.description, "Updated description");

  let a = await Shop.findById(shopA._id).lean();
  assert.equal(a.description, "Updated description");
  assert.equal(a.name, "Autosave Canteen");
  assert.equal(a.slug, "autosave-a");
  assert.equal(a.openingTime, "09:00");
  assert.equal(a.closingTime, "17:00");
  assert.deepEqual(a.shopLocation, { lat: 12.9716, lng: 77.5946 });

  res = await request(`/admin/shops/${shopA._id}/autosave`, {
    method: "POST",
    user: admin,
    body: { description: "" },
  });
  assert.equal(res.status, 200);
  a = await Shop.findById(shopA._id).lean();
  assert.equal(a.description, "");
  assert.equal(a.name, "Autosave Canteen");
  assert.equal(a.openingTime, "09:00");
});

test("admin autosave rejects invalid values with 400 and writes nothing", async () => {
  const before = await Shop.findById(shopA._id).lean();
  for (const [payload, pattern] of [
    [{ name: "" }, /name is required/i],
    [{ slug: "autosave-b" }, /slug already exists/i],
    [{ openingTime: "25:00" }, /valid time/i],
    [{ discountEnabled: true, discountPercent: "150" }, /discount percentage/i],
    [{ slotsEnabled: true, slotStartTime: "12:00", slotEndTime: "11:00" }, /after the slot start/i],
    [{ shopLocationLat: "91" }, /between -90 and 90/i],
  ]) {
    const res = await request(`/admin/shops/${shopA._id}/autosave`, {
      method: "POST",
      user: admin,
      body: payload,
    });
    assert.equal(res.status, 400, JSON.stringify(payload));
    const json = await res.json();
    assert.match(json.error, pattern, JSON.stringify(payload));
    const after = await Shop.findById(shopA._id).lean();
    assert.deepEqual(after, before, `invalid payload must not change shop: ${JSON.stringify(payload)}`);
  }
});

test("admin autosave persists discount percent while disabled then enables without reverting", async () => {
  await Shop.updateOne(
    { _id: shopA._id },
    { $set: { discount: { enabled: false, percent: 0 } } },
  );
  let res = await request(`/admin/shops/${shopA._id}/autosave`, {
    method: "POST",
    user: admin,
    body: { discountPercent: "10" },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    ok: true,
    saved: { discountPercent: 10 },
  });
  let a = await Shop.findById(shopA._id).lean();
  assert.deepEqual(a.discount, { enabled: false, percent: 10 });

  res = await request(`/admin/shops/${shopA._id}/autosave`, {
    method: "POST",
    user: admin,
    body: { discountEnabled: true },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    ok: true,
    saved: { discountEnabled: true },
  });
  a = await Shop.findById(shopA._id).lean();
  assert.deepEqual(a.discount, { enabled: true, percent: 10 });
});

test("admin JSON vs form-encoded detection: JSON returns JSON, form stays flash+redirect", async () => {
  let res = await request(`/admin/shops/${shopA._id}/edit`, {
    method: "POST",
    user: admin,
    body: { description: "JSON partial" },
  });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal((await Shop.findById(shopA._id).lean()).description, "JSON partial");

  res = await request(`/admin/shops/${shopA._id}/edit`, {
    method: "POST",
    user: admin,
    form: {
      name: "Autosave Canteen",
      slug: "autosave-a",
      description: "Full form",
      isOpen: "open",
      openingTime: "09:00",
      closingTime: "17:00",
      vendor: String(vendorA._id),
    },
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/admin/shops");
  assert.equal(lastFlash?.type, "success");
  assert.equal((await Shop.findById(shopA._id).lean()).description, "Full form");
});

// ---------------------------------------------------------------------------
// Location link autosave endpoint
// ---------------------------------------------------------------------------

test("location link autosave resolves, saves shopLocation and rejects invalid links without change", async () => {
  let res = await request("/api/shop/location-from-url", {
    method: "POST",
    user: vendorA,
    body: { url: "https://www.google.com/maps/place/Shop/@12.9753,77.591,17z" },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { lat: 12.9753, lng: 77.591, saved: true });
  let a = await Shop.findById(shopA._id).lean();
  assert.deepEqual(a.shopLocation, { lat: 12.9753, lng: 77.591 });

  res = await request("/api/shop/location-from-url", {
    method: "POST",
    user: vendorA,
    body: { url: "https://example.com/maps/@10,20" },
  });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /Only Google Maps links are allowed/i);
  a = await Shop.findById(shopA._id).lean();
  assert.deepEqual(a.shopLocation, { lat: 12.9753, lng: 77.591 });

  res = await request("/api/shop/location-from-url", {
    method: "POST",
    user: admin,
    body: {
      url: "https://maps.google.com/?q=13.0,78.0",
      shopId: String(shopB._id),
    },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { lat: 13, lng: 78, saved: true });
  const b = await Shop.findById(shopB._id).lean();
  assert.deepEqual(b.shopLocation, { lat: 13, lng: 78 });
});

// ---------------------------------------------------------------------------
// Cache invalidation + rendered form hooks
// ---------------------------------------------------------------------------

test("autosave save runs shop.save() so Phase 2 cache post-hook bumps cache", async () => {
  const saved = { ...savedEnv };
  process.env.NODE_ENV = "development";
  delete process.env.NODE_TEST_CONTEXT;
  delete process.env.CACHE_DISABLED;
  try {
    await getOrLoad("autosave-cache-probe", 60_000, async () => "cached");
    assert.ok(_stats().entries >= 1);
    const versionBefore = _stats().version;

    const res = await request("/vendor/shop/autosave", {
      method: "POST",
      user: vendorA,
      body: { deliveryFee: "15.00" },
    });
    assert.equal(res.status, 200);
    assert.equal((await Shop.findById(shopA._id).lean()).deliveryFeePaise, 1500);
    assert.ok(_stats().version > versionBefore, "Shop save should call cacheBump");
    assert.equal(_stats().entries, 0, "cache bump should clear cached entries");
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    bumpAll();
  }
});

test("vendor and admin forms render autosave hooks, statuses and scripts", async () => {
  let res = await request("/vendor/menu", { user: vendorA, accept: "text/html" });
  assert.equal(res.status, 200);
  let html = await res.text();
  assert.ok(html.includes("/js/shop-settings-autosave.js"));
  assert.ok(html.includes('data-autosave-url="/vendor/menu/delivery"'));
  assert.ok(html.includes('data-autosave-url="/vendor/shop/hours"'));
  assert.ok(html.includes('data-autosave-url="/vendor/shop/pickup-slots"'));
  assert.ok(html.includes('data-autosave-url="/vendor/shop/discount"'));
  assert.ok(html.includes('data-autosave-url="/vendor/menu/parcel-charge"'));
  assert.ok(html.includes('data-location-url="/api/shop/location-from-url"'));
  assert.ok(html.includes('data-autosave-kind="location-link"'));
  assert.ok(html.includes('data-status-for="openingTime"'));
  assert.ok(html.includes('data-status-for="deliveryFee"'));
  assert.ok(html.includes('data-status-for="shopLocationUrl"'));
  assert.ok(html.includes('data-autosave-now="shopLocationUrl"'));

  res = await request(`/admin/shops/${shopA._id}/edit`, {
    user: admin,
    accept: "text/html",
  });
  assert.equal(res.status, 200);
  html = await res.text();
  assert.ok(html.includes("/js/shop-settings-autosave.js"));
  assert.ok(html.includes(`data-autosave-url="/admin/shops/${shopA._id}/autosave"`));
  assert.ok(html.includes('data-autosave-kind="location-link"'));
  assert.ok(html.includes('data-status-for="name"'));
  assert.ok(html.includes('data-status-for="deliveryFee"') === false);
  assert.ok(html.includes('data-status-for="slotCapacity"'));
  assert.ok(html.includes('data-status-for="discountPercent"'));
});
