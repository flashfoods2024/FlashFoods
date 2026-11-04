import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { Shop } from "../../models/Shop.js";
import { User } from "../../models/User.js";
import { Order } from "../../models/Order.js";
import { ordersRouter } from "../../routes/orders.js";
import { vendorRouter } from "../../routes/vendor.js";
import { createPickupQr, verifyPickupQr } from "../../utils/qr-pickup.js";
import {
  formatLocalDateTime,
  formatPickupTime,
  getPickupUrgency,
} from "../../utils/time.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");
const SECRET = "qr-test-secret";

// Replicates the previous (pre-expiry-removal) generator, test-only: HMAC
// over the full 5-part payload with the same 32-char base64url signature.
function legacySign(payload, secret = SECRET) {
  return crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
    .slice(0, 32);
}

function legacyToken(orderId, shop, exp) {
  const payload = `v1.${orderId}.${shop}.${exp}`;
  return `${payload}.${legacySign(payload)}`;
}

// ---------------------------------------------------------------------------
// Token sign/verify (pure). Pickup credentials never expire by time: validity
// is the order's `ready_for_pickup` status at verification time.
// ---------------------------------------------------------------------------

test("a QR round-trips for the right shop", () => {
  const order = { _id: "6a4944f2f889bb405d929b15", shop: "6a4944f2f889bb405d929b16" };
  const token = createPickupQr(order, { secret: SECRET });

  const verdict = verifyPickupQr(token, { secret: SECRET, shopId: order.shop });
  assert.equal(verdict.ok, true);
  assert.equal(verdict.orderId, order._id);
  assert.equal(verdict.shop, order.shop);
});

test("a tampered QR is rejected as forged", () => {
  const order = { _id: "6a4944f2f889bb405d929b15", shop: "6a4944f2f889bb405d929b16" };
  const token = createPickupQr(order, { secret: SECRET });

  // Swap the order id but keep the original signature.
  const tampered = token.replace(order._id, "6a4944f2f889bb405d929b99");
  assert.equal(verifyPickupQr(tampered, { secret: SECRET, shopId: order.shop }).reason, "forged");

  // A token signed with the wrong secret must not verify.
  const other = createPickupQr(order, { secret: "different" });
  assert.equal(verifyPickupQr(other, { secret: SECRET, shopId: order.shop }).reason, "forged");
});

test("a QR for another shop is rejected", () => {
  const order = { _id: "6a4944f2f889bb405d929b15", shop: "6a4944f2f889bb405d929b16" };
  const token = createPickupQr(order, { secret: SECRET });
  const verdict = verifyPickupQr(token, {
    secret: SECRET,
    shopId: "6a4944f2f889bb405d929b17",
  });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, "wrong_shop");
});

test("a QR stays valid regardless of elapsed time (no time-based expiry)", () => {
  const order = { _id: "6a4944f2f889bb405d929b15", shop: "6a4944f2f889bb405d929b16" };
  const token = createPickupQr(order, { secret: SECRET });
  // No `now` parameter exists anymore: verification is time-independent.
  assert.equal(verifyPickupQr(token, { secret: SECRET, shopId: order.shop }).ok, true);
});

test("malformed tokens are rejected", () => {
  for (const bad of ["", "garbage", "v1.abc.def", "v1.abc.def.ghi", "v2.6a4944f2f889bb405d929b15.6a4944f2f889bb405d929b16.sig", "v1.6a4944f2f889bb405d929b15.6a4944f2f889bb405d929b16.sig.extra"]) {
    const verdict = verifyPickupQr(bad, { secret: SECRET });
    assert.equal(verdict.ok, false, `expected reject for ${JSON.stringify(bad)}`);
    assert.equal(verdict.reason, "malformed");
  }
  assert.equal(verifyPickupQr(null, { secret: SECRET }).reason, "malformed");
});

test("a populated shop object still yields a valid QR token (no [object Object])", () => {
  // Regression: routes/orders.js populates `shop` before calling createPickupQr.
  const order = {
    _id: "6a4944f2f889bb405d929b15",
    shop: { _id: "6a4944f2f889bb405d929b16", name: "Shop A", slug: "shop-a" },
  };
  const token = createPickupQr(order, { secret: SECRET });
  assert.ok(token);
  assert.ok(!token.includes("[object Object]"), `corrupt token: ${token}`);
  assert.match(token, /^v1\.[a-f0-9]{24}\.[a-f0-9]{24}\.[A-Za-z0-9_-]{32}$/i);

  const verdict = verifyPickupQr(token, {
    secret: SECRET,
    shopId: "6a4944f2f889bb405d929b16",
  });
  assert.equal(verdict.ok, true);
  assert.equal(verdict.orderId, order._id);
  assert.equal(verdict.shop, "6a4944f2f889bb405d929b16");
});

test("legacy 5-part tokens are accepted during the migration window (expiry never enforced)", () => {
  const orderId = "6a4944f2f889bb405d929b15";
  const shop = "6a4944f2f889bb405d929b16";
  // Long-past expiry: must still verify — time is never a validity factor.
  const legacy = legacyToken(orderId, shop, "1000000000000");
  const verdict = verifyPickupQr(legacy, { secret: SECRET, shopId: shop });
  assert.equal(verdict.ok, true);
  assert.equal(verdict.orderId, orderId);
  assert.equal(verdict.shop, shop);

  // Tampered legacy payload still fails as forged.
  const forgedLegacy = legacy.replace(orderId, "6a4944f2f889bb405d929b99");
  assert.equal(
    verifyPickupQr(forgedLegacy, { secret: SECRET, shopId: shop }).reason,
    "forged",
  );
});

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

let mongo;
let server;
let baseUrl;

let shopA;
let shopB;
let vendorA;
let vendorB;
let student;
let orderReadyA;
let orderReadyB;

let currentUserId = null;
let activeUser = null;
let lastFlash = null;

before(async () => {
  process.env.QR_SECRET = SECRET;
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
  app.use(ordersRouter);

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
  await Promise.all([Shop.deleteMany({}), User.deleteMany({}), Order.deleteMany({})]);
  currentUserId = null;
  activeUser = null;
  lastFlash = null;

  shopA = await Shop.create({ name: "Shop A", slug: "shop-a" });
  shopB = await Shop.create({ name: "Shop B", slug: "shop-b" });
  vendorA = await User.create({
    name: "Vendor A",
    email: "vendor.a@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: shopA._id,
  });
  vendorB = await User.create({
    name: "Vendor B",
    email: "vendor.b@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: shopB._id,
  });
  student = await User.create({
    name: "Student One",
    email: "student.one@flashfoods.test",
    passwordHash: "hash",
    role: "student",
  });

  const base = {
    customer: student._id,
    items: [{ name: "Meal", price: 100, quantity: 1 }],
    total: 100,
    pickupOtp: "123456",
    status: "ready_for_pickup",
  };
  orderReadyA = await Order.create({ ...base, shop: shopA._id });
  orderReadyB = await Order.create({ ...base, shop: shopB._id });
});

async function request(pathname, { method = "GET", user = null, body, form, accept } = {}) {
  activeUser = user;
  currentUserId = user ? user._id : null;
  const init = { method, redirect: "manual", headers: { Accept: accept || "text/html,application/json" } };
  if (form !== undefined) {
    init.headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(form).toString();
  } else if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return fetch(`${baseUrl}${pathname}`, init);
}

test("vendor completes pickup with a valid QR", async () => {
  const token = createPickupQr(orderReadyA);
  const res = await request("/vendor/verify-qr", {
    method: "POST",
    user: vendorA,
    body: { qr: token },
    accept: "application/json",
  });

  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);

  const order = await Order.findById(orderReadyA._id).lean();
  assert.equal(order.status, "completed");
  assert.ok(order.collectedAt);
});

test("a replayed QR cannot complete an order twice", async () => {
  const token = createPickupQr(orderReadyA);

  const first = await request("/vendor/verify-qr", { method: "POST", user: vendorA, body: { qr: token }, accept: "application/json" });
  assert.equal(first.status, 200);

  const replay = await request("/vendor/verify-qr", { method: "POST", user: vendorA, body: { qr: token }, accept: "application/json" });
  assert.equal(replay.status, 409);

  const order = await Order.findById(orderReadyA._id).lean();
  assert.equal(order.status, "completed");
});

test("a QR for another shop cannot be used (wrong vendor/shop)", async () => {
  const token = createPickupQr(orderReadyB);
  const res = await request("/vendor/verify-qr", {
    method: "POST",
    user: vendorA, // vendor of shop A
    body: { qr: token },
    accept: "application/json",
  });
  assert.equal(res.status, 404);

  const order = await Order.findById(orderReadyB._id).lean();
  assert.equal(order.status, "ready_for_pickup");
});

test("forged and malformed QR values are rejected", async () => {
  const valid = createPickupQr(orderReadyA);
  const forged = valid.replace(String(orderReadyA._id), "6a4944f2f889bb405d929b99");

  const forgedRes = await request("/vendor/verify-qr", { method: "POST", user: vendorA, body: { qr: forged }, accept: "application/json" });
  assert.equal(forgedRes.status, 400);

  const malformedRes = await request("/vendor/verify-qr", { method: "POST", user: vendorA, body: { qr: "not-a-token" }, accept: "application/json" });
  assert.equal(malformedRes.status, 400);

  const order = await Order.findById(orderReadyA._id).lean();
  assert.equal(order.status, "ready_for_pickup");
});

test("a legacy 5-part QR completes pickup during the migration window", async () => {
  const legacy = legacyToken(String(orderReadyA._id), String(shopA._id), "1000000000000");
  const res = await request("/vendor/verify-qr", { method: "POST", user: vendorA, body: { qr: legacy }, accept: "application/json" });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).success, true);

  const order = await Order.findById(orderReadyA._id).lean();
  assert.equal(order.status, "completed");
});

test("a QR stays valid regardless of elapsed time (no expiry rejection)", async () => {
  // An order that has been ready for days still completes: there is no
  // pickupOtpExpiresAt anymore and verification takes no timestamp.
  const old = await Order.create({
    customer: student._id,
    shop: shopA._id,
    items: [{ name: "Meal", price: 100, quantity: 1 }],
    total: 100,
    pickupOtp: "999999",
    status: "ready_for_pickup",
    createdAt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
  });
  const token = createPickupQr(old);

  const res = await request("/vendor/verify-qr", { method: "POST", user: vendorA, body: { qr: token }, accept: "application/json" });
  assert.equal(res.status, 200);

  const after = await Order.findById(old._id).lean();
  assert.equal(after.status, "completed");
});

test("students and unauthenticated users cannot use QR verification", async () => {
  const token = createPickupQr(orderReadyA);

  const asStudent = await request("/vendor/verify-qr", { method: "POST", user: student, body: { qr: token }, accept: "application/json" });
  assert.equal(asStudent.status, 302);

  const anon = await request("/vendor/verify-qr", { method: "POST", body: { qr: token }, accept: "application/json" });
  assert.equal(anon.status, 302);

  const order = await Order.findById(orderReadyA._id).lean();
  assert.equal(order.status, "ready_for_pickup");
});

test("OTP pickup still works as a fallback", async () => {
  const res = await request("/vendor/verify", {
    method: "POST",
    user: vendorA,
    body: { otp: "123456" },
    accept: "application/json",
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).success, true);

  const order = await Order.findById(orderReadyA._id).lean();
  assert.equal(order.status, "completed");
});

test("the student order page shows the QR while awaiting pickup", async () => {
  const res = await request(`/orders/${orderReadyA._id}`, { user: student, accept: "text/html" });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes("alt=\"Pickup QR code\""));
  assert.ok(html.includes("data:image/png;base64,"));
});

test("the vendor verify page is gone and Pending Orders offers the QR scanner", async () => {
  const legacy = await request("/vendor/verify", { user: vendorA, accept: "text/html" });
  assert.equal(legacy.status, 404);

  const pending = await request("/vendor/orders/pending", { user: vendorA, accept: "text/html" });
  assert.equal(pending.status, 200);
  const html = await pending.text();
  assert.ok(html.includes('id="global-qr-scan-btn"'));
  assert.ok(!html.includes('href="/vendor/verify"'));
});
