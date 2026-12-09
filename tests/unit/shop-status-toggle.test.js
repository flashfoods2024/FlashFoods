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
let shopA;
let shopB;
let vendorA;
let vendorB;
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
      ? {
          id: activeUser._id,
          role: activeUser.role,
          name: activeUser.name,
          phone: activeUser.phone || "",
          createdAt: activeUser.createdAt,
        }
      : null;
    res.locals.vendorShop =
      activeUser && activeUser.role === "vendor" ? { name: "nav shop", slug: "nav-shop" } : null;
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
  await Promise.all([Shop.deleteMany({}), User.deleteMany({}), Order.deleteMany({})]);
  activeUser = null;
  currentUserId = null;

  shopA = await Shop.create({ name: "Alpha Canteen", slug: "alpha-canteen", isOpen: false });
  shopB = await Shop.create({ name: "Beta Canteen", slug: "beta-canteen", isOpen: true });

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
    phone: "9000000003",
  });
});

async function request(pathname, { method = "GET", user = null, body, form } = {}) {
  activeUser = user;
  currentUserId = user ? user._id : null;
  const init = {
    method,
    redirect: "manual",
    headers: { Accept: "text/html" },
  };
  if (form !== undefined) {
    init.headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(form).toString();
  } else if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.headers.Accept = "application/json";
    init.body = JSON.stringify(body);
  }
  return fetch(`${baseUrl}${pathname}`, init);
}

async function makeOrder(status) {
  return Order.create({
    customer: student._id,
    shop: shopA._id,
    items: [{ name: "Meal", price: 100, quantity: 1 }],
    total: 100,
    pickupOtp: "654321",
    status,
    pickupTime: new Date(Date.now() + 60 * 60 * 1000),
  });
}

test("a closed shop renders one red SHOP IS CLOSED control", async () => {
  const res = await request("/vendor/orders/pending", { user: vendorA });
  assert.equal(res.status, 200);
  const html = await res.text();

  assert.equal(html.split("data-shop-status-toggle").length - 1, 1);
  assert.ok(html.includes("SHOP IS CLOSED"));
  assert.ok(html.includes("Manual availability is off"));
  assert.ok(html.includes("shop-status__button--closed"));
  assert.ok(html.includes('data-shop-open="false"'));
  assert.ok(!html.includes("SHOP IS OPEN"));
  assert.ok(!html.includes("Currently accepting orders"));
});

test("an open shop renders one green SHOP IS OPEN control", async () => {
  await Shop.updateOne({ _id: shopA._id }, { $set: { isOpen: true } });

  const res = await request("/vendor/orders/pending", { user: vendorA });
  assert.equal(res.status, 200);
  const html = await res.text();

  assert.equal(html.split("data-shop-status-toggle").length - 1, 1);
  assert.ok(html.includes("SHOP IS OPEN"));
  assert.ok(html.includes("Currently accepting orders"));
  assert.ok(html.includes("shop-status__button--open"));
  assert.ok(html.includes('data-shop-open="true"'));
  assert.ok(!html.includes("SHOP IS CLOSED"));
  assert.ok(!html.includes("Manual availability is off"));
});

test("JSON toggle persists the requested state without a redirect", async () => {
  const closed = await request("/vendor/shop/toggle", {
    method: "POST",
    user: vendorA,
    body: { isOpen: true },
  });
  assert.equal(closed.status, 200);
  assert.equal(closed.headers.get("location"), null);
  const openedStatus = await closed.json();
  assert.equal(openedStatus.success, true);
  assert.equal(openedStatus.isOpen, true, "isOpen remains the persisted manual preference");
  assert.equal(openedStatus.isActive, true);
  assert.equal(openedStatus.available, true);
  assert.equal(openedStatus.label, "Open");
  assert.equal(openedStatus.reason, "open");
  assert.equal((await Shop.findById(shopA._id).lean()).isOpen, true);

  const opened = await request("/vendor/shop/toggle", {
    method: "POST",
    user: vendorA,
    body: { isOpen: false },
  });
  assert.equal(opened.status, 200);
  assert.equal((await opened.json()).isOpen, false);
  assert.equal((await Shop.findById(shopA._id).lean()).isOpen, false);
});

test("manual toggle stamps the override day so it can expire at midnight", async () => {
  assert.equal((await Shop.findById(shopA._id).lean()).manualOverrideAt ?? null, null);

  const res = await request("/vendor/shop/toggle", {
    method: "POST",
    user: vendorA,
    body: { isOpen: true },
  });
  assert.equal(res.status, 200);
  const stored = await Shop.findById(shopA._id).lean();
  assert.equal(stored.isOpen, true);
  assert.ok(stored.manualOverrideAt instanceof Date, "toggle stamps the override day");

  const repeat = await request("/vendor/shop/toggle", {
    method: "POST",
    user: vendorA,
    body: { isOpen: true },
  });
  assert.equal(repeat.status, 200);
  assert.deepEqual(
    (await Shop.findById(shopA._id).lean()).manualOverrideAt,
    stored.manualOverrideAt,
    "repeating the same state does not restamp",
  );
});

test("repeating the same desired state is idempotent", async () => {
  for (let i = 0; i < 3; i += 1) {
    const res = await request("/vendor/shop/toggle", {
      method: "POST",
      user: vendorA,
      body: { isOpen: false },
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).isOpen, false);
  }
  assert.equal((await Shop.findById(shopA._id).lean()).isOpen, false);
});

test("the existing Manage Menu form still flips and redirects", async () => {
  const res = await request("/vendor/shop/toggle", {
    method: "POST",
    user: vendorA,
    form: {},
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/vendor/menu");
  assert.equal((await Shop.findById(shopA._id).lean()).isOpen, true);
});

test("an invalid desired state is rejected without writing", async () => {
  const res = await request("/vendor/shop/toggle", {
    method: "POST",
    user: vendorA,
    body: { isOpen: "maybe" },
  });
  assert.equal(res.status, 400);
  assert.equal((await Shop.findById(shopA._id).lean()).isOpen, false);
});

test("an admin-disabled shop cannot be opened", async () => {
  await Shop.updateOne({ _id: shopA._id }, { $set: { isActive: false } });

  const res = await request("/vendor/shop/toggle", {
    method: "POST",
    user: vendorA,
    body: { isOpen: true },
  });
  assert.equal(res.status, 403);
  assert.equal((await Shop.findById(shopA._id).lean()).isOpen, false);
});

test("a vendor can only change their own shop", async () => {
  await Shop.updateOne({ _id: shopA._id }, { $set: { isOpen: true } });

  const res = await request("/vendor/shop/toggle", {
    method: "POST",
    user: vendorB,
    body: { isOpen: false },
  });
  assert.equal(res.status, 200);
  assert.equal((await Shop.findById(shopB._id).lean()).isOpen, false);
  assert.equal((await Shop.findById(shopA._id).lean()).isOpen, true);
});

test("a student cannot toggle a shop", async () => {
  await Shop.updateOne({ _id: shopA._id }, { $set: { isOpen: true } });

  const res = await request("/vendor/shop/toggle", {
    method: "POST",
    user: student,
    body: { isOpen: false },
  });
  assert.equal(res.status, 302);
  assert.equal((await Shop.findById(shopA._id).lean()).isOpen, true);
});

test("closing the shop leaves existing orders untouched", async () => {
  const statuses = ["paid", "accepted", "ready_for_pickup", "completed", "cancelled"];
  const orders = await Promise.all(statuses.map((status) => makeOrder(status)));

  const res = await request("/vendor/shop/toggle", {
    method: "POST",
    user: vendorA,
    body: { isOpen: false },
  });
  assert.equal(res.status, 200);

  for (const order of orders) {
    const stored = await Order.findById(order._id).lean();
    assert.equal(stored.status, order.status);
  }
});
