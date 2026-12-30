import "./helpers/notification-modal-test-setup.js";
import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import flash from "connect-flash";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { chromium } from "@playwright/test";
import { Shop } from "../../models/Shop.js";
import { User } from "../../models/User.js";
import { MenuItem } from "../../models/MenuItem.js";
import { Order } from "../../models/Order.js";
import { authRouter } from "../../routes/auth.js";
import { vendorRouter } from "../../routes/vendor.js";
import { shopsRouter } from "../../routes/shops.js";
import { cartRouter } from "../../routes/cart.js";
import { ordersRouter } from "../../routes/orders.js";
import { attachUser } from "../../middleware/auth.js";
import { mapsLinkRouter } from "../../routes/api/maps-link.js";
import { formatTimeLabel, istMinutesOfDay } from "../../utils/shop-hours.js";
import { categoryTimingState } from "../../utils/category-timings.js";
import { startOfIstMonth } from "../../utils/admin.js";
import {
  formatLocalDateTime,
  formatPickupTime,
  getPickupUrgency,
} from "../../utils/time.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");
const PUBLIC_DIR = path.join(__dirname, "..", "..", "public");
const CATEGORY = "HOT BEVERAGES (REGULAR)";
const VENDOR_PASSWORD = "vendorpass";
const STUDENT_PASSWORD = "studentpass";

let mongo;
let server;
let baseUrl;
let browser;
let shop;
let vendor;
let student;
let item;

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());

  const app = express();
  app.set("view engine", "ejs");
  app.set("views", VIEWS_DIR);
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(express.static(PUBLIC_DIR));
  app.use(session({ secret: "category-timings-browser", resave: false, saveUninitialized: false }));
  app.use(flash());
  app.use(attachUser);
  app.use((req, res, next) => {
    res.locals.currentPath = req.path;
    res.locals.currentUser = req.user
      ? {
          id: req.user._id,
          role: req.user.role,
          name: req.user.name,
          phone: req.user.phone || "",
          createdAt: req.user.createdAt,
        }
      : null;
    res.locals.vendorShop =
      req.user && req.user.role === "vendor" && req.user.shop
        ? { _id: req.user.shop, name: "Testing Canteen", slug: "testing" }
        : null;
    res.locals.cartCount = 0;
    res.locals.flash = {
      success: req.flash("success"),
      error: req.flash("error"),
    };
    res.locals.env = { RAZORPAY_KEY_ID: undefined };
    res.locals.firebaseConfig = null;
    res.locals.appVersion = { version: "test", buildId: "test", buildTimestamp: null };
    res.locals.assetVersion = "test";
    res.locals.formatPickupTime = formatPickupTime;
    res.locals.formatLocalDateTime = formatLocalDateTime;
    res.locals.getPickupUrgency = getPickupUrgency;
    next();
  });
  app.use(authRouter);
  app.use("/api", mapsLinkRouter);
  app.use(vendorRouter);
  app.use(shopsRouter);
  app.use(cartRouter);
  app.use(ordersRouter);

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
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
  shop = await Shop.create({
    name: "Testing Canteen",
    slug: "testing",
    isOpen: true,
    isActive: true,
  });
  vendor = await User.create({
    name: "Testing Vendor",
    email: "vendor.testing@flashfoods.test",
    passwordHash: await bcrypt.hash(VENDOR_PASSWORD, 10),
    role: "vendor",
    shop: shop._id,
  });
  student = await User.create({
    name: "Testing Student",
    email: "student.testing@flashfoods.test",
    passwordHash: await bcrypt.hash(STUDENT_PASSWORD, 10),
    role: "student",
    phone: "9876543210",
  });
  await Shop.updateOne({ _id: shop._id }, { $set: { vendor: vendor._id } });
  item = await MenuItem.create({
    shop: shop._id,
    name: "Filter Coffee",
    category: CATEGORY,
    price: 30,
    available: true,
    manualAvailable: true,
    variants: [{ label: "Regular", price: 30 }],
  });
});

function hhmm(totalMinutes) {
  const minutes = ((totalMinutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function closedWindowNow() {
  const nowMin = istMinutesOfDay();
  if (nowMin === 0) return { startTime: "23:00", endTime: "00:00" };
  return { startTime: "00:00", endTime: hhmm(nowMin) };
}

function openWindowNow() {
  const nowMin = istMinutesOfDay();
  return { startTime: hhmm(nowMin - 1), endTime: hhmm(nowMin + 2) };
}

function beforeWindowSoon(offsetStart = 10, duration = 30) {
  const nowMin = istMinutesOfDay();
  return {
    startTime: hhmm(nowMin + offsetStart),
    endTime: hhmm(nowMin + offsetStart + duration),
  };
}

async function newContextPage() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith(baseUrl)) return route.continue();
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  return { context, page };
}

async function login(page, email, password) {
  await page.goto(`${baseUrl}/login`, { waitUntil: "domcontentloaded" });
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill(password);
  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded" }),
    page.locator('form[action="/login"] button[type="submit"]').click(),
  ]);
}

test("browser: vendor adds a closed timing, sees success, reloads persisted row, students see closed UI + 403", async () => {
  const { context: vendorContext, page } = await newContextPage();
  try {
    await login(page, vendor.email, VENDOR_PASSWORD);
    await page.goto(`${baseUrl}/vendor/menu`, { waitUntil: "domcontentloaded" });

    const card = page.locator(".card", { hasText: "Category Timings" });
    await card.waitFor({ state: "visible" });
    const hint = page.locator("[data-category-timings-empty-hint]");
    assert.equal(await hint.isVisible(), true, "empty-state hint must be visible before saving");
    assert.match(await hint.innerText(), /No timings set/);

    const templateSelect = page.locator('[data-timing-template] select');
    assert.equal(await templateSelect.isDisabled(), true, "template controls must not submit with the form");

    const addBtn = page.getByRole("button", { name: "Add Timing" });
    assert.equal(await addBtn.isVisible(), true);
    assert.equal(await addBtn.isEnabled(), true);
    const beforeRows = await page.locator(".timing-row:not([data-timing-template])").count();
    await addBtn.click();
    const afterRows = await page.locator(".timing-row:not([data-timing-template])").count();
    assert.equal(afterRows, beforeRows + 1, "clicking Add Timing must add a row");

    const newRow = page.locator('.timing-row[data-timing-index="3"]');
    await newRow.waitFor({ state: "visible" });
    const options = await newRow.locator("select option").evaluateAll((els) =>
      els.map((el) => el.value),
    );
    assert.ok(options.includes(CATEGORY), `dropdown missing ${CATEGORY}: ${options.join(",")}`);

    const { startTime, endTime } = closedWindowNow();
    await newRow.locator("select").selectOption(CATEGORY);
    await newRow.locator('input[type="time"]').nth(0).fill(startTime);
    // Missing end time is rejected with a specific reason.
    await Promise.all([
      page.waitForNavigation({ waitUntil: "domcontentloaded" }),
      page.getByRole("button", { name: "Save Timings" }).click(),
    ]);
    const errorFlash = page.locator(".flash--error");
    await errorFlash.waitFor({ state: "visible" });
    assert.match(await errorFlash.innerText(), /both start and end times are required/i);
    assert.equal((await Shop.findById(shop._id).lean()).categoryTimings.length, 0);

    // Fill a row and save for real.
    const row = page.locator('.timing-row[data-timing-index="0"]');
    await row.locator("select").selectOption(CATEGORY);
    await row.locator('input[type="time"]').nth(0).fill(startTime);
    await row.locator('input[type="time"]').nth(1).fill(endTime);
    await Promise.all([
      page.waitForNavigation({ waitUntil: "domcontentloaded" }),
      page.getByRole("button", { name: "Save Timings" }).click(),
    ]);
    const successFlash = page.locator(".flash--success");
    await successFlash.waitFor({ state: "visible" });
    assert.match(await successFlash.innerText(), /Category timings saved/);

    const stored = await Shop.findById(shop._id).lean();
    assert.deepEqual(
      stored.categoryTimings.map((t) => ({
        category: t.category,
        startTime: t.startTime,
        endTime: t.endTime,
      })),
      [{ category: CATEGORY, startTime, endTime }],
    );

    await page.reload({ waitUntil: "domcontentloaded" });
    const savedRow = page.locator('.timing-row[data-timing-index="0"]');
    assert.equal(await savedRow.locator("select").inputValue(), CATEGORY);
    assert.equal(await savedRow.locator('input[type="time"]').nth(0).inputValue(), startTime);
    assert.equal(await savedRow.locator('input[type="time"]').nth(1).inputValue(), endTime);
    assert.equal(await page.locator("[data-category-timings-empty-hint]").count(), 0);

    const { context: studentContext, page: studentPage } = await newContextPage();
    try {
      await login(studentPage, student.email, STUDENT_PASSWORD);
      await studentPage.goto(`${baseUrl}/shops/testing`, { waitUntil: "domcontentloaded" });
      const itemRow = studentPage.locator(`tr[data-item-id="${item._id}"]`);
      assert.equal(await itemRow.getAttribute("data-available"), "false");
      const rowText = await itemRow.innerText();
      assert.match(rowText, /Unavailable today/);
      assert.match(rowText, /Back tomorrow/i);
      assert.equal(await itemRow.locator(".category-pickup-chip").count(), 0);
      const disabledAdd = itemRow.locator("button[disabled]");
      assert.equal(await disabledAdd.count(), 1);
      assert.equal(await disabledAdd.getAttribute("aria-disabled"), "true");
      assert.equal(await itemRow.locator('form[action="/cart/add"]').count(), 0);

      const rejected = await studentContext.request.post(`${baseUrl}/cart/add`, {
        form: { menuItemId: String(item._id), quantity: "1" },
        headers: { Accept: "application/json" },
      });
      assert.equal(rejected.status(), 403);
      const rejectedBody = await rejected.json();
      assert.match(rejectedBody.error, /available again tomorrow/);
      assert.match(rejectedBody.error, /Pickup only/);
    } finally {
      await studentContext.close();
    }

    // Automatic next-day recovery is computed from injected now (no cron).
    const fixedTiming = { startTime: "09:00", endTime: "11:00" };
    assert.equal(
      categoryTimingState(fixedTiming, new Date("2026-12-16T06:30:00.000Z")), // 12:00 IST
      "closed",
    );
    assert.equal(
      categoryTimingState(fixedTiming, new Date("2026-12-17T04:30:00.000Z")), // 10:00 IST next day
      "open",
    );
  } finally {
    await vendorContext.close();
  }
});

test("browser: before-window item shows pickup chip, adds to cart, filters slots and checks out", async () => {
  const nowMin = istMinutesOfDay();
  const startTime = hhmm(nowMin + 10);
  const endTime = hhmm(nowMin + 40);
  assert.ok(nowMin + 40 < 1440, "test expects daytime IST");
  const startMin = nowMin + 10;
  const endMin = nowMin + 40;
  await Shop.updateOne(
    { _id: shop._id },
    {
      $set: {
        pickupSlots: {
          enabled: true,
          startTime: "00:00",
          endTime: "23:59",
          durationMinutes: 5,
          capacity: 10,
        },
        categoryTimings: [{ category: CATEGORY, startTime, endTime }],
      },
    },
  );

  const { context, page } = await newContextPage();
  try {
    await login(page, student.email, STUDENT_PASSWORD);
    await page.goto(`${baseUrl}/shops/testing`, { waitUntil: "domcontentloaded" });
    const itemRow = page.locator(`tr[data-item-id="${item._id}"]`);
    assert.equal(await itemRow.getAttribute("data-available"), "true");
    const rowText = await itemRow.innerText();
    const chipText = `Pickup only ${formatTimeLabel(startTime)} – ${formatTimeLabel(endTime)}`;
    assert.ok(rowText.includes(chipText), `missing pickup chip: ${rowText}`);
    assert.equal(await itemRow.locator(".category-pickup-chip").count(), 1);
    assert.equal(await itemRow.locator(".avail-badge--yes").count(), 0);
    assert.equal(await itemRow.locator('form[action="/cart/add"]').count(), 1);

    const added = await context.request.post(`${baseUrl}/cart/add`, {
      form: { menuItemId: String(item._id), quantity: "1" },
      maxRedirects: 0,
    });
    assert.equal(added.status(), 302);

    await page.goto(`${baseUrl}/cart`, { waitUntil: "domcontentloaded" });
    const selectMatch = (await page.content()).match(/<select id="pickupTime"[^>]*>([\s\S]*?)<\/select>/);
    assert.ok(selectMatch, "pickupTime select missing");
    const values = [...selectMatch[1].matchAll(/<option value="([^"]+)"/g)]
      .map((match) => match[1])
      .filter(Boolean);
    assert.ok(values.length > 0, "expected slots inside the category window");
    for (const iso of values) {
      const start = new Date(iso);
      const end = new Date(start.getTime() + 5 * 60000);
      const slotStart = istMinutesOfDay(start);
      let slotEnd = istMinutesOfDay(end);
      if (slotEnd <= slotStart) slotEnd += 1440;
      assert.ok(
        slotStart >= startMin && slotEnd <= endMin,
        `slot ${iso} (${slotStart}-${slotEnd}) outside window ${startMin}-${endMin}`,
      );
    }
    assert.equal(await page.locator("#pickup-window-notice").isHidden(), true);

    const firstSlot = values[0];
    const checkout = await context.request.post(`${baseUrl}/orders/checkout`, {
      form: { orderType: "dinein", fulfillmentType: "pickup", pickupTime: firstSlot },
      maxRedirects: 0,
    });
    assert.equal(checkout.status(), 302);
    const location = checkout.headers()["location"] || "";
    assert.match(location, /^\/orders\/[a-f0-9]{24}$/);
    const order = await Order.findById(location.split("/").pop()).lean();
    assert.ok(order);
    assert.equal(order.fulfillmentType, "pickup");
    assert.equal(new Date(order.pickupTime).toISOString(), firstSlot);
  } finally {
    await context.close();
  }
});

test("browser: manual unavailability keeps its existing rendering even with an open window", async () => {
  const open = openWindowNow();
  await Shop.updateOne(
    { _id: shop._id },
    { $set: { categoryTimings: [{ category: CATEGORY, startTime: open.startTime, endTime: open.endTime }] } },
  );
  await MenuItem.updateOne({ _id: item._id }, { $set: { manualAvailable: false } });

  const { context, page } = await newContextPage();
  try {
    await login(page, student.email, STUDENT_PASSWORD);
    await page.goto(`${baseUrl}/shops/testing`, { waitUntil: "domcontentloaded" });
    const itemRow = page.locator(`tr[data-item-id="${item._id}"]`);
    assert.equal(await itemRow.getAttribute("data-available"), "false");
    const rowText = await itemRow.innerText();
    assert.match(rowText, /Unavailable/);
    assert.ok(!rowText.includes("Unavailable today"));
    assert.equal(await itemRow.locator(".category-pickup-chip").count(), 0);
    const actionText = await itemRow.locator("[data-availability-action]").innerText();
    assert.match(actionText, /Unavailable/);
    assert.equal(await itemRow.locator('form[action="/cart/add"]').count(), 0);
  } finally {
    await context.close();
  }
});

test("browser: live socket menu:availability preserves category chip and closed state", async () => {
  const open = openWindowNow();
  await Shop.updateOne(
    { _id: shop._id },
    { $set: { categoryTimings: [{ category: CATEGORY, startTime: open.startTime, endTime: open.endTime }] } },
  );
  const { context, page } = await newContextPage();
  try {
    await context.addInitScript(() => {
      window.__socketHandlers = {};
      window.io = function () {
        return {
          on: function (event, handler) {
            window.__socketHandlers[event] = handler;
          },
          emit: function () {},
        };
      };
    });
    await login(page, student.email, STUDENT_PASSWORD);
    await page.goto(`${baseUrl}/shops/testing`, { waitUntil: "domcontentloaded" });
    let itemRow = page.locator(`tr[data-item-id="${item._id}"]`);
    assert.equal(await itemRow.locator(".category-pickup-chip").count(), 1);
    await page.evaluate((id) => {
      window.__socketHandlers["menu:availability"]([
        { id, available: true, outOfStock: false, quantity: 5 },
      ]);
    }, String(item._id));
    itemRow = page.locator(`tr[data-item-id="${item._id}"]`);
    assert.equal(await itemRow.getAttribute("data-available"), "true");
    assert.equal(await itemRow.locator(".category-pickup-chip").count(), 1);
    assert.match(await itemRow.innerText(), /Pickup only/);
    assert.equal(await itemRow.locator(".avail-badge--yes").count(), 0);
    assert.equal(await itemRow.locator('form[action="/cart/add"]').count(), 1);

    const closed = closedWindowNow();
    await Shop.updateOne(
      { _id: shop._id },
      { $set: { categoryTimings: [{ category: CATEGORY, startTime: closed.startTime, endTime: closed.endTime }] } },
    );
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => Boolean(window.__socketHandlers && window.__socketHandlers["menu:availability"]));
    await page.evaluate((id) => {
      window.__socketHandlers["menu:availability"]([
        { id, available: true, outOfStock: false, quantity: 5 },
      ]);
    }, String(item._id));
    itemRow = page.locator(`tr[data-item-id="${item._id}"]`);
    assert.equal(await itemRow.getAttribute("data-available"), "false");
    assert.match(await itemRow.innerText(), /Unavailable today/);
    assert.equal(await itemRow.locator("button[disabled]").count(), 1);
    assert.equal(await itemRow.locator(".category-pickup-chip").count(), 0);
  } finally {
    await context.close();
  }
});

test("browser: 3-tier ordering holds under search, filter chips, category filter and socket repaint", async () => {
  await MenuItem.deleteOne({ _id: item._id });
  const closed = closedWindowNow();
  await Shop.updateOne(
    { _id: shop._id },
    { $set: { categoryTimings: [{ category: "ClosedGroup", startTime: closed.startTime, endTime: closed.endTime }] } },
  );
  const make = (data) =>
    MenuItem.create({
      shop: shop._id,
      price: 30,
      available: true,
      manualAvailable: true,
      variants: [{ label: "Regular", price: 30 }],
      ...data,
    });
  const [alpha, beta, delta, epsilon, gamma, zeta] = await Promise.all([
    make({ name: "Alpha Available", category: "OpenGroup", foodType: "veg" }),
    make({ name: "Beta Available", category: "OpenGroup", foodType: "non-veg" }),
    make({ name: "Delta Today", category: "ClosedGroup", foodType: "veg" }),
    make({ name: "Epsilon Off", category: "OpenGroup", foodType: "veg", manualAvailable: false, available: false }),
    make({ name: "Gamma Today", category: "ClosedGroup", foodType: "non-veg" }),
    make({
      name: "Zeta Out",
      category: "OpenGroup",
      foodType: "non-veg",
      inventoryEnabled: true,
      inventoryStock: 0,
    }),
  ]);
  const expectedAll = [
    "alpha available",
    "beta available",
    "delta today",
    "gamma today",
    "epsilon off",
    "zeta out",
  ];
  const visibleNames = () =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll("#import-table tbody tr"))
        .filter((row) => !row.classList.contains("is-hidden"))
        .map((row) => row.getAttribute("data-name")),
    );
  const allNames = () =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll("#import-table tbody tr")).map((row) =>
        row.getAttribute("data-name"),
      ),
    );
  const allTiers = () =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll("#import-table tbody tr")).map((row) =>
        row.getAttribute("data-availability-tier"),
      ),
    );

  const css = await (await fetch(`${baseUrl}/styles.css`)).text();
  assert.match(
    css,
    /\.canteen-search--menu input\[type="search"\]::-webkit-search-cancel-button/,
  );
  assert.match(css, /::-webkit-search-cancel-button[\s\S]*?-webkit-appearance:\s*none/);
  assert.match(css, /::-webkit-search-cancel-button[\s\S]*?display:\s*none/);

  const { context, page } = await newContextPage();
  try {
    await context.addInitScript(() => {
      window.__socketHandlers = {};
      window.io = function () {
        return {
          on: function (event, handler) {
            window.__socketHandlers[event] = handler;
          },
          emit: function () {},
        };
      };
    });
    await login(page, student.email, STUDENT_PASSWORD);
    await page.goto(`${baseUrl}/shops/testing`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(
      () => Boolean(window.__socketHandlers && window.__socketHandlers["menu:availability"]),
    );

    assert.deepEqual(await allNames(), expectedAll);
    assert.deepEqual(await allTiers(), ["0", "0", "1", "1", "2", "2"]);
    const deltaRow = page.locator(`tr[data-item-id="${delta._id}"]`);
    assert.match(await deltaRow.innerText(), /Unavailable today/);
    assert.match(await deltaRow.innerText(), /Back tomorrow/);
    const epsilonRow = page.locator(`tr[data-item-id="${epsilon._id}"]`);
    assert.ok(!(await epsilonRow.innerText()).includes("Unavailable today"));
    assert.match(await epsilonRow.innerText(), /Unavailable/);
    const zetaRow = page.locator(`tr[data-item-id="${zeta._id}"]`);
    assert.match(await zetaRow.innerText(), /Out of Stock/);

    await page.fill("[data-menu-search]", "a");
    await page.waitForTimeout(300);
    assert.equal(await page.locator("[data-search-clear]").isVisible(), true);
    assert.deepEqual(await visibleNames(), [
      "alpha available",
      "beta available",
      "delta today",
      "gamma today",
      "zeta out",
    ]);
    await page.click("[data-search-clear]");
    assert.equal(await page.locator("[data-menu-search]").inputValue(), "");
    assert.equal(await page.locator("[data-search-clear]").isHidden(), true);
    assert.deepEqual(await visibleNames(), expectedAll);

    await page.click('.filter-btn[data-filter="veg"]');
    assert.deepEqual(await visibleNames(), [
      "alpha available",
      "delta today",
      "epsilon off",
    ]);
    await page.click('.filter-btn[data-filter="non-veg"]');
    assert.deepEqual(await visibleNames(), [
      "beta available",
      "gamma today",
      "zeta out",
    ]);
    await page.click('.filter-btn[data-filter="all"]');
    await page.selectOption("#cat-filter", "OpenGroup");
    assert.deepEqual(await visibleNames(), [
      "alpha available",
      "beta available",
      "epsilon off",
      "zeta out",
    ]);
    await page.selectOption("#cat-filter", "");

    await page.evaluate(
      ({ ids }) => {
        window.__socketHandlers["menu:availability"]([
          { id: ids.alpha, available: true, outOfStock: false, quantity: 5 },
          { id: ids.beta, available: true, outOfStock: false, quantity: 5 },
          { id: ids.delta, available: true, outOfStock: false, quantity: 5 },
          { id: ids.gamma, available: true, outOfStock: false, quantity: 5 },
          { id: ids.epsilon, available: false, outOfStock: false, quantity: 5 },
          { id: ids.zeta, available: false, outOfStock: true, quantity: 0 },
        ]);
      },
      {
        ids: {
          alpha: String(alpha._id),
          beta: String(beta._id),
          delta: String(delta._id),
          gamma: String(gamma._id),
          epsilon: String(epsilon._id),
          zeta: String(zeta._id),
        },
      },
    );
    assert.deepEqual(await allNames(), expectedAll);
    assert.deepEqual(await allTiers(), ["0", "0", "1", "1", "2", "2"]);

    await page.evaluate(
      (id) => {
        window.__socketHandlers["menu:availability"]([
          { id, available: false, outOfStock: false, quantity: 5 },
        ]);
      },
      String(gamma._id),
    );
    assert.deepEqual(await allNames(), [
      "alpha available",
      "beta available",
      "delta today",
      "epsilon off",
      "gamma today",
      "zeta out",
    ]);
    await page.evaluate(
      (id) => {
        window.__socketHandlers["menu:availability"]([
          { id, available: true, outOfStock: false, quantity: 5 },
        ]);
      },
      String(gamma._id),
    );
    assert.deepEqual(await allNames(), expectedAll);
    assert.equal(
      await page.locator(`tr[data-item-id="${gamma._id}"]`).getAttribute("data-available"),
      "false",
    );
    assert.match(
      await page.locator(`tr[data-item-id="${gamma._id}"]`).innerText(),
      /Unavailable today/,
    );
  } finally {
    await context.close();
  }
});

test("browser: monthly best-seller order survives search, chips, category filter and socket repaint", async () => {
  await MenuItem.deleteOne({ _id: item._id });
  const closed = closedWindowNow();
  await Shop.updateOne(
    { _id: shop._id },
    { $set: { categoryTimings: [{ category: "ClosedGroup", startTime: closed.startTime, endTime: closed.endTime }] } },
  );
  const make = (data) =>
    MenuItem.create({
      shop: shop._id,
      price: 30,
      available: true,
      manualAvailable: true,
      variants: [{ label: "Regular", price: 30 }],
      ...data,
    });
  const [alpha, beta, gamma, zeta, delta, omega, epsilon] = await Promise.all([
    make({ name: "Alpha Available", category: "OpenGroup", foodType: "veg" }),
    make({ name: "Beta Available", category: "OpenGroup", foodType: "non-veg" }),
    make({ name: "Gamma Available", category: "OpenGroup", foodType: "veg" }),
    make({ name: "Zeta Zero", category: "OpenGroup", foodType: "non-veg" }),
    make({ name: "Delta Today", category: "ClosedGroup", foodType: "veg" }),
    make({ name: "Omega Today", category: "ClosedGroup", foodType: "veg" }),
    make({ name: "Epsilon Off", category: "OpenGroup", foodType: "veg", manualAvailable: false, available: false }),
  ]);
  const now = new Date();
  const monthStart = startOfIstMonth(now);
  const thisMonth = new Date((monthStart.getTime() + now.getTime()) / 2);
  const lastMonth = new Date(monthStart.getTime() - 60 * 1000);
  const order = ({ createdAt, items }) => ({
    shop: shop._id,
    status: "completed",
    createdAt,
    items: items.map(([name, quantity]) => ({ name, price: 30, quantity, status: "active" })),
  });
  await Order.collection.insertMany([
    order({ createdAt: thisMonth, items: [["Alpha Available", 5]] }),
    order({ createdAt: thisMonth, items: [["Beta Available", 2]] }),
    order({ createdAt: thisMonth, items: [["Delta Today", 9]] }),
    order({ createdAt: thisMonth, items: [["Omega Today", 12]] }),
    order({ createdAt: thisMonth, items: [["Epsilon Off", 9]] }),
    order({ createdAt: lastMonth, items: [["Gamma Available", 9]] }),
  ]);

  const expectedAll = [
    "alpha available",
    "beta available",
    "gamma available",
    "zeta zero",
    "omega today",
    "delta today",
    "epsilon off",
  ];
  const visibleNames = () =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll("#import-table tbody tr"))
        .filter((row) => !row.classList.contains("is-hidden"))
        .map((row) => row.getAttribute("data-name")),
    );
  const allNames = () =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll("#import-table tbody tr")).map((row) =>
        row.getAttribute("data-name"),
      ),
    );

  const { context, page } = await newContextPage();
  try {
    await context.addInitScript(() => {
      window.__socketHandlers = {};
      window.io = function () {
        return {
          on: function (event, handler) {
            window.__socketHandlers[event] = handler;
          },
          emit: function () {},
        };
      };
    });
    await login(page, student.email, STUDENT_PASSWORD);
    await page.goto(`${baseUrl}/shops/testing`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(
      () => Boolean(window.__socketHandlers && window.__socketHandlers["menu:availability"]),
    );

    assert.deepEqual(await allNames(), expectedAll);
    assert.equal(
      await page.locator(`tr[data-item-id="${alpha._id}"]`).getAttribute("data-monthly-rank"),
      "3",
    );
    assert.equal(
      await page.locator(`tr[data-item-id="${omega._id}"]`).getAttribute("data-monthly-rank"),
      "0",
    );
    assert.equal(
      await page.locator(`tr[data-item-id="${delta._id}"]`).getAttribute("data-monthly-rank"),
      "1",
    );

    await page.fill("[data-menu-search]", "a");
    await page.waitForTimeout(300);
    assert.deepEqual(await visibleNames(), [
      "alpha available",
      "beta available",
      "gamma available",
      "zeta zero",
      "omega today",
      "delta today",
    ]);
    await page.click("[data-search-clear]");

    await page.click('.filter-btn[data-filter="veg"]');
    assert.deepEqual(await visibleNames(), [
      "alpha available",
      "gamma available",
      "omega today",
      "delta today",
      "epsilon off",
    ]);
    await page.click('.filter-btn[data-filter="non-veg"]');
    assert.deepEqual(await visibleNames(), ["beta available", "zeta zero"]);
    await page.click('.filter-btn[data-filter="all"]');
    await page.selectOption("#cat-filter", "OpenGroup");
    assert.deepEqual(await visibleNames(), [
      "alpha available",
      "beta available",
      "gamma available",
      "zeta zero",
      "epsilon off",
    ]);
    await page.selectOption("#cat-filter", "");

    await page.evaluate(
      ({ ids }) => {
        window.__socketHandlers["menu:availability"]([
          { id: ids.alpha, available: true, outOfStock: false, quantity: 5 },
          { id: ids.beta, available: true, outOfStock: false, quantity: 5 },
          { id: ids.gamma, available: true, outOfStock: false, quantity: 5 },
          { id: ids.zeta, available: true, outOfStock: false, quantity: 5 },
          { id: ids.delta, available: true, outOfStock: false, quantity: 5 },
          { id: ids.omega, available: true, outOfStock: false, quantity: 5 },
          { id: ids.epsilon, available: false, outOfStock: false, quantity: 5 },
        ]);
      },
      {
        ids: {
          alpha: String(alpha._id),
          beta: String(beta._id),
          gamma: String(gamma._id),
          zeta: String(zeta._id),
          delta: String(delta._id),
          omega: String(omega._id),
          epsilon: String(epsilon._id),
        },
      },
    );
    assert.deepEqual(await allNames(), expectedAll);

    await page.evaluate(
      (id) => {
        window.__socketHandlers["menu:availability"]([
          { id, available: true, outOfStock: false, quantity: 5 },
        ]);
      },
      String(epsilon._id),
    );
    assert.deepEqual(await allNames(), [
      "epsilon off",
      "alpha available",
      "beta available",
      "gamma available",
      "zeta zero",
      "omega today",
      "delta today",
    ]);
    assert.equal(
      await page.locator(`tr[data-item-id="${epsilon._id}"]`).getAttribute("data-monthly-rank"),
      "2",
    );
    await page.evaluate(
      (id) => {
        window.__socketHandlers["menu:availability"]([
          { id, available: false, outOfStock: false, quantity: 5 },
        ]);
      },
      String(epsilon._id),
    );
    assert.deepEqual(await allNames(), expectedAll);
  } finally {
    await context.close();
  }
});

test("browser: cart page and quantity update reflect a closed category item", async () => {
  const { context: studentContext, page } = await newContextPage();
  try {
    await login(page, student.email, STUDENT_PASSWORD);
    const added = await studentContext.request.post(`${baseUrl}/cart/add`, {
      form: { menuItemId: String(item._id), quantity: "1" },
      maxRedirects: 0,
    });
    assert.equal(added.status(), 302);

    const { startTime, endTime } = closedWindowNow();
    await Shop.updateOne(
      { _id: shop._id },
      { $set: { categoryTimings: [{ category: CATEGORY, startTime, endTime }] } },
    );

    await page.goto(`${baseUrl}/cart`, { waitUntil: "domcontentloaded" });
    const cartRow = page.locator(`tr[data-menu-item-id="${item._id}"]`);
    assert.equal(await cartRow.getAttribute("data-available"), "false");
    assert.match(await cartRow.innerText(), /Unavailable/);

    const update = await studentContext.request.post(`${baseUrl}/cart/line`, {
      form: { menuItemId: String(item._id), quantity: "2" },
      headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" },
    });
    assert.equal(update.status(), 409);
    const body = await update.json();
    assert.equal(body.success, false);
    assert.match(body.error, /no longer available/i);
  } finally {
    await studentContext.close();
  }
});

test("browser: vendor shop settings autosave debounces delivery fee, shows Saved and reverts invalid", async () => {
  const { context, page } = await newContextPage();
  try {
    await login(page, vendor.email, VENDOR_PASSWORD);
    await page.goto(`${baseUrl}/vendor/menu`, { waitUntil: "domcontentloaded" });
    const fee = page.locator("#shop-delivery-fee");
    const status = page.locator('[data-status-for="deliveryFee"]');
    const requests = [];
    page.on("request", (req) => {
      if (req.method() === "POST" && req.url().includes("/vendor/menu/delivery")) {
        requests.push(req);
      }
    });

    await fee.fill("25.50");
    await page.waitForTimeout(200);
    await fee.fill("30.50");
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-status-for="deliveryFee"]');
      return el && el.textContent.includes("Saved");
    });
    await page.waitForTimeout(150);
    assert.equal(requests.length, 1, "debounced edits should trigger one autosave");
    assert.match(await status.innerText(), /Saved/);
    let stored = await Shop.findById(shop._id).lean();
    assert.equal(stored.deliveryFeePaise, 3050);

    await fee.fill("-5");
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-status-for="deliveryFee"]');
      return el && el.classList.contains("is-error");
    });
    assert.equal(await fee.inputValue(), "30.50");
    assert.match(await status.innerText(), /non-negative/i);
    stored = await Shop.findById(shop._id).lean();
    assert.equal(stored.deliveryFeePaise, 3050);
  } finally {
    await context.close();
  }
});

test("browser: vendor discount percent persists while disabled, then enabling keeps it", async () => {
  const { context, page } = await newContextPage();
  try {
    await login(page, vendor.email, VENDOR_PASSWORD);
    await page.goto(`${baseUrl}/vendor/menu`, { waitUntil: "domcontentloaded" });
    const form = page.locator('form[data-autosave-url="/vendor/shop/discount"]');
    const percent = page.locator("#shop-discount-percent");
    const enabled = page.locator(
      'form[data-autosave-url="/vendor/shop/discount"] input[name="enabled"]',
    );
    const percentStatus = page.locator('[data-status-for="percent"]');

    assert.equal(await enabled.isChecked(), false);
    assert.equal(await percent.inputValue(), "0");

    await percent.fill("10");
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-status-for="percent"]');
      return el && el.textContent.includes("Saved");
    });
    assert.equal(await percent.inputValue(), "10");
    assert.match(await percentStatus.innerText(), /Saved/);
    let stored = await Shop.findById(shop._id).lean();
    assert.equal(stored.discount.enabled, false);
    assert.equal(stored.discount.percent, 10);

    await form.locator(".shop-settings-card__toggle").click();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-status-for="enabled"]');
      return el && el.textContent.includes("Saved");
    });
    assert.equal(await percent.inputValue(), "10");
    assert.equal(await enabled.isChecked(), true);
    stored = await Shop.findById(shop._id).lean();
    assert.equal(stored.discount.enabled, true);
    assert.equal(stored.discount.percent, 10);

    await page.reload({ waitUntil: "domcontentloaded" });
    assert.equal(await page.locator("#shop-discount-percent").inputValue(), "10");
    assert.equal(
      await page
        .locator('form[data-autosave-url="/vendor/shop/discount"] input[name="enabled"]')
        .isChecked(),
      true,
    );
  } finally {
    await context.close();
  }
});

test("browser: pasting a Google Maps iframe embed saves coordinates from iframe src", async () => {
  const { context, page } = await newContextPage();
  try {
    await login(page, vendor.email, VENDOR_PASSWORD);
    await page.goto(`${baseUrl}/vendor/menu`, { waitUntil: "domcontentloaded" });
    const urlInput = page.locator("#shopLocationUrl");
    const status = page.locator('[data-status-for="shopLocationUrl"]');

    await urlInput.fill(
      '<iframe src="https://example.com/maps/embed?pb=!1m14!2d77.591!3d12.9753" width="600"></iframe>',
    );
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-status-for="shopLocationUrl"]');
      return el && el.textContent.includes("iframe src is not a Google Maps URL");
    });
    assert.equal((await Shop.findById(shop._id).lean()).shopLocation, undefined);

    await urlInput.fill(
      '<iframe src="https://www.google.com/maps/embed?pb=!1m14!1m12!1m3!1d123!2d77.591!3d12.9753!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1" width="600" height="450"></iframe>',
    );
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-status-for="shopLocationUrl"]');
      return el && el.textContent.includes("Saved");
    });
    assert.match(await status.innerText(), /Saved/);
    assert.equal(await page.locator("#shop-location-lat").inputValue(), "12.9753");
    assert.equal(await page.locator("#shop-location-lng").inputValue(), "77.591");
    const saved = await Shop.findById(shop._id).lean();
    assert.deepEqual(saved.shopLocation, { lat: 12.9753, lng: 77.591 });
  } finally {
    await context.close();
  }
});
