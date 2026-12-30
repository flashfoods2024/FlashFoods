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
import { shopsRouter } from "../../routes/shops.js";
import { vendorRouter } from "../../routes/vendor.js";
import { adminRouter } from "../../routes/admin.js";
import { getOrLoad, bumpAll, _stats } from "../../utils/cache.js";
import {
  formatLocalDateTime,
  formatPickupTime,
  getPickupUrgency,
} from "../../utils/time.js";
import { parseShopLocation } from "../../utils/shop-location.js";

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

  app.use(shopsRouter);
  app.use(vendorRouter);
  app.use("/admin", adminRouter);

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  for (const [key, value] of Object.entries(savedCloudinary)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  bumpAll();
  await Promise.all([Shop.deleteMany({}), User.deleteMany({})]);
  activeUser = null;
  currentUserId = null;
  lastFlash = null;

  shopA = await Shop.create({
    name: "Directions Canteen",
    slug: "directions-a",
    isOpen: true,
    isActive: true,
  });
  shopB = await Shop.create({
    name: "Plain Canteen",
    slug: "plain-b",
    isOpen: true,
    isActive: true,
  });
  admin = await User.create({
    name: "Admin",
    email: "directions.admin@flashfoods.test",
    passwordHash: "hash",
    role: "admin",
  });
  vendorA = await User.create({
    name: "Vendor A",
    email: "directions.vendor.a@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    phone: "9000000201",
    shop: shopA._id,
  });
  vendorB = await User.create({
    name: "Vendor B",
    email: "directions.vendor.b@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    phone: "9000000202",
    shop: shopB._id,
  });
  student = await User.create({
    name: "Student",
    email: "directions.student@flashfoods.test",
    passwordHash: "hash",
    role: "student",
  });
  await Shop.updateOne({ _id: shopA._id }, { $set: { vendor: vendorA._id } });
  await Shop.updateOne({ _id: shopB._id }, { $set: { vendor: vendorB._id } });
});

async function request(pathname, { method = "GET", user = null, form, accept } = {}) {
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
  }
  return fetch(`${baseUrl}${pathname}`, init);
}

const DIRECTIONS_URL = "https://www.google.com/maps/dir/?api=1&destination=12.9716,77.5946";

// ---------------------------------------------------------------------------
// Model + validation
// ---------------------------------------------------------------------------

test("Shop.shopLocation is optional and has no default", async () => {
  const shop = await Shop.findById(shopB._id).lean();
  assert.equal(shop.shopLocation, undefined);
  assert.ok(!Shop.schema.path("shopLocation.lat").isRequired);
  assert.ok(!Shop.schema.path("shopLocation.lng").isRequired);
});

test("parseShopLocation clears blanks, rejects partials/out-of-range/NaN and accepts valid pairs", () => {
  assert.deepEqual(parseShopLocation("", ""), { ok: true, location: null });
  assert.deepEqual(parseShopLocation("  ", null), { ok: true, location: null });
  assert.equal(parseShopLocation("12.97", "").ok, false);
  assert.equal(parseShopLocation("", "77.59").ok, false);
  assert.equal(parseShopLocation("91", "77").ok, false);
  assert.equal(parseShopLocation("-91", "77").ok, false);
  assert.equal(parseShopLocation("12", "181").ok, false);
  assert.equal(parseShopLocation("12", "-181").ok, false);
  assert.equal(parseShopLocation("abc", "77").ok, false);
  assert.equal(parseShopLocation("12", "Infinity").ok, false);
  assert.deepEqual(parseShopLocation("12.9716", "77.5946"), {
    ok: true,
    location: { lat: 12.9716, lng: 77.5946 },
  });
});

// ---------------------------------------------------------------------------
// Student shop cards + menu header
// ---------------------------------------------------------------------------

test("shop card shows a directions link instead of the old heart when location is valid", async () => {
  await Shop.updateOne(
    { _id: shopA._id },
    { $set: { shopLocation: { lat: 12.9716, lng: 77.5946 } } },
  );

  const res = await request("/shops", { user: student, accept: "text/html" });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes("canteen-card__directions"));
  assert.ok(html.includes(`href="${DIRECTIONS_URL}"`));
  assert.ok(html.includes('target="_blank"'));
  assert.ok(html.includes('rel="noopener"'));
  assert.ok(html.includes('aria-label="Get directions to Directions Canteen"'));
  assert.ok(!html.includes("canteen-card__fav"));
  assert.ok(!html.includes("favourites"));
});

test("shop card hides the directions link when location is missing, partial, non-number or out of range", async () => {
  await Shop.updateOne(
    { _id: shopA._id },
    { $set: { shopLocation: { lat: 12.9716, lng: 77.5946 } } },
  );

  const rawDocs = [
    { slug: "no-location" },
    { slug: "only-lat", shopLocation: { lat: 12.97 } },
    { slug: "out-of-range", shopLocation: { lat: 91, lng: 77 } },
    { slug: "non-number", shopLocation: { lat: "12.97", lng: 77.59 } },
    { slug: "nan-location", shopLocation: { lat: Number.NaN, lng: 77 } },
  ];
  for (const raw of rawDocs) {
    await Shop.collection.insertOne({
      _id: new mongoose.Types.ObjectId(),
      name: raw.slug,
      slug: raw.slug,
      description: "",
      image: "",
      isOpen: true,
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...(raw.shopLocation ? { shopLocation: raw.shopLocation } : {}),
    });
  }

  const res = await request("/shops", { user: student, accept: "text/html" });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.equal(
    html.split("canteen-card__directions").length - 1,
    1,
    "only the shop with a valid location should render a directions link",
  );
  assert.ok(html.includes(DIRECTIONS_URL));
});

test("menu header shows the directions link only for a valid shop location", async () => {
  await Shop.updateOne(
    { _id: shopA._id },
    { $set: { shopLocation: { lat: 12.9716, lng: 77.5946 } } },
  );

  const withLoc = await request("/shops/directions-a", { user: student });
  assert.equal(withLoc.status, 200);
  const withLocHtml = await withLoc.text();
  assert.ok(withLocHtml.includes("shop-directions-link"));
  assert.ok(withLocHtml.includes(`href="${DIRECTIONS_URL}"`));
  assert.ok(withLocHtml.includes('target="_blank"'));
  assert.ok(withLocHtml.includes('rel="noopener"'));

  const withoutLoc = await request("/shops/plain-b", { user: student });
  assert.equal(withoutLoc.status, 200);
  const withoutLocHtml = await withoutLoc.text();
  assert.ok(!withoutLocHtml.includes("shop-directions-link"));
  assert.ok(!withoutLocHtml.includes("google.com/maps/dir/"));
});

// ---------------------------------------------------------------------------
// Vendor settings form + save handler
// ---------------------------------------------------------------------------

test("vendor shop settings renders the location inputs, Use-my-location button and script", async () => {
  await Shop.updateOne(
    { _id: shopA._id },
    { $set: { shopLocation: { lat: 12.9716, lng: 77.5946 } } },
  );
  const res = await request("/vendor/menu", { user: vendorA, accept: "text/html" });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('name="shopLocationLat"'));
  assert.ok(html.includes('name="shopLocationLng"'));
  assert.ok(html.includes('value="12.9716"'));
  assert.ok(html.includes('value="77.5946"'));
  assert.ok(html.includes('id="use-my-location-shop"'));
  assert.ok(html.includes('id="shop-location-status"'));
  assert.ok(html.includes("Use my current location"));
  assert.ok(html.includes("/js/shop-location-picker.js"));
  assert.ok(html.includes("Open Google Maps"));
});

test("vendor save persists valid location, rejects partial/invalid and clears blanks", async () => {
  // Valid save (and own-shop isolation).
  let res = await request("/vendor/menu/delivery", {
    method: "POST",
    user: vendorA,
    form: {
      deliveryEnabled: "true",
      deliveryFee: "25.50",
      shopLocationLat: "12.9716",
      shopLocationLng: "77.5946",
    },
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/vendor/menu");
  assert.equal(lastFlash?.type, "success");
  let a = await Shop.findById(shopA._id).lean();
  assert.deepEqual(a.shopLocation, { lat: 12.9716, lng: 77.5946 });
  let b = await Shop.findById(shopB._id).lean();
  assert.equal(b.shopLocation, undefined);

  // Re-render shows persisted values.
  let page = await request("/vendor/menu", { user: vendorA, accept: "text/html" });
  let html = await page.text();
  assert.ok(html.includes('value="12.9716"'));
  assert.ok(html.includes('value="77.5946"'));

  // Only one field -> rejected and nothing else saved.
  res = await request("/vendor/menu/delivery", {
    method: "POST",
    user: vendorA,
    form: {
      deliveryEnabled: "false",
      deliveryFee: "99.00",
      shopLocationLat: "12.9716",
      shopLocationLng: "",
    },
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/vendor/menu");
  assert.equal(lastFlash?.type, "error");
  assert.match(lastFlash.message, /both latitude and longitude/i);
  a = await Shop.findById(shopA._id).lean();
  assert.deepEqual(a.shopLocation, { lat: 12.9716, lng: 77.5946 });
  assert.equal(a.deliveryFeePaise, 2550);

  // Out-of-range and non-numeric -> rejected and unchanged.
  for (const [lat, lng, pattern] of [
    ["91", "77", /latitude must be between -90 and 90/i],
    ["12", "181", /longitude must be between -180 and 180/i],
    ["abc", "77", /valid numbers/i],
    ["12", "Infinity", /valid numbers/i],
  ]) {
    res = await request("/vendor/menu/delivery", {
      method: "POST",
      user: vendorA,
      form: {
        deliveryEnabled: "false",
        deliveryFee: "99.00",
        shopLocationLat: lat,
        shopLocationLng: lng,
      },
    });
    assert.equal(res.status, 302);
    assert.equal(lastFlash?.type, "error");
    assert.match(lastFlash.message, pattern);
    a = await Shop.findById(shopA._id).lean();
    assert.deepEqual(a.shopLocation, { lat: 12.9716, lng: 77.5946 });
    assert.equal(a.deliveryFeePaise, 2550);
  }

  // Blank both -> clears the location.
  res = await request("/vendor/menu/delivery", {
    method: "POST",
    user: vendorA,
    form: {
      deliveryEnabled: "true",
      deliveryFee: "25.50",
      shopLocationLat: "",
      shopLocationLng: "",
    },
  });
  assert.equal(res.status, 302);
  assert.equal(lastFlash?.type, "success");
  a = await Shop.findById(shopA._id).lean();
  assert.equal(a.shopLocation, undefined);
});

test("vendor save of a valid location invalidates the Phase 2 cache via Shop post-hook", async () => {
  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
    NODE_TEST_CONTEXT: process.env.NODE_TEST_CONTEXT,
    CACHE_DISABLED: process.env.CACHE_DISABLED,
  };
  process.env.NODE_ENV = "development";
  delete process.env.NODE_TEST_CONTEXT;
  delete process.env.CACHE_DISABLED;
  try {
    await getOrLoad("shop-directions-cache-probe", 60_000, async () => "cached");
    assert.ok(_stats().entries >= 1);
    const res = await request("/vendor/menu/delivery", {
      method: "POST",
      user: vendorA,
      form: {
        deliveryEnabled: "true",
        deliveryFee: "10",
        shopLocationLat: "12.9716",
        shopLocationLng: "77.5946",
      },
    });
    assert.equal(res.status, 302);
    assert.equal(lastFlash?.type, "success");
    assert.equal(_stats().entries, 0, "Shop save hook should bumpAll cache");
  } finally {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    bumpAll();
  }
});

// ---------------------------------------------------------------------------
// Admin shop form + save handler
// ---------------------------------------------------------------------------

test("admin shop edit form renders the location inputs, Use-my-location button and script", async () => {
  await Shop.updateOne(
    { _id: shopA._id },
    { $set: { shopLocation: { lat: 12.9716, lng: 77.5946 } } },
  );
  const res = await request(`/admin/shops/${shopA._id}/edit`, {
    user: admin,
    accept: "text/html",
  });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('name="shopLocationLat"'));
  assert.ok(html.includes('name="shopLocationLng"'));
  assert.ok(html.includes('value="12.9716"'));
  assert.ok(html.includes('value="77.5946"'));
  assert.ok(html.includes('id="use-my-location-shop"'));
  assert.ok(html.includes('id="shop-location-status"'));
  assert.ok(html.includes("Use my current location"));
  assert.ok(html.includes("/js/shop-location-picker.js"));
  assert.ok(html.includes("Open Google Maps"));
});

test("admin shop edit saves valid location, rejects partial/invalid and clears blanks", async () => {
  const baseForm = () => ({
    name: shopA.name,
    slug: shopA.slug,
    description: "",
    isOpen: "open",
  });

  // Valid save.
  let res = await request(`/admin/shops/${shopA._id}/edit`, {
    method: "POST",
    user: admin,
    form: {
      ...baseForm(),
      shopLocationLat: "12.9716",
      shopLocationLng: "77.5946",
    },
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/admin/shops");
  assert.equal(lastFlash?.type, "success");
  let a = await Shop.findById(shopA._id).lean();
  assert.deepEqual(a.shopLocation, { lat: 12.9716, lng: 77.5946 });

  // Only one field -> rejected, location unchanged.
  res = await request(`/admin/shops/${shopA._id}/edit`, {
    method: "POST",
    user: admin,
    form: {
      ...baseForm(),
      name: "Should Not Save",
      shopLocationLat: "",
      shopLocationLng: "77.5946",
    },
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), `/admin/shops/${shopA._id}/edit`);
  assert.equal(lastFlash?.type, "error");
  assert.match(lastFlash.message, /both latitude and longitude/i);
  a = await Shop.findById(shopA._id).lean();
  assert.equal(a.name, "Directions Canteen");
  assert.deepEqual(a.shopLocation, { lat: 12.9716, lng: 77.5946 });

  // Out-of-range and non-number -> rejected, unchanged.
  for (const [lat, lng, pattern] of [
    ["-91", "77", /latitude must be between -90 and 90/i],
    ["12", "-181", /longitude must be between -180 and 180/i],
    ["abc", "77", /valid numbers/i],
  ]) {
    res = await request(`/admin/shops/${shopA._id}/edit`, {
      method: "POST",
      user: admin,
      form: {
        ...baseForm(),
        name: "Should Not Save",
        shopLocationLat: lat,
        shopLocationLng: lng,
      },
    });
    assert.equal(res.status, 302);
    assert.equal(lastFlash?.type, "error");
    assert.match(lastFlash.message, pattern);
    a = await Shop.findById(shopA._id).lean();
    assert.equal(a.name, "Directions Canteen");
    assert.deepEqual(a.shopLocation, { lat: 12.9716, lng: 77.5946 });
  }

  // Blank both -> clears location.
  res = await request(`/admin/shops/${shopA._id}/edit`, {
    method: "POST",
    user: admin,
    form: {
      ...baseForm(),
      shopLocationLat: "",
      shopLocationLng: "",
    },
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/admin/shops");
  assert.equal(lastFlash?.type, "success");
  a = await Shop.findById(shopA._id).lean();
  assert.equal(a.shopLocation, undefined);
});

test("admin create shop accepts a valid location and rejects an invalid one", async () => {
  let res = await request("/admin/shops", {
    method: "POST",
    user: admin,
    form: {
      name: "Located Cafe",
      slug: "located-cafe",
      isOpen: "open",
      shopLocationLat: "12.9716",
      shopLocationLng: "77.5946",
    },
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/admin/shops");
  const created = await Shop.findOne({ slug: "located-cafe" }).lean();
  assert.deepEqual(created.shopLocation, { lat: 12.9716, lng: 77.5946 });

  res = await request("/admin/shops", {
    method: "POST",
    user: admin,
    form: {
      name: "Bad Location Cafe",
      slug: "bad-location-cafe",
      isOpen: "open",
      shopLocationLat: "91",
      shopLocationLng: "77.5946",
    },
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/admin/shops/new");
  assert.equal(lastFlash?.type, "error");
  assert.match(lastFlash.message, /latitude must be between -90 and 90/i);
  assert.equal(await Shop.findOne({ slug: "bad-location-cafe" }).lean(), null);
});
