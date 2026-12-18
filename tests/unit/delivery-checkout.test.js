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
import { MenuItem } from "../../models/MenuItem.js";
import { Order } from "../../models/Order.js";
import { cartRouter } from "../../routes/cart.js";
import { ordersRouter } from "../../routes/orders.js";
import {
  computeDeliveryFeePaise,
  getDeliveryWindowSummary,
  isWithinDeliveryWindow,
  normalizeDeliveryAddress,
  validateDeliveryRequest,
  validateDeliveryWindow,
} from "../../utils/delivery.js";
import { buildInvoiceData } from "../../utils/invoice/invoice-data.js";
import {
  formatLocalDateTime,
  formatPickupTime,
  getPickupUrgency,
} from "../../utils/time.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");

// ---------------------------------------------------------------------------
// Pure delivery validation / fee math
// ---------------------------------------------------------------------------

test("delivery fee comes only from the shop setting in integer paise", () => {
  const shop = { deliveryEnabled: true, deliveryFeePaise: 3050 };
  assert.equal(computeDeliveryFeePaise(shop, "delivery"), 3050);
  assert.equal(computeDeliveryFeePaise(shop, "pickup"), 0);
  assert.equal(computeDeliveryFeePaise({ deliveryEnabled: false, deliveryFeePaise: 3050 }, "delivery"), 0);
  assert.equal(computeDeliveryFeePaise({ deliveryEnabled: true, deliveryFeePaise: -500 }, "delivery"), 0);
  assert.equal(computeDeliveryFeePaise({ deliveryEnabled: true, deliveryFeePaise: "abc" }, "delivery"), 0);
});

test("validateDeliveryRequest enforces enabled shop and required landmark", () => {
  const disabled = validateDeliveryRequest({
    shop: { deliveryEnabled: false, deliveryFeePaise: 3050 },
    fulfillmentType: "delivery",
    deliveryAddress: { landmark: "Hostel B", lat: 28.6, lng: 77.2, source: "pin" },
  });
  assert.equal(disabled.ok, false);
  assert.equal(disabled.error, "Delivery is not available for this shop.");

  const empty = validateDeliveryRequest({
    shop: { deliveryEnabled: true, deliveryFeePaise: 3050 },
    fulfillmentType: "delivery",
    deliveryAddress: {},
  });
  assert.equal(empty.ok, false);
  assert.match(empty.error, /Landmark is required/i);

  const noAddress = validateDeliveryRequest({
    shop: { deliveryEnabled: true, deliveryFeePaise: 3050 },
    fulfillmentType: "delivery",
  });
  assert.equal(noAddress.ok, false);
  assert.equal(noAddress.error, "Delivery address is required.");

  const coordsOnly = validateDeliveryRequest({
    shop: { deliveryEnabled: true, deliveryFeePaise: 3050 },
    fulfillmentType: "delivery",
    deliveryAddress: { lat: 28.6, lng: 77.2, source: "pin" },
  });
  assert.equal(coordsOnly.ok, false);
  assert.match(coordsOnly.error, /Landmark is required/i);
});

test("coordinates must be paired and in range; text-only address is accepted", () => {
  const shop = { deliveryEnabled: true, deliveryFeePaise: 1500 };

  const half = validateDeliveryRequest({
    shop,
    fulfillmentType: "delivery",
    deliveryAddress: { landmark: "Hostel B", lat: 28.6 },
  });
  assert.equal(half.ok, false);
  assert.match(half.error, /incomplete/i);

  const badLat = validateDeliveryRequest({
    shop,
    fulfillmentType: "delivery",
    deliveryAddress: { landmark: "Hostel B", lat: 200, lng: 77.2, source: "pin" },
  });
  assert.equal(badLat.ok, false);
  assert.equal(badLat.error, "Delivery location is invalid.");

  const textOnly = validateDeliveryRequest({
    shop,
    fulfillmentType: "delivery",
    deliveryAddress: { landmark: "  Hostel B, Gate 2  ", source: "text" },
  });
  assert.equal(textOnly.ok, true);
  assert.equal(textOnly.deliveryFeePaise, 1500);
  assert.deepEqual(textOnly.deliveryAddress, {
    lat: null,
    lng: null,
    landmark: "Hostel B, Gate 2",
    source: "text",
  });

  const geo = normalizeDeliveryAddress({
    landmark: "Room 12",
    lat: "28.6139",
    lng: "77.209",
    source: "geolocation",
    addressLabel: "Home",
  });
  assert.equal(geo.ok, true);
  assert.deepEqual(geo.address, {
    lat: 28.6139,
    lng: 77.209,
    landmark: "Room 12",
    source: "geolocation",
    addressLabel: "Home",
  });
});

test("invalid fulfillment type is rejected; pickup stays the default", () => {
  const bad = validateDeliveryRequest({
    shop: { deliveryEnabled: true, deliveryFeePaise: 100 },
    fulfillmentType: "drone",
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "Invalid fulfillment type.");

  const pickup = validateDeliveryRequest({
    shop: { deliveryEnabled: true, deliveryFeePaise: 100 },
    fulfillmentType: undefined,
  });
  assert.equal(pickup.ok, true);
  assert.equal(pickup.fulfillmentType, "pickup");
  assert.equal(pickup.deliveryFeePaise, 0);
  assert.equal(pickup.deliveryAddress, null);
});

// IST instant for a given hour:minute on 2026-12-16.
function atIst(hours, minutes) {
  return new Date(Date.UTC(2026, 11, 16, hours, minutes) - 330 * 60 * 1000);
}

test("validateDeliveryWindow accepts blank, valid and past-midnight pairs", () => {
  assert.deepEqual(validateDeliveryWindow("", ""), {
    ok: true,
    deliveryStartTime: "",
    deliveryEndTime: "",
  });
  assert.deepEqual(validateDeliveryWindow(undefined, undefined), {
    ok: true,
    deliveryStartTime: "",
    deliveryEndTime: "",
  });
  assert.deepEqual(validateDeliveryWindow("9:05", "22:00"), {
    ok: true,
    deliveryStartTime: "09:05",
    deliveryEndTime: "22:00",
  });
  assert.deepEqual(validateDeliveryWindow("22:00", "02:00"), {
    ok: true,
    deliveryStartTime: "22:00",
    deliveryEndTime: "02:00",
  });

  const partial = validateDeliveryWindow("18:00", "");
  assert.equal(partial.ok, false);
  assert.match(partial.error, /Set both delivery start and end time/i);
  assert.equal(validateDeliveryWindow("", "22:00").ok, false);
  assert.equal(validateDeliveryWindow("25:00", "22:00").ok, false);
  assert.equal(validateDeliveryWindow("18:00", "nope").ok, false);
  const same = validateDeliveryWindow("18:00", "18:00");
  assert.equal(same.ok, false);
  assert.match(same.error, /cannot be the same/i);
});

test("delivery window matches IST same-day and past-midnight boundaries", () => {
  const sameDay = {
    deliveryEnabled: true,
    deliveryFeePaise: 3050,
    deliveryStartTime: "18:00",
    deliveryEndTime: "22:00",
  };
  assert.equal(isWithinDeliveryWindow(sameDay, atIst(17, 59)), false);
  assert.equal(isWithinDeliveryWindow(sameDay, atIst(18, 0)), true);
  assert.equal(isWithinDeliveryWindow(sameDay, atIst(21, 59)), true);
  assert.equal(isWithinDeliveryWindow(sameDay, atIst(22, 0)), false);

  const overnight = {
    deliveryEnabled: true,
    deliveryFeePaise: 3050,
    deliveryStartTime: "22:00",
    deliveryEndTime: "02:00",
  };
  assert.equal(isWithinDeliveryWindow(overnight, atIst(21, 59)), false);
  assert.equal(isWithinDeliveryWindow(overnight, atIst(22, 0)), true);
  assert.equal(isWithinDeliveryWindow(overnight, atIst(0, 30)), true);
  assert.equal(isWithinDeliveryWindow(overnight, atIst(1, 59)), true);
  assert.equal(isWithinDeliveryWindow(overnight, atIst(2, 0)), false);
  assert.equal(isWithinDeliveryWindow(overnight, atIst(12, 0)), false);

  const summary = getDeliveryWindowSummary(overnight, atIst(23, 0));
  assert.equal(summary.configured, true);
  assert.equal(summary.active, true);
  assert.equal(summary.label, "10:00 PM – 2:00 AM");
});

test("empty, partial or invalid stored delivery window is unrestricted", () => {
  const noWindow = { deliveryEnabled: true, deliveryFeePaise: 3050 };
  const partial = { deliveryEnabled: true, deliveryFeePaise: 3050, deliveryStartTime: "18:00" };
  const invalid = {
    deliveryEnabled: true,
    deliveryFeePaise: 3050,
    deliveryStartTime: "25:00",
    deliveryEndTime: "26:00",
  };
  const same = {
    deliveryEnabled: true,
    deliveryFeePaise: 3050,
    deliveryStartTime: "18:00",
    deliveryEndTime: "18:00",
  };
  for (const shop of [noWindow, partial, invalid, same]) {
    assert.equal(isWithinDeliveryWindow(shop, atIst(3, 0)), true);
    assert.equal(getDeliveryWindowSummary(shop, atIst(3, 0)).configured, false);
  }
});

test("validateDeliveryRequest rejects delivery outside the window and leaves pickup unaffected", () => {
  const shop = {
    deliveryEnabled: true,
    deliveryFeePaise: 1500,
    deliveryStartTime: "18:00",
    deliveryEndTime: "22:00",
  };
  const deliveryAddress = { landmark: "Hostel B", source: "text" };

  const outside = validateDeliveryRequest({
    shop,
    fulfillmentType: "delivery",
    deliveryAddress,
    now: atIst(17, 0),
  });
  assert.equal(outside.ok, false);
  assert.equal(outside.error, "Delivery is available only 6:00 PM – 10:00 PM (IST).");

  const inside = validateDeliveryRequest({
    shop,
    fulfillmentType: "delivery",
    deliveryAddress,
    now: atIst(18, 0),
  });
  assert.equal(inside.ok, true);
  assert.equal(inside.fulfillmentType, "delivery");
  assert.equal(inside.deliveryFeePaise, 1500);

  const pickup = validateDeliveryRequest({
    shop,
    fulfillmentType: "pickup",
    now: atIst(17, 0),
  });
  assert.equal(pickup.ok, true);
  assert.equal(pickup.fulfillmentType, "pickup");
  assert.equal(pickup.deliveryFeePaise, 0);
});

// ---------------------------------------------------------------------------
// Integration
// ---------------------------------------------------------------------------

let mongo;
let server;
let baseUrl;
let vendor;
let student;
let shop;
let item;
let activeUser = null;
let currentUserId = null;
let seedCart = null;
let lastFlash = null;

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

  app.use(cartRouter);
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
  await Promise.all([Shop.deleteMany({}), User.deleteMany({}), MenuItem.deleteMany({}), Order.deleteMany({})]);
  activeUser = null;
  currentUserId = null;
  seedCart = null;
  lastFlash = null;

  shop = await Shop.create({
    name: "Delivery Canteen",
    slug: "testing",
    deliveryEnabled: true,
    deliveryFeePaise: 3050,
    discount: { enabled: true, percent: 10 },
  });
  vendor = await User.create({
    name: "Vendor",
    email: "delivery.vendor@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    phone: "9000000001",
    shop: shop._id,
  });
  student = await User.create({
    name: "Student",
    email: "delivery.student@flashfoods.test",
    passwordHash: "hash",
    role: "student",
    phone: "9000000003",
  });
  await Shop.updateOne({ _id: shop._id }, { $set: { vendor: vendor._id } });

  item = await MenuItem.create({
    shop: shop._id,
    name: "Meal",
    price: 100,
    available: true,
    variants: [{ label: "Regular", price: 100 }],
  });
});

async function request(pathname, { method = "GET", user = null, body, form, accept } = {}) {
  activeUser = user;
  currentUserId = user ? user._id : null;
  const init = { method, redirect: "manual", headers: { Accept: accept || "text/html,application/json" } };
  if (form !== undefined) {
    init.headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(form).toString();
  } else if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return fetch(`${baseUrl}${pathname}`, init);
}

function seedItemCart({ quantity = 1 } = {}) {
  seedCart = {
    shopId: String(shop._id),
    items: [{ menuItemId: String(item._id), quantity, variantId: 0, variantName: "Regular" }],
  };
}

function istMinutesNow() {
  const shifted = new Date(Date.now() + 330 * 60 * 1000);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}

function hhmm(totalMinutes) {
  const minutes = ((totalMinutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

async function placeMockOrder(overrides = {}) {
  seedItemCart({ quantity: overrides.quantity ?? 1 });
  return request("/orders/checkout", {
    method: "POST",
    user: student,
    body: {
      orderType: "dinein",
      pickupTime: "",
      fulfillmentType: overrides.fulfillmentType,
      deliveryAddress: overrides.deliveryAddress,
      ...(overrides.clientFee ?? {}),
    },
    accept: overrides.accept || "application/json",
  });
}

function invoiceFor(order) {
  return buildInvoiceData({
    order,
    shop: { _id: shop._id, name: shop.name, slug: shop.slug },
    customer: { name: student.name, phone: student.phone, email: student.email },
    mapping: { fields: {}, constants: {} },
    invoiceNumber: "INV-test-000001",
  });
}

// ---------------------------------------------------------------------------
// Cart render
// ---------------------------------------------------------------------------

test("cart hides the delivery option and address module when shop delivery is disabled", async () => {
  await Shop.updateOne({ _id: shop._id }, { $set: { deliveryEnabled: false, deliveryFeePaise: 3050 } });
  seedItemCart();
  const res = await request("/cart", { user: student, accept: "text/html" });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('name="fulfillmentType"'));
  assert.ok(html.includes('value="pickup"'));
  assert.ok(!html.includes('value="delivery"'));
  assert.ok(!html.includes('id="delivery-address-section"'));
  assert.ok(!html.includes('id="delivery-map"'));
  assert.ok(!html.includes("Use my location"));
  // Leaflet is not loaded by a static tag; the loader runs only for delivery.
  assert.ok(!html.includes('<script src="https://unpkg.com/leaflet'));
  assert.ok(!html.includes('<link rel="stylesheet" href="https://unpkg.com/leaflet'));
  assert.ok(html.includes('id="delivery-fee-row" style="display:none;"'));
});

test("cart renders the delivery option, address module, lazy leaflet loader and fee when enabled", async () => {
  seedItemCart();
  const res = await request("/cart", { user: student, accept: "text/html" });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('name="fulfillmentType"'));
  assert.ok(html.includes('value="delivery"'));
  assert.ok(html.includes('id="delivery-address-section"'));
  assert.ok(html.includes("Use my location"));
  assert.ok(html.includes('id="delivery-lat"'));
  assert.ok(html.includes('id="delivery-lng"'));
  assert.ok(html.includes('id="delivery-landmark"'));
  assert.ok(html.includes("leaflet@1.9.4"));
  assert.ok(html.includes("Delivery Fee"));
  assert.ok(html.includes('id="delivery-fee-amount">30.50<'));
  assert.ok(html.includes('"deliveryFeePaise":3050'));
});

test("cart hides delivery and shows the window hint outside the window, and shows delivery inside", async () => {
  const nowMin = istMinutesNow();
  await Shop.updateOne(
    { _id: shop._id },
    { $set: { deliveryStartTime: hhmm(nowMin - 180), deliveryEndTime: hhmm(nowMin - 60) } },
  );
  seedItemCart();
  const outsideRes = await request("/cart", { user: student, accept: "text/html" });
  assert.equal(outsideRes.status, 200);
  const outsideHtml = await outsideRes.text();
  assert.ok(outsideHtml.includes('name="fulfillmentType"'));
  assert.ok(outsideHtml.includes('value="pickup"'));
  assert.ok(!outsideHtml.includes('value="delivery"'));
  assert.ok(!outsideHtml.includes('id="delivery-address-section"'));
  assert.match(
    outsideHtml,
    /Delivery available \d{1,2}:\d{2} (AM|PM) – \d{1,2}:\d{2} (AM|PM)\./,
  );
  assert.ok(outsideHtml.includes('"deliveryAvailable":false'));

  await Shop.updateOne(
    { _id: shop._id },
    { $set: { deliveryStartTime: hhmm(nowMin - 60), deliveryEndTime: hhmm(nowMin + 60) } },
  );
  seedItemCart();
  const insideRes = await request("/cart", { user: student, accept: "text/html" });
  assert.equal(insideRes.status, 200);
  const insideHtml = await insideRes.text();
  assert.ok(insideHtml.includes('value="delivery"'));
  assert.ok(insideHtml.includes('id="delivery-address-section"'));
  assert.ok(insideHtml.includes("Choose Delivery"));
  assert.ok(insideHtml.includes('"deliveryAvailable":true'));
});

// ---------------------------------------------------------------------------
// Order creation
// ---------------------------------------------------------------------------

test("delivery order stores server fee, address, total and invoice reflects the fee", async () => {
  // Food ₹100 x 2 = ₹200; 10% discount = ₹20; delivery fee ₹30.50.
  // Total = 200 - 20 + 30.50 = ₹210.50 (21050 paise).
  // Client fee fields must be ignored.
  const res = await placeMockOrder({
    quantity: 2,
    fulfillmentType: "delivery",
    deliveryAddress: {
      lat: 28.6139,
      lng: 77.209,
      landmark: "Hostel B, Room 12",
      source: "pin",
      addressLabel: "Hostel",
    },
    clientFee: { deliveryFeePaise: 1, deliveryFee: 0.01, total: 1 },
  });
  assert.equal(res.status, 302);

  const order = await Order.findOne({ shop: shop._id }).lean();
  assert.ok(order);
  assert.equal(order.fulfillmentType, "delivery");
  assert.equal(order.deliveryFeePaise, 3050);
  assert.equal(order.deliveryAddress.lat, 28.6139);
  assert.equal(order.deliveryAddress.lng, 77.209);
  assert.equal(order.deliveryAddress.landmark, "Hostel B, Room 12");
  assert.equal(order.deliveryAddress.source, "pin");
  assert.equal(order.deliveryAddress.addressLabel, "Hostel");
  assert.equal(order.discountAmountPaise, 2000);
  assert.equal(order.total, 210.5);
  assert.equal(order.amountChargedPaise, 21050);
  assert.equal(order.pickupTime, null);
  assert.equal(order.status, "paid");
  // pickupOtp remains required and is generated-but-unused for delivery.
  assert.equal(typeof order.pickupOtp, "string");
  assert.ok(order.pickupOtp.length > 0);

  const invoice = invoiceFor(order);
  const feeLine = invoice.lines.find((line) => line.description === "Delivery fee");
  assert.ok(feeLine, "invoice must include a Delivery fee line");
  assert.equal(feeLine.quantity, 1);
  assert.equal(feeLine.unitRatePaise, 3050);
  assert.equal(feeLine.lineAmountPaise, 3050);
  assert.equal(invoice.totals.deliveryFeePaise, 3050);
  assert.equal(invoice.totals.payablePaise, 21050);
  assert.equal(invoice.shop.orderTypeLabel, "Delivery");
});

test("text-only delivery fallback is accepted without coordinates", async () => {
  await Shop.updateOne({ _id: shop._id }, { $set: { "discount.enabled": false, deliveryFeePaise: 1500 } });
  const res = await placeMockOrder({
    fulfillmentType: "delivery",
    deliveryAddress: { landmark: "Hostel Block C, Gate 2", source: "text" },
  });
  assert.equal(res.status, 302);

  const order = await Order.findOne({ shop: shop._id }).lean();
  assert.equal(order.fulfillmentType, "delivery");
  assert.equal(order.deliveryFeePaise, 1500);
  assert.equal(order.deliveryAddress.lat, null);
  assert.equal(order.deliveryAddress.lng, null);
  assert.equal(order.deliveryAddress.source, "text");
  assert.equal(order.deliveryAddress.landmark, "Hostel Block C, Gate 2");
  assert.equal(order.total, 115);
  assert.equal(order.amountChargedPaise, 11500);
  assert.equal(order.pickupTime, null);
});

test("geolocation source and coordinates are preserved", async () => {
  await Shop.updateOne({ _id: shop._id }, { $set: { "discount.enabled": false, deliveryFeePaise: 1000 } });
  const res = await placeMockOrder({
    fulfillmentType: "delivery",
    deliveryAddress: { lat: 12.9716, lng: 77.5946, landmark: "Gate 3", source: "geolocation" },
  });
  assert.equal(res.status, 302);
  const order = await Order.findOne({ shop: shop._id }).lean();
  assert.equal(order.deliveryAddress.source, "geolocation");
  assert.equal(order.deliveryAddress.lat, 12.9716);
  assert.equal(order.deliveryAddress.lng, 77.5946);
});

test("pickup order stays the default and excludes the delivery fee", async () => {
  const res = await placeMockOrder({ quantity: 2 });
  assert.equal(res.status, 302);
  const order = await Order.findOne({ shop: shop._id }).lean();
  assert.equal(order.fulfillmentType, "pickup");
  assert.equal(order.deliveryFeePaise, 0);
  assert.equal(order.deliveryAddress, undefined);
  assert.equal(order.total, 180);
  assert.equal(order.amountChargedPaise, 18000);
});

test("delivery orders do not require a pickup slot while pickup orders still do", async () => {
  await Shop.updateOne(
    { _id: shop._id },
    {
      $set: {
        "discount.enabled": false,
        deliveryFeePaise: 1000,
        pickupSlots: {
          enabled: true,
          startTime: "00:00",
          endTime: "23:59",
          durationMinutes: 15,
          capacity: 10,
        },
      },
    },
  );

  // Pickup without a slot value is rejected.
  seedItemCart();
  const pickupRes = await request("/orders/checkout", {
    method: "POST",
    user: student,
    body: { orderType: "dinein", pickupTime: "" },
    accept: "application/json",
  });
  assert.equal(pickupRes.status, 302);
  assert.equal(await Order.countDocuments({ shop: shop._id }), 0);

  // Delivery with no pickup time/slot succeeds and stores no pickup time.
  seedItemCart();
  const deliveryRes = await request("/orders/checkout", {
    method: "POST",
    user: student,
    body: {
      orderType: "dinein",
      fulfillmentType: "delivery",
      deliveryAddress: { landmark: "Hostel B" },
    },
    accept: "application/json",
  });
  assert.equal(deliveryRes.status, 302);
  const order = await Order.findOne({ shop: shop._id }).lean();
  assert.equal(order.fulfillmentType, "delivery");
  assert.equal(order.pickupTime, null);
  assert.equal(order.total, 110);
});

// ---------------------------------------------------------------------------
// Rejection paths
// ---------------------------------------------------------------------------

test("direct API rejects delivery when shop.deliveryEnabled is false", async () => {
  await Shop.updateOne({ _id: shop._id }, { $set: { deliveryEnabled: false } });
  seedItemCart();

  const razorpayRes = await request("/create-razorpay-order", {
    method: "POST",
    user: student,
    body: {
      fulfillmentType: "delivery",
      deliveryAddress: { lat: 28.6, lng: 77.2, landmark: "Hostel B", source: "pin" },
    },
  });
  assert.equal(razorpayRes.status, 400);
  assert.deepEqual(await razorpayRes.json(), { error: "Delivery is not available for this shop." });
  assert.equal(await Order.countDocuments({ shop: shop._id }), 0);

  const mockRes = await placeMockOrder({
    fulfillmentType: "delivery",
    deliveryAddress: { lat: 28.6, lng: 77.2, landmark: "Hostel B", source: "pin" },
  });
  assert.equal(mockRes.status, 400);
  assert.deepEqual(await mockRes.json(), { error: "Delivery is not available for this shop." });
  assert.equal(await Order.countDocuments({ shop: shop._id }), 0);
});

test("delivery order outside the window returns 400; inside the window creates the order", async () => {
  const nowMin = istMinutesNow();
  await Shop.updateOne(
    { _id: shop._id },
    { $set: { deliveryStartTime: hhmm(nowMin - 180), deliveryEndTime: hhmm(nowMin - 60) } },
  );
  const address = { landmark: "Hostel B", source: "text" };

  const mockRes = await placeMockOrder({
    fulfillmentType: "delivery",
    deliveryAddress: address,
  });
  assert.equal(mockRes.status, 400);
  const mockBody = await mockRes.json();
  assert.match(mockBody.error, /^Delivery is available only .+ \(IST\)\.$/);
  assert.equal(await Order.countDocuments({ shop: shop._id }), 0);

  seedItemCart();
  const razorpayRes = await request("/create-razorpay-order", {
    method: "POST",
    user: student,
    body: { fulfillmentType: "delivery", deliveryAddress: address },
  });
  assert.equal(razorpayRes.status, 400);
  assert.match((await razorpayRes.json()).error, /^Delivery is available only .+ \(IST\)\.$/);
  assert.equal(await Order.countDocuments({ shop: shop._id }), 0);

  // Pickup outside the delivery window still creates an order.
  const pickupRes = await placeMockOrder({ quantity: 1 });
  assert.equal(pickupRes.status, 302);
  const pickupOrder = await Order.findOne({ shop: shop._id }).lean();
  assert.equal(pickupOrder.fulfillmentType, "pickup");

  await Shop.updateOne(
    { _id: shop._id },
    { $set: { deliveryStartTime: hhmm(nowMin - 60), deliveryEndTime: hhmm(nowMin + 60) } },
  );
  const deliveryRes = await placeMockOrder({
    fulfillmentType: "delivery",
    deliveryAddress: address,
  });
  assert.equal(deliveryRes.status, 302);
  const order = await Order.findOne({ shop: shop._id, fulfillmentType: "delivery" }).lean();
  assert.ok(order);
  assert.equal(order.deliveryFeePaise, 3050);
  assert.equal(order.deliveryAddress.landmark, "Hostel B");
});

test("direct API rejects delivery without coords and without address text", async () => {
  seedItemCart();
  const noAddress = await request("/create-razorpay-order", {
    method: "POST",
    user: student,
    body: { fulfillmentType: "delivery" },
  });
  assert.equal(noAddress.status, 400);
  assert.deepEqual(await noAddress.json(), { error: "Delivery address is required." });

  const blank = await request("/create-razorpay-order", {
    method: "POST",
    user: student,
    body: {
      fulfillmentType: "delivery",
      deliveryAddress: { lat: null, lng: null, landmark: "   ", source: "text" },
    },
  });
  assert.equal(blank.status, 400);
  assert.deepEqual(await blank.json(), {
    error: "House / Flat / Landmark is required for delivery.",
  });

  const coordsOnly = await placeMockOrder({
    fulfillmentType: "delivery",
    deliveryAddress: { lat: 28.6, lng: 77.2, source: "pin" },
  });
  assert.equal(coordsOnly.status, 400);
  assert.deepEqual(await coordsOnly.json(), {
    error: "House / Flat / Landmark is required for delivery.",
  });
  assert.equal(await Order.countDocuments({ shop: shop._id }), 0);
});

test("other gateway APIs validate delivery before calling the gateway", async () => {
  await Shop.updateOne(
    { _id: shop._id },
    { $set: { deliveryEnabled: false, paymentGateway: "easebuzz" } },
  );
  seedItemCart();

  const easebuzzRes = await request("/easebuzz/initiate", {
    method: "POST",
    user: student,
    body: {
      fulfillmentType: "delivery",
      deliveryAddress: { lat: 28.6, lng: 77.2, landmark: "Hostel B", source: "pin" },
    },
  });
  assert.equal(easebuzzRes.status, 400);
  assert.deepEqual(await easebuzzRes.json(), { error: "Delivery is not available for this shop." });

  await Shop.updateOne({ _id: shop._id }, { $set: { deliveryEnabled: true, paymentGateway: "phonepe" } });
  seedItemCart();
  const phonepeRes = await request("/phonepe/initiate", {
    method: "POST",
    user: student,
    body: {
      fulfillmentType: "delivery",
      deliveryAddress: { landmark: "" },
    },
  });
  assert.equal(phonepeRes.status, 400);
  assert.deepEqual(await phonepeRes.json(), {
    error: "House / Flat / Landmark is required for delivery.",
  });
});
