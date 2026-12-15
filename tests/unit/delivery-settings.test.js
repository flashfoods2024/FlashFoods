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
import { vendorRouter } from "../../routes/vendor.js";
import {
  formatLocalDateTime,
  formatPickupTime,
  getPickupUrgency,
} from "../../utils/time.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");

let mongo;
let server;
let baseUrl;
let vendorA;
let vendorB;
let student;
let shopA;
let shopB;
let activeUser = null;
let currentUserId = null;
let lastFlash = null;

before(async () => {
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
      ? { id: activeUser._id, role: activeUser.role, name: activeUser.name, phone: activeUser.phone || "", createdAt: activeUser.createdAt }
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
  await Promise.all([Shop.deleteMany({}), User.deleteMany({})]);
  activeUser = null;
  currentUserId = null;
  lastFlash = null;

  shopA = await Shop.create({ name: "Delivery Canteen A", slug: "delivery-test-a" });
  shopB = await Shop.create({ name: "Delivery Canteen B", slug: "delivery-test-b" });
  vendorA = await User.create({
    name: "Vendor A",
    email: "delivery.vendor.a@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    phone: "9000000101",
    shop: shopA._id,
  });
  vendorB = await User.create({
    name: "Vendor B",
    email: "delivery.vendor.b@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    phone: "9000000102",
    shop: shopB._id,
  });
  student = await User.create({
    name: "Student One",
    email: "delivery.student@flashfoods.test",
    passwordHash: "hash",
    role: "student",
    phone: "9000000103",
  });
  await Shop.updateOne({ _id: shopA._id }, { $set: { vendor: vendorA._id } });
  await Shop.updateOne({ _id: shopB._id }, { $set: { vendor: vendorB._id } });
});

async function request(pathname, { method = "GET", user = null, form, accept } = {}) {
  activeUser = user;
  currentUserId = user ? user._id : null;
  const init = { method, redirect: "manual", headers: { Accept: accept || "text/html,application/json" } };
  if (form !== undefined) {
    init.headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(form).toString();
  }
  return fetch(`${baseUrl}${pathname}`, init);
}

// ---------------------------------------------------------------------------
// Schema defaults
// ---------------------------------------------------------------------------

test("new shops default to delivery disabled with a zero fee", async () => {
  const shop = await Shop.findById(shopA._id).lean();
  assert.equal(shop.deliveryEnabled, false);
  assert.equal(shop.deliveryFeePaise, 0);
});

// ---------------------------------------------------------------------------
// Settings card render
// ---------------------------------------------------------------------------

test("vendor menu page renders the Delivery settings card", async () => {
  const res = await request("/vendor/menu", { user: vendorA, accept: "text/html" });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('action="/vendor/menu/delivery"'));
  assert.ok(html.includes("<h2>Delivery</h2>"));
  assert.ok(html.includes('name="deliveryEnabled"'));
  assert.ok(html.includes('name="deliveryFee"'));
  assert.ok(html.includes('value="0.00"'));
  assert.ok(!/name="deliveryEnabled"[^>]*checked/.test(html));
});

// ---------------------------------------------------------------------------
// Save / reload
// ---------------------------------------------------------------------------

test("vendor can enable delivery and save a fee in paise", async () => {
  const res = await request("/vendor/menu/delivery", {
    method: "POST",
    user: vendorA,
    form: { deliveryEnabled: "true", deliveryFee: "25.50" },
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/vendor/menu");
  assert.equal(lastFlash?.type, "success");

  const shop = await Shop.findById(shopA._id).lean();
  assert.equal(shop.deliveryEnabled, true);
  assert.equal(shop.deliveryFeePaise, 2550);

  const page = await request("/vendor/menu", { user: vendorA, accept: "text/html" });
  const html = await page.text();
  assert.match(html, /name="deliveryEnabled"[^>]*checked/);
  assert.ok(html.includes('value="25.50"'));
});

test("vendor can disable delivery without losing the stored fee", async () => {
  await Shop.updateOne(
    { _id: shopA._id },
    { $set: { deliveryEnabled: true, deliveryFeePaise: 2550 } },
  );
  const res = await request("/vendor/menu/delivery", {
    method: "POST",
    user: vendorA,
    form: { deliveryFee: "25.50" },
  });
  assert.equal(res.status, 302);
  const shop = await Shop.findById(shopA._id).lean();
  assert.equal(shop.deliveryEnabled, false);
  assert.equal(shop.deliveryFeePaise, 2550);
});

test("vendor can save a zero delivery fee", async () => {
  await Shop.updateOne({ _id: shopA._id }, { $set: { deliveryFeePaise: 2550 } });
  const res = await request("/vendor/menu/delivery", {
    method: "POST",
    user: vendorA,
    form: { deliveryEnabled: "true", deliveryFee: "0" },
  });
  assert.equal(res.status, 302);
  const shop = await Shop.findById(shopA._id).lean();
  assert.equal(shop.deliveryEnabled, true);
  assert.equal(shop.deliveryFeePaise, 0);
});

test("negative or non-numeric delivery fees never overwrite the stored fee", async () => {
  await Shop.updateOne({ _id: shopA._id }, { $set: { deliveryFeePaise: 2550 } });
  for (const fee of ["-1", "abc", "", "Infinity"]) {
    const res = await request("/vendor/menu/delivery", {
      method: "POST",
      user: vendorA,
      form: { deliveryEnabled: "true", deliveryFee: fee },
    });
    assert.equal(res.status, 302);
    const shop = await Shop.findById(shopA._id).lean();
    assert.equal(shop.deliveryFeePaise, 2550, `fee ${JSON.stringify(fee)} must not persist`);
  }
});

// ---------------------------------------------------------------------------
// Authorization and ownership
// ---------------------------------------------------------------------------

test("students cannot save delivery settings", async () => {
  const res = await request("/vendor/menu/delivery", {
    method: "POST",
    user: student,
    form: { deliveryEnabled: "true", deliveryFee: "10" },
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/");
  const shop = await Shop.findById(shopA._id).lean();
  assert.equal(shop.deliveryEnabled, false);
  assert.equal(shop.deliveryFeePaise, 0);
});

test("one vendor's save only changes their own shop", async () => {
  const res = await request("/vendor/menu/delivery", {
    method: "POST",
    user: vendorA,
    form: { deliveryEnabled: "true", deliveryFee: "12.50" },
  });
  assert.equal(res.status, 302);

  const a = await Shop.findById(shopA._id).lean();
  assert.equal(a.deliveryEnabled, true);
  assert.equal(a.deliveryFeePaise, 1250);

  const b = await Shop.findById(shopB._id).lean();
  assert.equal(b.deliveryEnabled, false);
  assert.equal(b.deliveryFeePaise, 0);

  // A second vendor can only update their own shop too.
  await request("/vendor/menu/delivery", {
    method: "POST",
    user: vendorB,
    form: { deliveryEnabled: "true", deliveryFee: "7" },
  });
  const aAfter = await Shop.findById(shopA._id).lean();
  const bAfter = await Shop.findById(shopB._id).lean();
  assert.equal(aAfter.deliveryFeePaise, 1250);
  assert.equal(bAfter.deliveryFeePaise, 700);
});
