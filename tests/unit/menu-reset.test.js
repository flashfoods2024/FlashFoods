import test, { before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";

import { User } from "../../models/User.js";
import { Shop } from "../../models/Shop.js";
import { MenuItem } from "../../models/MenuItem.js";
import { Order } from "../../models/Order.js";
import { Invoice } from "../../models/Invoice.js";
import { InvoiceCounter } from "../../models/InvoiceCounter.js";
import { InvoiceTemplate } from "../../models/InvoiceTemplate.js";
import { PickupSlotBooking } from "../../models/PickupSlotBooking.js";
import { FcmToken } from "../../models/FcmToken.js";
import { adminRouter } from "../../routes/admin.js";
import { csrfOriginProtection } from "../../middleware/csrfOriginProtection.js";
import { resetVendorMenu } from "../../utils/menu-reset.js";
import {
  discardSessionsForShop,
  getSession,
  removeSession,
  setSession,
} from "../../menu-import/store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");

let mongo;
let server;
let baseUrl;
let activeUser = null;
let lastFlash = null;
let targetVendor;
let otherVendor;
let student;
let admin;
let targetShop;
let otherShop;
let targetItems;
let otherItem;

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());

  const app = express();
  app.set("view engine", "ejs");
  app.set("views", VIEWS_DIR);
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(csrfOriginProtection);
  app.use(session({ secret: "menu-reset-test", resave: false, saveUninitialized: false }));
  app.use((req, res, next) => {
    lastFlash = null;
    if (activeUser) {
      req.session.userId = String(activeUser._id);
      req.user = activeUser;
    } else {
      delete req.session.userId;
      req.user = undefined;
    }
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
      ? { id: activeUser._id, role: activeUser.role, name: activeUser.name, phone: "" }
      : null;
    res.locals.vendorShop = null;
    res.locals.cartCount = 0;
    res.locals.flash = { success: [], error: [] };
    res.locals.env = { RAZORPAY_KEY_ID: undefined };
    res.locals.firebaseConfig = null;
    res.locals.appVersion = { version: "test", buildId: "test", buildTimestamp: null };
    res.locals.assetVersion = "test";
    next();
  });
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
    discardSessionsForShop("reset-target-shop"),
    discardSessionsForShop("reset-other-shop"),
    User.deleteMany({}),
    Shop.deleteMany({}),
    MenuItem.deleteMany({}),
    Order.deleteMany({}),
    Invoice.deleteMany({}),
    InvoiceCounter.deleteMany({}),
    InvoiceTemplate.deleteMany({}),
    PickupSlotBooking.deleteMany({}),
    FcmToken.deleteMany({}),
  ]);
  activeUser = null;
  lastFlash = null;

  targetShop = await Shop.create({
    name: "Target Canteen",
    slug: "reset-target-shop",
    isOpen: false,
    isActive: true,
    openingTime: "09:00",
    closingTime: "17:00",
    parcelChargeEnabled: true,
    parcelCharge: 12.5,
    pickupSlots: { enabled: true, startTime: "10:00", endTime: "16:00", durationMinutes: 30, capacity: 8 },
    discount: { enabled: true, percent: 15 },
    paymentGateway: "razorpay",
    paymentConfigured: true,
    paymentSettings: { razorpay: { keyId: "key_target", keySecret: "secret_target" } },
  });
  otherShop = await Shop.create({
    name: "Other Canteen",
    slug: "reset-other-shop",
    isOpen: true,
    isActive: true,
  });
  admin = await User.create({
    name: "Menu Admin",
    email: "menu-admin@flashfoods.test",
    passwordHash: "hash",
    role: "admin",
  });
  targetVendor = await User.create({
    name: "Target Vendor",
    email: "target-vendor@flashfoods.test",
    passwordHash: "vendor-hash",
    role: "vendor",
    shop: targetShop._id,
    phone: "9000000001",
    isActive: true,
  });
  otherVendor = await User.create({
    name: "Other Vendor",
    email: "other-vendor@flashfoods.test",
    passwordHash: "other-vendor-hash",
    role: "vendor",
    shop: otherShop._id,
    phone: "9000000002",
    isActive: true,
  });
  student = await User.create({
    name: "Menu Student",
    email: "menu-student@flashfoods.test",
    passwordHash: "student-hash",
    role: "student",
  });
  await Shop.updateOne({ _id: targetShop._id }, { $set: { vendor: targetVendor._id } });
  await Shop.updateOne({ _id: otherShop._id }, { $set: { vendor: otherVendor._id } });

  targetItems = await MenuItem.insertMany([
    {
      shop: targetShop._id,
      name: "Target Bowl",
      category: "Meals",
      description: "Target description",
      price: 120,
      image: "https://res.cloudinary.com/example/image/upload/target-bowl.jpg",
      variants: [{ label: "Regular", price: 120 }, { label: "Large", price: 160 }],
    },
    {
      shop: targetShop._id,
      name: "Target Drink",
      category: "Drinks",
      price: 40,
      variants: [{ label: "Regular", price: 40 }],
    },
  ]);
  [otherItem] = await MenuItem.create([
    {
      shop: otherShop._id,
      name: "Other Vendor Item",
      category: "Other",
      price: 55,
      variants: [{ label: "Regular", price: 55 }],
    },
  ]);
});

afterEach(async () => {
  activeUser = null;
  lastFlash = null;
});

async function request(pathname, { method = "GET", user = null, form, accept = "application/json", headers = {} } = {}) {
  activeUser = user;
  if (form !== undefined && method === "GET") method = "POST";
  const init = {
    method,
    redirect: "manual",
    headers: { Accept: accept, ...headers },
  };
  if (form !== undefined) {
    init.headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(form).toString();
  }
  return fetch(`${baseUrl}${pathname}`, init);
}

function resetPath(vendorId = targetVendor._id) {
  return `/admin/vendors/${vendorId}/menu/reset`;
}

test("admin menu page exposes Reset Menu, Import Menu, and Manage Menus controls", async () => {
  const response = await request(`/admin/vendors/${targetVendor._id}/menu`, {
    user: admin,
    accept: "text/html",
  });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /data-menu-reset-trigger/);
  assert.match(html, />Reset Menu</);
  assert.match(html, /Target Vendor/);
  assert.match(html, /Import Menu/);
  assert.match(html, /Back to Manage Menus/);
  assert.match(html, /Type <strong>RESET<\/strong> to confirm/);
  assert.match(html, /Existing orders, payments, invoices, refunds/);
});

test("existing Import Menu and Back to Manage Menus routes remain reachable", async () => {
  const importPage = await request(`/admin/vendors/${targetVendor._id}/menu/import`, {
    user: admin,
    accept: "text/html",
  });
  assert.equal(importPage.status, 200);
  assert.match(await importPage.text(), /Import Menu/);

  const manageMenus = await request("/admin/menus", {
    user: admin,
    accept: "text/html",
  });
  assert.equal(manageMenus.status, 200);
  assert.match(await manageMenus.text(), /Manage Menus/);
});

test("unauthenticated users cannot reset a menu", async () => {
  const response = await request(resetPath(), {
    form: { confirmation: "RESET" },
    accept: "text/html",
  });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/login");
  assert.equal(await MenuItem.countDocuments({ shop: targetShop._id }), 2);
});

test("non-admin users cannot reset a menu", async () => {
  for (const user of [student, targetVendor]) {
    const response = await request(resetPath(), {
      user,
      form: { confirmation: "RESET" },
      accept: "text/html",
    });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), "/");
  }
  assert.equal(await MenuItem.countDocuments({ shop: targetShop._id }), 2);
});

test("invalid and nonexistent vendor ids are rejected without deletion", async () => {
  const invalid = await request(resetPath("not-an-object-id"), {
    user: admin,
    form: { confirmation: "RESET" },
  });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { ok: false, message: "Invalid vendor id.", error: "Invalid vendor id." });

  const nonexistent = await request(resetPath(new mongoose.Types.ObjectId()), {
    user: admin,
    form: { confirmation: "RESET" },
    accept: "text/html",
  });
  assert.equal(nonexistent.status, 302);
  assert.equal(nonexistent.headers.get("location"), "/admin/menus");
  assert.equal(await MenuItem.countDocuments({ shop: targetShop._id }), 2);
});

test("reset requires the exact confirmation phrase and is not available through GET", async () => {
  for (const confirmation of [undefined, "reset", "RESET NOW"]) {
    const response = await request(resetPath(), {
      user: admin,
      form: confirmation === undefined ? {} : { confirmation },
    });
    assert.equal(response.status, 400);
    const body = await response.json();
    assert.equal(body.ok, false);
    assert.match(body.error, /Type RESET/);
  }

  const getResponse = await request(resetPath(), { user: admin });
  assert.equal(getResponse.status, 404);
  assert.equal(await MenuItem.countDocuments({ shop: targetShop._id }), 2);
});

test("foreign origins are rejected by the existing CSRF protection", async () => {
  const response = await request(resetPath(), {
    user: admin,
    form: { confirmation: "RESET" },
    headers: { Origin: "https://attacker.example" },
  });
  assert.equal(response.status, 403);
  assert.equal(await MenuItem.countDocuments({ shop: targetShop._id }), 2);
});

test("authorized reset deletes only the selected menu and preserves unrelated data", async () => {
  const order = await Order.create({
    customer: student._id,
    shop: targetShop._id,
    items: [{ menuItem: targetItems[0]._id, name: "Target Bowl", price: 120, quantity: 1 }],
    total: 132.5,
    orderType: "parcel",
    parcelCharge: 12.5,
    status: "completed",
    pickupOtp: "123456",
    paymentNote: "captured",
    transactionId: "transaction-target",
    amountChargedPaise: 13250,
  });
  const invoice = await Invoice.create({
    order: order._id,
    shop: targetShop._id,
    customer: student._id,
    number: "INV-TARGET-001",
    snapshot: { total: 132.5 },
    storageKey: "invoices/target/invoice.pdf",
    outputSha256: "target-output-sha",
    byteSize: 100,
    pageCount: 1,
  });
  const invoiceCounter = await InvoiceCounter.create({ shop: targetShop._id, seq: 42 });
  const invoiceTemplate = await InvoiceTemplate.create({ shop: targetShop._id, nextVersion: 7, versions: [] });
  const slotBooking = await PickupSlotBooking.create({
    shop: targetShop._id,
    slotStart: new Date("2026-11-03T10:00:00.000Z"),
    booked: 2,
  });
  const fcmToken = await FcmToken.create({
    vendorId: targetVendor._id,
    token: "target-device-token",
    deviceInfo: "test-device",
  });
  const vendorBefore = await User.findById(targetVendor._id).lean();
  const studentBefore = await User.findById(student._id).lean();
  const shopBefore = await Shop.findById(targetShop._id).lean();
  const orderBefore = await Order.findById(order._id).lean();
  const invoiceBefore = await Invoice.findById(invoice._id).lean();
  const counterBefore = await InvoiceCounter.findById(invoiceCounter._id).lean();
  const templateBefore = await InvoiceTemplate.findById(invoiceTemplate._id).lean();
  const slotBefore = await PickupSlotBooking.findById(slotBooking._id).lean();
  const tokenBefore = await FcmToken.findById(fcmToken._id).lean();

  const targetSessionId = "menu-reset-target-session";
  const otherSessionId = "menu-reset-other-session";
  setSession(targetSessionId, { shopId: String(targetShop._id), vendorId: String(targetVendor._id), parsed: [] });
  setSession(otherSessionId, { shopId: String(otherShop._id), vendorId: String(otherVendor._id), parsed: [] });

  const response = await request(resetPath(), {
    user: admin,
    form: { confirmation: "RESET" },
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.details.deletedMenuItems, 2);
  assert.equal(body.details.discardedImports, 1);

  assert.equal(await MenuItem.countDocuments({ shop: targetShop._id }), 0);
  assert.equal(await MenuItem.countDocuments({ shop: otherShop._id }), 1);
  assert.ok(await MenuItem.exists({ _id: otherItem._id }));
  assert.equal(getSession(targetSessionId), null);
  assert.ok(getSession(otherSessionId));
  removeSession(otherSessionId);

  assert.deepEqual(await User.findById(targetVendor._id).lean(), vendorBefore);
  assert.deepEqual(await User.findById(student._id).lean(), studentBefore);
  assert.deepEqual(await Shop.findById(targetShop._id).lean(), shopBefore);
  assert.deepEqual(await Order.findById(order._id).lean(), orderBefore);
  assert.deepEqual(await Invoice.findById(invoice._id).lean(), invoiceBefore);
  assert.deepEqual(await InvoiceCounter.findById(invoiceCounter._id).lean(), counterBefore);
  assert.deepEqual(await InvoiceTemplate.findById(invoiceTemplate._id).lean(), templateBefore);
  assert.deepEqual(await PickupSlotBooking.findById(slotBooking._id).lean(), slotBefore);
  assert.deepEqual(await FcmToken.findById(fcmToken._id).lean(), tokenBefore);
});

test("empty and repeated resets are successful and idempotent", async () => {
  const first = await request(resetPath(), { user: admin, form: { confirmation: "RESET" } });
  assert.equal(first.status, 200);
  assert.equal((await first.json()).details.deletedMenuItems, 2);

  const second = await request(resetPath(), { user: admin, form: { confirmation: "RESET" } });
  assert.equal(second.status, 200);
  const body = await second.json();
  assert.equal(body.ok, true);
  assert.equal(body.details.deletedMenuItems, 0);
  assert.equal(await MenuItem.countDocuments({ shop: targetShop._id }), 0);
});

test("a database failure returns a generic error and leaves menu data and staged imports intact", async () => {
  const sessionId = "menu-reset-failure-session";
  setSession(sessionId, { shopId: String(targetShop._id), vendorId: String(targetVendor._id), parsed: [] });
  const originalDeleteMany = MenuItem.deleteMany;
  MenuItem.deleteMany = async () => {
    throw new Error("simulated database failure");
  };

  try {
    const response = await request(resetPath(), {
      user: admin,
      form: { confirmation: "RESET" },
    });
    assert.equal(response.status, 500);
    const body = await response.json();
    assert.deepEqual(body, {
      ok: false,
      message: "The menu could not be reset. Please try again.",
      error: "The menu could not be reset. Please try again.",
    });
  } finally {
    MenuItem.deleteMany = originalDeleteMany;
  }

  assert.equal(await MenuItem.countDocuments({ shop: targetShop._id }), 2);
  assert.ok(getSession(sessionId));
  removeSession(sessionId);
});

test("the reset utility rejects an invalid shop before touching menu data", async () => {
  const result = await resetVendorMenu({ shopId: "invalid" });
  assert.deepEqual(result, { ok: false, reason: "invalid_shop" });
  assert.equal(await MenuItem.countDocuments({ shop: targetShop._id }), 2);
});
