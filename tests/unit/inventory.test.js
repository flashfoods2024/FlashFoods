import test, { before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { chromium } from "@playwright/test";

import { User } from "../../models/User.js";
import { Shop } from "../../models/Shop.js";
import { MenuItem } from "../../models/MenuItem.js";
import { Order } from "../../models/Order.js";
import { shopsRouter } from "../../routes/shops.js";
import { cartRouter } from "../../routes/cart.js";
import { ordersRouter } from "../../routes/orders.js";
import { menuRouter } from "../../routes/menu.js";
import { vendorRouter } from "../../routes/vendor.js";
import {
  InventoryError,
  PENDING_PAYMENT_TTL_MS,
  completeOrderWithInventory,
  cancelPendingPaymentOrder,
  confirmOrderWithInventory,
  createOrderWithInventory,
  decorateMenuItem,
  expireStalePendingPaymentOrders,
  parseInventoryQuantity,
  updateMenuItemInventory,
} from "../../utils/inventory.js";
import { initSocket } from "../../socket/index.js";
import { adjustOrderPaid } from "../../utils/order-adjust.js";
import { cancelOrderPaid } from "../../utils/order-cancel.js";
import { resetVendorMenu } from "../../utils/menu-reset.js";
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
let activeUser = null;
let seedCart = null;
let lastFlash = null;
let vendor;
let otherVendor;
let student;
let shop;
let otherShop;
let item;
let otherItem;

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());

  const app = express();
  app.set("view engine", "ejs");
  app.set("views", VIEWS_DIR);
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(express.static(path.join(__dirname, "..", "..", "public")));
  app.use(session({ secret: "inventory-test", resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => {
    if (activeUser) {
      req.session.userId = String(activeUser._id);
      req.user = activeUser;
    } else {
      delete req.session.userId;
      req.user = undefined;
    }
    if (seedCart) req.session.cart = JSON.parse(JSON.stringify(seedCart));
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
      ? { id: activeUser._id, role: activeUser.role, name: activeUser.name, phone: activeUser.phone || "" }
      : null;
    res.locals.vendorShop = activeUser?.role === "vendor" ? { name: shop?.name || "Shop", slug: shop?.slug || "testing" } : null;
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

  app.use(shopsRouter);
  app.use(cartRouter);
  app.use(ordersRouter);
  app.use(menuRouter);
  app.use(vendorRouter);

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  initSocket(server);
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([User.deleteMany({}), Shop.deleteMany({}), MenuItem.deleteMany({}), Order.deleteMany({})]);
  activeUser = null;
  seedCart = null;
  lastFlash = null;

  shop = await Shop.create({ name: "Inventory Canteen", slug: "testing", isOpen: true, isActive: true });
  otherShop = await Shop.create({ name: "Other Canteen", slug: "other-canteen", isOpen: true, isActive: true });
  vendor = await User.create({
    name: "Inventory Vendor",
    email: "inventory-vendor@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: shop._id,
  });
  otherVendor = await User.create({
    name: "Other Vendor",
    email: "other-vendor@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: otherShop._id,
  });
  student = await User.create({
    name: "Inventory Student",
    email: "inventory-student@flashfoods.test",
    passwordHash: "hash",
    role: "student",
  });
  await Shop.updateOne({ _id: shop._id }, { $set: { vendor: vendor._id } });
  await Shop.updateOne({ _id: otherShop._id }, { $set: { vendor: otherVendor._id } });

  item = await MenuItem.create({
    shop: shop._id,
    name: "Badam Milk",
    price: 40,
    available: true,
    variants: [{ label: "Regular", price: 40 }],
  });
  otherItem = await MenuItem.create({
    shop: otherShop._id,
    name: "Other Vendor Item",
    price: 20,
    available: true,
    variants: [{ label: "Regular", price: 20 }],
  });
});

afterEach(() => {
  activeUser = null;
  seedCart = null;
  lastFlash = null;
});

async function request(pathname, { method = "GET", user = null, body, form, accept = "text/html,application/json" } = {}) {
  activeUser = user;
  const init = { method, redirect: "manual", headers: { Accept: accept } };
  if (form !== undefined) {
    init.headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(form).toString();
  } else if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return fetch(`${baseUrl}${pathname}`, init);
}

function orderData(menuItem, quantity = 1, overrides = {}) {
  return {
    customer: student._id,
    shop: shop._id,
    items: [{ menuItem: menuItem._id, name: menuItem.name, price: menuItem.price, quantity }],
    total: menuItem.price * quantity,
    pickupOtp: "123456",
    status: "paid",
    paymentNote: "mock",
    transactionId: "mock",
    amountChargedPaise: menuItem.price * quantity * 100,
    ...overrides,
  };
}

async function createPendingOrder(menuItem = item, quantity = 1, overrides = {}) {
  return createOrderWithInventory({
    shopId: shop._id,
    orderData: orderData(menuItem, quantity, {
      status: "pending_payment",
      paymentNote: "pending",
      ...overrides,
    }),
  });
}

test("inventory quantity validation rejects unsafe numeric values", () => {
  for (const value of ["-1", "1.5", "1e3", "NaN", "Infinity", "1,000", 1.5, Infinity]) {
    assert.equal(parseInventoryQuantity(value).ok, false, `expected rejection for ${value}`);
  }
  assert.deepEqual(parseInventoryQuantity("0"), { ok: true, value: 0 });
  assert.deepEqual(parseInventoryQuantity("50"), { ok: true, value: 50 });
  assert.equal(parseInventoryQuantity(undefined, { required: true }).ok, false);
});

test("vendor inventory endpoint is authorized, validates input and persists initial stock", async () => {
  const studentResponse = await request(`/vendor/menu/${item._id}/inventory`, {
    method: "PATCH",
    user: student,
    body: { enabled: true, quantity: 50 },
    accept: "application/json",
  });
  assert.equal(studentResponse.status, 302);
  assert.equal(studentResponse.headers.get("location"), "/");

  const invalid = await request(`/vendor/menu/${item._id}/inventory`, {
    method: "PATCH",
    user: vendor,
    body: { enabled: true, quantity: "1.5" },
    accept: "application/json",
  });
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /whole number/i);

  const saved = await request(`/vendor/menu/${item._id}/inventory`, {
    method: "PATCH",
    user: vendor,
    body: { enabled: true, quantity: 50 },
    accept: "application/json",
  });
  assert.equal(saved.status, 200);
  const payload = await saved.json();
  assert.equal(payload.item.inventory.enabled, true);
  assert.equal(payload.item.inventory.quantity, 50);

  const stored = await MenuItem.findById(item._id).lean();
  assert.equal(stored.inventoryEnabled, true);
  assert.equal(stored.inventoryStock, 50);
  assert.equal(stored.inventoryReserved, 0);
  assert.equal(stored.available, true);
});

test("vendor UI exposes inventory controls and student UI exposes out-of-stock state", async () => {
  const vendorPage = await request("/vendor/menu", { user: vendor, accept: "text/html" });
  assert.equal(vendorPage.status, 200);
  const vendorHtml = await vendorPage.text();
  assert.match(vendorHtml, /data-inventory-enabled/);
  assert.match(vendorHtml, /data-inventory-quantity/);
  assert.match(vendorHtml, /Track inventory/);

  await updateMenuItemInventory({ shopId: shop._id, itemId: item._id, enabled: true, quantity: 0 });
  const studentPage = await request(`/shops/${shop.slug}`, { user: student, accept: "text/html" });
  assert.equal(studentPage.status, 200);
  const studentHtml = await studentPage.text();
  assert.match(studentHtml, /Out of Stock/);
  assert.doesNotMatch(studentHtml, new RegExp(`/cart/add[\\s\\S]*${item._id}`));
});

test("disabled inventory preserves unlimited ordering behavior", async () => {
  seedCart = {
    shopId: String(shop._id),
    items: [{ menuItemId: String(item._id), quantity: 99, variantId: 0, variantName: "Regular" }],
  };
  const response = await request("/orders/checkout", {
    method: "POST",
    user: student,
    form: { orderType: "dinein" },
  });
  assert.equal(response.status, 302);
  const order = await Order.findOne({ shop: shop._id }).lean();
  const stored = await MenuItem.findById(item._id).lean();
  assert.equal(order.inventoryReservation, undefined);
  assert.equal(stored.inventoryEnabled, false);
  assert.equal(stored.inventoryReserved, 0);
});

test("confirmed checkout deducts direct stock exactly once", async () => {
  await updateMenuItemInventory({ shopId: shop._id, itemId: item._id, enabled: true, quantity: 5 });
  seedCart = {
    shopId: String(shop._id),
    items: [{ menuItemId: String(item._id), quantity: 2, variantId: 0, variantName: "Regular" }],
  };
  const response = await request("/orders/checkout", {
    method: "POST",
    user: student,
    form: { orderType: "dinein" },
  });
  assert.equal(response.status, 302);

  const order = await Order.findOne({ shop: shop._id }).lean();
  const stored = await MenuItem.findById(item._id).lean();
  assert.equal(order.status, "paid");
  assert.equal(order.inventoryReservation, undefined);
  assert.equal(order.inventoryDeduction.status, "deducted");
  assert.equal(order.inventoryDeduction.items[0].quantity, 2);
  assert.equal(stored.inventoryStock, 3);
  assert.equal(stored.inventoryReserved, 0);
  assert.equal(decorateMenuItem(stored).inventory.quantity, 3);
});

test("legacy reservation metadata never reduces configured stock", async () => {
  await MenuItem.updateOne(
    { _id: item._id },
    { $set: { inventoryEnabled: true, inventoryStock: 2, inventoryReserved: 2, available: false, manualAvailable: null } },
  );
  const stored = await MenuItem.findById(item._id).lean();
  assert.equal(decorateMenuItem(stored).inventory.quantity, 2);
  assert.equal(decorateMenuItem(stored).available, true);
  assert.equal(decorateMenuItem(stored).outOfStock, false);
});

test("stock can be set below a historical reserved counter", async () => {
  await updateMenuItemInventory({ shopId: shop._id, itemId: item._id, enabled: true, quantity: 5 });
  await MenuItem.updateOne({ _id: item._id }, { $set: { inventoryReserved: 4 } });
  const lowered = await updateMenuItemInventory({ shopId: shop._id, itemId: item._id, enabled: true, quantity: 1 });
  assert.equal(lowered.inventory.physicalQuantity, 1);
  assert.equal(lowered.inventory.quantity, 1);
  assert.equal(lowered.inventory.reservedQuantity, 4);

  const disabled = await updateMenuItemInventory({
    shopId: shop._id,
    itemId: item._id,
    enabled: false,
  });
  assert.equal(disabled.inventory.enabled, false);
  assert.equal(disabled.inventory.reservedQuantity, 4);
  assert.equal(disabled.available, true);

  const storedWhileDisabled = await MenuItem.findById(item._id).lean();
   assert.equal(storedWhileDisabled.inventoryStock, 1);
   assert.equal(storedWhileDisabled.inventoryReserved, 4);
});

test("two concurrent confirmations cannot oversell the last unit", async () => {
  await updateMenuItemInventory({ shopId: shop._id, itemId: item._id, enabled: true, quantity: 1 });
  const first = await createPendingOrder(item, 1);
  const second = await createPendingOrder(item, 1);
  const results = await Promise.allSettled([
    confirmOrderWithInventory({ orderId: first._id, shopId: shop._id, orderUpdate: { paymentNote: "mock" } }),
    confirmOrderWithInventory({ orderId: second._id, shopId: shop._id, orderUpdate: { paymentNote: "mock" } }),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);
  const failure = results.find((result) => result.status === "rejected");
  assert.equal(failure.reason instanceof InventoryError, true);
   assert.equal(failure.reason.code, "INVENTORY_UNAVAILABLE");

   const stored = await MenuItem.findById(item._id).lean();
   assert.equal(stored.inventoryStock, 0);
   assert.equal(stored.inventoryReserved, 0);
   assert.equal(await Order.countDocuments({ shop: shop._id }), 2);
 });

test("replayed confirmation does not deduct stock twice", async () => {
  await updateMenuItemInventory({ shopId: shop._id, itemId: item._id, enabled: true, quantity: 3 });
  const pending = await createPendingOrder(item, 2, { paymentNote: "mock" });
  const first = await confirmOrderWithInventory({
    orderId: pending._id,
    shopId: shop._id,
    orderUpdate: { paymentNote: "mock" },
  });
  const replay = await confirmOrderWithInventory({
    orderId: pending._id,
    shopId: shop._id,
    orderUpdate: { paymentNote: "duplicate" },
  });
  assert.equal(first.changed, true);
  assert.equal(replay.changed, false);
  assert.equal(replay.reason, "already_confirmed");
  assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 1);
  assert.equal((await Order.findById(pending._id).lean()).paymentNote, "mock");
});

test("cancellation restores confirmed stock exactly once", async () => {
  await updateMenuItemInventory({ shopId: shop._id, itemId: item._id, enabled: true, quantity: 4 });
  const pending = await createPendingOrder(item, 3, { paymentNote: "mock" });
  const { order } = await confirmOrderWithInventory({ orderId: pending._id, shopId: shop._id, orderUpdate: { paymentNote: "mock" } });
  assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 1);

  const first = await cancelOrderPaid({
    orderId: order._id,
    shopId: shop._id,
    refundFn: async () => ({ id: "unused-for-mock" }),
  });
  assert.equal(first.ok, true);
  assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 4);
  assert.equal((await Order.findById(order._id).lean()).inventoryDeduction.status, "restored");

  const second = await cancelOrderPaid({
    orderId: order._id,
    shopId: shop._id,
    refundFn: async () => ({ id: "must-not-run" }),
  });
  assert.equal(second.ok, false);
  assert.equal(second.reason, "conflict");
   assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 4);
});

test("pending payment cancellation never changes stock", async () => {
  await updateMenuItemInventory({ shopId: shop._id, itemId: item._id, enabled: true, quantity: 2 });
  const order = await createPendingOrder(item, 2);
  assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 2);

  const first = await cancelPendingPaymentOrder({ orderId: order._id, shopId: shop._id });
  assert.equal(first.ok, true);
  assert.equal((await Order.findById(order._id).lean()).status, "cancelled");
   assert.equal((await Order.findById(order._id).lean()).inventoryDeduction.status, "none");
   assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 2);

  const second = await cancelPendingPaymentOrder({ orderId: order._id, shopId: shop._id });
  assert.equal(second.ok, false);
  assert.equal(second.reason, "conflict");
   assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 2);
});

test("abandoned pending payments expire without holding stock", async () => {
  await updateMenuItemInventory({ shopId: shop._id, itemId: item._id, enabled: true, quantity: 2 });
  const order = await createPendingOrder(item, 2);

  let stored = await MenuItem.findById(item._id).lean();
   assert.equal(stored.inventoryStock, 2);
   assert.equal(stored.inventoryReserved, 0);
   assert.equal(decorateMenuItem(stored).inventory.quantity, 2);

  // Inside the hold window the reservation is legitimate and must survive.
  const early = await expireStalePendingPaymentOrders();
  assert.deepEqual(early.expired, []);
   assert.equal((await Order.findById(order._id).lean()).status, "pending_payment");
   assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 2);

  await Order.collection.updateOne(
    { _id: order._id },
     { $set: { createdAt: new Date(Date.now() - PENDING_PAYMENT_TTL_MS - 60_000) } },
  );

  const sweep = await expireStalePendingPaymentOrders();
  assert.deepEqual(sweep.expired, [String(order._id)]);
  const expiredOrder = await Order.findById(order._id).lean();
  assert.equal(expiredOrder.status, "cancelled");
   assert.equal(expiredOrder.inventoryReservation, undefined);

  stored = await MenuItem.findById(item._id).lean();
   assert.equal(decorateMenuItem(stored).inventory.quantity, 2);
  assert.equal(stored.available, true);

  // Replaying the sweep cannot release the same units twice.
  await expireStalePendingPaymentOrders();
   assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 2);

  const lowered = await updateMenuItemInventory({
    shopId: shop._id,
    itemId: item._id,
    enabled: true,
    quantity: 1,
  });
  assert.equal(lowered.inventory.physicalQuantity, 1);
  assert.equal(lowered.inventory.reservedQuantity, 0);
});

test("pickup completion does not deduct stock a second time", async () => {
  await updateMenuItemInventory({ shopId: shop._id, itemId: item._id, enabled: true, quantity: 4 });
  const pending = await createPendingOrder(item, 2, { paymentNote: "mock" });
  const { order } = await confirmOrderWithInventory({ orderId: pending._id, shopId: shop._id, orderUpdate: { paymentNote: "mock" } });
  await Order.updateOne({ _id: order._id }, { $set: { status: "ready_for_pickup" } });

  const completed = await completeOrderWithInventory({
    orderId: order._id,
    shopId: shop._id,
    completion: { status: "completed", collectedAt: new Date(), pickupMethod: "otp" },
  });
  assert.equal(completed.status, "completed");
  const stored = await MenuItem.findById(item._id).lean();
   assert.equal(stored.inventoryStock, 2);
   assert.equal(stored.inventoryReserved, 0);
   assert.equal((await Order.findById(order._id).lean()).inventoryDeduction.status, "deducted");

  const replay = await completeOrderWithInventory({
    orderId: order._id,
    shopId: shop._id,
    completion: { status: "completed", collectedAt: new Date(), pickupMethod: "otp" },
  });
  assert.equal(replay, null);
  const afterReplay = await MenuItem.findById(item._id).lean();
  assert.equal(afterReplay.inventoryStock, 2);
  assert.equal(afterReplay.inventoryReserved, 0);
});

test("adjusting an order restores only removed confirmed lines", async () => {
  const second = await MenuItem.create({
    shop: shop._id,
    name: "Second Item",
    price: 10,
    available: true,
    variants: [{ label: "Regular", price: 10 }],
  });
  await updateMenuItemInventory({ shopId: shop._id, itemId: item._id, enabled: true, quantity: 4 });
  await updateMenuItemInventory({ shopId: shop._id, itemId: second._id, enabled: true, quantity: 3 });
  const pending = await createOrderWithInventory({
    shopId: shop._id,
    orderData: {
      ...orderData(item, 1),
      status: "pending_payment",
      paymentNote: "mock",
      items: [
        { menuItem: item._id, name: item.name, price: item.price, quantity: 1 },
        { menuItem: second._id, name: second.name, price: second.price, quantity: 2 },
      ],
      total: 60,
      amountChargedPaise: 6000,
    },
  });
  const { order } = await confirmOrderWithInventory({ orderId: pending._id, shopId: shop._id, orderUpdate: { paymentNote: "mock" } });

  const result = await adjustOrderPaid({
    orderId: order._id,
    shopId: shop._id,
    keepRaw: ["0"],
    adjustmentReason: "Out of Stock",
    adjustedBy: vendor._id,
    refundFn: async () => ({}),
  });
  assert.equal(result.ok, true);
  assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 3);
  assert.equal((await MenuItem.findById(second._id).lean()).inventoryStock, 3);
  const adjusted = await Order.findById(order._id).lean();
  assert.equal(adjusted.inventoryDeduction.items.length, 1);
  assert.equal(String(adjusted.inventoryDeduction.items[0].menuItem), String(item._id));
});

test("manual availability and stock exhaustion remain separate", async () => {
  const manuallyOff = await request(`/menu/${item._id}/toggle`, {
    method: "PATCH",
    user: vendor,
    accept: "application/json",
  });
  assert.equal(manuallyOff.status, 200);
  assert.equal((await manuallyOff.json()).item.manualAvailable, false);

  const zero = await updateMenuItemInventory({ shopId: shop._id, itemId: item._id, enabled: true, quantity: 0 });
  assert.equal(zero.inventory.outOfStock, false, "zero stock should not be labeled out of stock when manually disabled");
  assert.equal(zero.available, false);

  const toggle = await request(`/menu/${item._id}/toggle`, {
    method: "PATCH",
    user: vendor,
    accept: "application/json",
  });
  assert.equal(toggle.status, 200);
  assert.equal((await toggle.json()).item.manualAvailable, true);
  assert.equal((await MenuItem.findById(item._id).lean()).available, false);

  const restocked = await updateMenuItemInventory({ shopId: shop._id, itemId: item._id, enabled: true, quantity: 5 });
  assert.equal(restocked.available, true);
  assert.equal(restocked.inventory.outOfStock, false);

  const unavailable = await request(`/menu/${item._id}/toggle`, {
    method: "PATCH",
    user: vendor,
    accept: "application/json",
  });
  assert.equal(unavailable.status, 200);
  assert.equal((await unavailable.json()).item.manualAvailable, false);
  const replenishedButManualOff = await updateMenuItemInventory({ shopId: shop._id, itemId: item._id, enabled: true, quantity: 8 });
  assert.equal(replenishedButManualOff.available, false);
  assert.equal(replenishedButManualOff.inventory.manualAvailable, false);
});

test("cart add validates current stock and checkout confirms without reservations", async () => {
  await updateMenuItemInventory({ shopId: shop._id, itemId: item._id, enabled: true, quantity: 1 });
  const added = await request("/cart/add", {
    method: "POST",
    user: student,
    form: { menuItemId: String(item._id), quantity: "2", redirect: `/shops/${shop.slug}` },
  });
  assert.equal(added.status, 302);
  assert.equal(lastFlash.type, "error");
  assert.match(lastFlash.message, /Only 1/);

  const pending = await createPendingOrder(item, 1);
  assert.ok(pending);
  seedCart = {
    shopId: String(shop._id),
    items: [{ menuItemId: String(item._id), quantity: 1, variantId: 0, variantName: "Regular" }],
  };
  const staleCheckout = await request("/orders/checkout", {
    method: "POST",
    user: student,
    form: { orderType: "dinein" },
  });
  assert.equal(staleCheckout.status, 302);
  assert.match(staleCheckout.headers.get("location"), /\/orders\//);
  assert.equal(await Order.countDocuments({ shop: shop._id }), 2);
  assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 0);
  await assert.rejects(
    confirmOrderWithInventory({ orderId: pending._id, shopId: shop._id, orderUpdate: { paymentNote: "mock" } }),
    (error) => error instanceof InventoryError && error.code === "INVENTORY_UNAVAILABLE",
  );
});

test("shop closure does not reset or alter inventory", async () => {
  await updateMenuItemInventory({ shopId: shop._id, itemId: item._id, enabled: true, quantity: 7 });
  await createPendingOrder(item, 3);
  const before = await MenuItem.findById(item._id).lean();
  await Shop.updateOne({ _id: shop._id }, { $set: { isOpen: false } });
  const closed = await MenuItem.findById(item._id).lean();
  assert.equal(closed.inventoryStock, before.inventoryStock);
  assert.equal(closed.inventoryReserved, before.inventoryReserved);
  await Shop.updateOne({ _id: shop._id }, { $set: { isOpen: true } });
  const reopened = await MenuItem.findById(item._id).lean();
  assert.equal(reopened.inventoryStock, before.inventoryStock);
  assert.equal(reopened.inventoryReserved, before.inventoryReserved);
});

test("inventory updates are isolated by vendor shop", async () => {
  const foreignAttempt = await request(`/vendor/menu/${otherItem._id}/inventory`, {
    method: "PATCH",
    user: vendor,
    body: { enabled: true, quantity: 50 },
    accept: "application/json",
  });
  assert.equal(foreignAttempt.status, 404);
  const foreign = await MenuItem.findById(otherItem._id).lean();
  assert.equal(foreign.inventoryEnabled, false);

  await updateMenuItemInventory({ shopId: shop._id, itemId: item._id, enabled: true, quantity: 9 });
  assert.equal((await MenuItem.findById(otherItem._id).lean()).inventoryEnabled, false);
});

test("inventory controls remain usable without horizontal overflow on mobile and desktop", async () => {
  await updateMenuItemInventory({ shopId: shop._id, itemId: item._id, enabled: true, quantity: 50 });
  const browser = await chromium.launch({ headless: true });
  try {
    for (const viewport of [
      { width: 320, height: 720 },
      { width: 360, height: 800 },
      { width: 375, height: 812 },
      { width: 393, height: 852 },
      { width: 414, height: 896 },
      { width: 1440, height: 900 },
    ]) {
      activeUser = vendor;
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      const pageErrors = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      await page.goto(`${baseUrl}/vendor/menu`, { waitUntil: "domcontentloaded" });
      assert.equal(await page.locator("[data-inventory-panel]").count(), 1);
      const dimensions = await page.evaluate(() => ({
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
      }));
      assert.equal(dimensions.scrollWidth <= dimensions.clientWidth, true, JSON.stringify({ viewport, dimensions }));
      assert.deepEqual(pageErrors, []);
      await context.close();
    }
  } finally {
    await browser.close();
  }
});

test("vendor inventory stepper autosaves without a Save button", async () => {
  await updateMenuItemInventory({ shopId: shop._id, itemId: item._id, enabled: true, quantity: 4 });
  const browser = await chromium.launch({ headless: true });
  try {
    activeUser = vendor;
    const context = await browser.newContext({ viewport: { width: 393, height: 852 } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.goto(`${baseUrl}/vendor/menu`, { waitUntil: "domcontentloaded" });

    assert.equal(await page.locator("[data-save-inventory]").count(), 0);

    const inc = page.locator("[data-inventory-inc]");
    await inc.click();
    await inc.click();
    await page.waitForFunction(
      () => {
        var el = document.querySelector("[data-inventory-feedback]");
        return el && !el.hidden && el.textContent === "Saved";
      },
      null,
      { timeout: 10000 },
    );
    assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 6);

    // A slow request must never overwrite a newer click when it finally lands.
    let releaseFirst;
    let firstHitResolve;
    const firstHit = new Promise((resolve) => { firstHitResolve = resolve; });
    let held = false;
    await page.route("**/vendor/menu/*/inventory", async (route) => {
      if (!held && route.request().method() === "PATCH") {
        held = true;
        firstHitResolve();
        await new Promise((resolve) => { releaseFirst = resolve; });
      }
      return route.continue();
    });
    await inc.click();
    await firstHit;
    await inc.click();
    assert.equal(await page.locator("[data-inventory-quantity]").inputValue(), "8");
    releaseFirst();
    await page.waitForFunction(
      () => document.querySelector("[data-inventory-feedback]")?.textContent === "Saved",
      null,
      { timeout: 10000 },
    );
    await page.unroute("**/vendor/menu/*/inventory");
    assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 8);

    await page.reload({ waitUntil: "domcontentloaded" });
    assert.equal(await page.locator("[data-inventory-quantity]").inputValue(), "8");

    // Direct quantity edits are not blocked by historical reservation values.
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator("[data-inventory-quantity]").fill("1");
    await page.waitForFunction(
      () => {
        var el = document.querySelector("[data-inventory-feedback]");
        return el && !el.hidden && el.textContent === "Saved";
      },
      null,
      { timeout: 10000 },
    );
    assert.equal(await page.locator("[data-inventory-quantity]").inputValue(), "1");
    assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 1);

    // A transient network failure is retried, never silently dropped.
    let aborted = false;
    await page.route("**/vendor/menu/*/inventory", async (route) => {
      if (!aborted && route.request().method() === "PATCH") {
        aborted = true;
        return route.abort();
      }
      return route.continue();
    });
    await page.locator("[data-inventory-quantity]").fill("7");
    await page.waitForFunction(
      () => /retrying/i.test(document.querySelector("[data-inventory-feedback]")?.textContent || ""),
      null,
      { timeout: 10000 },
    );
    await page.waitForFunction(
      () => document.querySelector("[data-inventory-feedback]")?.textContent === "Saved",
      null,
      { timeout: 10000 },
    );
    await page.unroute("**/vendor/menu/*/inventory");
    assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 7);

    await page.reload({ waitUntil: "domcontentloaded" });
    assert.equal(await page.locator("[data-inventory-quantity]").inputValue(), "7");
    assert.deepEqual(pageErrors, []);
    await context.close();
  } finally {
    await browser.close();
  }
});

test("student menu reflects inventory changes without a reload", async () => {
  await updateMenuItemInventory({ shopId: shop._id, itemId: item._id, enabled: true, quantity: 2 });
  const browser = await chromium.launch({ headless: true });
  try {
    activeUser = student;
    const context = await browser.newContext({ viewport: { width: 393, height: 852 } });
    const page = await context.newPage();
    await page.goto(`${baseUrl}/shops/${shop.slug}`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__menuSocket && window.__menuSocket.connected);

    const row = page.locator(`tr[data-item-id="${item._id}"]`);
    assert.equal((await row.locator("[data-availability-badge]").innerText()).trim(), "Available");
    assert.equal(await row.locator('form[action="/cart/add"]').count(), 1);

    const soldOut = await request(`/vendor/menu/${item._id}/inventory`, {
      method: "PATCH",
      user: vendor,
      body: { enabled: true, quantity: 0 },
      accept: "application/json",
    });
    assert.equal(soldOut.status, 200);
    await page.waitForFunction(
      (id) => document.querySelector(`tr[data-item-id="${id}"] [data-availability-badge]`)?.textContent.trim() === "Out of Stock",
      String(item._id),
      { timeout: 10000 },
    );
    assert.equal(await row.locator('form[action="/cart/add"]').count(), 0);

    const restocked = await request(`/vendor/menu/${item._id}/inventory`, {
      method: "PATCH",
      user: vendor,
      body: { enabled: true, quantity: 3 },
      accept: "application/json",
    });
    assert.equal(restocked.status, 200);
    await page.waitForFunction(
      (id) => document.querySelector(`tr[data-item-id="${id}"] form[action="/cart/add"]`) !== null,
      String(item._id),
      { timeout: 10000 },
    );
    assert.equal((await row.locator("[data-availability-badge]").innerText()).trim(), "Available");
    assert.equal((await row.locator("[data-stock-left]").innerText()).trim(), "3 left");
    await context.close();
  } finally {
    await browser.close();
  }
});

test("menu reset ignores deprecated reservation metadata", async () => {
  await updateMenuItemInventory({ shopId: shop._id, itemId: item._id, enabled: true, quantity: 2 });
  await createPendingOrder(item, 1);
  const reset = await resetVendorMenu({ shopId: shop._id });
  assert.equal(reset.ok, true);
  assert.equal(await MenuItem.countDocuments({ shop: shop._id }), 0);
});
