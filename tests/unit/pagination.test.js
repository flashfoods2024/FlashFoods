import "./helpers/notification-modal-test-setup.js";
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
import { vendorRouter } from "../../routes/vendor.js";
import { adminRouter } from "../../routes/admin.js";
import { buildPagination, parsePage } from "../../utils/pagination.js";
import {
  formatLocalDateTime,
  formatPickupTime,
  getPickupUrgency,
} from "../../utils/time.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..", "..");

let mongo;
let server;
let baseUrl;
let shop;
let shopB;
let student;
let vendor;
let admin;
let roleByQuery = {};

before(async () => {
  mongo = await MongoMemoryServer.create();
  const uri = mongo.getUri();
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\/?$/);
  assert.notEqual(uri, process.env.MONGODB_URI || "");
  assert.notEqual(uri, process.env.MONGO_URI || "");
  await mongoose.connect(uri);

  const app = express();
  app.set("view engine", "ejs");
  app.set("views", path.join(ROOT, "views"));
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(session({ secret: "pagination-test", resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => {
    const user = roleByQuery[req.query.as];
    if (user) req.session.userId = String(user._id);
    req.flash = () => [];
    next();
  });
  app.use((req, res, next) => {
    const role = req.query.as;
    const user = roleByQuery[role];
    res.locals.currentPath = req.path;
    res.locals.currentUser = user
      ? { id: user._id, role: user.role, name: user.name, phone: user.phone || "" }
      : null;
    res.locals.vendorShop =
      user && user.role === "vendor"
        ? { _id: user.shop, name: "Canteen A", slug: "canteen-a" }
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
  app.use(ordersRouter);
  app.use(vendorRouter);
  app.use("/admin", adminRouter);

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
    Order.deleteMany({}),
  ]);
  shop = await Shop.create({ name: "Canteen A", slug: "canteen-a" });
  shopB = await Shop.create({ name: "Canteen B", slug: "canteen-b" });
  student = await User.create({
    name: "Student One",
    email: "student@flashfoods.test",
    passwordHash: "hash",
    role: "student",
    phone: "9000000001",
  });
  vendor = await User.create({
    name: "Vendor One",
    email: "vendor@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    phone: "9000000002",
    shop: shop._id,
  });
  admin = await User.create({
    name: "Admin One",
    email: "admin@flashfoods.test",
    passwordHash: "hash",
    role: "admin",
  });
  roleByQuery = { student, vendor, admin };
});

function baseOrder(overrides = {}) {
  return {
    customer: student._id,
    shop: shop._id,
    items: [{ name: "Tea", price: 20, quantity: 1 }],
    total: 20,
    pickupOtp: "123456",
    status: "completed",
    ...overrides,
  };
}

async function seedOrders(count, make = {}) {
  const base = Date.UTC(2026, 0, 1, 0, 0, 0);
  const docs = [];
  for (let i = 0; i < count; i++) {
    docs.push(
      baseOrder({
        pickupOtp: String(100000 + i),
        ...make,
        createdAt: new Date(base + i * 60_000),
      }),
    );
  }
  return Order.insertMany(docs);
}

test("parsePage and buildPagination clamp invalid pages and preserve query params", () => {
  assert.equal(parsePage(undefined), 1);
  assert.equal(parsePage("2"), 2);
  assert.equal(parsePage("0"), 1);
  assert.equal(parsePage("-3"), 1);
  assert.equal(parsePage("abc"), 1);
  assert.equal(parsePage("2.5"), 1);

  const pages = buildPagination(45, "2", { filter: "completed", q: "asha" }, "/admin/orders");
  assert.equal(pages.page, 2);
  assert.equal(pages.totalPages, 3);
  assert.equal(pages.skip, 20);
  assert.equal(pages.total, 45);
  assert.equal(pages.prevHref, "/admin/orders?filter=completed&q=asha&page=1");
  assert.equal(pages.nextHref, "/admin/orders?filter=completed&q=asha&page=3");

  const clamped = buildPagination(45, "99", {}, "/orders");
  assert.equal(clamped.page, 3);
  assert.equal(clamped.skip, 40);
  assert.equal(clamped.hasNext, false);
});

test("student /orders defaults to page 1 with top 20 and paginates the rest", async () => {
  await seedOrders(25);
  await Order.create(
    baseOrder({
      customer: student._id,
      pickupOtp: "999999",
      status: "pending_payment",
      createdAt: new Date(Date.UTC(2026, 0, 2)),
    }),
  );

  const page1 = await (await fetch(`${baseUrl}/orders?as=student`)).text();
  assert.equal((page1.match(/class="card order-list__item/g) || []).length, 20);
  assert.ok(page1.includes("Page 1 / 2"));
  assert.ok(page1.includes("total 25 orders"));
  assert.match(page1, /href="[^"]*page=2[^"]*"[^>]*>Next</);
  // Newest order is on page 1, oldest is on page 2.
  assert.ok(page1.includes(">100024<"));
  assert.equal(page1.includes(">100000<"), false);

  const page2 = await (await fetch(`${baseUrl}/orders?as=student&page=2`)).text();
  assert.equal((page2.match(/class="card order-list__item/g) || []).length, 5);
  assert.ok(page2.includes("Page 2 / 2"));
  assert.ok(page2.includes(">100000<"));
  assert.equal(page2.includes(">100024<"), false);

  const invalid = await (await fetch(`${baseUrl}/orders?as=student&page=abc`)).text();
  assert.equal((invalid.match(/class="card order-list__item/g) || []).length, 20);
  assert.ok(invalid.includes("Page 1 / 2"));

  const tooHigh = await (await fetch(`${baseUrl}/orders?as=student&page=999`)).text();
  assert.equal((tooHigh.match(/class="card order-list__item/g) || []).length, 5);
  assert.ok(tooHigh.includes("Page 2 / 2"));
});

test("vendor /vendor/orders/completed paginates only the vendor shop and preserves counts", async () => {
  await seedOrders(24, { status: "completed" });
  await seedOrders(2, {
    status: "cancelled",
    cancellationActor: "vendor",
  });
  await Order.create(baseOrder({ shop: shopB._id, status: "completed", pickupOtp: "777777" }));

  const page1 = await (
    await fetch(`${baseUrl}/vendor/orders/completed?as=vendor`)
  ).text();
  assert.equal((page1.match(/class="card vendor-order-card/g) || []).length, 20);
  assert.ok(page1.includes("Page 1 / 2"));
  assert.ok(page1.includes("total 26 orders"));
  assert.match(page1, /data-order-count="all">26</);
  assert.match(page1, /data-order-count="completed">24</);
  assert.match(page1, /data-order-count="cancelled">2</);
  assert.equal(page1.includes("777777"), false);
  assert.match(page1, /href="[^"]*page=2[^"]*"[^>]*>Next</);

  const page2 = await (
    await fetch(`${baseUrl}/vendor/orders/completed?as=vendor&page=2`)
  ).text();
  assert.equal((page2.match(/class="card vendor-order-card/g) || []).length, 6);
  assert.ok(page2.includes("Page 2 / 2"));
  assert.equal(page2.includes("777777"), false);

  const invalid = await (
    await fetch(`${baseUrl}/vendor/orders/completed?as=vendor&page=nope`)
  ).text();
  assert.equal((invalid.match(/class="card vendor-order-card/g) || []).length, 20);
  assert.ok(invalid.includes("Page 1 / 2"));
});

test("admin /admin/orders paginates, preserves filter/search and shows total indicator", async () => {
  await seedOrders(25, { status: "completed" });
  await Order.create(baseOrder({ status: "paid", pickupOtp: "888888" }));

  const page1 = await (await fetch(`${baseUrl}/admin/orders?as=admin`)).text();
  assert.equal((page1.match(/href="\/admin\/orders\/[a-f0-9]{24}"/g) || []).length, 20);
  assert.ok(page1.includes("Page 1 / 2"));
  assert.ok(page1.includes("total 26 orders"));
  assert.match(page1, /href="[^"]*page=2[^"]*"[^>]*>Next</);

  const page2 = await (
    await fetch(`${baseUrl}/admin/orders?as=admin&page=2`)
  ).text();
  assert.equal((page2.match(/href="\/admin\/orders\/[a-f0-9]{24}"/g) || []).length, 6);
  assert.ok(page2.includes("Page 2 / 2"));

  const filtered = await (
    await fetch(`${baseUrl}/admin/orders?as=admin&filter=completed`)
  ).text();
  assert.equal((filtered.match(/href="\/admin\/orders\/[a-f0-9]{24}"/g) || []).length, 20);
  assert.ok(filtered.includes("total 25 orders"));
  assert.match(filtered, /href="\/admin\/orders\?as=admin&amp;filter=completed&amp;page=2"/);

  const invalid = await (
    await fetch(`${baseUrl}/admin/orders?as=admin&page=-2`)
  ).text();
  assert.equal((invalid.match(/href="\/admin\/orders\/[a-f0-9]{24}"/g) || []).length, 20);
  assert.ok(invalid.includes("Page 1 / 2"));
});
