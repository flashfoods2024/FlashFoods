import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { Shop } from "../../models/Shop.js";
import { User } from "../../models/User.js";
import { Order } from "../../models/Order.js";
import { MenuItem } from "../../models/MenuItem.js";
import { vendorRouter } from "../../routes/vendor.js";
import { createPickupQr } from "../../utils/qr-pickup.js";

const SECRET = "vendor-manual-complete-test-secret";
const OTP = "654321";
const FUTURE = Date.now() + 60 * 60 * 1000;
const BROWSER_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

let mongo;
let server;
let baseUrl;
let shopA;
let shopB;
let vendorA;
let student;
let currentUserId = null;

before(async () => {
  process.env.QR_SECRET = SECRET;
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());

  const app = express();
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(session({ secret: "test-secret", resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => {
    if (currentUserId) req.session.userId = String(currentUserId);
    req.flash = () => [];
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
  await Promise.all([
    Shop.deleteMany({}),
    User.deleteMany({}),
    Order.deleteMany({}),
    MenuItem.deleteMany({}),
  ]);
  currentUserId = null;

  shopA = await Shop.create({ name: "Shop A", slug: "shop-a-manual-complete" });
  shopB = await Shop.create({ name: "Shop B", slug: "shop-b-manual-complete" });
  vendorA = await User.create({
    name: "Vendor A",
    email: "vendor.manual-complete@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: shopA._id,
  });
  student = await User.create({
    name: "Student One",
    email: "student.manual-complete@flashfoods.test",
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
    total: 200,
    pickupOtp: OTP,
    status: "ready_for_pickup",
    pickupTime: new Date(FUTURE),
    paymentNote: "paid",
    amountChargedPaise: 20000,
    ...overrides,
  });
}

async function request(pathname, { user = vendorA, body, form, accept = "application/json" } = {}) {
  currentUserId = user ? user._id : null;
  const init = {
    method: "POST",
    redirect: "manual",
    headers: { Accept: accept },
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

function completePath(orderId) {
  return `/vendor/orders/${orderId}/complete`;
}

test("manual JSON completion is server-authoritative and retains the pickup OTP", async () => {
  const order = await makeOrder();
  const startedAt = Date.now();
  const res = await request(completePath(order._id), {
    body: {
      status: "cancelled",
      pickupMethod: "qr",
      collectedAt: "2000-01-01T00:00:00.000Z",
    },
  });

  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") || "", /json/);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.equal(typeof data.message, "string");
  assert.ok(data.message.length > 0);
  assert.equal(data.handover.method, "manual");

  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "manual");
  assert.equal(after.pickupOtp, OTP);
  assert.ok(after.collectedAt);
  assert.ok(after.collectedAt.getTime() >= startedAt);
  assert.ok(after.collectedAt.getTime() <= Date.now());
  assert.equal(new Date(data.handover.collectedAt).getTime(), after.collectedAt.getTime());
});

test("manual HTML form completion redirects to Pending Orders", async () => {
  const order = await makeOrder();
  const res = await request(completePath(order._id), {
    form: {},
    accept: BROWSER_ACCEPT,
  });

  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/vendor/orders/pending");
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "manual");
  assert.ok(after.collectedAt);
});

for (const status of ["pending_payment", "paid", "accepted", "completed", "cancelled"]) {
  test(`manual completion rejects a ${status} order without changing its state`, async () => {
    const order = await makeOrder({ status });
    const before = await Order.findById(order._id).lean();
    const res = await request(completePath(order._id), { body: {} });

    assert.equal(res.status, 409);
    const after = await Order.findById(order._id).lean();
    assert.equal(after.status, status);
    assert.equal(String(after.collectedAt), String(before.collectedAt));
    assert.equal(after.pickupMethod, before.pickupMethod);
    assert.equal(after.pickupOtp, OTP);
  });
}

test("an invalid order id returns JSON 400 or the HTML pending redirect", async () => {
  const jsonRes = await request(completePath("not-an-object-id"), { body: {} });
  assert.equal(jsonRes.status, 400);
  assert.match(jsonRes.headers.get("content-type") || "", /json/);
  assert.ok((await jsonRes.json()).error);

  const htmlRes = await request(completePath("not-an-object-id"), {
    form: {},
    accept: BROWSER_ACCEPT,
  });
  assert.equal(htmlRes.status, 302);
  assert.equal(htmlRes.headers.get("location"), "/vendor/orders/pending");
});

test("a nonexistent order returns 404", async () => {
  const res = await request(completePath(new mongoose.Types.ObjectId()), { body: {} });
  assert.equal(res.status, 404);
  assert.ok((await res.json()).error);
});

test("another shop's order returns 404 and remains ready", async () => {
  const order = await makeOrder({ shop: shopB._id });
  const res = await request(completePath(order._id), { body: {} });

  assert.equal(res.status, 404);
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "ready_for_pickup");
  assert.equal(after.pickupMethod, null);
  assert.equal(after.collectedAt, null);
});

test("anonymous users, students, and vendors without shops cannot manually complete", async () => {
  const order = await makeOrder();
  const vendorWithoutShop = await User.create({
    name: "Vendor Without Shop",
    email: "vendor.no-shop@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
  });

  const anonymous = await request(completePath(order._id), { user: null, body: {} });
  assert.equal(anonymous.status, 302);
  assert.equal(anonymous.headers.get("location"), "/login");

  const asStudent = await request(completePath(order._id), { user: student, body: {} });
  assert.equal(asStudent.status, 302);
  assert.equal(asStudent.headers.get("location"), "/");

  const noShop = await request(completePath(order._id), { user: vendorWithoutShop, body: {} });
  assert.equal(noShop.status, 302);
  assert.equal(noShop.headers.get("location"), "/");

  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "ready_for_pickup");
  assert.equal(after.pickupMethod, null);
  assert.equal(after.collectedAt, null);
});

test("a replay returns 409 and preserves the original manual audit fields", async () => {
  const order = await makeOrder();
  const first = await request(completePath(order._id), { body: {} });
  assert.equal(first.status, 200);
  const completed = await Order.findById(order._id).lean();

  const replay = await request(completePath(order._id), {
    body: { pickupMethod: "qr", collectedAt: new Date().toISOString() },
  });
  assert.equal(replay.status, 409);

  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "manual");
  assert.equal(after.collectedAt.getTime(), completed.collectedAt.getTime());
  assert.equal(after.pickupOtp, OTP);
});

test("concurrent manual requests allow exactly one completion", async () => {
  const order = await makeOrder();
  const responses = await Promise.all([
    request(completePath(order._id), { body: {} }),
    request(completePath(order._id), { body: {} }),
  ]);

  assert.deepEqual(responses.map((res) => res.status).sort(), [200, 409]);
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "manual");
  assert.ok(after.collectedAt);
});

test("QR completion remains compatible and records method=qr", async () => {
  const order = await makeOrder();
  const res = await request("/vendor/verify-qr", {
    body: { qr: createPickupQr(order) },
  });

  assert.equal(res.status, 200);
  assert.equal((await res.json()).handover.method, "qr");
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "qr");
  assert.equal(after.pickupOtp, OTP);
});

test("OTP completion remains compatible and records method=otp", async () => {
  const order = await makeOrder();
  const res = await request("/vendor/verify", { body: { otp: OTP } });

  assert.equal(res.status, 200);
  assert.equal((await res.json()).handover.method, "otp");
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "otp");
  assert.equal(after.pickupOtp, OTP);
});

test("a manual and QR race has one winner and preserves its audit method", async () => {
  const order = await makeOrder();
  const [manual, qr] = await Promise.all([
    request(completePath(order._id), { body: {} }),
    request("/vendor/verify-qr", { body: { qr: createPickupQr(order) } }),
  ]);

  assert.deepEqual([manual.status, qr.status].sort(), [200, 409]);
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, manual.status === 200 ? "manual" : "qr");
  assert.ok(after.collectedAt);
});

test("a manual and OTP race has one winner and preserves its audit method", async () => {
  const order = await makeOrder();
  const [manual, otp] = await Promise.all([
    request(completePath(order._id), { body: {} }),
    request("/vendor/verify", { body: { otp: OTP } }),
  ]);

  assert.equal([manual, otp].filter((res) => res.status === 200).length, 1);
  const loser = manual.status === 200 ? otp : manual;
  assert.ok([404, 409].includes(loser.status), `unexpected losing status ${loser.status}`);
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, manual.status === 200 ? "manual" : "otp");
  assert.ok(after.collectedAt);
});

test("manual completion leaves deducted stock and its inventory ledger unchanged", async () => {
  const deductedAt = new Date(Date.now() - 60 * 1000);
  const menuItem = await MenuItem.create({
    shop: shopA._id,
    name: "Tracked Meal",
    price: 100,
    inventoryEnabled: true,
    inventoryStock: 7,
    defaultStock: 10,
  });
  const order = await makeOrder({
    items: [{ menuItem: menuItem._id, name: menuItem.name, price: 100, quantity: 2 }],
    inventoryDeduction: {
      status: "deducted",
      items: [{ menuItem: menuItem._id, quantity: 2 }],
      deductedAt,
    },
  });

  const res = await request(completePath(order._id), { body: {} });
  assert.equal(res.status, 200);

  const itemAfter = await MenuItem.findById(menuItem._id).lean();
  assert.equal(itemAfter.inventoryStock, 7);
  assert.equal(itemAfter.defaultStock, 10);
  const after = await Order.findById(order._id).lean();
  assert.equal(after.inventoryDeduction.status, "deducted");
  assert.equal(after.inventoryDeduction.items.length, 1);
  assert.equal(String(after.inventoryDeduction.items[0].menuItem), String(menuItem._id));
  assert.equal(after.inventoryDeduction.items[0].quantity, 2);
  assert.equal(after.inventoryDeduction.deductedAt.getTime(), deductedAt.getTime());
  assert.equal(after.inventoryDeduction.restoredAt, null);
});

test("no active invoice template does not block best-effort manual completion", async () => {
  const order = await makeOrder();
  const res = await request(completePath(order._id), { body: {} });

  assert.equal(res.status, 200);
  assert.equal((await res.json()).handover.method, "manual");
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "manual");
  assert.ok(after.collectedAt);
});
