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
import { cancelOrderPaid } from "../../utils/order-cancel.js";

const DELIVERY_ADDRESS = {
  lat: 28.6139,
  lng: 77.209,
  landmark: "Hostel B, Room 12",
  source: "pin",
};

let mongo;
let server;
let baseUrl;
let shop;
let vendor;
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

  shop = await Shop.create({ name: "Delivery Canteen", slug: "delivery-cancel-guard" });
  vendor = await User.create({
    name: "Vendor",
    email: "vendor.cancel-guard@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: shop._id,
  });
  student = await User.create({
    name: "Student One",
    email: "student.cancel-guard@flashfoods.test",
    passwordHash: "hash",
    role: "student",
    phone: "9876543210",
  });
});

function baseOrder(overrides = {}) {
  return {
    customer: student._id,
    shop: shop._id,
    items: [{ name: "Meal", price: 100, quantity: 2 }],
    total: 200,
    pickupOtp: "654321",
    status: "paid",
    paymentNote: "mock",
    amountChargedPaise: 20000,
    ...overrides,
  };
}

function deliveryOrder(status, overrides = {}) {
  return Order.create(
    baseOrder({
      status,
      fulfillmentType: "delivery",
      deliveryFeePaise: 3050,
      deliveryAddress: DELIVERY_ADDRESS,
      total: 230.5,
      amountChargedPaise: 23050,
      ...overrides,
    }),
  );
}

function pickupOrder(status, overrides = {}) {
  return Order.create(
    baseOrder({
      status,
      fulfillmentType: "pickup",
      deliveryFeePaise: 0,
      ...overrides,
    }),
  );
}

async function post(pathname, { body = {} } = {}) {
  currentUserId = vendor._id;
  return fetch(`${baseUrl}${pathname}`, {
    method: "POST",
    redirect: "manual",
    headers: { Accept: "text/html", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("cancel rejects a delivery order in out_for_delivery with a clear error", async () => {
  const order = await deliveryOrder("out_for_delivery", {
    deliveryFeePaise: 3050,
  });
  const res = await post(`/vendor/orders/${order._id}/cancel`);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/vendor/orders/pending");
  assert.equal(lastFlash?.type, "error");
  assert.equal(
    lastFlash?.message,
    "Delivery order is out for delivery and cannot be cancelled.",
  );

  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "out_for_delivery");
  assert.equal(after.refundStatus, "none");
  assert.equal(after.deliveryFeePaise, 3050);
});

test("retry-refund rejects a delivery order in out_for_delivery", async () => {
  const order = await deliveryOrder("out_for_delivery", {
    refundStatus: "failed",
  });
  const res = await post(`/vendor/orders/${order._id}/retry-refund`);
  assert.equal(res.status, 302);
  assert.equal(lastFlash?.type, "error");
  assert.equal(
    lastFlash?.message,
    "Delivery order is out for delivery and cannot be cancelled.",
  );

  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "out_for_delivery");
  assert.equal(after.refundStatus, "failed");
});

test("delivery order in paid still cancels with the full total including fee", async () => {
  const order = await deliveryOrder("paid");
  const res = await post(`/vendor/orders/${order._id}/cancel`);
  assert.equal(res.status, 302);
  assert.equal(lastFlash?.type, "success");

  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "cancelled");
  assert.equal(after.refundStatus, "completed");
  assert.equal(after.total, 230.5);
  assert.equal(after.deliveryFeePaise, 3050);
  assert.equal(after.amountChargedPaise, 23050);
});

test("delivery order in accepted still cancels and refunds the full charged total", async () => {
  const order = await deliveryOrder("accepted", {
    paymentNote: "paid",
  });

  let refundedOrder = null;
  let refundCalls = 0;
  const result = await cancelOrderPaid({
    orderId: String(order._id),
    shopId: String(shop._id),
    allowAcceptedDelivery: true,
    refundFn: async (claimed) => {
      refundCalls += 1;
      refundedOrder = claimed;
      return { id: "rfnd_delivery_full" };
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.refunded, true);
  assert.equal(refundCalls, 1);
  assert.ok(refundedOrder);
  assert.equal(refundedOrder.amountChargedPaise, 23050);
  assert.equal(refundedOrder.total, 230.5);
  assert.equal(refundedOrder.deliveryFeePaise, 3050);

  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "cancelled");
  assert.equal(after.refundStatus, "completed");
  assert.equal(after.refundId, "rfnd_delivery_full");
  assert.equal(after.paymentRecovery.state, "refunded");
});

test("accepted delivery mock order cancels through the vendor route", async () => {
  const order = await deliveryOrder("accepted");
  const res = await post(`/vendor/orders/${order._id}/cancel`);
  assert.equal(res.status, 302);
  assert.equal(lastFlash?.type, "success");

  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "cancelled");
  assert.equal(after.total, 230.5);
  assert.equal(after.amountChargedPaise, 23050);
});

test("pickup cancel behaviour is unchanged: accepted rejected, paid cancelled", async () => {
  const accepted = await pickupOrder("accepted");
  const rejectedRes = await post(`/vendor/orders/${accepted._id}/cancel`);
  assert.equal(rejectedRes.status, 302);
  assert.equal(lastFlash?.type, "error");
  assert.equal(lastFlash?.message, "Only paid orders can be cancelled.");
  assert.equal((await Order.findById(accepted._id).lean()).status, "accepted");

  const direct = await cancelOrderPaid({
    orderId: String(accepted._id),
    shopId: String(shop._id),
    refundFn: async () => ({ id: "unused" }),
  });
  assert.equal(direct.ok, false);
  assert.equal(direct.reason, "invalid_status");

  const paid = await pickupOrder("paid");
  const paidRes = await post(`/vendor/orders/${paid._id}/cancel`);
  assert.equal(paidRes.status, 302);
  assert.equal(lastFlash?.type, "success");
  const afterPaid = await Order.findById(paid._id).lean();
  assert.equal(afterPaid.status, "cancelled");
  assert.equal(afterPaid.refundStatus, "completed");
});
