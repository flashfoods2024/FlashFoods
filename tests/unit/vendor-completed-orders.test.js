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
import { Order } from "../../models/Order.js";
import { vendorRouter } from "../../routes/vendor.js";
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
let browser;

let vendorA;
let vendorB;
let shopA;
let shopB;
let studentA;
let studentB;
let noPhoneStudent;

let vendorAUser = null;

before(async () => {
  mongo = await MongoMemoryServer.create();
  const uri = mongo.getUri();
  // Fail closed: only the in-memory instance this file created is ever used.
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\/?$/);
  assert.notEqual(uri, process.env.MONGODB_URI || "");
  assert.notEqual(uri, process.env.MONGO_URI || "");
  await mongoose.connect(uri);

  const app = express();
  app.set("view engine", "ejs");
  app.set("views", path.join(ROOT, "views"));
  app.use(express.static(path.join(ROOT, "public")));
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(session({ secret: "test-secret", resave: false, saveUninitialized: false }));

  app.use((req, _res, next) => {
    if (req.query.as === "va" && vendorA) req.session.userId = String(vendorA._id);
    if (req.query.as === "vb" && vendorB) req.session.userId = String(vendorB._id);
    req.flash = () => [];
    next();
  });

  app.use((req, res, next) => {
    const signedIn = [vendorA, vendorB].find(
      (v) => v && String(v._id) === String(req.session.userId || ""),
    );
    res.locals.currentPath = req.path;
    res.locals.currentUser = signedIn
      ? {
          id: signedIn._id,
          role: signedIn.role,
          name: signedIn.name,
          phone: signedIn.phone || "",
          createdAt: signedIn.createdAt,
        }
      : null;
    res.locals.vendorShop =
      signedIn && signedIn.shop ? { name: "Canteen", slug: "canteen" } : null;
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
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  if (browser) await browser.close();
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
  vendorAUser = null;

  shopA = await Shop.create({ name: "Canteen A", slug: "canteen-a" });
  shopB = await Shop.create({ name: "Canteen B", slug: "canteen-b" });

  vendorA = await User.create({
    name: "Vendor A",
    email: "vendor.a@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    phone: "9000000001",
    shop: shopA._id,
  });
  vendorB = await User.create({
    name: "Vendor B",
    email: "vendor.b@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    phone: "9000000002",
    shop: shopB._id,
  });

  studentA = await User.create({
    name: "Asha Verma",
    email: "asha@flashfoods.test",
    passwordHash: "hash",
    role: "student",
    phone: "9876543210",
  });
  studentB = await User.create({
    name: "Rohit Sen",
    email: "rohit@flashfoods.test",
    passwordHash: "hash",
    role: "student",
    phone: "9123456780",
  });
  noPhoneStudent = await User.create({
    name: "Neha Rao",
    email: "neha@flashfoods.test",
    passwordHash: "hash",
    role: "student",
    phone: "",
  });
});

async function makeOrder({
  shop = shopA,
  customer = studentA,
  status = "completed",
  pickupOtp = "846221",
  items,
  total = 90,
  cancellationActor,
} = {}) {
  return Order.create({
    customer: customer._id,
    shop: shop._id,
    items: items || [
      { name: "Badam Milk", price: 40, quantity: 1, variantName: "Regular", variantPrice: 45 },
      { name: "Masala Tea", price: 25, quantity: 2 },
    ],
    total,
    pickupOtp,
    status,
    cancellationActor: cancellationActor || (status === "cancelled" ? "vendor" : undefined),
    collectedAt: status === "completed" ? new Date() : null,
  });
}

function fetchAs(pathname, as) {
  return fetch(`${baseUrl}${pathname}?as=${as}`, {
    redirect: "manual",
    headers: { Accept: "text/html" },
  });
}

// --- Completed / cancelled cards ------------------------------------------

test("completed card shows pickup OTP, student contact and every item", async () => {
  const order = await makeOrder();
  const html = await (await fetchAs("/vendor/orders/completed", "va")).text();

  assert.ok(html.includes("Pickup OTP"));
  assert.ok(html.includes("846221"));
  assert.equal(html.includes(`#${String(order._id).slice(-6).toUpperCase()}`), false);

  assert.ok(html.includes("Asha Verma"));
  assert.ok(html.includes('href="tel:+919876543210"'));
  assert.ok(html.includes("+91 98765 43210"));

  assert.ok(html.includes("Badam Milk"));
  assert.ok(html.includes("Regular"));
  assert.ok(html.includes("Masala Tea"));
  assert.ok(html.includes("&times;1"));
  assert.ok(html.includes("&times;2"));
  assert.equal((html.match(/vendor-order-card__item-name/g) || []).length, 2);

  assert.ok(html.includes("Completed"));
  assert.ok(html.includes("Dine In"));
  assert.ok(html.includes("Pickup:"));
  assert.ok(html.includes("90.00"));
  assert.ok(html.includes(`/vendor/orders/${order._id}`));
});

test("only completed cards expose the bill action", async () => {
  await makeOrder();
  const cancelled = await makeOrder({ status: "cancelled", pickupOtp: "111111" });

  const html = await (await fetchAs("/vendor/orders/completed", "va")).text();
  const cards = html.split("<article").slice(1);
  const completedCard = cards.find((card) =>
    card.includes('data-order-status="completed"'),
  );
  const cancelledCard = cards.find((card) =>
    card.includes('data-order-status="cancelled"'),
  );
  assert.ok(completedCard && cancelledCard);

  assert.ok(completedCard.includes("vendor-order-card__bill"));
  assert.ok(completedCard.includes("Generate / Download Bill"));
  assert.match(
    completedCard,
    /\/vendor\/orders\/[a-f0-9]{24}\/invoice\?download=1/,
  );
  assert.equal(cancelledCard.includes("vendor-order-card__bill"), false);
  assert.equal(
    cancelledCard.includes(`/vendor/orders/${cancelled._id}/invoice`),
    false,
  );
});

test("completed order detail exposes the bill action, cancelled does not", async () => {
  const completed = await makeOrder();
  const cancelled = await makeOrder({ status: "cancelled", pickupOtp: "222333" });

  const completedHtml = await (
    await fetchAs(`/vendor/orders/${completed._id}`, "va")
  ).text();
  assert.ok(completedHtml.includes("Generate / Download Bill"));
  assert.ok(
    completedHtml.includes(
      `/vendor/orders/${completed._id}/invoice?download=1`,
    ),
  );

  const cancelledHtml = await (
    await fetchAs(`/vendor/orders/${cancelled._id}`, "va")
  ).text();
  assert.equal(cancelledHtml.includes("Generate / Download Bill"), false);
  assert.equal(
    cancelledHtml.includes(`/vendor/orders/${cancelled._id}/invoice`),
    false,
  );
});

test("bill disclosure expands and stays clickable at mobile and desktop widths", async () => {
  await makeOrder();
  const page = await browser.newPage();
  try {
    for (const width of [360, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${baseUrl}/vendor/orders/completed?as=va`, {
        waitUntil: "domcontentloaded",
      });

      const card = page.locator(".vendor-order-card").first();
      const summary = card.locator("summary");
      await summary.click();
      assert.equal(page.url(), `${baseUrl}/vendor/orders/completed?as=va`);
      assert.equal(await card.locator("details").evaluate((el) => el.open), true);

      const link = card.locator('a:has-text("Generate / Download Bill")');
      assert.ok(await link.isVisible());
      const box = await link.boundingBox();
      assert.ok(box && box.width > 0 && box.height > 0);

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      assert.ok(overflow <= 1, `bill action overflows by ${overflow}px at ${width}px`);
    }
  } finally {
    await page.close();
  }
});

test("cancelled order without an OTP shows OTP unavailable, never the order id", async () => {
  const order = await makeOrder({ status: "cancelled", pickupOtp: "111111" });
  await Order.updateOne({ _id: order._id }, { $unset: { pickupOtp: 1 } });

  const html = await (await fetchAs("/vendor/orders/completed", "va")).text();

  assert.ok(html.includes("OTP unavailable"));
  assert.equal(html.includes("111111"), false);
  assert.equal(html.includes(`#${String(order._id).slice(-6).toUpperCase()}`), false);
  // The cancelled order still shows the student's details.
  assert.ok(html.includes("Asha Verma"));
  assert.ok(html.includes('href="tel:+919876543210"'));
});

test("missing student phone falls back without a tel link", async () => {
  await makeOrder({ customer: noPhoneStudent, status: "cancelled", pickupOtp: "222333" });

  const html = await (await fetchAs("/vendor/orders/completed", "va")).text();
  const card = html.split('<article')[1] || "";

  assert.ok(card.includes("Neha Rao"));
  assert.ok(card.includes("Phone not available"));
  assert.equal(card.includes("tel:"), false);
});

// --- Order detail page -----------------------------------------------------

test("order detail page adds the student phone and keeps every existing field", async () => {
  const order = await makeOrder();

  const html = await (await fetchAs(`/vendor/orders/${order._id}`, "va")).text();
  const orderNumber = `#${String(order._id).slice(-6).toUpperCase()}`;

  assert.ok(html.includes("Student Phone"));
  assert.ok(html.includes('href="tel:+919876543210"'));
  assert.ok(html.includes("+91 98765 43210"));

  for (const field of [
    "Order Number",
    orderNumber,
    "Customer Name",
    "Asha Verma",
    "Shop Name",
    "Canteen A",
    "Order Type",
    "Order Status",
    "Pickup Time",
    "Pickup OTP",
    "846221",
    "Total Amount",
    "Payment Status",
    "Transaction ID",
    "Refund Status",
    "Order Placed Time",
    "Order Collected",
    "Items Ordered",
    "Badam Milk",
    "Masala Tea",
    "Order Timeline",
    "Collected By Customer",
  ]) {
    assert.ok(html.includes(field), `detail page is missing: ${field}`);
  }
});

test("order detail page handles a missing student phone gracefully", async () => {
  const order = await makeOrder({ customer: noPhoneStudent });

  const html = await (await fetchAs(`/vendor/orders/${order._id}`, "va")).text();

  assert.ok(html.includes("Student Phone"));
  assert.ok(html.includes("Not available"));
  assert.equal(html.includes("tel:"), false);
  assert.ok(html.includes("Customer Name"));
});

// --- Ownership -------------------------------------------------------------

test("a vendor cannot see or open another shop's order details", async () => {
  const ownOrder = await makeOrder();
  const otherOrder = await makeOrder({
    shop: shopB,
    customer: studentB,
    pickupOtp: "999888",
  });

  const list = await (await fetchAs("/vendor/orders/completed", "va")).text();
  assert.ok(list.includes("Asha Verma"));
  assert.equal(list.includes("Rohit Sen"), false);
  assert.equal(list.includes("999888"), false);

  const detail = await fetchAs(`/vendor/orders/${otherOrder._id}`, "va");
  assert.equal(detail.status, 302);
  assert.equal(detail.headers.get("location"), "/vendor/orders/pending");

  const mine = await fetchAs(`/vendor/orders/${ownOrder._id}`, "va");
  assert.equal(mine.status, 200);
});

// --- Search + filter chips -----------------------------------------------

async function openCompletedList() {
  const page = await browser.newPage();
  await page.goto(`${baseUrl}/vendor/orders/completed?as=va`, {
    waitUntil: "domcontentloaded",
  });
  return page;
}

async function visibleCardCount(page) {
  return page.locator("[data-order-search]:visible").count();
}

async function chipCount(page, key) {
  return (await page.locator("[data-order-count='" + key + "']").first().textContent()).trim();
}

test("chip counts render server-side and All is selected by default", async () => {
  await makeOrder();
  await makeOrder({ status: "cancelled" });
  await makeOrder({ status: "cancelled" });

  const page = await openCompletedList();
  try {
    assert.equal(await chipCount(page, "all"), "3");
    assert.equal(await chipCount(page, "completed"), "1");
    assert.equal(await chipCount(page, "cancelled"), "2");
    assert.equal(await visibleCardCount(page), 3);
    assert.ok(
      await page.locator("[data-order-filter='all']").evaluate((el) => el.classList.contains("is-active")),
    );
  } finally {
    await page.close();
  }
});

test("search by student name is case-insensitive and trims whitespace", async () => {
  await makeOrder({ pickupOtp: "100001", customer: studentA }); // Asha Verma
  await makeOrder({ pickupOtp: "100002", customer: studentB, status: "cancelled" }); // Rohit Sen

  const page = await openCompletedList();
  try {
    assert.equal(await visibleCardCount(page), 2);
    await page.locator("#vendor-order-search-input").fill("asha");
    await page.waitForTimeout(300);
    assert.equal(await visibleCardCount(page), 1);
    await page.locator("#vendor-order-search-input").fill("  ASHA  ");
    await page.waitForTimeout(300);
    assert.equal(await visibleCardCount(page), 1);
    await page.locator("#vendor-order-search-input").fill("zzzzzz");
    await page.waitForTimeout(300);
    assert.equal(await visibleCardCount(page), 0);
    assert.ok(await page.locator("#vendor-order-search-empty").isVisible());
  } finally {
    await page.close();
  }
});

test("search by pickup OTP preserves leading zeros (treated as a string)", async () => {
  await makeOrder({ pickupOtp: "012345", customer: studentA });
  await makeOrder({ pickupOtp: "12345", customer: studentB }); // different OTP, no leading zero

  const page = await openCompletedList();
  try {
    await page.locator("#vendor-order-search-input").fill("012345");
    await page.waitForTimeout(300);
    assert.equal(await visibleCardCount(page), 1);
    const visible = page.locator("[data-order-search]:not([hidden])");
    assert.ok((await visible.first().innerText()).includes("012345"));
  } finally {
    await page.close();
  }
});

test("search by item name returns the whole multi-item order", async () => {
  await makeOrder({
    pickupOtp: "200001",
    items: [
      { name: "Badam Milk", price: 40, quantity: 1, variantName: "Regular", variantPrice: 45 },
      { name: "Masala Tea", price: 25, quantity: 2 },
    ],
    total: 90,
  });
  await makeOrder({ pickupOtp: "200002", items: [{ name: "Veg Sandwich", price: 60, quantity: 1 }], total: 60 });

  const page = await openCompletedList();
  try {
    await page.locator("#vendor-order-search-input").fill("Badam Milk");
    await page.waitForTimeout(300);
    assert.equal(await visibleCardCount(page), 1);
    // Matching one item returns the entire order (both items present).
    assert.ok(
      (await page.locator("[data-order-search]:not([hidden])").first().innerText()).includes(
        "Masala Tea",
      ),
    );
    await page.locator("#vendor-order-search-input").fill("Masala Tea");
    await page.waitForTimeout(300);
    assert.equal(await visibleCardCount(page), 1);
    await page.locator("#vendor-order-search-input").fill("Veg Sandwich");
    await page.waitForTimeout(300);
    assert.equal(await visibleCardCount(page), 1);
  } finally {
    await page.close();
  }
});
test("search combines with the Completed chip", async () => {
  await makeOrder({
    pickupOtp: "300001",
    customer: studentA,
    items: [{ name: "Badam Milk", price: 40, quantity: 1 }],
    total: 40,
  });
  await makeOrder({
    pickupOtp: "300002",
    customer: studentB,
    status: "cancelled",
    items: [{ name: "Badam Milk", price: 40, quantity: 1 }],
    total: 40,
  });

  const page = await openCompletedList();
  try {
    await page.locator("#vendor-order-search-input").fill("Badam Milk");
    await page.waitForTimeout(300);
    assert.equal(await visibleCardCount(page), 2);
    await page.locator("[data-order-filter='completed']").click();
    assert.equal(await visibleCardCount(page), 1);
    assert.ok(
      await page
        .locator("[data-order-filter='completed']")
        .evaluate((el) => el.classList.contains("is-active")),
    );
    await page.locator("[data-order-filter='all']").click();
    assert.equal(await visibleCardCount(page), 2);
  } finally {
    await page.close();
  }
});

test("search combines with the Cancelled chip", async () => {
  await makeOrder({
    pickupOtp: "400001",
    customer: studentA,
    items: [{ name: "Badam Milk", price: 40, quantity: 1 }],
    total: 40,
  });
  await makeOrder({
    pickupOtp: "400002",
    customer: studentA,
    status: "cancelled",
    items: [{ name: "Badam Milk", price: 40, quantity: 1 }],
    total: 40,
  });
  await makeOrder({
    pickupOtp: "400003",
    customer: studentB,
    status: "cancelled",
    items: [{ name: "Masala Tea", price: 25, quantity: 1 }],
    total: 25,
  });

  const page = await openCompletedList();
  try {
    await page.locator("#vendor-order-search-input").fill("Badam Milk");
    await page.waitForTimeout(300);
    await page.locator("[data-order-filter='cancelled']").click();
    assert.equal(await visibleCardCount(page), 1); // only Asha's cancelled Badam Milk
    // Clearing the search restores the selected status filter's full result set.
    await page.locator("#vendor-order-search-input").fill("");
    await page.waitForTimeout(300);
    assert.equal(await visibleCardCount(page), 2); // both cancelled orders
    assert.ok(
      await page
        .locator("[data-order-filter='cancelled']")
        .evaluate((el) => el.classList.contains("is-active")),
    );
  } finally {
    await page.close();
  }
});

test("chip counts update consistently with the search query", async () => {
  await makeOrder({
    pickupOtp: "500001",
    customer: studentA,
    items: [{ name: "Badam Milk", price: 40, quantity: 1 }],
    total: 40,
  });
  await makeOrder({
    pickupOtp: "500002",
    customer: studentB,
    status: "cancelled",
    items: [{ name: "Masala Tea", price: 25, quantity: 1 }],
    total: 25,
  });

  const page = await openCompletedList();
  try {
    assert.equal(await chipCount(page, "all"), "2");
    assert.equal(await chipCount(page, "completed"), "1");
    assert.equal(await chipCount(page, "cancelled"), "1");

    await page.locator("#vendor-order-search-input").fill("Badam Milk");
    await page.waitForTimeout(300);
    assert.equal(await chipCount(page, "all"), "1");
    assert.equal(await chipCount(page, "completed"), "1");
    assert.equal(await chipCount(page, "cancelled"), "0");

    // Clearing the search restores the selected filter's complete result set.
    await page.locator("#vendor-order-search-input").fill("");
    await page.waitForTimeout(300);
    assert.equal(await chipCount(page, "all"), "2");
    assert.equal(await chipCount(page, "completed"), "1");
    assert.equal(await chipCount(page, "cancelled"), "1");
  } finally {
    await page.close();
  }
});

test("clearing the search restores the selected status filter's results", async () => {
  await makeOrder({ pickupOtp: "600001", customer: studentA, status: "completed" });
  await makeOrder({ pickupOtp: "600002", customer: studentB, status: "cancelled" });

  const page = await openCompletedList();
  try {
    await page.locator("[data-order-filter='cancelled']").click();
    assert.equal(await visibleCardCount(page), 1);
    await page.locator("#vendor-order-search-input").fill("zzzzzz");
    await page.waitForTimeout(300);
    assert.equal(await visibleCardCount(page), 0);
    assert.ok(await page.locator("#vendor-order-search-empty").isVisible());
    await page.locator("#vendor-order-search-clear").click();
    assert.equal(await visibleCardCount(page), 1); // cancelled filter restored
    assert.equal(await page.locator("#vendor-order-search-input").inputValue(), "");
    assert.ok(
      await page
        .locator("[data-order-filter='cancelled']")
        .evaluate((el) => el.classList.contains("is-active")),
    );
  } finally {
    await page.close();
  }
});

test("search only exposes the authenticated vendor's own shop orders", async () => {
  await makeOrder({ pickupOtp: "700001", customer: studentA, shop: shopA }); // vendor A's shop
  await makeOrder({ pickupOtp: "700002", customer: studentB, shop: shopB }); // vendor B's shop

  const page = await openCompletedList(); // signed in as vendor A
  try {
    await page.locator("#vendor-order-search-input").fill("700002");
    await page.waitForTimeout(300);
    assert.equal(await visibleCardCount(page), 0); // cannot see another shop's order by OTP
    await page.locator("#vendor-order-search-input").fill("700001");
    await page.waitForTimeout(300);
    assert.equal(await visibleCardCount(page), 1);
  } finally {
    await page.close();
  }
});
// --- Restored presentation ------------------------------------------------

test("completed-order toolbar, grid and card styles are applied", async () => {
  await makeOrder();
  const page = await browser.newPage();
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${baseUrl}/vendor/orders/completed?as=va`, {
      waitUntil: "domcontentloaded",
    });
    const styles = await page.evaluate(() => {
      const read = (selector) => getComputedStyle(document.querySelector(selector));
      const phone = document.querySelector(".vendor-order-card__student-phone").getBoundingClientRect();
      return {
        toolbar: read(".inv-toolbar").display,
        filterRadius: read(".inv-filter").borderRadius,
        grid: read(".vendor-order-grid").display,
        gridGap: read(".vendor-order-grid").gap,
        card: read(".vendor-order-card").display,
        otpSize: read(".vendor-order-card__otp").fontSize,
        studentNameSize: read(".vendor-order-card__student-name").fontSize,
        itemWrap: read(".vendor-order-card__item-name").overflowWrap,
        phoneDisplay: read(".vendor-order-card__student-phone").display,
        phoneHeight: Math.round(phone.height),
      };
    });

    assert.equal(styles.toolbar, "flex");
    assert.equal(styles.filterRadius, "999px");
    assert.equal(styles.grid, "grid");
    assert.equal(styles.gridGap, "16px");
    assert.equal(styles.card, "grid");
    // The existing `.vendor-order-card h2` rule intentionally wins over the
    // component's 26px declaration (same as before 5b220db).
    assert.equal(styles.otpSize, "20px");
    assert.equal(styles.studentNameSize, "16px");
    assert.equal(styles.itemWrap, "anywhere");
    // It is a flex item inside `.vendor-order-card__student`, so the browser
    // blockifies inline-flex to flex; the 44px height remains the contract.
    assert.equal(styles.phoneDisplay, "flex");
    assert.ok(styles.phoneHeight >= 44, `phone target is ${styles.phoneHeight}px`);
  } finally {
    await page.close();
  }
});

// --- Responsive ------------------------------------------------------------

test("cards fit mobile widths and still open the order detail page", async () => {
  const order = await makeOrder({
    items: [
      {
        name: "Extra Long Special Paneer Butter Masala With Butter Naan Combo",
        price: 120,
        quantity: 3,
        variantName: "Family Pack",
        variantPrice: 120,
      },
      { name: "Masala Tea", price: 25, quantity: 2 },
    ],
    total: 410,
  });
  await makeOrder({
    status: "cancelled",
    pickupOtp: "333444",
    customer: noPhoneStudent,
  });

  const page = await browser.newPage();
  try {
    for (const url of [
      "/vendor/orders/completed?as=va",
      `/vendor/orders/${order._id}?as=va`,
    ]) {
      for (const width of [320, 360, 375, 390, 414, 430, 768, 1024, 1280, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${baseUrl}${url}`, { waitUntil: "domcontentloaded" });
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        assert.ok(overflow <= 1, `${url} overflows by ${overflow}px at ${width}px`);
      }
    }

    await page.setViewportSize({ width: 375, height: 900 });
    await page.goto(`${baseUrl}/vendor/orders/completed?as=va`, {
      waitUntil: "domcontentloaded",
    });

    const phoneBox = await page.locator(".vendor-order-card__student-phone").first().boundingBox();
    assert.ok(
      phoneBox && Math.round(phoneBox.height) >= 44,
      `phone target is ${phoneBox && phoneBox.height}px`,
    );
    const otpTexts = (await page.locator(".vendor-order-card__otp").allInnerTexts()).map((t) =>
      t.trim(),
    );
    assert.ok(otpTexts.includes("846221"), `missing completed OTP: ${otpTexts.join(", ")}`);
    assert.ok(otpTexts.includes("333444"), `missing cancelled OTP: ${otpTexts.join(", ")}`);

    const overlay = page.locator(".vendor-order-card__overlay").first();
    const href = await overlay.getAttribute("href");
    assert.match(href, /^\/vendor\/orders\/[a-f0-9]{24}$/);
    await overlay.click({ position: { x: 8, y: 8 } });
    await page.waitForURL(`**${href}`);
    assert.ok((await page.title()).length > 0);
  } finally {
    await page.close();
  }
});
