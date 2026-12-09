import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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
  AUTO_READY_BATCH_SIZE,
  automaticReadySweepLogRecord,
  markOrderReady,
  runDueAutomaticReadyOrders,
  shouldLogAutomaticReadySweep,
  sweepDueAutomaticReadyOrders,
} from "../../utils/order-readiness.js";
import { formatLocalDateTime, formatPickupTime, getPickupUrgency } from "../../utils/time.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");
const ORDER_AUTOMATION_WORKER = path.join(__dirname, "..", "fixtures", "order-automation-worker.mjs");
const WORKER_RESULT_PREFIX = "ORDER_AUTOMATION_RESULT=";
const NOW = new Date("2026-12-04T12:00:00.000Z");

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
let lastFlash = null;

before(async () => {
  mongo = await MongoMemoryServer.create();
  const memoryUri = mongo.getUri();
  assert.match(memoryUri, /^mongodb:\/\/127\.0\.0\.1:\d+\/?$/);
  await mongoose.connect(memoryUri);

  const app = express();
  app.set("view engine", "ejs");
  app.set("views", VIEWS_DIR);
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(session({ secret: "order-automation-test", resave: false, saveUninitialized: false }));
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
    res.locals.vendorShop = activeUser?.role === "vendor"
      ? { name: "Test shop", slug: "test-shop" }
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
  app.use(vendorRouter);

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) {
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    await closed;
  }
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([Shop.deleteMany({}), User.deleteMany({}), Order.deleteMany({})]);
  activeUser = null;
  currentUserId = null;
  lastFlash = null;

  shopA = await Shop.create({ name: "Alpha Canteen", slug: "automation-alpha", isOpen: true });
  shopB = await Shop.create({ name: "Beta Canteen", slug: "automation-beta", isOpen: true });
  vendorA = await User.create({
    name: "Vendor A",
    email: "automation-vendor-a@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: shopA._id,
  });
  vendorB = await User.create({
    name: "Vendor B",
    email: "automation-vendor-b@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: shopB._id,
  });
  student = await User.create({
    name: "Student",
    email: "automation-student@flashfoods.test",
    passwordHash: "hash",
    role: "student",
  });
});

async function request(pathname, { method = "GET", user = null, body, form } = {}) {
  activeUser = user;
  currentUserId = user ? user._id : null;
  const init = {
    method,
    redirect: "manual",
    headers: { Accept: "text/html", Connection: "close" },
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

async function makeOrder({
  shop = shopA,
  status = "accepted",
  autoReady = false,
  pickupTime = NOW,
  ...overrides
} = {}) {
  return Order.create({
    customer: student._id,
    shop: shop._id,
    items: [{ name: "Meal", price: 100, quantity: 1 }],
    total: 100,
    pickupOtp: "123456",
    status,
    pickupTime,
    orderAutomation: { autoReadyAtPickupTime: autoReady },
    ...overrides,
  });
}

async function setShopAutomation(shop, enabled) {
  await Shop.updateOne(
    { _id: shop._id },
    { $set: { "orderAutomation.autoReadyAtPickupTime": enabled } },
  );
}

function automationCheckbox(html) {
  return html.match(/<input\b(?=[^>]*\bname="autoReadyAtPickupTime")[^>]*>/)?.[0] || null;
}

test("automatic-ready sweep logs are structured for outcomes and silent when idle", () => {
  const startedAt = new Date("2026-12-08T10:00:00.000Z");
  const completedAt = new Date("2026-12-08T10:00:00.125Z");
  const record = automaticReadySweepLogRecord(
    { ok: true, scanned: 1, ready: 1, conflicts: 0, failed: 0 },
    startedAt,
    completedAt,
  );

  assert.deepEqual(record, {
    at: "2026-12-08T10:00:00.125Z",
    pid: process.pid,
    durationMs: 125,
    ok: true,
    scanned: 1,
    ready: 1,
    conflicts: 0,
    failed: 0,
  });
  assert.equal(shouldLogAutomaticReadySweep({ ok: true, scanned: 0, ready: 0, conflicts: 0, failed: 0 }), false);
  assert.equal(shouldLogAutomaticReadySweep({ ok: true, scanned: 2, ready: 0, conflicts: 2, failed: 0 }), true);
  assert.equal(shouldLogAutomaticReadySweep({ ok: true, skipped: true }), true);
  assert.equal(shouldLogAutomaticReadySweep({ ok: false, scanned: 0, ready: 0, conflicts: 0, failed: 0 }), true);
});

function launchOrderAutomationWorker(notificationFile) {
  const child = spawn(process.execPath, [ORDER_AUTOMATION_WORKER], {
    env: {
      ...process.env,
      MONGODB_URI: mongo.getUri(),
      ORDER_AUTOMATION_NOTIFY_FILE: notificationFile,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });

  const result = new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (!line.startsWith(WORKER_RESULT_PREFIX) || settled) return;
      try {
        const summary = JSON.parse(line.slice(WORKER_RESULT_PREFIX.length));
        settled = true;
        resolve(summary);
      } catch (error) {
        fail(error);
      }
    });
    child.once("error", fail);
    child.once("exit", (code, signal) => {
      fail(new Error(`Order automation worker exited before a result (code=${code}, signal=${signal}): ${stderr}`));
    });
  });
  return { child, result };
}

async function terminateWorker(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
}

async function readWorkerNotifications(file) {
  const contents = await readFile(file, "utf8").catch((error) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  return contents.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line).orderId);
}

test("Shop and Order automation default OFF, and legacy documents stay ineligible", async () => {
  assert.equal(shopA.orderAutomation.autoReadyAtPickupTime, false);
  const order = await makeOrder({ pickupTime: new Date(NOW.getTime() - 1000) });
  assert.equal(order.orderAutomation.autoReadyAtPickupTime, false);

  await Shop.collection.updateOne({ _id: shopA._id }, { $unset: { orderAutomation: "" } });
  await Order.collection.updateOne({ _id: order._id }, { $unset: { orderAutomation: "" } });
  const legacyShop = await Shop.findById(shopA._id);
  const legacyOrder = await Order.findById(order._id);
  assert.equal(legacyShop.orderAutomation.autoReadyAtPickupTime, false);
  assert.equal(legacyOrder.orderAutomation.autoReadyAtPickupTime, false);

  let notifications = 0;
  const summary = await runDueAutomaticReadyOrders({ now: NOW, notify: () => { notifications += 1; } });
  assert.deepEqual(summary, { ok: true, scanned: 0, ready: 0, conflicts: 0, failed: 0 });
  assert.equal(notifications, 0);
  assert.equal((await Order.findById(order._id).lean()).status, "accepted");
});

test("the scheduler index has status, opt-in, and pickupTime in query order", async () => {
  await Order.init();
  const indexes = await Order.listIndexes();
  assert.ok(indexes.some(({ key }) =>
    Object.keys(key).length === 3 &&
    key.status === 1 &&
    key["orderAutomation.autoReadyAtPickupTime"] === 1 &&
    key.pickupTime === 1
  ));
});

test("the owner saves ON/OFF and sees the persisted checkbox after reload", async () => {
  const enabled = await request("/vendor/shop/order-automation", {
    method: "POST",
    user: vendorA,
    form: { autoReadyAtPickupTime: "true" },
  });
  assert.equal(enabled.status, 302);
  assert.equal(enabled.headers.get("location"), "/vendor/menu");
  assert.equal(lastFlash?.type, "success");
  assert.equal((await Shop.findById(shopA._id)).orderAutomation.autoReadyAtPickupTime, true);

  const enabledPage = await request("/vendor/menu", { user: vendorA });
  assert.equal(enabledPage.status, 200);
  const checked = automationCheckbox(await enabledPage.text());
  assert.ok(checked, "Manage Menu must render the automation checkbox");
  assert.match(checked, /\bchecked(?:\s|=|>)/);

  const disabled = await request("/vendor/shop/order-automation", {
    method: "POST",
    user: vendorA,
    form: {},
  });
  assert.equal(disabled.status, 302);
  assert.equal((await Shop.findById(shopA._id)).orderAutomation.autoReadyAtPickupTime, false);

  const disabledPage = await request("/vendor/menu", { user: vendorA });
  const unchecked = automationCheckbox(await disabledPage.text());
  assert.ok(unchecked);
  assert.doesNotMatch(unchecked, /\bchecked(?:\s|=|>)/);
});

test("only the exact form string true is valid; invalid values never overwrite ON", async () => {
  await setShopAutomation(shopA, true);
  for (const autoReadyAtPickupTime of ["false", "on", "1", "TRUE", ""]) {
    const res = await request("/vendor/shop/order-automation", {
      method: "POST",
      user: vendorA,
      form: { autoReadyAtPickupTime },
    });
    assert.equal(res.status, 302);
    assert.equal(lastFlash?.type, "error", `value ${JSON.stringify(autoReadyAtPickupTime)} must fail`);
    assert.equal((await Shop.findById(shopA._id)).orderAutomation.autoReadyAtPickupTime, true);
  }

  const jsonBoolean = await request("/vendor/shop/order-automation", {
    method: "POST",
    user: vendorA,
    body: { autoReadyAtPickupTime: true },
  });
  assert.equal(jsonBoolean.status, 302);
  assert.equal(lastFlash?.type, "error");
  assert.equal((await Shop.findById(shopA._id)).orderAutomation.autoReadyAtPickupTime, true);
});

test("unauthenticated and non-vendor requests cannot change automation", async () => {
  const anonymous = await request("/vendor/shop/order-automation", {
    method: "POST",
    form: { autoReadyAtPickupTime: "true" },
  });
  assert.equal(anonymous.status, 302);
  assert.equal(anonymous.headers.get("location"), "/login");

  const forbidden = await request("/vendor/shop/order-automation", {
    method: "POST",
    user: student,
    form: { autoReadyAtPickupTime: "true" },
  });
  assert.equal(forbidden.status, 302);
  assert.equal(forbidden.headers.get("location"), "/");
  assert.equal((await Shop.findById(shopA._id)).orderAutomation.autoReadyAtPickupTime, false);
});

test("cross-shop ids and extra form fields cannot change another setting or shop", async () => {
  const res = await request("/vendor/shop/order-automation", {
    method: "POST",
    user: vendorB,
    form: {
      autoReadyAtPickupTime: "true",
      shopId: String(shopA._id),
      _id: String(shopA._id),
      name: "Hacked Canteen",
      isOpen: "false",
      "orderAutomation.autoReadyAtPickupTime": "false",
    },
  });
  assert.equal(res.status, 302);

  const own = await Shop.findById(shopB._id).lean();
  const other = await Shop.findById(shopA._id).lean();
  assert.equal(own.orderAutomation.autoReadyAtPickupTime, true);
  assert.equal(own.name, "Beta Canteen");
  assert.equal(own.isOpen, true);
  assert.equal(other.orderAutomation?.autoReadyAtPickupTime, false);
  assert.equal(other.name, "Alpha Canteen");
  assert.equal(other.isOpen, true);
});

test("accept snapshots the shop setting, ignores client fields, and never rewrites old orders", async () => {
  await setShopAutomation(shopA, true);
  const optedIn = await makeOrder({ status: "paid", autoReady: false });
  const acceptedOn = await request(`/vendor/orders/${optedIn._id}/accept`, {
    method: "POST",
    user: vendorA,
    form: { autoReadyAtPickupTime: "false", "orderAutomation.autoReadyAtPickupTime": "false" },
  });
  assert.equal(acceptedOn.status, 302);
  let storedOn = await Order.findById(optedIn._id).lean();
  assert.equal(storedOn.status, "accepted");
  assert.equal(storedOn.orderAutomation.autoReadyAtPickupTime, true);

  await setShopAutomation(shopA, false);
  assert.equal((await Order.findById(optedIn._id).lean()).orderAutomation.autoReadyAtPickupTime, true);
  const optedOut = await makeOrder({ status: "paid", autoReady: true });
  const acceptedOff = await request(`/vendor/orders/${optedOut._id}/accept`, {
    method: "POST",
    user: vendorA,
    form: { autoReadyAtPickupTime: "true", "orderAutomation.autoReadyAtPickupTime": "true" },
  });
  assert.equal(acceptedOff.status, 302);
  const storedOff = await Order.findById(optedOut._id).lean();
  assert.equal(storedOff.status, "accepted");
  assert.equal(storedOff.orderAutomation.autoReadyAtPickupTime, false);

  await setShopAutomation(shopA, true);
  storedOn = await Order.findById(optedIn._id).lean();
  assert.equal(storedOn.orderAutomation.autoReadyAtPickupTime, true);
  assert.equal((await Order.findById(optedOut._id).lean()).orderAutomation.autoReadyAtPickupTime, false);
});

test("accept does not claim auto-ready eligibility without a persisted pickup Date", async () => {
  await setShopAutomation(shopA, true);
  const noPickup = await makeOrder({ status: "paid", pickupTime: null });
  const invalidPickup = await makeOrder({ status: "paid" });
  await Order.collection.updateOne(
    { _id: invalidPickup._id },
    { $set: { pickupTime: "not-a-date" } },
  );

  for (const order of [noPickup, invalidPickup]) {
    const response = await request(`/vendor/orders/${order._id}/accept`, {
      method: "POST",
      user: vendorA,
      form: {},
    });
    assert.equal(response.status, 302);
    const stored = await Order.findById(order._id).lean();
    assert.equal(stored.status, "accepted");
    assert.equal(stored.orderAutomation.autoReadyAtPickupTime, false);
  }
});

test("only overdue and exactly-due opted-in accepted orders with BSON dates transition", async () => {
  const overdue = await makeOrder({ autoReady: true, pickupTime: new Date(NOW.getTime() - 1000) });
  const equal = await makeOrder({ autoReady: true, pickupTime: NOW });
  const future = await makeOrder({ autoReady: true, pickupTime: new Date(NOW.getTime() + 1000) });
  const missing = await makeOrder({ autoReady: true });
  await Order.collection.updateOne({ _id: missing._id }, { $unset: { pickupTime: "" } });
  const nullDate = await makeOrder({ autoReady: true, pickupTime: null });
  const invalidDate = await makeOrder({ autoReady: true });
  await Order.collection.updateOne({ _id: invalidDate._id }, { $set: { pickupTime: "not-a-date" } });
  const optedOut = await makeOrder({ autoReady: false, pickupTime: new Date(NOW.getTime() - 1000) });

  const notified = [];
  const summary = await runDueAutomaticReadyOrders({
    now: NOW,
    notify: (order) => { notified.push(String(order._id)); },
  });
  assert.deepEqual(summary, { ok: true, scanned: 2, ready: 2, conflicts: 0, failed: 0 });
  assert.deepEqual(notified.sort(), [String(overdue._id), String(equal._id)].sort());

  for (const order of [overdue, equal]) {
    const stored = await Order.findById(order._id).lean();
    assert.equal(stored.status, "ready_for_pickup");
    assert.equal(stored.readyAt.toISOString(), NOW.toISOString());
  }
  for (const order of [future, missing, nullDate, invalidDate, optedOut]) {
    assert.equal((await Order.findById(order._id).lean()).status, "accepted");
  }
});

test("paid and every other non-accepted status never become automatically ready", async () => {
  const statuses = ["pending_payment", "paid", "ready_for_pickup", "completed", "cancelled"];
  const orders = [];
  for (const status of statuses) {
    orders.push(await makeOrder({ status, autoReady: true, pickupTime: new Date(NOW.getTime() - 1000) }));
  }

  let notifications = 0;
  const summary = await runDueAutomaticReadyOrders({ now: NOW, notify: () => { notifications += 1; } });
  assert.deepEqual(summary, { ok: true, scanned: 0, ready: 0, conflicts: 0, failed: 0 });
  assert.equal(notifications, 0);
  for (let index = 0; index < orders.length; index += 1) {
    assert.equal((await Order.findById(orders[index]._id).lean()).status, statuses[index]);
  }
});

test("shop closure never blocks readiness for an already-accepted eligible order", async () => {
  const order = await makeOrder({ autoReady: true, pickupTime: new Date(NOW.getTime() - 1000) });
  await Shop.updateOne(
    { _id: shopA._id },
    { $set: { isOpen: false, isActive: false } },
  );

  const summary = await runDueAutomaticReadyOrders({ now: NOW, notify: () => {} });
  assert.equal(summary.ready, 1);
  assert.equal((await Order.findById(order._id).lean()).status, "ready_for_pickup");
});

test("shop closure does not block vendor acceptance of an already-paid order", async () => {
  await setShopAutomation(shopA, true);
  await Shop.updateOne(
    { _id: shopA._id },
    { $set: { isOpen: false, isActive: false } },
  );
  const order = await makeOrder({ status: "paid" });

  const response = await request(`/vendor/orders/${order._id}/accept`, {
    method: "POST",
    user: vendorA,
    form: {},
  });
  assert.equal(response.status, 302);
  const stored = await Order.findById(order._id).lean();
  assert.equal(stored.status, "accepted");
  assert.equal(stored.orderAutomation.autoReadyAtPickupTime, true);
});

test("manual early ready wins permanently and the due sweep does not notify again", async () => {
  const pickupTime = new Date(Date.now() + 60 * 60 * 1000);
  const order = await makeOrder({ autoReady: true, pickupTime });
  const res = await request(`/vendor/orders/${order._id}/ready`, {
    method: "POST",
    user: vendorA,
    form: {},
  });
  assert.equal(res.status, 302);
  const ready = await Order.findById(order._id).lean();
  assert.equal(ready.status, "ready_for_pickup");
  assert.ok(ready.readyAt);
  assert.equal(ready.pickupOtp, "123456");

  let notifications = 0;
  const summary = await runDueAutomaticReadyOrders({
    now: pickupTime,
    notify: () => { notifications += 1; },
  });
  assert.deepEqual(summary, { ok: true, scanned: 0, ready: 0, conflicts: 0, failed: 0 });
  assert.equal(notifications, 0);
});

test("markOrderReady returns the updated order or null and notifies only its winner", async () => {
  const order = await makeOrder({ autoReady: true });
  const notified = [];
  const notify = (updated) => { notified.push(String(updated._id)); };

  const wrongShop = await markOrderReady({
    orderId: order._id,
    shopId: shopB._id,
    now: NOW,
    automatic: true,
    notify,
  });
  assert.equal(wrongShop, null);
  const updated = await markOrderReady({
    orderId: order._id,
    shopId: shopA._id,
    now: NOW,
    automatic: true,
    notify,
  });
  assert.equal(updated.status, "ready_for_pickup");
  assert.equal(updated.readyAt.toISOString(), NOW.toISOString());
  const replay = await markOrderReady({
    orderId: order._id,
    shopId: shopA._id,
    now: NOW,
    automatic: true,
    notify,
  });
  assert.equal(replay, null);
  assert.deepEqual(notified, [String(order._id)]);
});

test("repeated core sweeps make one transition and one notification", async () => {
  const order = await makeOrder({ autoReady: true });
  const notified = [];
  const notify = (updated) => { notified.push(String(updated._id)); };

  const first = await runDueAutomaticReadyOrders({ now: NOW, notify });
  const second = await runDueAutomaticReadyOrders({ now: NOW, notify });
  assert.deepEqual(first, { ok: true, scanned: 1, ready: 1, conflicts: 0, failed: 0 });
  assert.deepEqual(second, { ok: true, scanned: 0, ready: 0, conflicts: 0, failed: 0 });
  assert.deepEqual(notified, [String(order._id)]);
  assert.equal((await Order.findById(order._id).lean()).status, "ready_for_pickup");
});

test("concurrent core sweeps have one winner, one conflict, and one notification", async () => {
  const order = await makeOrder({ autoReady: true });
  const notified = [];
  const notify = (updated) => { notified.push(String(updated._id)); };

  const summaries = await Promise.all([
    runDueAutomaticReadyOrders({ now: NOW, notify }),
    runDueAutomaticReadyOrders({ now: NOW, notify }),
  ]);
  assert.equal(summaries.reduce((total, summary) => total + summary.scanned, 0), 2);
  assert.equal(summaries.reduce((total, summary) => total + summary.ready, 0), 1);
  assert.equal(summaries.reduce((total, summary) => total + summary.conflicts, 0), 1);
  assert.equal(summaries.reduce((total, summary) => total + summary.failed, 0), 0);
  assert.deepEqual(notified, [String(order._id)]);
  const stored = await Order.findById(order._id).lean();
  assert.equal(stored.status, "ready_for_pickup");
  assert.equal(stored.readyAt.toISOString(), NOW.toISOString());
});

test("the default batch bound drains across runs without duplicate notifications", async () => {
  const count = AUTO_READY_BATCH_SIZE + 1;
  await Order.insertMany(Array.from({ length: count }, () => ({
    customer: student._id,
    shop: shopA._id,
    items: [{ name: "Meal", price: 100, quantity: 1 }],
    total: 100,
    pickupOtp: "123456",
    status: "accepted",
    pickupTime: NOW,
    orderAutomation: { autoReadyAtPickupTime: true },
  })));
  let notifications = 0;
  const notify = () => { notifications += 1; };

  const first = await runDueAutomaticReadyOrders({ now: NOW, notify });
  assert.deepEqual(first, {
    ok: true,
    scanned: AUTO_READY_BATCH_SIZE,
    ready: AUTO_READY_BATCH_SIZE,
    conflicts: 0,
    failed: 0,
  });
  assert.equal(await Order.countDocuments({ status: "accepted" }), 1);
  const second = await runDueAutomaticReadyOrders({ now: NOW, notify });
  assert.deepEqual(second, { ok: true, scanned: 1, ready: 1, conflicts: 0, failed: 0 });
  const third = await runDueAutomaticReadyOrders({ now: NOW, notify });
  assert.deepEqual(third, { ok: true, scanned: 0, ready: 0, conflicts: 0, failed: 0 });
  assert.equal(notifications, count);
  assert.equal(await Order.countDocuments({ status: "ready_for_pickup" }), count);
});

test("one order failure is counted and does not block later orders or retry", async () => {
  const failing = await makeOrder({ autoReady: true, pickupTime: new Date(NOW.getTime() - 2000) });
  const succeeding = await makeOrder({ autoReady: true, pickupTime: new Date(NOW.getTime() - 1000) });
  const notified = [];
  const original = Order.findOneAndUpdate;
  Order.findOneAndUpdate = function (filter, ...args) {
    if (String(filter?._id) === String(failing._id)) throw new Error("injected write failure");
    return original.call(this, filter, ...args);
  };

  let summary;
  try {
    summary = await runDueAutomaticReadyOrders({
      now: NOW,
      notify: (order) => { notified.push(String(order._id)); },
    });
  } finally {
    Order.findOneAndUpdate = original;
  }
  assert.deepEqual(summary, { ok: false, scanned: 2, ready: 1, conflicts: 0, failed: 1 });
  assert.deepEqual(notified, [String(succeeding._id)]);
  assert.equal((await Order.findById(failing._id).lean()).status, "accepted");
  assert.equal((await Order.findById(succeeding._id).lean()).status, "ready_for_pickup");

  const retry = await runDueAutomaticReadyOrders({
    now: NOW,
    notify: (order) => { notified.push(String(order._id)); },
  });
  assert.deepEqual(retry, { ok: true, scanned: 1, ready: 1, conflicts: 0, failed: 0 });
  assert.equal((await Order.findById(failing._id).lean()).status, "ready_for_pickup");
});

test("the wrapper skips overlap, then resets so a later sweep can do work", async () => {
  const firstOrder = await makeOrder({ autoReady: true });
  const original = Order.findOneAndUpdate;
  let release;
  const blocked = new Promise((resolve) => { release = resolve; });
  let announce;
  const entered = new Promise((resolve) => { announce = resolve; });
  Order.findOneAndUpdate = function (filter, ...args) {
    if (String(filter?._id) === String(firstOrder._id)) {
      announce();
      return blocked.then(() => original.call(this, filter, ...args));
    }
    return original.call(this, filter, ...args);
  };

  let firstRun;
  let first;
  try {
    firstRun = sweepDueAutomaticReadyOrders({ now: NOW, notify: () => {} });
    await entered;
    const overlap = await sweepDueAutomaticReadyOrders({ now: NOW, notify: () => {} });
    assert.equal(overlap.ok, true);
    assert.equal(overlap.skipped, true);
    assert.equal(overlap.scanned, 0);
  } finally {
    release();
    if (firstRun) first = await firstRun;
    Order.findOneAndUpdate = original;
  }
  assert.equal(first.ready, 1);

  const secondOrder = await makeOrder({ autoReady: true });
  const after = await sweepDueAutomaticReadyOrders({ now: NOW, notify: () => {} });
  assert.notEqual(after.skipped, true);
  assert.deepEqual(after, { ok: true, scanned: 1, ready: 1, conflicts: 0, failed: 0 });
  assert.equal((await Order.findById(secondOrder._id).lean()).status, "ready_for_pickup");
});

test("the wrapper catches scan failures and resets for the next run", async () => {
  const original = Order.find;
  Order.find = () => { throw new Error("injected scan failure"); };
  let failed;
  try {
    failed = await sweepDueAutomaticReadyOrders({ now: NOW, notify: () => {} });
  } finally {
    Order.find = original;
  }
  assert.equal(failed.ok, false);
  assert.equal(failed.scanned, 0);
  assert.equal(failed.ready, 0);

  const order = await makeOrder({ autoReady: true });
  const recovered = await sweepDueAutomaticReadyOrders({ now: NOW, notify: () => {} });
  assert.deepEqual(recovered, { ok: true, scanned: 1, ready: 1, conflicts: 0, failed: 0 });
  assert.equal((await Order.findById(order._id).lean()).status, "ready_for_pickup");
});

test("durable worker restart catches up after SIGKILL without duplicate notifications", { timeout: 60000 }, async (t) => {
  const workers = new Set();
  const tempDir = await mkdtemp(path.join("/tmp/opencode/", "order-automation-restart-"));
  t.after(async () => {
    await Promise.all([...workers].map(terminateWorker));
    await rm(tempDir, { recursive: true, force: true });
  });

  const base = Date.now() - 60_000;
  const first = await makeOrder({ autoReady: true, pickupTime: new Date(base) });
  const second = await makeOrder({ autoReady: true, pickupTime: new Date(base + 1000) });
  const firstFile = path.join(tempDir, "worker-a.jsonl");
  const secondFile = path.join(tempDir, "worker-b.jsonl");

  const workerA = launchOrderAutomationWorker(firstFile);
  workers.add(workerA.child);
  const summaryA = await workerA.result;
  await terminateWorker(workerA.child);
  workers.delete(workerA.child);
  assert.deepEqual(summaryA, { ok: true, scanned: 1, ready: 1, conflicts: 0, failed: 0 });
  assert.equal(workerA.child.signalCode, "SIGKILL");

  const firstAfterA = await Order.findById(first._id).lean();
  assert.equal(firstAfterA.status, "ready_for_pickup");
  assert.ok(firstAfterA.readyAt);
  assert.equal((await Order.findById(second._id).lean()).status, "accepted");

  const workerB = launchOrderAutomationWorker(secondFile);
  workers.add(workerB.child);
  const summaryB = await workerB.result;
  await terminateWorker(workerB.child);
  workers.delete(workerB.child);
  assert.deepEqual(summaryB, { ok: true, scanned: 1, ready: 1, conflicts: 0, failed: 0 });

  const storedOrders = await Order.find({ _id: { $in: [first._id, second._id] } }).lean();
  assert.equal(storedOrders.length, 2);
  assert.ok(storedOrders.every((order) => order.status === "ready_for_pickup"));
  const firstAfterB = storedOrders.find((order) => String(order._id) === String(first._id));
  assert.equal(firstAfterB.readyAt.toISOString(), firstAfterA.readyAt.toISOString());

  const notificationsA = await readWorkerNotifications(firstFile);
  const notificationsB = await readWorkerNotifications(secondFile);
  assert.deepEqual(notificationsA, [String(first._id)]);
  assert.deepEqual(notificationsB, [String(second._id)]);
  const allNotifications = [...notificationsA, ...notificationsB];
  assert.equal(new Set(allNotifications).size, 2);
  assert.deepEqual(allNotifications.sort(), [String(first._id), String(second._id)].sort());
});

test("two fresh processes sweeping the same due order have exactly one winner", { timeout: 60000 }, async (t) => {
  const workers = new Set();
  const tempDir = await mkdtemp(path.join("/tmp/opencode/", "order-automation-race-"));
  t.after(async () => {
    await Promise.all([...workers].map(terminateWorker));
    await rm(tempDir, { recursive: true, force: true });
  });

  const order = await makeOrder({ autoReady: true, pickupTime: new Date(Date.now() - 60_000) });
  const fileA = path.join(tempDir, "a.jsonl");
  const fileB = path.join(tempDir, "b.jsonl");
  const workerA = launchOrderAutomationWorker(fileA);
  const workerB = launchOrderAutomationWorker(fileB);
  workers.add(workerA.child);
  workers.add(workerB.child);
  const [summaryA, summaryB] = await Promise.all([workerA.result, workerB.result]);

  assert.equal(summaryA.ready + summaryB.ready, 1);
  const loser = summaryA.ready === 0 ? summaryA : summaryB;
  assert.ok(loser.scanned === 0 || loser.conflicts === 1, JSON.stringify(loser));

  const notifications = [
    ...(await readWorkerNotifications(fileA)),
    ...(await readWorkerNotifications(fileB)),
  ];
  assert.deepEqual(notifications, [String(order._id)]);
  assert.equal((await Order.findById(order._id).lean()).status, "ready_for_pickup");
});
