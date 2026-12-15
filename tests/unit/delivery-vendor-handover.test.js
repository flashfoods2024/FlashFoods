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
import { Order } from "../../models/Order.js";
import { vendorRouter } from "../../routes/vendor.js";
import { createPickupQr } from "../../utils/qr-pickup.js";
import {
  formatLocalDateTime,
  formatPickupTime,
  getPickupUrgency,
} from "../../utils/time.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");
const SECRET = "delivery-vendor-handover-test-secret";
const OTP = "654321";
const DELIVERY_ADDRESS = {
  lat: 28.6139,
  lng: 77.209,
  landmark: "Hostel B, Room 12",
  source: "pin",
};

let mongo;
let server;
let baseUrl;
let shopA;
let shopB;
let vendorA;
let vendorB;
let student;
let currentUserId = null;
let activeUser = null;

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
    req.flash = () => [];
    next();
  });
  app.use((req, res, next) => {
    res.locals.currentPath = req.path;
    res.locals.currentUser = activeUser
      ? { id: activeUser._id, role: activeUser.role, name: activeUser.name, phone: activeUser.phone || "", createdAt: activeUser.createdAt }
      : null;
    res.locals.vendorShop =
      activeUser?.role === "vendor" ? { name: "nav shop", slug: "nav-shop" } : null;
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
  if (server) {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([Shop.deleteMany({}), User.deleteMany({}), Order.deleteMany({})]);
  currentUserId = null;
  activeUser = null;

  shopA = await Shop.create({
    name: "Delivery Canteen",
    slug: "delivery-handover-a",
    deliveryEnabled: true,
    deliveryFeePaise: 3050,
  });
  shopB = await Shop.create({
    name: "Other Canteen",
    slug: "delivery-handover-b",
    deliveryEnabled: true,
    deliveryFeePaise: 3050,
  });
  vendorA = await User.create({
    name: "Vendor A",
    email: "vendor.handover.a@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    phone: "9000000201",
    shop: shopA._id,
  });
  vendorB = await User.create({
    name: "Vendor B",
    email: "vendor.handover.b@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    phone: "9000000202",
    shop: shopB._id,
  });
  student = await User.create({
    name: "Student One",
    email: "student.handover@flashfoods.test",
    passwordHash: "hash",
    role: "student",
    phone: "9876543210",
  });
});

async function makeOrder(overrides = {}) {
  return Order.create({
    customer: student._id,
    shop: shopA._id,
    items: [{ name: "Meal", price: 100, quantity: 2 }],
    total: 230.5,
    deliveryFeePaise: 3050,
    fulfillmentType: "delivery",
    deliveryAddress: DELIVERY_ADDRESS,
    pickupOtp: OTP,
    status: "out_for_delivery",
    paymentNote: "mock",
    amountChargedPaise: 23050,
    ...overrides,
  });
}

async function request(pathname, { method = "GET", user = vendorA, body, accept } = {}) {
  activeUser = user;
  currentUserId = user ? user._id : null;
  const init = {
    method,
    redirect: "manual",
    headers: { Accept: accept || "application/json" },
  };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return fetch(`${baseUrl}${pathname}`, init);
}

test("out_for_delivery delivery card renders address, View Location and all three handover methods", async () => {
  const order = await makeOrder();
  const res = await request("/vendor/orders/pending", { accept: "text/html" });
  assert.equal(res.status, 200);
  const html = await res.text();

  assert.ok(html.includes("Student One"));
  assert.ok(html.includes("+91 98765 43210"));
  assert.ok(html.includes("Meal"));
  assert.ok(html.includes("2 x"));
  assert.ok(html.includes("230.50"));
  assert.ok(html.includes("Delivery Fee"));
  assert.ok(html.includes("30.50"));
  assert.ok(html.includes("Hostel B, Room 12"));
  assert.ok(html.includes("https://maps.google.com/?q=28.6139,77.209"));
  assert.ok(html.includes("View Location"));
  assert.ok(html.includes("Out for Delivery"));
  assert.ok(html.includes(`action="/vendor/orders/${order._id}/complete"`));
  assert.ok(html.includes("Complete Order"));
  assert.ok(html.includes('name="otp"'));
  assert.ok(html.includes("Verify OTP"));
  assert.ok(html.includes("Scan QR"));
  assert.ok(html.includes('data-scan-qr-btn'));

  const jsonRes = await request("/vendor/orders/pending.json", { accept: "application/json" });
  assert.equal(jsonRes.status, 200);
  const payload = await jsonRes.json();
  const orderPayload = payload.orders.find((entry) => entry.id === String(order._id));
  assert.ok(orderPayload);
  assert.equal(orderPayload.fulfillmentType, "delivery");
  assert.equal(orderPayload.deliveryFeePaise, 3050);
  assert.equal(orderPayload.deliveryAddress.landmark, "Hostel B, Room 12");
  assert.equal(orderPayload.deliveryAddress.lat, 28.6139);
  assert.equal(orderPayload.deliveryAddress.lng, 77.209);
});

test("accepted delivery card offers Out for Delivery while accepted pickup keeps Mark ready", async () => {
  const delivery = await makeOrder({ status: "accepted" });
  const pickup = await makeOrder({
    status: "accepted",
    fulfillmentType: "pickup",
    deliveryFeePaise: 0,
    deliveryAddress: undefined,
    total: 200,
    amountChargedPaise: 20000,
  });

  const res = await request("/vendor/orders/pending", { accept: "text/html" });
  assert.equal(res.status, 200);
  const html = await res.text();

  assert.ok(html.includes(`action="/vendor/orders/${delivery._id}/out-for-delivery"`));
  assert.ok(!html.includes(`action="/vendor/orders/${delivery._id}/ready"`));
  assert.ok(html.includes("Out for Delivery"));
  assert.ok(html.includes(`action="/vendor/orders/${pickup._id}/ready"`));
  assert.ok(html.includes("Mark ready"));
});

test("manual Complete Order completes a delivery without OTP or QR", async () => {
  const order = await makeOrder({ status: "out_for_delivery" });
  const res = await request(`/vendor/orders/${order._id}/complete`, {
    method: "POST",
    body: {},
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.equal(data.handover.method, "manual");

  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "manual");
  assert.equal(after.pickupOtp, OTP);
  assert.ok(after.collectedAt);
  assert.equal(after.deliveryAddress.landmark, "Hostel B, Room 12");
});

test("OTP handover completes with the correct code and rejects a wrong code", async () => {
  const order = await makeOrder({ status: "out_for_delivery" });

  const wrong = await request("/vendor/verify", {
    method: "POST",
    body: { otp: "000000" },
  });
  assert.equal(wrong.status, 404);
  assert.equal((await Order.findById(order._id).lean()).status, "out_for_delivery");

  const ok = await request("/vendor/verify", {
    method: "POST",
    body: { otp: OTP },
  });
  assert.equal(ok.status, 200);
  const data = await ok.json();
  assert.equal(data.success, true);
  assert.equal(data.handover.method, "otp");

  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "otp");
  assert.equal(after.pickupOtp, OTP);
});

test("QR handover completes with a valid token and rejects an invalid token", async () => {
  const order = await makeOrder({ status: "out_for_delivery" });

  const invalid = await request("/vendor/verify-qr", {
    method: "POST",
    body: { qr: "v1.000000000000000000000000.000000000000000000000000.bad" },
  });
  assert.equal(invalid.status, 400);
  assert.equal((await Order.findById(order._id).lean()).status, "out_for_delivery");

  const token = createPickupQr(order);
  assert.ok(token);
  const ok = await request("/vendor/verify-qr", {
    method: "POST",
    body: { qr: token },
  });
  assert.equal(ok.status, 200);
  const data = await ok.json();
  assert.equal(data.success, true);
  assert.equal(data.handover.method, "qr");

  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "qr");
  assert.equal(after.pickupOtp, OTP);

  const replay = await request("/vendor/verify-qr", {
    method: "POST",
    body: { qr: token },
  });
  assert.equal(replay.status, 409);
  assert.equal((await Order.findById(order._id).lean()).status, "completed");
});

test("completed delivery card and details retain address and View Location", async () => {
  const order = await makeOrder({
    status: "completed",
    pickupMethod: "manual",
    collectedAt: new Date(),
  });

  const completedRes = await request("/vendor/orders/completed", { accept: "text/html" });
  assert.equal(completedRes.status, 200);
  const completedHtml = await completedRes.text();
  assert.ok(completedHtml.includes("Hostel B, Room 12"));
  assert.ok(completedHtml.includes("https://maps.google.com/?q=28.6139,77.209"));
  assert.ok(completedHtml.includes("View Location"));
  assert.ok(completedHtml.includes(`/vendor/orders/${order._id}`));

  const detailRes = await request(`/vendor/orders/${order._id}`, { accept: "text/html" });
  assert.equal(detailRes.status, 200);
  const detailHtml = await detailRes.text();
  assert.ok(detailHtml.includes("Hostel B, Room 12"));
  assert.ok(detailHtml.includes("https://maps.google.com/?q=28.6139,77.209"));
  assert.ok(detailHtml.includes("View Location"));
  assert.ok(detailHtml.includes("Delivery Fee"));
  assert.ok(detailHtml.includes("30.50"));
});
