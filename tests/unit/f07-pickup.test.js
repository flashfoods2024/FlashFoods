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
import { vendorRouter, __resetVerifyRateLimitForTests } from "../../routes/vendor.js";
import { createPickupQr } from "../../utils/qr-pickup.js";
import {
  formatLocalDateTime,
  formatPickupTime,
  getPickupUrgency,
} from "../../utils/time.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");
const SECRET = "f07-test-secret";
const FUTURE = Date.now() + 60 * 60 * 1000;

let mongo;
let server;
let baseUrl;
let shopA;
let vendorA;
let student;
let currentUserId = null;
let activeUser = null;

before(async () => {
  process.env.QR_SECRET = SECRET;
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
    res.locals.vendorShop = activeUser?.role === "vendor" ? { name: "nav shop", slug: "nav-shop" } : null;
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

async function makeOrder(overrides = {}) {
  return Order.create({
    customer: student._id,
    shop: shopA._id,
    items: [
      { name: "Meal", price: 100, quantity: 2 },
      { name: "Juice", price: 50, quantity: 1 },
    ],
    total: 250,
    pickupOtp: "654321",
    status: "ready_for_pickup",
    pickupTime: new Date(FUTURE),
    ...overrides,
  });
}

beforeEach(async () => {
  await Promise.all([Shop.deleteMany({}), User.deleteMany({}), Order.deleteMany({})]);
  __resetVerifyRateLimitForTests();
  currentUserId = null;
  activeUser = null;
  shopA = await Shop.create({ name: "Shop A", slug: "shop-a-f07" });
  vendorA = await User.create({ name: "Vendor A", email: "va.f07@flashfoods.test", passwordHash: "h", role: "vendor", shop: shopA._id });
  student = await User.create({ name: "Student One", email: "s1.f07@flashfoods.test", passwordHash: "h", role: "student", phone: "9876543210" });
});

async function request(pathname, { method = "GET", user = null, body, form, accept } = {}) {
  activeUser = user;
  currentUserId = user ? user._id : null;
  const init = { method, redirect: "manual", headers: { Accept: accept || "application/json" } };
  if (form !== undefined) {
    init.headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(form).toString();
  } else if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return fetch(`${baseUrl}${pathname}`, init);
}

// P5: handover data + P7: QR method persisted
test("F07: QR success returns handover data and records pickupMethod=qr", async () => {
  const order = await makeOrder();
  const token = createPickupQr(order);
  const res = await request("/vendor/verify-qr", { method: "POST", user: vendorA, body: { qr: token } });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.equal(data.handover.orderNumber, String(order._id).slice(-6).toUpperCase());
  assert.equal(data.handover.studentName, "Student One");
  assert.equal(data.handover.phone, "9876543210");
  assert.deepEqual(data.handover.items, [{ name: "Meal", quantity: 2 }, { name: "Juice", quantity: 1 }]);
  assert.equal(data.handover.total, 250);
  assert.ok(data.handover.pickupTime);
  assert.equal(data.handover.method, "qr");

  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "qr");
  assert.ok(after.collectedAt);
});

// P7: OTP method persisted, same terminal semantics
test("F07: OTP success records pickupMethod=otp with identical completed semantics", async () => {
  const order = await makeOrder();
  const res = await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "654321" } });
  assert.equal(res.status, 200);
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "otp");
  assert.ok(after.collectedAt);
});

test("F07: an incorrect OTP is rejected without completing the ready order", async () => {
  const order = await makeOrder();
  const res = await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "000000" } });
  assert.equal(res.status, 404);
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "ready_for_pickup");
  assert.equal(after.pickupMethod, null);
});

test("F07: another shop's OTP cannot complete its order", async () => {
  const shopB = await Shop.create({ name: "Shop B", slug: "shop-b-f07" });
  const order = await makeOrder({ shop: shopB._id });
  const res = await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "654321" } });
  assert.equal(res.status, 404);
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "ready_for_pickup");
  assert.equal(after.pickupMethod, null);
});

// P5: OTP and QR both require the ready-for-pickup state.
for (const status of ["pending_payment", "cancelled", "paid", "accepted"]) {
  test(`F07: OTP for a ${status} order is rejected with zero mutation`, async () => {
    const order = await makeOrder({ status });
    const res = await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "654321" } });
    assert.equal(res.status, 404);
    const after = await Order.findById(order._id).lean();
    assert.equal(after.status, status);
    assert.equal(after.pickupMethod, null);
    assert.equal(after.collectedAt, null);
  });
}

// P5: invalid financial states cannot complete pickup; zero mutation
for (const status of ["pending_payment", "cancelled", "paid", "accepted"]) {
  test(`F07: QR for a ${status} order is rejected with zero mutation`, async () => {
    const order = await makeOrder({ status });
    const token = createPickupQr(order);
    const res = await request("/vendor/verify-qr", { method: "POST", user: vendorA, body: { qr: token } });
    assert.equal(res.status, 409);
    const after = await Order.findById(order._id).lean();
    assert.equal(after.status, status);
    assert.equal(after.pickupMethod, null);
    assert.equal(after.collectedAt, null);
  });
}

test("F07: forged QR fails with zero mutation", async () => {
  const order = await makeOrder();
  const res = await request("/vendor/verify-qr", { method: "POST", user: vendorA, body: { qr: "v1.forged.payload.sig" } });
  assert.equal(res.status, 400);
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "ready_for_pickup");
  assert.equal(after.pickupMethod, null);
  assert.equal(after.collectedAt, null);
});

test("F07: concurrent duplicate scans single-close", async () => {
  const order = await makeOrder();
  const token = createPickupQr(order);
  const [a, b] = await Promise.all([
    request("/vendor/verify-qr", { method: "POST", user: vendorA, body: { qr: token } }),
    request("/vendor/verify-qr", { method: "POST", user: vendorA, body: { qr: token } }),
  ]);
  const statuses = [a.status, b.status].sort();
  assert.deepEqual(statuses, [200, 409]);
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "qr");
});

// P4: HTML form fallback redirects to Pending Orders (no legacy handover page)
test("F07: real browser Accept header redirects to Pending Orders, not raw JSON", async () => {
  const order = await makeOrder();
  const token = createPickupQr(order);
  const res = await request("/vendor/verify-qr", {
    method: "POST",
    user: vendorA,
    form: { qr: token },
    accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/vendor/orders/pending");
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "qr");
});

test("F07: JSON API path still returns JSON", async () => {
  const order = await makeOrder();
  const token = createPickupQr(order);
  const res = await request("/vendor/verify-qr", {
    method: "POST",
    user: vendorA,
    body: { qr: token },
    accept: "application/json",
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") || "", /json/);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.ok(data.handover);
  assert.equal(data.handover.method, "qr");
});

test("F07: HTML QR form fallback redirects to Pending Orders", async () => {
  const order = await makeOrder();
  const token = createPickupQr(order);
  const res = await request("/vendor/verify-qr", {
    method: "POST",
    user: vendorA,
    form: { qr: token },
    accept: "text/html",
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/vendor/orders/pending");
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "qr");
});

test("F07: pending orders page is the primary pickup surface (manual + QR + OTP UI)", async () => {
  const order = await makeOrder();
  const res = await request("/vendor/orders/pending", { user: vendorA, accept: "text/html" });
  assert.equal(res.status, 200);
  const html = await res.text();
  const regionStart = html.indexOf('<div id="pending-orders-region">');
  const panelStart = html.indexOf('<div class="global-verify-bar" id="pickup-verification">');
  assert.ok(panelStart >= 0 && regionStart > panelStart, "global pickup verification precedes the order cards");
  const panel = html.slice(panelStart, regionStart);
  assert.ok(panel.includes("Pickup Verification"));
  assert.ok(panel.includes("Enter OTP or daily number"));
  assert.ok(panel.includes(">Verify<"));
  assert.ok(panel.includes("Scan QR"));
  assert.ok(panel.includes('id="global-verify-form"'));
  assert.ok(panel.includes('id="global-otp-input"'));
  assert.ok(panel.includes('id="global-qr-scan-btn"'));
  assert.ok(panel.includes('id="global-handover"'));
  assert.ok(panel.includes('method="post" action="/vendor/verify"'));
  assert.equal((html.match(/name="otp"/g) || []).length, 1);
  assert.doesNotMatch(html, /verify-disclosure|More verification options|data-qr-scan/);
  assert.ok(html.includes(`action="/vendor/orders/${order._id}/complete"`));
  assert.ok(html.includes("Complete Order"));
  assert.ok(!html.includes('href="/vendor/verify"'));
});

test("F07: pending JSON exposes eligibility but never sends the pickup OTP", async () => {
  const order = await makeOrder({
    orderAutomation: { autoReadyAtPickupTime: true },
  });
  const response = await request("/vendor/orders/pending.json", { user: vendorA });
  assert.equal(response.status, 200);
  const payload = await response.json();
  const item = payload.orders.find((candidate) => candidate.id === String(order._id));
  assert.ok(item);
  assert.equal(item.autoReadyAtPickupTime, true);
  assert.equal(Object.hasOwn(item, "pickupOtp"), false);
});

test("F07: OTP JSON success includes handover with method=otp", async () => {
  await makeOrder();
  const res = await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "654321" } });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.ok(data.handover);
  assert.equal(data.handover.method, "otp");
  assert.equal(data.handover.studentName, "Student One");
  assert.equal(data.handover.phone, "9876543210");
  assert.equal(data.handover.total, 250);
});

test("F07: legacy /vendor/verify page is gone (404)", async () => {
  const res = await request("/vendor/verify", { user: vendorA, accept: "text/html" });
  assert.equal(res.status, 404);
  const html = await res.text();
  assert.ok(!html.includes('action="/vendor/verify-qr"'));
  assert.ok(!html.includes('name="qr"'));
});

test("F07: OTP stays valid regardless of elapsed time (no time-based expiry)", async () => {
  const order = await makeOrder({
    createdAt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
  });
  const res = await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "654321" } });
  assert.equal(res.status, 200);
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "otp");
});

test("F07: same OTP after completion fails (state invalidation, zero mutation)", async () => {
  const order = await makeOrder();
  const first = await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "654321" } });
  assert.equal(first.status, 200);
  const replay = await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "654321" } });
  assert.equal(replay.status, 404);
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
});

test("F07: concurrent OTP verifications single-close", async () => {
  const order = await makeOrder();
  const [a, b] = await Promise.all([
    request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "654321" } }),
    request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "654321" } }),
  ]);
  const statuses = [a.status, b.status].sort();
  assert.deepEqual(statuses, [200, 409]);
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "otp");
});

test("F07: Complete Order is ready-only and preserves OTP and QR alternatives", async () => {
  const ready = await makeOrder();
  await makeOrder({ status: "accepted", pickupOtp: "111111" });
  const res = await request("/vendor/orders/pending", { user: vendorA, accept: "text/html" });
  assert.equal(res.status, 200);
  const html = await res.text();
  const regionStart = html.indexOf('<div id="pending-orders-region">');
  const ssrRegion = html.slice(regionStart, html.indexOf("<script>", regionStart));
  assert.equal((ssrRegion.match(/data-complete-order-form/g) || []).length, 1);
  assert.ok(ssrRegion.includes(`action="/vendor/orders/${ready._id}/complete"`));
  assert.ok(html.includes("Complete Order"));
  assert.ok(html.includes("Enter OTP or daily number"));
  assert.ok(html.includes(">Verify<"));
  assert.ok(html.includes("Scan QR"));
  assert.ok(html.includes('action="/vendor/verify"'));
  assert.ok(!html.includes('href="/vendor/verify"'));
});

test("F07: vendor tapping Ready twice dispatches order-ready exactly once", async () => {
  const order = await makeOrder({ status: "accepted" });
  const lines = [];
  const origLog = console.log;
  console.log = (...args) => void lines.push(args.map(String).join(" "));
  try {
    const first = await request(`/vendor/orders/${order._id}/ready`, { method: "POST", user: vendorA });
    assert.equal(first.status, 302);
    const afterFirst = await Order.findById(order._id).lean();
    assert.equal(afterFirst.status, "ready_for_pickup");
    // Fire-and-forget dispatch runs after the transition; allow it to log.
    await new Promise((r) => setTimeout(r, 200));

    const second = await request(`/vendor/orders/${order._id}/ready`, { method: "POST", user: vendorA });
    assert.equal(second.status, 302);
    await new Promise((r) => setTimeout(r, 200));
    const afterSecond = await Order.findById(order._id).lean();
    assert.equal(afterSecond.status, "ready_for_pickup");
    assert.equal(
      String(afterSecond.readyAt),
      String(afterFirst.readyAt),
      "second Ready must not re-transition",
    );
  } finally {
    console.log = origLog;
  }
  const readyLines = lines.filter((l) => l.includes("[FCM] order-ready"));
  assert.equal(readyLines.length, 1, `expected one order-ready dispatch, saw ${readyLines.length}`);
});

test("F07: Ready on an already-collected order dispatches nothing", async () => {
  const order = await makeOrder();
  const done = await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "654321" } });
  assert.equal(done.status, 200);
  const lines = [];
  const origLog = console.log;
  console.log = (...args) => void lines.push(args.map(String).join(" "));
  try {
    const res = await request(`/vendor/orders/${order._id}/ready`, { method: "POST", user: vendorA });
    assert.equal(res.status, 302);
    await new Promise((r) => setTimeout(r, 200));
  } finally {
    console.log = origLog;
  }
  assert.equal(
    lines.filter((l) => l.includes("[FCM] order-ready")).length,
    0,
    "completed orders must never dispatch order-ready",
  );
  const after = await Order.findById(order._id).lean();
  assert.equal(after.status, "completed");
});
// --- Daily sequential number pickup verification (per-vendor, per-day) ---
import { dailyBusinessDateFor, formatDailyNumber } from "../../utils/daily-order-number.js";

const todayIST = () => dailyBusinessDateFor(new Date());
const yesterdayIST = () => dailyBusinessDateFor(new Date(Date.now() - 24 * 60 * 60 * 1000));

async function makeNumberedOrder(overrides = {}) {
  return makeOrder({ dailyOrderNumber: 7, dailyOrderDate: todayIST(), ...overrides });
}

test("daily: 3-digit lookup completes with pickupMethod=daily_number", async () => {
  await makeNumberedOrder();
  const res = await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "007" } });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.equal(data.handover.method, "daily_number");
  assert.equal(data.handover.orderNumber, formatDailyNumber(7));
  const after = await Order.findOne({ dailyOrderNumber: 7 }).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "daily_number");
  assert.ok(after.collectedAt);
});

test("daily: 4- and 5-digit numbers resolve without OTP ambiguity", async () => {
  await makeNumberedOrder({ dailyOrderNumber: 1234 });
  const four = await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "1234" } });
  assert.equal(four.status, 200);
  assert.equal((await four.json()).handover.orderNumber, "1234");

  await makeNumberedOrder({ dailyOrderNumber: 10000 });
  const five = await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "10000" } });
  assert.equal(five.status, 200);
  assert.equal((await five.json()).handover.orderNumber, "10000");
});

test("daily: six digits always route to OTP, never to a daily number", async () => {
  await makeNumberedOrder();
  const res = await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "000007" } });
  assert.equal(res.status, 404);
  const after = await Order.findOne({ dailyOrderNumber: 7 }).lean();
  assert.equal(after.status, "ready_for_pickup");
});

test("daily: another shop's number is invisible to this vendor", async () => {
  const shopB = await Shop.create({ name: "Shop B", slug: "shop-b-daily" });
  await makeNumberedOrder({ shop: shopB._id });
  const res = await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "007" } });
  assert.equal(res.status, 404);
  const after = await Order.findOne({ shop: shopB._id }).lean();
  assert.equal(after.status, "ready_for_pickup");
  assert.equal(after.pickupMethod, null);
});

test("daily: wrong-date and nonexistent numbers are rejected with zero mutation", async () => {
  const stale = await makeNumberedOrder({ dailyOrderDate: yesterdayIST() });
  const wrongDate = await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "007" } });
  assert.equal(wrongDate.status, 404);
  assert.equal((await Order.findById(stale._id).lean()).status, "ready_for_pickup");

  const missing = await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "008" } });
  assert.equal(missing.status, 404);
  assert.equal((await Order.findById(stale._id).lean()).status, "ready_for_pickup");
});

test("daily: invalid inputs are rejected with 400", async () => {
  await makeNumberedOrder();
  for (const otp of ["12", "1234567", "12a45", ""]) {
    const res = await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp } });
    assert.equal(res.status, 400, `input ${JSON.stringify(otp)} must be rejected`);
  }
  assert.equal((await Order.findOne({ dailyOrderNumber: 7 }).lean()).status, "ready_for_pickup");
});

for (const status of ["pending_payment", "cancelled", "paid", "accepted"]) {
  test(`daily: ${status} order is rejected with zero mutation`, async () => {
    const order = await makeNumberedOrder({ status });
    const res = await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "007" } });
    assert.equal(res.status, 404);
    const after = await Order.findById(order._id).lean();
    assert.equal(after.status, status);
    assert.equal(after.pickupMethod, null);
  });
}

test("daily: concurrent duplicate verifications single-close", async () => {
  await makeNumberedOrder();
  const [a, b] = await Promise.all([
    request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "007" } }),
    request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "007" } }),
  ]);
  const statuses = [a.status, b.status].sort();
  assert.deepEqual(statuses, [200, 409]);
  const after = await Order.findOne({ dailyOrderNumber: 7 }).lean();
  assert.equal(after.status, "completed");
  assert.equal(after.pickupMethod, "daily_number");
});

test("daily: completed replay returns 404", async () => {
  await makeNumberedOrder();
  const first = await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "007" } });
  assert.equal(first.status, 200);
  const replay = await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "007" } });
  assert.equal(replay.status, 404);
  assert.equal((await Order.findOne({ dailyOrderNumber: 7 }).lean()).status, "completed");
});

test("daily: pending JSON exposes daily fields and never the pickup OTP", async () => {
  const order = await makeNumberedOrder();
  const historical = await makeOrder();
  const response = await request("/vendor/orders/pending.json", { user: vendorA });
  assert.equal(response.status, 200);
  const payload = await response.json();
  const item = payload.orders.find((candidate) => candidate.id === String(order._id));
  assert.ok(item);
  assert.equal(item.dailyOrderNumber, 7);
  assert.equal(item.dailyOrderDate, todayIST());
  assert.equal(item.dailyOrderLabel, formatDailyNumber(7));
  assert.equal(Object.hasOwn(item, "pickupOtp"), false);
  const legacy = payload.orders.find((candidate) => candidate.id === String(historical._id));
  assert.ok(legacy);
  assert.equal(legacy.dailyOrderNumber, null);
  assert.equal(legacy.dailyOrderLabel, legacy.shortId);
});

test("daily: pending HTML shows the daily number with shortId fallback", async () => {
  await makeNumberedOrder();
  const historical = await makeOrder();
  const res = await request("/vendor/orders/pending", { user: vendorA, accept: "text/html" });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes("#007"));
  assert.ok(html.includes("Enter OTP or daily number"));
  assert.ok(html.includes('pattern="[0-9]{3,6}"'));
  assert.ok(html.includes(`#${String(historical._id).slice(-6).toUpperCase()}`));
});

test("completed cards label the credential actually used (Counter Number vs Pickup OTP)", async () => {
  const viaDaily = await makeNumberedOrder({ pickupOtp: "111111" });
  const viaOtp = await makeOrder({ pickupOtp: "222222" });
  assert.equal((await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "007" } })).status, 200);
  assert.equal((await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "222222" } })).status, 200);
  assert.equal((await Order.findById(viaDaily._id).lean()).pickupMethod, "daily_number");
  assert.equal((await Order.findById(viaOtp._id).lean()).pickupMethod, "otp");

  const res = await request("/vendor/orders/completed", { user: vendorA, accept: "text/html" });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes("Counter Number"), "daily_number completion must be labeled Counter Number");
  assert.ok(html.includes("Pickup OTP"), "otp completion must keep the Pickup OTP label");
});

test("verify rate limit rejects excess attempts with 429", async () => {
  await makeNumberedOrder();
  let last;
  for (let i = 0; i < 31; i += 1) {
    last = await request("/vendor/verify", { method: "POST", user: vendorA, body: { otp: "12a45" } });
  }
  assert.equal(last.status, 429);
  assert.match(await last.text(), /Too many attempts/);
  assert.equal((await Order.findOne({ dailyOrderNumber: 7 }).lean()).status, "ready_for_pickup");
});
