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
import { ordersRouter } from "../../routes/orders.js";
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
let shop;
let vendor;
let student;
let activeUser = null;
let currentUserId = null;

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
    req.flash = () => [];
    next();
  });
  app.use((req, res, next) => {
    res.locals.currentPath = req.path;
    res.locals.currentUser = activeUser
      ? { id: activeUser._id, role: activeUser.role, name: activeUser.name, phone: activeUser.phone || "", createdAt: activeUser.createdAt }
      : null;
    res.locals.vendorShop = null;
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
  activeUser = null;
  currentUserId = null;

  shop = await Shop.create({
    name: "Delivery Canteen",
    slug: "delivery-customer-view",
    deliveryEnabled: true,
    deliveryFeePaise: 3050,
  });
  vendor = await User.create({
    name: "Vendor",
    email: "vendor.customer-view@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    phone: "9000000301",
    shop: shop._id,
  });
  student = await User.create({
    name: "Student One",
    email: "student.customer-view@flashfoods.test",
    passwordHash: "hash",
    role: "student",
    phone: "9876543210",
  });
  await Shop.updateOne({ _id: shop._id }, { $set: { vendor: vendor._id } });
});

async function makeOrder(overrides = {}) {
  return Order.create({
    customer: student._id,
    shop: shop._id,
    items: [{ name: "Meal", price: 100, quantity: 2 }],
    total: 230.5,
    pickupOtp: "654321",
    status: "paid",
    paymentNote: "mock",
    amountChargedPaise: 23050,
    ...overrides,
  });
}

async function getOrderPage(orderId) {
  activeUser = student;
  currentUserId = student._id;
  return fetch(`${baseUrl}/orders/${orderId}`, {
    redirect: "manual",
    headers: { Accept: "text/html" },
  });
}

test("student order page shows Out for Delivery for an out_for_delivery delivery order", async () => {
  const order = await makeOrder({
    status: "out_for_delivery",
    fulfillmentType: "delivery",
    deliveryFeePaise: 3050,
    deliveryAddress: {
      lat: 28.6139,
      lng: 77.209,
      landmark: "Hostel B, Room 12",
      source: "pin",
    },
  });

  const res = await getOrderPage(order._id);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes("Out for Delivery"));
  assert.ok(html.includes("Your order is out for delivery."));
  assert.ok(html.includes("Delivery code"));
  assert.ok(html.includes("654321"));
  assert.ok(html.includes("Hostel B, Room 12"));
});

test("pickup order page keeps Ready for pickup and does not show Out for Delivery", async () => {
  const order = await makeOrder({
    status: "ready_for_pickup",
    fulfillmentType: "pickup",
    deliveryFeePaise: 0,
    total: 200,
    amountChargedPaise: 20000,
  });

  const res = await getOrderPage(order._id);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes("Ready for pickup"));
  assert.ok(html.includes("Pickup code"));
  assert.ok(!html.includes("Out for Delivery"));
  assert.ok(!html.includes("Your order is out for delivery."));
});
