import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { Shop } from "../../models/Shop.js";
import { User } from "../../models/User.js";
import { MenuItem } from "../../models/MenuItem.js";
import { Order } from "../../models/Order.js";
import { vendorRouter } from "../../routes/vendor.js";
import { cancelOrderPaid } from "../../utils/order-cancel.js";
import { adjustOrderPaid } from "../../utils/order-adjust.js";
import {
  computeDeliveryFeePaise,
  normalizeDeliveryAddress,
  validateDeliveryRequest,
} from "../../utils/delivery.js";
import { formatOrderStatus } from "../../utils/admin.js";
import { buildOrderFilterQuery } from "../../routes/admin.js";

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
  await Promise.all([
    Shop.deleteMany({}),
    User.deleteMany({}),
    MenuItem.deleteMany({}),
    Order.deleteMany({}),
  ]);
  currentUserId = null;
  lastFlash = null;

  shop = await Shop.create({
    name: "Delivery Hardening Canteen",
    slug: "delivery-hardening",
    deliveryEnabled: true,
    deliveryFeePaise: 3050,
  });
  vendor = await User.create({
    name: "Vendor",
    email: "vendor.hardening@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: shop._id,
  });
  student = await User.create({
    name: "Student One",
    email: "student.hardening@flashfoods.test",
    passwordHash: "hash",
    role: "student",
    phone: "9876543210",
  });
});

function deliveryOrder(status, overrides = {}) {
  return Order.create({
    customer: student._id,
    shop: shop._id,
    items: [{ name: "Meal", price: 100, quantity: 2 }],
    total: 130.5,
    pickupOtp: "654321",
    status,
    paymentNote: "mock",
    amountChargedPaise: 13050,
    fulfillmentType: "delivery",
    deliveryFeePaise: 3050,
    deliveryAddress: DELIVERY_ADDRESS,
    ...overrides,
  });
}

async function post(pathname, { body = {} } = {}) {
  currentUserId = vendor._id;
  return fetch(`${baseUrl}${pathname}`, {
    method: "POST",
    redirect: "manual",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("admin labels and filters include out_for_delivery delivery orders", () => {
  assert.equal(formatOrderStatus("out_for_delivery"), "Out for delivery");
  assert.equal(formatOrderStatus("ready_for_pickup"), "Ready for pickup");
  const preparing = buildOrderFilterQuery("preparing");
  assert.deepEqual(preparing, {
    status: { $in: ["paid", "accepted", "out_for_delivery"] },
  });
  assert.deepEqual(buildOrderFilterQuery("ready"), { status: "ready_for_pickup" });
});

test("delivery fee edge cases stay server-authoritative in paise", () => {
  assert.equal(computeDeliveryFeePaise({ deliveryEnabled: true, deliveryFeePaise: 0 }, "delivery"), 0);
  assert.equal(computeDeliveryFeePaise({ deliveryEnabled: true, deliveryFeePaise: "0" }, "delivery"), 0);
  assert.equal(computeDeliveryFeePaise({ deliveryEnabled: true, deliveryFeePaise: NaN }, "delivery"), 0);
  assert.equal(computeDeliveryFeePaise({ deliveryEnabled: true, deliveryFeePaise: "3050" }, "delivery"), 3050);
  assert.equal(computeDeliveryFeePaise({ deliveryEnabled: true, deliveryFeePaise: 3050.49 }, "delivery"), 3050);
  assert.equal(computeDeliveryFeePaise({ deliveryEnabled: false, deliveryFeePaise: 3050 }, "delivery"), 0);

  const validated = validateDeliveryRequest({
    shop: { deliveryEnabled: true, deliveryFeePaise: 3050 },
    fulfillmentType: "delivery",
    deliveryAddress: DELIVERY_ADDRESS,
    deliveryFeePaise: 1,
  });
  assert.equal(validated.ok, true);
  assert.equal(validated.deliveryFeePaise, 3050);
});

test("delivery address validation handles length, coordinate and text fallbacks", () => {
  const shopConfig = { deliveryEnabled: true, deliveryFeePaise: 1500 };

  const max = normalizeDeliveryAddress({ landmark: "A".repeat(300) });
  assert.equal(max.ok, true);
  assert.equal(max.address.landmark.length, 300);

  const overMax = normalizeDeliveryAddress({ landmark: "A".repeat(301) });
  assert.equal(overMax.ok, false);
  assert.match(overMax.error, /too long/i);

  const over200 = normalizeDeliveryAddress({ landmark: "A".repeat(201) });
  assert.equal(over200.ok, true);
  assert.equal(over200.address.landmark.length, 201);

  const badLng = validateDeliveryRequest({
    shop: shopConfig,
    fulfillmentType: "delivery",
    deliveryAddress: { landmark: "Hostel", lat: 28.6, lng: 181 },
  });
  assert.equal(badLng.ok, false);
  assert.equal(badLng.error, "Delivery location is invalid.");

  const nonNumeric = validateDeliveryRequest({
    shop: shopConfig,
    fulfillmentType: "delivery",
    deliveryAddress: { landmark: "Hostel", lat: "abc", lng: "77.2" },
  });
  assert.equal(nonNumeric.ok, false);
  assert.equal(nonNumeric.error, "Delivery location is invalid.");

  const half = validateDeliveryRequest({
    shop: shopConfig,
    fulfillmentType: "delivery",
    deliveryAddress: { landmark: "Hostel", lng: 77.2 },
  });
  assert.equal(half.ok, false);
  assert.match(half.error, /incomplete/i);

  const coordsOnly = validateDeliveryRequest({
    shop: shopConfig,
    fulfillmentType: "delivery",
    deliveryAddress: { lat: 28.6, lng: 77.2, source: "pin" },
  });
  assert.equal(coordsOnly.ok, false);
  assert.match(coordsOnly.error, /Landmark is required/i);

  const textOnly = validateDeliveryRequest({
    shop: shopConfig,
    fulfillmentType: "delivery",
    deliveryAddress: { landmark: "Gate 2", source: "text" },
  });
  assert.equal(textOnly.ok, true);
  assert.equal(textOnly.deliveryAddress.source, "text");
});

test("invalid out_for_delivery transitions are rejected and adjust is blocked", async () => {
  const pending = await deliveryOrder("pending_payment");
  const pendingRes = await post(`/vendor/orders/${pending._id}/out-for-delivery`);
  assert.equal(pendingRes.status, 409);
  assert.equal((await Order.findById(pending._id).lean()).status, "pending_payment");

  const completed = await deliveryOrder("completed");
  const completedRes = await post(`/vendor/orders/${completed._id}/out-for-delivery`);
  assert.equal(completedRes.status, 409);
  assert.equal((await Order.findById(completed._id).lean()).status, "completed");

  const moving = await deliveryOrder("out_for_delivery");
  const adjusted = await adjustOrderPaid({
    orderId: String(moving._id),
    shopId: String(shop._id),
    keepRaw: [0],
    adjustmentReason: "test",
    adjustedBy: vendor._id,
    refundFn: async () => {
      throw new Error("adjust must not call refund on out_for_delivery");
    },
  });
  assert.equal(adjusted.ok, false);
  assert.equal(adjusted.reason, "invalid_status");
  const after = await Order.findById(moving._id).lean();
  assert.equal(after.status, "out_for_delivery");
  assert.equal(after.total, 130.5);
  assert.equal(after.deliveryFeePaise, 3050);
});

test("delivery order still completes when the shop disables delivery mid-order", async () => {
  const order = await deliveryOrder("out_for_delivery");
  await Shop.updateOne({ _id: shop._id }, { $set: { deliveryEnabled: false } });

  const res = await post(`/vendor/orders/${order._id}/complete`);
  assert.equal(res.status, 200);
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.deliveryAddress.landmark, DELIVERY_ADDRESS.landmark);
  assert.equal(after.deliveryFeePaise, 3050);
});

test("concurrent manual completion allows one winner and leaves stock untouched", async () => {
  const item = await MenuItem.create({
    shop: shop._id,
    name: "Stock Meal",
    price: 100,
    available: true,
    inventoryEnabled: true,
    inventoryStock: 5,
  });
  const order = await deliveryOrder("out_for_delivery", {
    items: [{ menuItem: item._id, name: "Stock Meal", price: 100, quantity: 2 }],
    total: 230.5,
    amountChargedPaise: 23050,
  });

  const responses = await Promise.all([
    post(`/vendor/orders/${order._id}/complete`),
    post(`/vendor/orders/${order._id}/complete`),
  ]);
  assert.deepEqual(responses.map((res) => res.status).sort(), [200, 409]);

  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "manual");
  assert.ok(after.collectedAt);
  const stockAfter = await MenuItem.findById(item._id).lean();
  assert.equal(stockAfter.inventoryStock, 5);
});

test("zombie paid delivery cancel refunds the full charged total including the fee", async () => {
  const order = await deliveryOrder("paid", {
    paymentNote: "pay_test_zombie_delivery",
    amountChargedPaise: 13050,
  });

  let claimedOrder = null;
  const result = await cancelOrderPaid({
    orderId: String(order._id),
    shopId: String(shop._id),
    refundFn: async (claimed) => {
      claimedOrder = claimed;
      return { id: "rf_zombie_delivery" };
    },
    allowAcceptedDelivery: true,
  });
  assert.equal(result.ok, true);
  assert.equal(result.refunded, true);
  assert.ok(claimedOrder);
  assert.equal(claimedOrder.amountChargedPaise, 13050);
  assert.equal(claimedOrder.total, 130.5);
  assert.equal(claimedOrder.deliveryFeePaise, 3050);
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "cancelled");
  assert.equal(after.refundStatus, "completed");
  assert.equal(after.total, 130.5);
  assert.equal(after.deliveryFeePaise, 3050);
});
