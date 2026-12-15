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
import { vendorRouter } from "../../routes/vendor.js";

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
let lastFlash = null;

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());

  const app = express();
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
  await Promise.all([Shop.deleteMany({}), User.deleteMany({}), Order.deleteMany({})]);
  currentUserId = null;
  lastFlash = null;

  shopA = await Shop.create({ name: "Delivery Shop A", slug: "delivery-lifecycle-a" });
  shopB = await Shop.create({ name: "Delivery Shop B", slug: "delivery-lifecycle-b" });
  vendorA = await User.create({
    name: "Vendor A",
    email: "vendor.lifecycle.a@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: shopA._id,
  });
  vendorB = await User.create({
    name: "Vendor B",
    email: "vendor.lifecycle.b@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: shopB._id,
  });
  student = await User.create({
    name: "Student One",
    email: "student.lifecycle@flashfoods.test",
    passwordHash: "hash",
    role: "student",
    phone: "9876543210",
  });
});

function baseOrder(overrides = {}) {
  return {
    customer: student._id,
    shop: shopA._id,
    items: [{ name: "Meal", price: 100, quantity: 2 }],
    total: 200,
    pickupOtp: "654321",
    status: "accepted",
    paymentNote: "mock",
    amountChargedPaise: 20000,
    ...overrides,
  };
}

async function makeDeliveryOrder(overrides = {}) {
  return Order.create(
    baseOrder({
      fulfillmentType: "delivery",
      deliveryFeePaise: 3050,
      deliveryAddress: DELIVERY_ADDRESS,
      total: 230.5,
      amountChargedPaise: 23050,
      ...overrides,
    }),
  );
}

async function makePickupOrder(overrides = {}) {
  return Order.create(
    baseOrder({
      fulfillmentType: "pickup",
      deliveryFeePaise: 0,
      ...overrides,
    }),
  );
}

async function post(pathname, { user = vendorA, body = {}, accept = "application/json" } = {}) {
  currentUserId = user ? user._id : null;
  const init = {
    method: "POST",
    redirect: "manual",
    headers: { Accept: accept, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
  return fetch(`${baseUrl}${pathname}`, init);
}

test("Order.status enum includes out_for_delivery and keeps pickupOtp required", () => {
  const statusEnum = Order.schema.path("status").enumValues;
  assert.ok(statusEnum.includes("out_for_delivery"));
  assert.deepEqual(statusEnum, [
    "pending_payment",
    "paid",
    "accepted",
    "ready_for_pickup",
    "out_for_delivery",
    "completed",
    "cancelled",
  ]);
  assert.equal(Order.schema.path("pickupOtp").isRequired, true);
});

test("accepted delivery order transitions atomically to out_for_delivery", async () => {
  const order = await makeDeliveryOrder({ status: "accepted" });
  const res = await post(`/vendor/orders/${order._id}/out-for-delivery`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.equal(data.status, "out_for_delivery");

  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "out_for_delivery");

  const replay = await post(`/vendor/orders/${order._id}/out-for-delivery`);
  assert.equal(replay.status, 409);
  const replayAfter = await Order.findById(order._id).lean();
  assert.equal(replayAfter.status, "out_for_delivery");
});

test("concurrent out_for_delivery requests allow exactly one transition", async () => {
  const order = await makeDeliveryOrder({ status: "accepted" });
  const responses = await Promise.all([
    post(`/vendor/orders/${order._id}/out-for-delivery`),
    post(`/vendor/orders/${order._id}/out-for-delivery`),
  ]);
  assert.deepEqual(responses.map((res) => res.status).sort(), [200, 409]);
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "out_for_delivery");
});

test("direct accepted to completed is rejected for delivery and ready is blocked", async () => {
  const order = await makeDeliveryOrder({ status: "accepted" });

  const complete = await post(`/vendor/orders/${order._id}/complete`);
  assert.equal(complete.status, 409);
  const afterComplete = await Order.findById(order._id).lean();
  assert.equal(afterComplete.status, "accepted");
  assert.equal(afterComplete.pickupMethod, null);
  assert.equal(afterComplete.collectedAt, null);

  const ready = await post(`/vendor/orders/${order._id}/ready`, {
    accept: "text/html",
    body: {},
  });
  assert.equal(ready.status, 302);
  const afterReady = await Order.findById(order._id).lean();
  assert.equal(afterReady.status, "accepted");
  assert.equal(lastFlash?.type, "error");
  assert.match(lastFlash?.message || "", /Delivery orders must be marked out for delivery/);
});

test("out_for_delivery to completed is atomic and a replay is rejected", async () => {
  const order = await makeDeliveryOrder({ status: "out_for_delivery" });
  const res = await post(`/vendor/orders/${order._id}/complete`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.equal(data.handover.method, "manual");

  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "manual");
  assert.equal(after.pickupOtp, "654321");
  assert.ok(after.collectedAt instanceof Date);

  const replay = await post(`/vendor/orders/${order._id}/complete`);
  assert.equal(replay.status, 409);
  const replayAfter = await Order.findById(order._id).lean();
  assert.equal(replayAfter.status, "completed");
  assert.equal(replayAfter.pickupMethod, "manual");
});

test("another vendor cannot move a delivery order out for delivery", async () => {
  const order = await makeDeliveryOrder({ status: "accepted" });
  const res = await post(`/vendor/orders/${order._id}/out-for-delivery`, { user: vendorB });
  assert.equal(res.status, 404);
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "accepted");
});

test("pickup lifecycle is unchanged: accepted to ready to completed", async () => {
  const order = await makePickupOrder({ status: "accepted" });

  const directComplete = await post(`/vendor/orders/${order._id}/complete`);
  assert.equal(directComplete.status, 409);
  assert.equal((await Order.findById(order._id).lean()).status, "accepted");

  const outForDelivery = await post(`/vendor/orders/${order._id}/out-for-delivery`);
  assert.equal(outForDelivery.status, 409);
  assert.equal((await Order.findById(order._id).lean()).status, "accepted");

  const ready = await post(`/vendor/orders/${order._id}/ready`, {
    accept: "text/html",
    body: {},
  });
  assert.equal(ready.status, 302);
  const afterReady = await Order.findById(order._id).lean();
  assert.equal(afterReady.status, "ready_for_pickup");

  const complete = await post(`/vendor/orders/${order._id}/complete`);
  assert.equal(complete.status, 200);
  const data = await complete.json();
  assert.equal(data.success, true);
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "manual");
  assert.equal(after.deliveryFeePaise, 0);
});
