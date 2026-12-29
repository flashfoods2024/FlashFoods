import "./helpers/notification-modal-test-setup.js";
import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { chromium } from "@playwright/test";

import { Shop } from "../../models/Shop.js";
import { User } from "../../models/User.js";
import { Order } from "../../models/Order.js";
import { ordersRouter } from "../../routes/orders.js";
import {
  formatLocalDateTime,
  formatPickupTime,
  getPickupUrgency,
} from "../../utils/time.js";
import { formatContactPhone } from "../../utils/vendor-contact.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..", "..");
const VIEWS_DIR = path.join(ROOT, "views");
const PUBLIC_DIR = path.join(ROOT, "public");

const INSTRUCTION =
  "If the vendor doesn't accept or cancels your order, please contact them.";

let mongo;
let server;
let baseUrl;
let browser;

let vendorA;
let vendorB;
let vendorC;
let shopA;
let shopB;
let shopC;
let student;

let activeUser = null;
let currentUserId = null;

// --- Pure formatting -------------------------------------------------------

test("formatContactPhone formats Indian numbers and rejects unusable values", () => {
  assert.deepEqual(formatContactPhone("9876543210"), {
    display: "+91 98765 43210",
    tel: "+919876543210",
  });
  assert.deepEqual(formatContactPhone("+91 98765 43210"), {
    display: "+91 98765 43210",
    tel: "+919876543210",
  });
  assert.deepEqual(formatContactPhone("09876543210"), {
    display: "+91 98765 43210",
    tel: "+919876543210",
  });
  assert.deepEqual(formatContactPhone("+1 415 555 2671"), {
    display: "+14155552671",
    tel: "+14155552671",
  });

  assert.equal(formatContactPhone(""), null);
  assert.equal(formatContactPhone("   "), null);
  assert.equal(formatContactPhone(null), null);
  assert.equal(formatContactPhone(undefined), null);
  assert.equal(formatContactPhone("abc"), null);
  assert.equal(formatContactPhone("12345"), null);
  assert.equal(formatContactPhone("1234567890123456"), null);
});

// --- Setup -----------------------------------------------------------------

before(async () => {
  mongo = await MongoMemoryServer.create();
  const uri = mongo.getUri();
  // Fail closed: this suite may only ever run against the memory instance it
  // just created, never the configured/shared database.
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\/?$/);
  assert.notEqual(uri, process.env.MONGODB_URI || "");
  assert.notEqual(uri, process.env.MONGO_URI || "");
  await mongoose.connect(uri);

  const app = express();
  app.set("view engine", "ejs");
  app.set("views", VIEWS_DIR);
  app.use(express.static(PUBLIC_DIR));
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(session({ secret: "test-secret", resave: false, saveUninitialized: false }));

  app.use((req, _res, next) => {
    if (currentUserId) req.session.userId = String(currentUserId);
    // Browser tests have no shared cookie with the fetch helper, so they
    // authenticate explicitly through this harness-only switch.
    if (req.query.as === "student" && student) req.session.userId = String(student._id);
    req.flash = () => [];
    next();
  });

  app.use((req, res, next) => {
    // Browser requests authenticate with ?as=student but do not share the
    // fetch helper's activeUser. Resolve the same student for view locals so
    // the header applies the real student shell class.
    const viewUser = req.query.as === "student" && student ? student : activeUser;
    res.locals.currentPath = req.path;
    res.locals.currentUser = viewUser
      ? {
          id: viewUser._id,
          role: viewUser.role,
          name: viewUser.name,
          phone: viewUser.phone || "",
          createdAt: viewUser.createdAt,
        }
      : null;
    res.locals.vendorShop = null;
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

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  if (browser) await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([Shop.deleteMany({}), User.deleteMany({}), Order.deleteMany({})]);
  activeUser = null;
  currentUserId = null;

  vendorA = await User.create({
    name: "Vendor A",
    email: "vendor.a@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    phone: "9876543210",
  });
  vendorB = await User.create({
    name: "Vendor B",
    email: "vendor.b@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    phone: "9123456780",
  });
  vendorC = await User.create({
    name: "Vendor C",
    email: "vendor.c@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    phone: "",
  });

  shopA = await Shop.create({ name: "Canteen A", slug: "canteen-a", vendor: vendorA._id });
  shopB = await Shop.create({ name: "Canteen B", slug: "canteen-b", vendor: vendorB._id });
  shopC = await Shop.create({ name: "Canteen C", slug: "canteen-c", vendor: vendorC._id });
  await User.updateOne({ _id: vendorA._id }, { $set: { shop: shopA._id } });
  await User.updateOne({ _id: vendorB._id }, { $set: { shop: shopB._id } });
  await User.updateOne({ _id: vendorC._id }, { $set: { shop: shopC._id } });

  student = await User.create({
    name: "Student One",
    email: "student.one@flashfoods.test",
    passwordHash: "hash",
    role: "student",
  });
});

async function makeOrder(shop, customer = student, overrides = {}) {
  return Order.create({
    customer: customer._id,
    shop: shop._id,
    items: [{ name: "Samosa", price: 20, quantity: 1 }],
    total: 20,
    pickupOtp: "123456",
    status: "paid",
    ...overrides,
  });
}

async function request(pathname, { user = null } = {}) {
  activeUser = user;
  currentUserId = user ? user._id : null;
  return fetch(`${baseUrl}${pathname}`, {
    redirect: "manual",
    headers: { Accept: "text/html" },
  });
}

function contactBlock(html) {
  const match = html.match(/<div class="vendor-contact">([\s\S]*?)<\/div>/);
  return match ? match[1] : "";
}

// --- Rendered student pages ------------------------------------------------

test("my-orders cards show vendor number, shop and every item without the warning", async () => {
  await makeOrder(shopA, student, {
    items: [
      { name: "Badam Milk", price: 40, quantity: 2, variantName: "Regular" },
      { name: "Masala Tea", price: 25, quantity: 1 },
    ],
    total: 105,
  });
  await makeOrder(shopB, student, { pickupOtp: "654321" });

  const res = await request("/orders", { user: student });
  assert.equal(res.status, 200);
  const html = await res.text();

  assert.ok(html.includes(`href="tel:+919876543210"`));
  assert.ok(html.includes(`href="tel:+919123456780"`));
  assert.ok(html.includes("+91 98765 43210"));
  assert.ok(html.includes("+91 91234 56780"));
  assert.ok(html.includes("vendor-contact--compact"));

  // Collapsed cards stay compact: no contact warning, no contact heading.
  assert.equal(html.includes(INSTRUCTION), false);
  assert.equal((html.match(/vendor-contact__label/g) || []).length, 0);

  // Shop, items, variants, quantities and total all stay visible.
  assert.ok(html.includes("Canteen A"));
  assert.ok(html.includes("Badam Milk"));
  assert.ok(html.includes("Regular"));
  assert.ok(html.includes("Masala Tea"));
  assert.ok(html.includes("&times;2"));
  assert.ok(html.includes("&times;1"));
  assert.ok(html.includes("105.00"));
  assert.ok(html.includes("Pickup:"));
  assert.equal((html.match(/student-order-card__item-name/g) || []).length, 3);

  // The order reference is the order's own pickup OTP, never its id.
  assert.equal(html.includes("Pickup OTP"), true);
  assert.ok(html.includes(">123456<"));
  assert.ok(html.includes(">654321<"));
  assert.equal(html.includes("&hellip;"), false);

  // The card for shop A must not carry shop B's number, and vice versa.
  const cards = html.split('<li class="card order-list__item');
  const cardA = cards.find((c) => c.includes("Canteen A"));
  const cardB = cards.find((c) => c.includes("Canteen B"));
  assert.ok(cardA.includes("98765 43210"));
  assert.ok(!cardA.includes("91234 56780"));
  assert.ok(cardB.includes("91234 56780"));
  assert.ok(!cardB.includes("98765 43210"));
});

test("order detail card shows only the shop's vendor number", async () => {
  const order = await makeOrder(shopB);

  const res = await request(`/orders/${order._id}`, { user: student });
  assert.equal(res.status, 200);
  const html = await res.text();
  const block = contactBlock(html);

  assert.ok(block.includes('href="tel:+919123456780"'));
  assert.ok(block.includes(INSTRUCTION));
  assert.ok(!html.includes("9876543210"));
  assert.ok(!html.includes("98765 43210"));
});

test("a missing pickup OTP shows OTP unavailable, never the order id", async () => {
  const order = await makeOrder(shopA);
  await Order.updateOne({ _id: order._id }, { $unset: { pickupOtp: 1 } });

  const html = await (await request("/orders", { user: student })).text();

  assert.ok(html.includes("OTP unavailable"));
  // The visible reference is the fallback label, not the shortened order id
  // (the id is still present only inside the detail href, as before).
  const refs = [...html.matchAll(/student-order-card__ref"><a[^>]*>([^<]*)<\/a>/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(refs, ["OTP unavailable"]);
  assert.equal(html.includes("&hellip;"), false);
});

test("missing vendor phone falls back gracefully without a tel link", async () => {
  const order = await makeOrder(shopC);

  const res = await request(`/orders/${order._id}`, { user: student });
  assert.equal(res.status, 200);
  const html = await res.text();
  const block = contactBlock(html);

  assert.ok(block.includes("Contact number not available"));
  assert.ok(block.includes(INSTRUCTION));
  assert.ok(!block.includes("tel:"));
  assert.ok(!block.includes('href="tel:'));
});

test("mobile widths do not overflow and the number is a 44px touch target", async () => {
  await makeOrder(shopA);
  await makeOrder(shopB);
  const detailOrder = await makeOrder(shopA);

  const page = await browser.newPage();
  try {    for (const url of ["/orders?as=student", `/orders/${detailOrder._id}?as=student`]) {
      for (const width of [320, 360, 375, 390, 414, 430, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`${baseUrl}${url}`, { waitUntil: "domcontentloaded" });
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        assert.ok(overflow <= 1, `${url} overflows by ${overflow}px at ${width}px`);
      }
    }

    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto(`${baseUrl}/orders?as=student`, { waitUntil: "domcontentloaded" });
    const phoneCount = await page.locator(".vendor-contact__phone").count();
    assert.ok(phoneCount >= 2);
    for (let i = 0; i < phoneCount; i += 1) {
      const box = await page.locator(".vendor-contact__phone").nth(i).boundingBox();
      assert.ok(box && Math.round(box.height) >= 44, `contact target is ${box && box.height}px`);
    }
    await page.screenshot({ path: path.join(ROOT, "tests", "unit", ".tmp-orders-375.png") });
  } finally {
    await page.close();
    const shot = path.join(ROOT, "tests", "unit", ".tmp-orders-375.png");
    if (fs.existsSync(shot)) fs.unlinkSync(shot);
  }
});


// --- Restored presentation ------------------------------------------------

test("student order cards, contact and search keep their restored styles", async () => {
  await makeOrder(shopA);
  const page = await browser.newPage();
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${baseUrl}/orders?as=student`, { waitUntil: "domcontentloaded" });
    const styles = await page.evaluate(() => {
      const read = (selector) => getComputedStyle(document.querySelector(selector));
      const phone = document.querySelector(".vendor-contact__phone").getBoundingClientRect();
      return {
        search: read(".canteen-search--orders").display,
        card: read(".student-order-card").display,
        head: read(".student-order-card__head").display,
        items: read(".student-order-card__items").display,
        emptyAlign: read(".orders-search-empty").textAlign,
        contactBackground: read(".vendor-contact").backgroundColor,
        phoneDisplay: read(".vendor-contact__phone").display,
        phoneHeight: Math.round(phone.height),
      };
    });

    assert.equal(styles.search, "flex");
    assert.equal(styles.card, "grid");
    assert.equal(styles.head, "flex");
    assert.equal(styles.items, "grid");
    assert.equal(styles.emptyAlign, "center");
    assert.equal(styles.contactBackground, "rgb(255, 250, 243)");
    assert.equal(styles.phoneDisplay, "inline-flex");
    assert.ok(styles.phoneHeight >= 44, `contact target is ${styles.phoneHeight}px`);
  } finally {
    await page.close();
  }
});

// --- Orders search ---------------------------------------------------------

test("orders page renders the shared search bar with searchable card data", async () => {
  await makeOrder(shopA, student, {
    pickupOtp: "001234",
    items: [{ name: "Badam Milk", price: 40, quantity: 1 }],
  });
  await makeOrder(shopB, student, {
    pickupOtp: "654321",
    items: [{ name: "Paneer Sandwich", price: 60, quantity: 1 }],
  });

  const html = await (await request("/orders", { user: student })).text();

  assert.ok(html.includes('class="canteen-search canteen-search--orders"'));
  assert.ok(html.includes('placeholder="Search orders by shop, OTP or item..."'));
  assert.ok(html.includes('id="orders-search-input"'));
  assert.ok(html.includes('id="orders-search-empty"'));
  assert.ok(html.includes("No orders found"));

  // Shop name, the order's own OTP (leading zeros intact) and item names.
  assert.match(html, /data-order-search="[^"]*canteen a[^"]*001234[^"]*badam milk/);
  assert.match(html, /data-order-search="[^"]*canteen b[^"]*654321[^"]*paneer sandwich/);
});

test("orders search filters by shop, OTP, item and clears back to the full list", async () => {
  await makeOrder(shopA, student, {
    pickupOtp: "001234",
    items: [{ name: "Badam Milk", price: 40, quantity: 1 }],
  });
  await makeOrder(shopB, student, {
    pickupOtp: "654321",
    items: [{ name: "Paneer Sandwich", price: 60, quantity: 1 }],
  });

  const page = await browser.newPage();
  try {
    await page.setViewportSize({ width: 375, height: 900 });
    await page.goto(`${baseUrl}/orders?as=student`, { waitUntil: "domcontentloaded" });

    const visibleCards = () =>
      page
        .locator(".student-order-card")
        .evaluateAll((els) => els.filter((el) => getComputedStyle(el).display !== "none").length);
    const firstHref = () =>
      page.locator(".student-order-card").first().locator("h2 a").getAttribute("href");

    assert.equal(await visibleCards(), 2);
    const initialFirst = await firstHref();

    await page.fill("#orders-search-input", "canteen a");
    await page.waitForTimeout(300);
    assert.equal(await visibleCards(), 1);

    await page.fill("#orders-search-input", "001234");
    await page.waitForTimeout(300);
    assert.equal(await visibleCards(), 1);
    assert.equal(await page.locator("#orders-search-empty").isVisible(), false);

    await page.fill("#orders-search-input", "  BADAM  ");
    await page.waitForTimeout(300);
    assert.equal(await visibleCards(), 1);

    await page.fill("#orders-search-input", "sandwich");
    await page.waitForTimeout(300);
    assert.equal(await visibleCards(), 1);

    await page.fill("#orders-search-input", "zzzzzz");
    await page.waitForTimeout(300);
    assert.equal(await visibleCards(), 0);
    assert.ok(await page.locator("#orders-search-empty").isVisible());

    await page.click("#orders-search-clear");
    assert.equal(await visibleCards(), 2);
    assert.equal(await page.locator("#orders-search-input").inputValue(), "");
    assert.equal(await page.locator("#orders-search-empty").isVisible(), false);
    // Newest-first order is unchanged by searching and clearing.
    assert.equal(await firstHref(), initialFirst);

    // Desktop keeps the search bar (and the student-style card list).
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${baseUrl}/orders?as=student`, { waitUntil: "domcontentloaded" });
    assert.ok(await page.locator("#orders-search-input").isVisible());
  } finally {
    await page.close();
  }
});
