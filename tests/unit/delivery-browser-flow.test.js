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
import { chromium } from "@playwright/test";
import { Shop } from "../../models/Shop.js";
import { User } from "../../models/User.js";
import { MenuItem } from "../../models/MenuItem.js";
import { Order } from "../../models/Order.js";
import { cartRouter } from "../../routes/cart.js";
import { ordersRouter } from "../../routes/orders.js";
import { vendorRouter } from "../../routes/vendor.js";
import { initSocket } from "../../socket/index.js";
import { createPickupQr } from "../../utils/qr-pickup.js";
import { buildInvoiceData } from "../../utils/invoice/invoice-data.js";
import {
  formatLocalDateTime,
  formatPickupTime,
  getPickupUrgency,
} from "../../utils/time.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");
const PUBLIC_DIR = path.join(__dirname, "..", "..", "public");
const OTP = "654321";
const DELIVERY_FEE_PAISE = 3050;
const DELIVERY_ADDRESS = {
  lat: 28.6139,
  lng: 77.209,
  landmark: "Hostel B, Room 12",
  source: "pin",
};

let mongo;
let server;
let baseUrl;
let browser;
let shop;
let item;
let vendor;
let student;
let activeUser = null;
let currentUserId = null;
let seedCart = null;

before(async () => {
  process.env.QR_SECRET = "delivery-browser-flow-secret";
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());

  const app = express();
  app.set("view engine", "ejs");
  app.set("views", VIEWS_DIR);
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(express.static(PUBLIC_DIR));
  app.use(session({ secret: "test-secret", resave: false, saveUninitialized: false }));

  app.use((req, _res, next) => {
    if (currentUserId) req.session.userId = String(currentUserId);
    if (seedCart) req.session.cart = JSON.parse(JSON.stringify(seedCart));
    req.flash = (type, message) => (message === undefined ? [] : [message]);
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
      activeUser && activeUser.role === "vendor"
        ? { _id: activeUser.shop, name: "Delivery Canteen", slug: "testing" }
        : null;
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
  app.use(vendorRouter);

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  initSocket(server);
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  if (browser) await browser.close();
  if (server) {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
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
  activeUser = null;
  currentUserId = null;
  seedCart = null;

  shop = await Shop.create({
    name: "Delivery Canteen",
    slug: "testing",
    deliveryEnabled: true,
    deliveryFeePaise: DELIVERY_FEE_PAISE,
    discount: { enabled: false, percent: 0 },
  });
  vendor = await User.create({
    name: "Vendor",
    email: "vendor.browser@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    phone: "9000000001",
    shop: shop._id,
  });
  student = await User.create({
    name: "Student One",
    email: "student.browser@flashfoods.test",
    passwordHash: "hash",
    role: "student",
    phone: "9876543210",
  });
  await Shop.updateOne({ _id: shop._id }, { $set: { vendor: vendor._id } });

  item = await MenuItem.create({
    shop: shop._id,
    name: "Meal",
    price: 100,
    available: true,
    variants: [{ label: "Regular", price: 100 }],
  });

  seedCart = {
    shopId: String(shop._id),
    items: [
      {
        menuItemId: String(item._id),
        quantity: 1,
        variantId: 0,
        variantName: "Regular",
      },
    ],
  };
});

function setUser(user) {
  activeUser = user;
  currentUserId = user ? user._id : null;
}

async function newPage(viewport = { width: 390, height: 844 }, contextOptions = {}) {
  const context = await browser.newContext({ viewport, ...contextOptions });
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith(baseUrl)) return route.continue();
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  return { context, page };
}

async function clickAndNavigate(page, locator) {
  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded" }),
    locator.click(),
  ]);
}

async function waitForOrder(orderId, predicate, timeoutMs = 8000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const order = await Order.findById(orderId).lean();
    if (order && predicate(order)) return order;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return Order.findById(orderId).lean();
}

async function seedPaidDeliveryOrder(overrides = {}) {
  setUser(student);
  const res = await fetch(`${baseUrl}/orders/checkout`, {
    method: "POST",
    redirect: "manual",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      orderType: "dinein",
      fulfillmentType: "delivery",
      deliveryAddress: DELIVERY_ADDRESS,
      ...overrides,
    }),
  });
  assert.equal(res.status, 302);
  const location = res.headers.get("location") || "";
  assert.match(location, /^\/orders\/[a-f0-9]{24}$/);
  const order = await Order.findById(location.split("/").pop()).lean();
  assert.ok(order);
  return order;
}

function istMinutesNow() {
  const shifted = new Date(Date.now() + 330 * 60 * 1000);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}

function hhmm(totalMinutes) {
  const minutes = ((totalMinutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

async function advanceToOutForDelivery(page, orderId) {
  setUser(vendor);
  await page.goto(`${baseUrl}/vendor/orders/pending`, { waitUntil: "load" });
  let card = page.locator(`.vendor-order-card[data-order-id="${orderId}"]`);
  await card.waitFor({ state: "visible" });
  await clickAndNavigate(
    page,
    card.locator(`form[action="/vendor/orders/${orderId}/accept"] button[type="submit"]`),
  );
  card = page.locator(`.vendor-order-card[data-order-id="${orderId}"]`);
  await card.waitFor({ state: "visible" });
  await clickAndNavigate(
    page,
    card.locator(`form[action="/vendor/orders/${orderId}/out-for-delivery"] button[type="submit"]`),
  );
  card = page.locator(`.vendor-order-card[data-order-id="${orderId}"]`);
  await card.waitFor({ state: "visible" });
  return card;
}

function invoiceFor(order) {
  return buildInvoiceData({
    order,
    shop: { _id: shop._id, name: shop.name, slug: shop.slug },
    customer: { name: student.name, phone: student.phone, email: student.email },
    mapping: { fields: {}, constants: {} },
    invoiceNumber: "INV-browser-000001",
  });
}

async function assertNoOverflow(page, widths, label) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(80);
    const dimensions = await page.evaluate(() => ({
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    assert.equal(
      dimensions.scrollWidth <= dimensions.clientWidth,
      true,
      `${label} overflows at ${width}px: ${JSON.stringify(dimensions)}`,
    );
  }
}

test("browser: delivery cart with geolocation places order, manual handover completes, recovery and invoice hold", async () => {
  const { context, page } = await newPage(
    { width: 390, height: 844 },
    {
      geolocation: { latitude: DELIVERY_ADDRESS.lat, longitude: DELIVERY_ADDRESS.lng },
      permissions: ["geolocation"],
    },
  );
  try {
    setUser(student);
    await page.goto(`${baseUrl}/cart`, { waitUntil: "load" });
    await page.locator('.fulfillment-option[data-value="delivery"]').click();
    await page.locator("#delivery-address-section").waitFor({ state: "visible" });
    await page.locator("#use-location-btn").click();
    await page.waitForFunction(() => {
      const lat = document.getElementById("delivery-lat");
      return Boolean(lat && lat.value !== "");
    });
    const pin = await page.evaluate(() => ({
      lat: Number(document.getElementById("delivery-lat").value),
      lng: Number(document.getElementById("delivery-lng").value),
      source: document.getElementById("delivery-source").value,
    }));
    assert.equal(pin.source, "geolocation");
    assert.ok(Math.abs(pin.lat - DELIVERY_ADDRESS.lat) < 0.0001);
    assert.ok(Math.abs(pin.lng - DELIVERY_ADDRESS.lng) < 0.0001);
    await page.locator("#delivery-landmark").fill(DELIVERY_ADDRESS.landmark);

    await assertNoOverflow(page, [320, 375, 390, 768], "delivery cart");

    const checkout = await page.evaluate(async () => {
      const checked = document.querySelector('input[name="fulfillmentType"]:checked');
      const response = await fetch("/orders/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          orderType: "dinein",
          fulfillmentType: checked ? checked.value : "pickup",
          deliveryAddress: {
            lat: Number(document.getElementById("delivery-lat").value),
            lng: Number(document.getElementById("delivery-lng").value),
            landmark: document.getElementById("delivery-landmark").value.trim(),
            source: document.getElementById("delivery-source").value,
          },
        }),
      });
      return { ok: response.ok, status: response.status, url: response.url };
    });
    assert.equal(checkout.ok, true);
    assert.equal(checkout.status, 200);
    assert.match(checkout.url, /\/orders\/[a-f0-9]{24}$/);

    const order = await Order.findOne({ customer: student._id }).sort({ createdAt: -1 }).lean();
    assert.ok(order);
    assert.equal(order.fulfillmentType, "delivery");
    assert.equal(order.deliveryFeePaise, DELIVERY_FEE_PAISE);
    assert.equal(order.total, 130.5);
    assert.equal(order.amountChargedPaise, 13050);
    assert.equal(order.deliveryAddress.lat, DELIVERY_ADDRESS.lat);
    assert.equal(order.deliveryAddress.lng, DELIVERY_ADDRESS.lng);
    assert.equal(order.deliveryAddress.landmark, DELIVERY_ADDRESS.landmark);
    assert.equal(order.deliveryAddress.source, "geolocation");
    assert.equal(typeof order.pickupOtp, "string");
    assert.ok(order.pickupOtp.length > 0);

    const invoiceBefore = invoiceFor(order);
    const feeBefore = invoiceBefore.lines.find((line) => line.description === "Delivery fee");
    assert.ok(feeBefore, "delivery invoice must include the delivery fee line");
    assert.equal(feeBefore.lineAmountPaise, DELIVERY_FEE_PAISE);
    assert.equal(invoiceBefore.totals.payablePaise, 13050);

    setUser(vendor);
    await page.goto(`${baseUrl}/vendor/orders/pending`, { waitUntil: "load" });
    let card = page.locator(`.vendor-order-card[data-order-id="${order._id}"]`);
    await card.waitFor({ state: "visible" });
    const cardText = await card.innerText();
    assert.ok(cardText.includes("Student One"));
    assert.ok(cardText.includes("Meal"));
    assert.ok(cardText.includes("130.50"));
    assert.ok(cardText.includes("Delivery Fee"));
    assert.ok(cardText.includes(DELIVERY_ADDRESS.landmark));
    assert.equal(await card.locator(".delivery-landmark__label").innerText(), "DELIVERY LANDMARK");
    assert.equal(await card.locator(".delivery-landmark__value").innerText(), DELIVERY_ADDRESS.landmark);
    assert.equal(await card.locator(".delivery-landmark__icon").count(), 1);
    assert.ok(await card.locator(`form[action="/vendor/orders/${order._id}/accept"]`).count() === 1);

    await clickAndNavigate(
      page,
      card.locator(`form[action="/vendor/orders/${order._id}/accept"] button[type="submit"]`),
    );
    card = page.locator(`.vendor-order-card[data-order-id="${order._id}"]`);
    await card.waitFor({ state: "visible" });
    assert.equal(
      await card.locator(`form[action="/vendor/orders/${order._id}/out-for-delivery"]`).count(),
      1,
    );
    assert.equal(await card.locator(`form[action="/vendor/orders/${order._id}/ready"]`).count(), 0);
    await assertNoOverflow(page, [320, 375, 390, 768], "vendor pending delivery card");

    await clickAndNavigate(
      page,
      card.locator(`form[action="/vendor/orders/${order._id}/out-for-delivery"] button[type="submit"]`),
    );
    card = page.locator(`.vendor-order-card[data-order-id="${order._id}"]`);
    await card.waitFor({ state: "visible" });
    const outText = (await card.innerText()).toLowerCase();
    assert.ok(outText.includes("out for delivery"));
    assert.ok(outText.includes(DELIVERY_ADDRESS.landmark.toLowerCase()));
    assert.ok(outText.includes("view location"));
    assert.ok(outText.includes("30.50"));
    assert.ok(outText.includes("complete order"));
    assert.ok(outText.includes("verify otp"));
    assert.ok(outText.includes("scan qr"));
    assert.equal(
      await card.locator(`a[href="https://maps.google.com/?q=${DELIVERY_ADDRESS.lat},${DELIVERY_ADDRESS.lng}"]`).count(),
      1,
    );
    assert.equal(await card.locator('[data-delivery-otp-form] input[name="otp"]').count(), 1);
    assert.equal(await card.locator("[data-scan-qr-btn]").count(), 1);
    assert.equal(await card.locator(".delivery-landmark__label").innerText(), "DELIVERY LANDMARK");
    assert.equal(await card.locator(".delivery-landmark__value").innerText(), DELIVERY_ADDRESS.landmark);
    assert.equal(
      await card.locator(".delivery-address-block").evaluate((el) => {
        const landmark = el.querySelector(".delivery-landmark");
        const mapLink = el.querySelector(".delivery-view-location");
        return Boolean(
          landmark &&
            mapLink &&
            (landmark.compareDocumentPosition(mapLink) & Node.DOCUMENT_POSITION_FOLLOWING),
        );
      }),
      true,
    );
    await assertNoOverflow(page, [320, 375, 390, 768], "vendor out_for_delivery card");

    setUser(student);
    await page.goto(`${baseUrl}/orders/${order._id}`, { waitUntil: "load" });
    const customerHtml = await page.content();
    assert.ok(customerHtml.includes("Out for Delivery"));
    assert.ok(customerHtml.includes(order.pickupOtp));
    assert.equal(await page.locator(".delivery-landmark__label").innerText(), "DELIVERY LANDMARK");
    assert.equal(await page.locator(".delivery-landmark__value").innerText(), DELIVERY_ADDRESS.landmark);
    const qrImage = page.locator('img[alt="Delivery QR code"]');
    assert.equal(await qrImage.count(), 1);
    assert.match(await qrImage.getAttribute("src"), /^data:image\/png;base64,/);
    await assertNoOverflow(page, [320, 375, 390, 768], "customer out_for_delivery page");

    setUser(student);
    await page.goto(`${baseUrl}/orders`, { waitUntil: "load" });
    const listText = (await page.locator(".student-order-card").innerText()).toLowerCase();
    assert.ok(listText.includes("out for delivery"));
    assert.ok(!listText.includes("out_for_delivery"));

    setUser(vendor);
    await page.goto(`${baseUrl}/vendor/orders/pending`, { waitUntil: "load" });
    card = page.locator(`.vendor-order-card[data-order-id="${order._id}"]`);
    await card.waitFor({ state: "visible" });
    await card.locator('[data-complete-order-form] button[type="submit"]').click();
    const completed = await waitForOrder(order._id, (entry) => entry.status === "completed");
    assert.equal(completed.status, "completed");
    assert.equal(completed.pickupMethod, "manual");
    assert.equal(completed.deliveryAddress.landmark, DELIVERY_ADDRESS.landmark);
    assert.ok(completed.collectedAt);

    await page.goto(`${baseUrl}/vendor/orders/completed`, { waitUntil: "load" });
    const completedHtml = await page.content();
    assert.ok(completedHtml.includes(DELIVERY_ADDRESS.landmark));
    assert.ok(completedHtml.includes("https://maps.google.com/?q=28.6139,77.209"));
    assert.ok(completedHtml.includes("View Location"));
    const completedCard = page.locator(".vendor-order-card").first();
    assert.equal(await completedCard.locator(".delivery-landmark__label").innerText(), "DELIVERY LANDMARK");
    assert.equal(await completedCard.locator(".delivery-landmark__value").innerText(), DELIVERY_ADDRESS.landmark);
    assert.equal(await completedCard.locator(".delivery-view-location").count(), 1);
    await assertNoOverflow(page, [320, 375, 390, 768], "vendor completed delivery card");

    const invoiceAfter = invoiceFor(completed);
    const feeAfter = invoiceAfter.lines.find((line) => line.description === "Delivery fee");
    assert.ok(feeAfter);
    assert.equal(feeAfter.lineAmountPaise, DELIVERY_FEE_PAISE);
    assert.equal(invoiceAfter.totals.payablePaise, 13050);
    assert.deepEqual(invoiceAfter.totals, invoiceBefore.totals);
    assert.deepEqual(invoiceAfter.lines, invoiceBefore.lines);
  } finally {
    await context.close();
  }
});

test("browser: OTP handover rejects a wrong code and completes with the correct code", async () => {
  const order = await seedPaidDeliveryOrder();
  const { context, page } = await newPage();
  try {
    await advanceToOutForDelivery(page, order._id);

    let card = page.locator(`.vendor-order-card[data-order-id="${order._id}"]`);
    await card.locator('[data-delivery-otp-form] input[name="otp"]').fill("000000");
    await card.locator('[data-delivery-otp-form] button[type="submit"]').click();
    await page.waitForFunction(() => {
      const status = document.getElementById("global-verify-status");
      return Boolean(status && status.textContent.includes("No order waiting for pickup matches that code."));
    });
    assert.equal((await Order.findById(order._id).lean()).status, "out_for_delivery");

    card = page.locator(`.vendor-order-card[data-order-id="${order._id}"]`);
    await card.locator('[data-delivery-otp-form] input[name="otp"]').fill(order.pickupOtp);
    await card.locator('[data-delivery-otp-form] button[type="submit"]').click();
    const completed = await waitForOrder(order._id, (entry) => entry.status === "completed");
    assert.equal(completed.status, "completed");
    assert.equal(completed.pickupMethod, "otp");
  } finally {
    await context.close();
  }
});

test("browser: QR handover rejects an invalid token and completes with a valid token", async () => {
  const order = await seedPaidDeliveryOrder();
  const { context, page } = await newPage();
  try {
    const card = await advanceToOutForDelivery(page, order._id);
    assert.equal(await card.locator("[data-scan-qr-btn]").count(), 1);

    const invalid = await page.evaluate(async () => {
      const response = await fetch("/vendor/verify-qr", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ qr: "v1.000000000000000000000000.000000000000000000000000.bad" }),
      });
      return response.status;
    });
    assert.equal(invalid, 400);
    assert.equal((await Order.findById(order._id).lean()).status, "out_for_delivery");

    const token = createPickupQr(order);
    const valid = await page.evaluate(async (qr) => {
      const response = await fetch("/vendor/verify-qr", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ qr }),
      });
      return { status: response.status, data: await response.json() };
    }, token);
    assert.equal(valid.status, 200);
    assert.equal(valid.data.success, true);
    assert.equal(valid.data.handover.method, "qr");

    const completed = await waitForOrder(order._id, (entry) => entry.status === "completed");
    assert.equal(completed.status, "completed");
    assert.equal(completed.pickupMethod, "qr");
  } finally {
    await context.close();
  }
});

test("browser: delivery landmark HTML is escaped and long addresses wrap at 320px", async () => {
  const xssLandmark = '<script>window.__xss=1</script><img src=x onerror="window.__xss=2">';
  const order = await seedPaidDeliveryOrder({
    deliveryAddress: {
      lat: DELIVERY_ADDRESS.lat,
      lng: DELIVERY_ADDRESS.lng,
      landmark: xssLandmark,
      source: "pin",
    },
  });
  const { context, page } = await newPage();
  try {
    setUser(vendor);
    await page.goto(`${baseUrl}/vendor/orders/pending`, { waitUntil: "load" });
    const vendorHtml = await page.content();
    assert.ok(!vendorHtml.includes("<script>window.__xss=1</script>"));
    assert.ok(!vendorHtml.includes('<img src=x onerror="window.__xss=2">'));
    assert.ok(vendorHtml.includes("&lt;script&gt;window.__xss=1&lt;/script&gt;"));
    assert.equal(await page.evaluate(() => window.__xss), undefined);
    assert.equal(await page.locator(".vendor-order-card .delivery-landmark__label").innerText(), "DELIVERY LANDMARK");
    assert.equal(await page.locator(".vendor-order-card .delivery-landmark__value").innerText(), xssLandmark);
    await assertNoOverflow(page, [320, 375, 390, 768], "vendor card with XSS landmark");

    setUser(student);
    await page.goto(`${baseUrl}/orders/${order._id}`, { waitUntil: "load" });
    const customerHtml = await page.content();
    assert.ok(!customerHtml.includes("<script>window.__xss=1</script>"));
    assert.ok(!customerHtml.includes('<img src=x onerror="window.__xss=2">'));
    assert.equal(await page.evaluate(() => window.__xss), undefined);
    assert.equal(await page.locator(".delivery-landmark__label").innerText(), "DELIVERY LANDMARK");
    assert.equal(await page.locator(".delivery-landmark__value").innerText(), xssLandmark);
    await assertNoOverflow(page, [320, 375, 390, 768], "customer page with XSS landmark");

    const longLandmark = "A".repeat(280);
    await Order.updateOne(
      { _id: order._id },
      { $set: { "deliveryAddress.landmark": longLandmark } },
    );
    setUser(vendor);
    await page.goto(`${baseUrl}/vendor/orders/pending`, { waitUntil: "load" });
    assert.ok((await page.innerText(`.vendor-order-card[data-order-id="${order._id}"]`)).includes(longLandmark));
    assert.equal(await page.locator(".vendor-order-card .delivery-landmark__value").innerText(), longLandmark);
    await assertNoOverflow(page, [320, 375, 390, 768], "vendor card with 280-char landmark");

    setUser(student);
    await page.goto(`${baseUrl}/orders/${order._id}`, { waitUntil: "load" });
    assert.ok((await page.innerText("body")).includes(longLandmark));
    assert.equal(await page.locator(".delivery-landmark__value").innerText(), longLandmark);
    await assertNoOverflow(page, [320, 375, 390, 768], "customer page with 280-char landmark");
  } finally {
    await context.close();
  }
});

test("browser: cancel in paid cancels and refunds, cancel in out_for_delivery is rejected", async () => {
  const paid = await seedPaidDeliveryOrder();
  const { context, page } = await newPage();
  try {
    setUser(vendor);
    await page.goto(`${baseUrl}/vendor/orders/pending`, { waitUntil: "load" });
    page.on("dialog", (dialog) => dialog.accept());
    const card = page.locator(`.vendor-order-card[data-order-id="${paid._id}"]`);
    await card.waitFor({ state: "visible" });
    await clickAndNavigate(
      page,
      card.locator(`form[action="/vendor/orders/${paid._id}/cancel"] button[type="submit"]`),
    );
    const cancelled = await Order.findById(paid._id).lean();
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.refundStatus, "completed");
    assert.equal(cancelled.total, 130.5);
    assert.equal(cancelled.deliveryFeePaise, DELIVERY_FEE_PAISE);
    assert.equal(cancelled.amountChargedPaise, 13050);

    const moving = await seedPaidDeliveryOrder();
    const movingCard = await advanceToOutForDelivery(page, moving._id);
    assert.equal(await movingCard.locator(`form[action="/vendor/orders/${moving._id}/cancel"]`).count(), 0);
    const rejected = await page.evaluate(async (orderId) => {
      const response = await fetch(`/vendor/orders/${orderId}/cancel`, {
        method: "POST",
        headers: { Accept: "text/html" },
        redirect: "follow",
      });
      return { status: response.status, ok: response.ok };
    }, moving._id);
    assert.equal(rejected.ok, true);
    const after = await Order.findById(moving._id).lean();
    assert.equal(after.status, "out_for_delivery");
    assert.equal(after.refundStatus, "none");
  } finally {
    await context.close();
  }
});

test("browser: cart hides Delivery and shows the window hint outside the delivery window", async () => {
  const nowMin = istMinutesNow();
  await Shop.updateOne(
    { _id: shop._id },
    { $set: { deliveryStartTime: hhmm(nowMin - 180), deliveryEndTime: hhmm(nowMin - 60) } },
  );
  const { context, page } = await newPage();
  try {
    setUser(student);
    await page.goto(`${baseUrl}/cart`, { waitUntil: "load" });
    assert.equal(await page.locator('.fulfillment-option[data-value="delivery"]').count(), 0);
    assert.equal(await page.locator('input[name="fulfillmentType"][value="delivery"]').count(), 0);
    assert.equal(await page.locator("#delivery-address-section").count(), 0);
    assert.equal(await page.locator('.fulfillment-option[data-value="pickup"]').isVisible(), true);
    const hint = await page.locator(".fulfillment-section p.muted.small").innerText();
    assert.match(
      hint.trim(),
      /^Delivery available \d{1,2}:\d{2} (AM|PM) – \d{1,2}:\d{2} (AM|PM)\.$/,
    );
    assert.equal(await page.evaluate(() => cartInitialState.deliveryAvailable), false);
  } finally {
    await context.close();
  }
});

test("browser: cart shows Delivery and the address module inside the delivery window", async () => {
  const nowMin = istMinutesNow();
  await Shop.updateOne(
    { _id: shop._id },
    { $set: { deliveryStartTime: hhmm(nowMin - 60), deliveryEndTime: hhmm(nowMin + 60) } },
  );
  const { context, page } = await newPage();
  try {
    setUser(student);
    await page.goto(`${baseUrl}/cart`, { waitUntil: "load" });
    const deliveryOption = page.locator('.fulfillment-option[data-value="delivery"]');
    await deliveryOption.waitFor({ state: "visible" });
    assert.equal(await page.locator('.fulfillment-option[data-value="pickup"]').isVisible(), true);
    assert.equal(await page.evaluate(() => cartInitialState.deliveryAvailable), true);
    await deliveryOption.click();
    await page.locator("#delivery-address-section").waitFor({ state: "visible" });
    assert.equal(await page.locator("#delivery-landmark").isVisible(), true);
  } finally {
    await context.close();
  }
});

test("browser: delivery map uses Esri tiles, draggable pin and tileerror fallback", async () => {
  const { context, page } = await newPage(
    { width: 390, height: 844 },
    {
      geolocation: { latitude: DELIVERY_ADDRESS.lat, longitude: DELIVERY_ADDRESS.lng },
      permissions: ["geolocation"],
    },
  );
  try {
    await page.addInitScript(() => {
      var tileError = null;
      var markerHandlers = {};
      var marker = {
        _latlng: null,
        addTo: function () { return this; },
        on: function (name, fn) { markerHandlers[name] = fn; return this; },
        setLatLng: function (value) { this._latlng = value; return this; },
        getLatLng: function () { return this._latlng; },
      };
      window.L = {
        map: function (el) {
          window.__deliveryMapElId = el && el.id;
          return {
            setView: function () { return this; },
            invalidateSize: function () {},
          };
        },
        tileLayer: function (url, options) {
          window.__tileConfig = { url: url, options: options };
          return {
            addTo: function () { return this; },
            on: function (name, fn) {
              if (name === "tileerror") tileError = fn;
              return this;
            },
          };
        },
        marker: function (latlng, options) {
          window.__markerConfig = { latlng: latlng, options: options };
          marker._latlng = latlng;
          window.__deliveryMarker = marker;
          return marker;
        },
      };
      window.__fireTileError = function () { if (tileError) tileError(); };
      window.__dragMarker = function (lat, lng) {
        marker._latlng = { lat: lat, lng: lng };
        if (markerHandlers.dragend) markerHandlers.dragend();
      };
    });
    setUser(student);
    await page.goto(`${baseUrl}/cart`, { waitUntil: "load" });
    await page.locator('.fulfillment-option[data-value="delivery"]').click();
    await page.locator("#use-location-btn").click();
    await page.waitForFunction(() => document.getElementById("delivery-lat").value !== "");
    const config = await page.evaluate(() => ({
      mapId: window.__deliveryMapElId,
      tile: window.__tileConfig,
      marker: window.__markerConfig,
    }));
    assert.equal(config.mapId, "delivery-map");
    assert.equal(
      config.tile.url,
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
    );
    assert.equal(config.tile.options.attribution, "&copy; Esri");
    assert.equal(config.marker.options.draggable, true);

    await page.evaluate(() => window.__dragMarker(28.62, 77.22));
    const dragged = await page.evaluate(() => ({
      lat: document.getElementById("delivery-lat").value,
      lng: document.getElementById("delivery-lng").value,
      source: document.getElementById("delivery-source").value,
      status: document.getElementById("delivery-location-status").textContent,
    }));
    assert.equal(dragged.lat, "28.62");
    assert.equal(dragged.lng, "77.22");
    assert.equal(dragged.source, "pin");
    assert.match(dragged.status, /Pin moved/);

    await page.evaluate(() => window.__fireTileError());
    assert.match(
      await page.locator("#delivery-location-status").textContent(),
      /Map tiles could not load/,
    );
    assert.equal(await page.locator("#delivery-landmark").isVisible(), true);
  } finally {
    await context.close();
  }
});

test("browser: one click on View Location opens maps in a new tab from pending and completed cards", async () => {
  const order = await seedPaidDeliveryOrder();
  const { context, page } = await newPage({ width: 393, height: 852 });
  try {
    await context.route("https://maps.google.com/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "<title>maps</title>" }),
    );
    async function assertStyledViewLocation(link) {
      const view = await link.evaluate((el) => {
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        const parentRect = el.parentElement.getBoundingClientRect();
        return {
          icon: Boolean(el.querySelector(".delivery-view-location__icon")),
          label: el.querySelector(".delivery-view-location__label")?.textContent.trim(),
          chevron: Boolean(el.querySelector(".delivery-view-location__chevron")),
          text: el.textContent,
          backgroundImage: style.backgroundImage,
          boxShadow: style.boxShadow,
          width: rect.width,
          parentWidth: parentRect.width,
          overflow: el.scrollWidth > el.clientWidth + 1,
        };
      });
      assert.equal(view.icon, true);
      assert.equal(view.label, "View Location");
      assert.equal(view.chevron, true);
      assert.ok(view.text.includes("View Location"));
      assert.match(view.backgroundImage, /linear-gradient/);
      assert.notEqual(view.boxShadow, "none");
      assert.ok(Math.abs(view.width - view.parentWidth) <= 1);
      assert.equal(view.overflow, false);
    }

    setUser(vendor);
    await Order.updateOne({ _id: order._id }, { $set: { status: "out_for_delivery" } });
    await page.goto(`${baseUrl}/vendor/orders/pending`, { waitUntil: "load" });
    let link = page.locator(".vendor-order-card a.delivery-view-location").first();
    await link.waitFor({ state: "visible" });
    await assertStyledViewLocation(link);
    await assertNoOverflow(page, [320, 393], "pending View Location button");
    const pendingUrl = page.url();
    let popupPromise = page.waitForEvent("popup");
    await link.click();
    let popup = await popupPromise;
    await popup.waitForLoadState("domcontentloaded").catch(() => {});
    assert.equal(
      popup.url(),
      `https://maps.google.com/?q=${DELIVERY_ADDRESS.lat},${DELIVERY_ADDRESS.lng}`,
    );
    assert.equal(page.url(), pendingUrl);
    await popup.close();

    await Order.updateOne({ _id: order._id }, { $set: { status: "completed" } });
    await page.goto(`${baseUrl}/vendor/orders/completed`, { waitUntil: "load" });
    link = page.locator(".vendor-order-card a.delivery-view-location").first();
    await link.waitFor({ state: "visible" });
    await assertStyledViewLocation(link);
    await assertNoOverflow(page, [320, 393], "completed View Location button");
    const completedUrl = page.url();
    popupPromise = page.waitForEvent("popup");
    await link.click();
    popup = await popupPromise;
    await popup.waitForLoadState("domcontentloaded").catch(() => {});
    assert.equal(
      popup.url(),
      `https://maps.google.com/?q=${DELIVERY_ADDRESS.lat},${DELIVERY_ADDRESS.lng}`,
    );
    assert.equal(page.url(), completedUrl);
    await popup.close();
  } finally {
    await context.close();
  }
});
