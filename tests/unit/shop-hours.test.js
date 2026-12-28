import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";
import { createInterface } from "node:readline";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { chromium } from "@playwright/test";
import { Shop } from "../../models/Shop.js";
import { User } from "../../models/User.js";
import { MenuItem } from "../../models/MenuItem.js";
import { Order } from "../../models/Order.js";
import { shopsRouter } from "../../routes/shops.js";
import { cartRouter } from "../../routes/cart.js";
import { vendorRouter } from "../../routes/vendor.js";
import { ordersRouter } from "../../routes/orders.js";
import { adminRouter } from "../../routes/admin.js";
import { emitShopStatus, getIO, initSocket } from "../../socket/index.js";
import { createPickupQr } from "../../utils/qr-pickup.js";
import { synchronizeShopAvailability } from "../../utils/shop-availability.js";
import {
  parseTimeToMinutes,
  normalizeTime,
  istMinutesOfDay,
  validateOperatingHours,
  hasConfiguredHours,
  isWithinOperatingHours,
  isShopAvailable,
  formatTimeLabel,
  getShopAvailability,
} from "../../utils/shop-hours.js";
import {
  formatLocalDateTime,
  formatPickupTime,
  getPickupUrgency,
} from "../../utils/time.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");

// 2026-09-20 13:00 IST (07:30Z).
const NOW = new Date("2026-09-20T07:30:00.000Z");

let mongo;
let server;
let baseUrl;
let browser;

let vendorA;
let vendorB;
let student;
let adminUser;
let shopOpenHours;
let shopClosedHours;
let shopNoHours;
let itemInClosedShop;

let activeUser = null;
let currentUserId = null;
let seedCart = null;
let lastFlash = null;

// ---------------------------------------------------------------------------
// Pure operating-hours logic
// ---------------------------------------------------------------------------

test("parseTimeToMinutes accepts HH:MM and rejects malformed values", () => {
  assert.equal(parseTimeToMinutes("00:00"), 0);
  assert.equal(parseTimeToMinutes("09:05"), 545);
  assert.equal(parseTimeToMinutes("23:59"), 1439);
  assert.equal(parseTimeToMinutes("9:05"), 545); // unpadded hour accepted
  assert.equal(parseTimeToMinutes("24:00"), null);
  assert.equal(parseTimeToMinutes("12:60"), null);
  assert.equal(parseTimeToMinutes("noon"), null);
  assert.equal(parseTimeToMinutes(""), null);
  assert.equal(parseTimeToMinutes(undefined), null);
  assert.equal(parseTimeToMinutes("12:00 "), 720); // trims
});

test("normalizeTime and formatTimeLabel handle valid values", () => {
  assert.equal(normalizeTime("09:05"), "09:05");
  assert.equal(normalizeTime("bad"), null);
  assert.equal(formatTimeLabel("09:05"), "9:05 AM");
  assert.equal(formatTimeLabel("13:00"), "1:00 PM");
  assert.equal(formatTimeLabel("00:30"), "12:30 AM");
  assert.equal(formatTimeLabel("12:00"), "12:00 PM");
  assert.equal(formatTimeLabel("nope"), null);
});

test("istMinutesOfDay returns the IST clock, not UTC", () => {
  // 07:30Z is 13:00 IST.
  assert.equal(istMinutesOfDay(NOW), 13 * 60);
  // 18:30Z is 00:00 IST the next day.
  assert.equal(istMinutesOfDay(new Date("2026-09-20T18:30:00.000Z")), 0);
});

test("validateOperatingHours accepts blank, valid pairs and normalizes", () => {
  assert.deepEqual(validateOperatingHours("", ""), {
    ok: true,
    openingTime: "",
    closingTime: "",
  });
  assert.deepEqual(validateOperatingHours(null, undefined), {
    ok: true,
    openingTime: "",
    closingTime: "",
  });

  const valid = validateOperatingHours("9:00", "17:00");
  assert.equal(valid.ok, true);
  assert.equal(valid.openingTime, "09:00");
  assert.equal(valid.closingTime, "17:00");
});

test("validateOperatingHours rejects half-configured, malformed and equal times", () => {
  assert.equal(validateOperatingHours("09:00", "").ok, false);
  assert.equal(validateOperatingHours("", "17:00").ok, false);
  assert.equal(validateOperatingHours("25:00", "17:00").ok, false);
  assert.equal(validateOperatingHours("09:00", "17:60").ok, false);
  assert.equal(validateOperatingHours("09:00", "09:00").ok, false);
});

test("hasConfiguredHours only true for a valid distinct pair", () => {
  assert.equal(hasConfiguredHours({ openingTime: "09:00", closingTime: "17:00" }), true);
  assert.equal(hasConfiguredHours({ openingTime: "17:00", closingTime: "09:00" }), true); // overnight
  assert.equal(hasConfiguredHours({ openingTime: "", closingTime: "" }), false);
  assert.equal(hasConfiguredHours({ openingTime: "09:00", closingTime: "" }), false);
  assert.equal(hasConfiguredHours({ openingTime: "bad", closingTime: "17:00" }), false);
  assert.equal(hasConfiguredHours({ openingTime: "09:00", closingTime: "09:00" }), false);
  assert.equal(hasConfiguredHours(null), false);
});

test("isWithinOperatingHours handles same-day boundaries (open inclusive, close exclusive)", () => {
  const shop = { openingTime: "09:00", closingTime: "17:00" };
  const at = (h, m = 0) => new Date(Date.UTC(2026, 8, 20, h - 5, m - 30, 0, 0)); // IST h:m -> UTC

  assert.equal(isWithinOperatingHours(shop, at(8, 59)), false);
  assert.equal(isWithinOperatingHours(shop, at(9, 0)), true); // inclusive
  assert.equal(isWithinOperatingHours(shop, at(12, 0)), true);
  assert.equal(isWithinOperatingHours(shop, at(16, 59)), true);
  assert.equal(isWithinOperatingHours(shop, at(17, 0)), false); // exclusive
  assert.equal(isWithinOperatingHours(shop, at(18, 0)), false);
});

test("isWithinOperatingHours supports overnight windows spanning midnight", () => {
  const shop = { openingTime: "22:00", closingTime: "02:00" };
  const at = (h, m = 0) => new Date(Date.UTC(2026, 8, 20, h - 5, m - 30, 0, 0));

  assert.equal(isWithinOperatingHours(shop, at(23, 0)), true);
  assert.equal(isWithinOperatingHours(shop, at(1, 0)), true);
  assert.equal(isWithinOperatingHours(shop, at(2, 0)), false); // exclusive close
  assert.equal(isWithinOperatingHours(shop, at(12, 0)), false);
});

test("isWithinOperatingHours treats missing/invalid hours as unconstrained", () => {
  const at = new Date("2026-09-20T07:30:00.000Z");
  assert.equal(isWithinOperatingHours({ openingTime: "", closingTime: "" }, at), true);
  assert.equal(isWithinOperatingHours({ openingTime: "09:00", closingTime: "" }, at), true);
  assert.equal(isWithinOperatingHours({ openingTime: "bad", closingTime: "17:00" }, at), true);
  assert.equal(isWithinOperatingHours({ openingTime: "09:00", closingTime: "09:00" }, at), true);
});

test("isShopAvailable combines active, manual open and configured hours", () => {
  const at = new Date("2026-09-20T07:30:00.000Z"); // 13:00 IST

  // active + open + no hours -> available
  assert.equal(isShopAvailable({ isActive: true, isOpen: true }, at), true);
  // manual close wins
  assert.equal(isShopAvailable({ isActive: true, isOpen: false }, at), false);
  // disabled wins
  assert.equal(isShopAvailable({ isActive: false, isOpen: true }, at), false);
  // open + within hours
  assert.equal(
    isShopAvailable({ isActive: true, isOpen: true, openingTime: "09:00", closingTime: "17:00" }, at),
    true,
  );
  // open but outside hours -> not available
  assert.equal(
    isShopAvailable({ isActive: true, isOpen: true, openingTime: "15:00", closingTime: "18:00" }, at),
    false,
  );
  // invalid hours fall back to the manual flag
  assert.equal(
    isShopAvailable({ isActive: true, isOpen: true, openingTime: "bad", closingTime: "18:00" }, at),
    true,
  );
  assert.equal(isShopAvailable(null, at), false);
});

test("getShopAvailability never throws on malformed data", () => {
  const at = NOW;

  const unconfigured = getShopAvailability({ isOpen: true }, at);
  assert.equal(unconfigured.available, true);
  assert.equal(unconfigured.configured, false);
  assert.equal(unconfigured.hoursLabel, "Hours not set");
  assert.equal(unconfigured.label, "Open");

  const closed = getShopAvailability(
    { isOpen: true, openingTime: "20:00", closingTime: "21:00" },
    at,
  );
  assert.equal(closed.available, false);
  assert.equal(closed.configured, true);
  assert.equal(closed.withinHours, false);
  assert.equal(closed.label, "Closed");
  assert.equal(closed.hoursLabel, "8:00 PM – 9:00 PM");

  const broken = getShopAvailability(
    { isOpen: true, openingTime: "garbage", closingTime: "nonsense" },
    at,
  );
  assert.equal(broken.available, true);
  assert.equal(broken.configured, false);
  assert.equal(broken.label, "Open");

  const disabled = getShopAvailability({ isActive: false, isOpen: true }, at);
  assert.equal(disabled.available, false);
  assert.equal(disabled.label, "Unavailable");
});

// ---------------------------------------------------------------------------
// Route integration: vendor + admin controls, student behaviour
// ---------------------------------------------------------------------------

// IST clock (HH:MM) offset minutes from the real now.
function istHHMM(offsetMinutes = 0) {
  const shifted = new Date(Date.now() + (330 + offsetMinutes) * 60 * 1000);
  return `${String(shifted.getUTCHours()).padStart(2, "0")}:${String(
    shifted.getUTCMinutes(),
  ).padStart(2, "0")}`;
}

function openNowHours() {
  return { openingTime: istHHMM(-120), closingTime: istHHMM(120) };
}

function closedNowHours() {
  // Entirely in the future, so "now" is always before opening.
  return { openingTime: istHHMM(60), closingTime: istHHMM(180) };
}

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());

  const app = express();
  app.set("view engine", "ejs");
  app.set("views", VIEWS_DIR);
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(express.static(path.join(__dirname, "..", "..", "public")));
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
      ? {
          id: activeUser._id,
          role: activeUser.role,
          name: activeUser.name,
          phone: activeUser.phone || "",
          createdAt: activeUser.createdAt,
        }
      : null;
    res.locals.vendorShop =
      activeUser && activeUser.role === "vendor" && activeUser.shop
        ? { _id: activeUser.shop, name: "nav shop", slug: "nav-shop" }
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

  app.use(shopsRouter);
  app.use(cartRouter);
  app.use(ordersRouter);
  app.use(vendorRouter);
  // The admin router defines paths without the /admin prefix (server.js mounts
  // it the same way), so mirror that here.
  app.use("/admin", adminRouter);

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  initSocket(server);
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
  await Promise.all([Shop.deleteMany({}), User.deleteMany({}), MenuItem.deleteMany({})]);
  activeUser = null;
  currentUserId = null;
  seedCart = null;
  lastFlash = null;

  shopOpenHours = await Shop.create({
    name: "Morning Canteen",
    slug: "morning-canteen",
    ...openNowHours(),
  });
  shopClosedHours = await Shop.create({
    name: "Night Canteen",
    slug: "night-canteen",
    ...closedNowHours(),
  });
  shopNoHours = await Shop.create({ name: "All Day Canteen", slug: "all-day-canteen" });

  vendorA = await User.create({
    name: "Vendor A",
    email: "vendor.a@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    phone: "9000000001",
    shop: shopClosedHours._id,
  });
  vendorB = await User.create({
    name: "Vendor B",
    email: "vendor.b@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    phone: "9000000002",
    shop: shopOpenHours._id,
  });
  student = await User.create({
    name: "Student One",
    email: "student.one@flashfoods.test",
    passwordHash: "hash",
    role: "student",
    phone: "9000000003",
  });
  adminUser = await User.create({
    name: "Admin One",
    email: "admin.one@flashfoods.test",
    passwordHash: "hash",
    role: "admin",
    phone: "9000000004",
  });

  await Shop.updateOne({ _id: shopClosedHours._id }, { $set: { vendor: vendorA._id } });
  await Shop.updateOne({ _id: shopOpenHours._id }, { $set: { vendor: vendorB._id } });

  itemInClosedShop = await MenuItem.create({
    shop: shopClosedHours._id,
    name: "Samosa",
    price: 20,
    available: true,
    variants: [{ label: "Regular", price: 20 }],
  });
});

async function request(pathname, { method = "GET", user = null, body, form, accept } = {}) {
  activeUser = user;
  currentUserId = user ? user._id : null;

  const init = {
    method,
    redirect: "manual",
    headers: { Accept: accept || "text/html,application/json" },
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

// --- Vendor controls -------------------------------------------------------

test("vendor can set valid operating hours", async () => {
  const res = await request("/vendor/shop/hours", {
    method: "POST",
    user: vendorA,
    form: { openingTime: "09:00", closingTime: "17:00" },
  });

  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/vendor/menu");

  const stored = await Shop.findById(shopClosedHours._id).lean();
  assert.equal(stored.openingTime, "09:00");
  assert.equal(stored.closingTime, "17:00");
});

test("vendor hours are normalized from unpadded input", async () => {
  await request("/vendor/shop/hours", {
    method: "POST",
    user: vendorA,
    form: { openingTime: "9:00", closingTime: "17:30" },
  });

  const stored = await Shop.findById(shopClosedHours._id).lean();
  assert.equal(stored.openingTime, "09:00");
  assert.equal(stored.closingTime, "17:30");
});

test("vendor invalid hours are rejected without writing", async () => {
  const before = await Shop.findById(shopClosedHours._id).lean();

  const cases = [
    { openingTime: "09:00", closingTime: "" },
    { openingTime: "", closingTime: "17:00" },
    { openingTime: "25:00", closingTime: "17:00" },
    { openingTime: "09:00", closingTime: "17:60" },
    { openingTime: "09:00", closingTime: "09:00" },
  ];

  for (const form of cases) {
    const res = await request("/vendor/shop/hours", {
      method: "POST",
      user: vendorA,
      form,
    });
    assert.equal(res.status, 302, JSON.stringify(form));
    assert.equal(res.headers.get("location"), "/vendor/menu");
    assert.equal(lastFlash.type, "error", JSON.stringify(form));
    const after = await Shop.findById(shopClosedHours._id).lean();
    assert.equal(after.openingTime, before.openingTime);
    assert.equal(after.closingTime, before.closingTime);
  }
});

test("vendor can clear hours by submitting both blank", async () => {
  await Shop.updateOne(
    { _id: shopClosedHours._id },
    { $set: { openingTime: "09:00", closingTime: "17:00" } },
  );

  const res = await request("/vendor/shop/hours", {
    method: "POST",
    user: vendorA,
    form: { openingTime: "", closingTime: "" },
  });

  assert.equal(res.status, 302);
  const stored = await Shop.findById(shopClosedHours._id).lean();
  assert.equal(stored.openingTime, "");
  assert.equal(stored.closingTime, "");
});

test("unauthenticated and student users cannot set hours", async () => {
  const before = await Shop.findById(shopClosedHours._id).lean();

  const anon = await request("/vendor/shop/hours", {
    method: "POST",
    user: null,
    form: { openingTime: "09:00", closingTime: "17:00" },
  });
  assert.equal(anon.status, 302);
  assert.equal(anon.headers.get("location"), "/login");

  const asStudent = await request("/vendor/shop/hours", {
    method: "POST",
    user: student,
    form: { openingTime: "09:00", closingTime: "17:00" },
  });
  assert.equal(asStudent.status, 302);
  assert.equal(asStudent.headers.get("location"), "/");

  const stored = await Shop.findById(shopClosedHours._id).lean();
  assert.equal(stored.openingTime, before.openingTime);
  assert.equal(stored.closingTime, before.closingTime);
});

test("vendor hours stay isolated to their own shop", async () => {
  await request("/vendor/shop/hours", {
    method: "POST",
    user: vendorA,
    form: { openingTime: "10:00", closingTime: "16:00" },
  });

  const mine = await Shop.findById(shopClosedHours._id).lean();
  const other = await Shop.findById(shopOpenHours._id).lean();
  assert.equal(mine.openingTime, "10:00");
  assert.equal(other.openingTime, shopOpenHours.openingTime);
});

test("vendor menu page renders the operating-hours form and hours summary", async () => {
  await Shop.updateOne(
    { _id: shopClosedHours._id },
    { $set: { openingTime: "08:00", closingTime: "20:00" } },
  );

  const res = await request("/vendor/menu", { user: vendorA, accept: "text/html" });
  assert.equal(res.status, 200);
  const html = await res.text();

  assert.ok(html.includes('action="/vendor/shop/hours"'));
  assert.ok(html.includes('name="openingTime"'));
  assert.ok(html.includes('name="closingTime"'));
  assert.ok(html.includes('value="08:00"'));
  assert.ok(html.includes('value="20:00"'));
  assert.ok(html.includes("Operating hours:"));
});

test("automation settings distinguish saved state, dirty changes and successful save", async () => {
  activeUser = vendorA;
  currentUserId = vendorA._id;
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(10000);
  try {
    await page.goto(`${baseUrl}/vendor/menu`, { waitUntil: "load" });
    const form = page.locator("#order-automation-form");
    const toggle = page.locator("#auto-ready-toggle");
    const toggleLabel = page.locator("#order-automation-form .shop-settings-card__toggle");
    const unsaved = page.locator("#order-automation-unsaved");
    assert.equal(await toggle.isChecked(), false);
    assert.match(await page.locator("#order-automation-saved-state").innerText(), /Saved status:\s*OFF/);

    await toggleLabel.click();
    assert.match(await unsaved.innerText(), /Not saved yet/);
    assert.equal(await page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    }), true);

    await toggleLabel.click();
    assert.equal((await unsaved.innerText()).trim(), "");
    await toggleLabel.click();
    await form.locator('button[type="submit"]').click();
    await page.waitForLoadState("load");
    assert.equal(await page.locator("#auto-ready-toggle").isChecked(), true);
    assert.match(await page.locator("#order-automation-saved-state").innerText(), /Saved status:\s*ON/);
    assert.equal((await page.locator("#order-automation-unsaved").innerText()).trim(), "");
    assert.equal((await Shop.findById(shopClosedHours._id).lean()).orderAutomation.autoReadyAtPickupTime, true);
  } finally {
    await page.close();
  }
});

// --- Student-facing behaviour ---------------------------------------------

test("shop page shows Closed outside hours even when manually open", async () => {
  const res = await request("/shops/night-canteen", { user: student, accept: "text/html" });
  assert.equal(res.status, 200);
  const html = await res.text();

  assert.ok(html.includes("Closed"), "expected Closed badge outside hours");
  assert.ok(html.includes("Night Canteen"));
  assert.ok(html.includes("Closed"));
});

test("shop page shows Open within hours", async () => {
  const res = await request("/shops/morning-canteen", { user: student, accept: "text/html" });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes("Morning Canteen"));
  // The availability badge with the ok modifier is rendered.
  assert.match(html, /tag--ok[^>]*>\s*Open/, html.slice(0, 4000));
});

test("shop list reflects hours-aware availability and shows the window", async () => {
  const res = await request("/shops", { user: student, accept: "text/html" });
  assert.equal(res.status, 200);
  const html = await res.text();

  assert.ok(html.includes("Night Canteen"));
  assert.ok(html.includes("Closed"));
  assert.ok(html.includes("Morning Canteen"));
  // Format like "5:00 AM – 7:00 AM" is not asserted (clock-relative), but the
  // configured window label must not fall back to "Hours not set" for both.
  assert.ok(html.includes("Hours not set")); // the unconfigured All Day Canteen
});

test("open vendor preference remains saved while scheduled closure and opening publish effective status", async () => {
  const before = await Shop.findById(shopClosedHours._id).lean();
  assert.equal(before.isOpen, true, "the vendor's manual preference starts open");

  activeUser = vendorA;
  currentUserId = vendorA._id;
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(10000);
  try {
    await page.goto(`${baseUrl}/vendor/orders/pending`, { waitUntil: "load" });
    await page.waitForFunction(() => window._notificationManager?.socket?.connected);
    await page.waitForFunction(() => {
      const root = document.querySelector("[data-shop-status]");
      return root && root.dataset.shopAvailable === "false";
    });

    const root = page.locator("[data-shop-status]");
    const sliderState = () =>
      page.locator("[data-shop-status-toggle]").evaluate((button) => {
        const track = button.querySelector("[data-shop-status-track]");
        return {
          buttonBorder: getComputedStyle(button).borderTopColor,
          track: getComputedStyle(track).backgroundColor,
          thumb: getComputedStyle(track, "::after").transform,
        };
      });
    const assertSlider = async (expected, label) => {
      for (const width of [320, 375, 390, 768, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForTimeout(250);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${width}px ${label} overflow`);
        const slider = await sliderState();
        if (expected === "closed") {
          assert.equal(slider.buttonBorder, "rgb(248, 113, 113)", `${width}px ${label} button is red`);
          assert.equal(slider.track, "rgb(248, 113, 113)", `${width}px ${label} slider track is red`);
          assert.equal(slider.thumb, "none", `${width}px ${label} thumb is in the closed position`);
          assert.equal(await page.locator("[data-shop-status-toggle]").getAttribute("aria-pressed"), "false", `${width}px ${label} toggle reads Off`);
        } else {
          assert.equal(slider.buttonBorder, "rgb(34, 197, 94)", `${width}px ${label} button is green`);
          assert.equal(slider.track, "rgb(22, 163, 74)", `${width}px ${label} slider track is green`);
          assert.equal(slider.thumb, "matrix(1, 0, 0, 1, 20, 0)", `${width}px ${label} thumb is in the open position`);
          assert.equal(await page.locator("[data-shop-status-toggle]").getAttribute("aria-pressed"), "true", `${width}px ${label} toggle reads On`);
        }
      }
      await page.setViewportSize({ width: 390, height: 844 });
    };
    assert.equal(await root.getAttribute("data-shop-open"), "true");
    assert.equal(await root.getAttribute("data-shop-available"), "false");
    assert.equal((await page.locator("[data-shop-status-action]").innerText()).trim(), "SHOP IS CLOSED");
    assert.match((await page.locator("[data-shop-status-current]").innerText()).trim(), /Outside scheduled hours/);
    assert.equal((await Shop.findById(shopClosedHours._id).lean()).isOpen, true);
    await assertSlider("closed", "scheduled closed");

    await request("/vendor/shop/hours", {
      method: "POST",
      user: vendorA,
      form: openNowHours(),
    });
    await page.waitForFunction(() => document.querySelector("[data-shop-status]")?.dataset.shopAvailable === "true");
    assert.equal((await root.getAttribute("data-shop-open")), "true");
    assert.equal((await Shop.findById(shopClosedHours._id).lean()).isOpen, true);
    await assertSlider("open", "scheduled open");
    getIO().to(`shop:${shopClosedHours._id}`).emit("shop-status", {
      shopId: String(shopClosedHours._id),
      isOpen: false,
      isActive: true,
      available: false,
      label: "Closed",
      reason: "manual",
      updatedAt: "2026-01-01T00:00:00.000Z",
      evaluatedAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await page.waitForTimeout(100);
    assert.equal(await root.getAttribute("data-shop-open"), "true");
    assert.equal(await root.getAttribute("data-shop-available"), "true");

    await request("/vendor/shop/hours", {
      method: "POST",
      user: vendorA,
      form: closedNowHours(),
    });
    await page.waitForFunction(() => document.querySelector("[data-shop-status]")?.dataset.shopAvailable === "false");
    assert.equal((await root.getAttribute("data-shop-open")), "true");
    assert.equal((await Shop.findById(shopClosedHours._id).lean()).isOpen, true);
    await assertSlider("closed", "scheduled closed again");

    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => window._notificationManager?.socket?.connected);
    await page.waitForFunction(() => document.querySelector("[data-shop-status]")?.dataset.shopAvailable === "false");
    assert.equal(await page.locator("[data-shop-status]").getAttribute("data-shop-open"), "true");
    assert.equal((await page.locator("[data-shop-status-action]").innerText()).trim(), "SHOP IS CLOSED");
    assert.equal((await Shop.findById(shopClosedHours._id).lean()).isOpen, true);
    await assertSlider("closed", "scheduled closed after reload");
    getIO().to(`shop:${shopClosedHours._id}`).emit("shop-status", {
      shopId: String(shopClosedHours._id),
      isOpen: false,
      isActive: false,
      available: false,
      label: "Unavailable",
      reason: "inactive",
      updatedAt: null,
      evaluatedAt: new Date().toISOString(),
      deleted: true,
    });
    await page.waitForFunction(() => document.querySelector("[data-shop-status]")?.dataset.shopActive === "false");
    getIO().to(`shop:${shopClosedHours._id}`).emit("shop-status", {
      shopId: String(shopClosedHours._id),
      isOpen: true,
      isActive: true,
      available: true,
      label: "Open",
      reason: "open",
      updatedAt: new Date(Date.now() + 60_000).toISOString(),
      evaluatedAt: new Date(Date.now() + 60_000).toISOString(),
      deleted: false,
    });
    await page.waitForTimeout(100);
    assert.equal(await root.getAttribute("data-shop-active"), "false");
    assert.equal(await root.getAttribute("data-shop-available"), "false");
  } finally {
    await page.close();
  }
});

test("student listing and menu update through the public socket room and pageshow resync", async () => {
  const secondMenuItem = await MenuItem.create({
    shop: shopClosedHours._id,
    name: "Second menu item",
    price: 25,
    available: true,
    variants: [{ label: "Regular", price: 25 }],
  });
  activeUser = student;
  currentUserId = student._id;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const listing = await context.newPage();
  const menu = await context.newPage();
  listing.setDefaultTimeout(10000);
  menu.setDefaultTimeout(10000);
  try {
    await listing.goto(`${baseUrl}/shops`, { waitUntil: "load" });
    await menu.goto(`${baseUrl}/shops/night-canteen`, { waitUntil: "load" });
    await listing.waitForFunction(() => window.__shopAvailabilitySocket?.connected);
    await menu.waitForFunction(() => window.__shopAvailabilitySocket?.connected);
    await listing.evaluate(() => {
      window.__pendingCountEvents = 0;
      window.__shopAvailabilitySocket.on("pending-count", function () {
        window.__pendingCountEvents += 1;
      });
      window.dispatchEvent(new Event("pageshow"));
    });
    await listing.waitForTimeout(100);
    assert.equal(await listing.evaluate(() => window.__pendingCountEvents), 0);
    const listingCard = listing.locator(`[data-shop-availability][data-shop-id="${shopClosedHours._id}"]`);
    const menuRoot = menu.locator(`[data-shop-availability][data-shop-id="${shopClosedHours._id}"]`);
    await listing.waitForFunction((id) => document.querySelector(`[data-shop-id="${id}"]`)?.dataset.shopAvailable === "false", String(shopClosedHours._id));
    await menu.waitForFunction((id) => document.querySelector(`[data-shop-id="${id}"]`)?.dataset.shopAvailable === "false", String(shopClosedHours._id));
    const initialOpenCount = Number(await listing.locator("[data-open-shop-count]").innerText());
    assert.equal(await listingCard.locator("[data-shop-availability-label]").innerText(), "Closed");
    assert.equal(await menu.locator("[data-availability-action] form").count(), 0);

    await Shop.updateOne(
      { _id: shopClosedHours._id },
      { $set: { openingTime: openNowHours().openingTime, closingTime: openNowHours().closingTime } },
    );
    const openingSweep = await synchronizeShopAvailability({
      onChange: (shop, payload) => emitShopStatus(shop, payload),
    });
    assert.equal(openingSweep.failed, 0);
    await listing.waitForFunction((id) => document.querySelector(`[data-shop-id="${id}"]`)?.dataset.shopAvailable === "true", String(shopClosedHours._id));
    await menu.waitForFunction((id) => document.querySelector(`[data-shop-id="${id}"]`)?.dataset.shopAvailable === "true", String(shopClosedHours._id));
    assert.equal(await listingCard.locator("[data-shop-availability-label]").innerText(), "Open");
    assert.equal(Number(await listing.locator("[data-open-shop-count]").innerText()), initialOpenCount + 1);
    assert.equal(await menu.locator("[data-availability-action] form").count(), 2);

    await Shop.updateOne(
      { _id: shopClosedHours._id },
      { $set: { openingTime: closedNowHours().openingTime, closingTime: closedNowHours().closingTime } },
    );
    const closingSweep = await synchronizeShopAvailability({
      onChange: (shop, payload) => emitShopStatus(shop, payload),
    });
    assert.equal(closingSweep.failed, 0);
    await listing.waitForFunction((id) => document.querySelector(`[data-shop-id="${id}"]`)?.dataset.shopAvailable === "false", String(shopClosedHours._id));
    await menu.waitForFunction((id) => document.querySelector(`[data-shop-id="${id}"]`)?.dataset.shopAvailable === "false", String(shopClosedHours._id));
    assert.equal((await menu.locator("[data-availability-action]").allTextContents()).every((text) => text.trim() === "Closed"), true);

    // A PWA page returning from the background rejoins and receives the
    // current DB snapshot even if it missed the broadcast.
    await Shop.updateOne(
      { _id: shopClosedHours._id },
      { $set: { openingTime: openNowHours().openingTime, closingTime: openNowHours().closingTime } },
    );
    await listing.evaluate(() => window.dispatchEvent(new Event("pageshow")));
    await menu.evaluate(() => window.dispatchEvent(new Event("pageshow")));
    await listing.waitForFunction((id) => document.querySelector(`[data-shop-id="${id}"]`)?.dataset.shopAvailable === "true", String(shopClosedHours._id));
    await menu.waitForFunction((id) => document.querySelector(`[data-shop-id="${id}"]`)?.dataset.shopAvailable === "true", String(shopClosedHours._id));
    assert.equal(await menu.locator("[data-availability-action] form").count(), 2);
    getIO().to(`shop-availability:${shopClosedHours._id}`).emit("shop-availability", {
      shopId: String(shopClosedHours._id),
      isOpen: true,
      isActive: true,
      available: false,
      label: "Closed",
      reason: "hours",
      updatedAt: "2026-01-01T00:00:00.000Z",
      evaluatedAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await listing.waitForTimeout(100);
    assert.equal(await listingCard.getAttribute("data-shop-available"), "true");
    assert.equal(await menuRoot.getAttribute("data-shop-available"), "true");
    const evaluatedAt = new Date().toISOString();
    getIO().to(`shop-availability:${shopClosedHours._id}`).emit("shop-availability", {
      shopId: String(shopClosedHours._id),
      isOpen: false,
      isActive: false,
      available: false,
      label: "Unavailable",
      reason: "inactive",
      updatedAt: null,
      evaluatedAt,
      deleted: true,
    });
    await listing.waitForFunction((id) => document.querySelector(`[data-shop-id="${id}"]`)?.hidden === true, String(shopClosedHours._id));
    getIO().to(`shop-availability:${shopClosedHours._id}`).emit("shop-availability", {
      shopId: String(shopClosedHours._id),
      isOpen: true,
      isActive: true,
      available: true,
      label: "Open",
      reason: "open",
      updatedAt: new Date().toISOString(),
      evaluatedAt: new Date(Date.now() + 60_000).toISOString(),
      deleted: false,
    });
    await listing.waitForTimeout(100);
    assert.equal(await listingCard.evaluate((card) => card.hidden), true, "stale live-shop events cannot revive a deleted shop");
    assert.equal(await listing.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await menu.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

    const deleted = await request(`/vendor/menu/${itemInClosedShop._id}`, {
      method: "DELETE",
      user: vendorA,
      accept: "application/json",
    });
    assert.equal(deleted.status, 200);
    await menu.waitForFunction((id) => !document.querySelector(`tr[data-item-id="${id}"]`), String(itemInClosedShop._id));
    assert.equal(await menu.locator("tr[data-item-id]").count(), 1);

    await menu.evaluate(() => window.__menuSocket.disconnect());
    const deletedWhileDisconnected = await request(`/vendor/menu/${secondMenuItem._id}`, {
      method: "DELETE",
      user: vendorA,
      accept: "application/json",
    });
    assert.equal(deletedWhileDisconnected.status, 200);
    await menu.evaluate(() => window.__menuSocket.connect());
    await menu.waitForFunction(() => document.querySelectorAll("tr[data-item-id]").length === 0);
    assert.equal(await menu.locator("#menu-empty").isVisible(), true);

    const bulkResetItem = await MenuItem.create({
      shop: shopClosedHours._id,
      name: "Bulk reset item",
      price: 30,
      available: true,
      variants: [{ label: "Regular", price: 30 }],
    });
    activeUser = student;
    currentUserId = student._id;
    await menu.reload();
    assert.equal(await menu.locator(`tr[data-item-id="${bulkResetItem._id}"]`).count(), 1);
    const reset = await request(`/admin/vendors/${vendorA._id}/menu/reset`, {
      method: "POST",
      user: adminUser,
      form: { confirmation: "RESET" },
    });
    assert.equal(reset.status, 302);
    await menu.waitForFunction(() => document.querySelectorAll("tr[data-item-id]").length === 0);
    assert.equal(await menu.locator("#menu-empty").isVisible(), true);

    const deleteShopItem = await MenuItem.create({
      shop: shopClosedHours._id,
      name: "Delete shop item",
      price: 40,
      available: true,
      variants: [{ label: "Regular", price: 40 }],
    });
    activeUser = student;
    currentUserId = student._id;
    await menu.reload();
    assert.equal(await menu.locator(`tr[data-item-id="${deleteShopItem._id}"]`).count(), 1);
    await menu.waitForFunction(() => window.__menuSocket?.connected);
    await menu.waitForTimeout(100);
    const deletedShop = await request(`/admin/shops/${shopClosedHours._id}/delete`, {
      method: "POST",
      user: adminUser,
    });
    assert.equal(deletedShop.status, 302);
    await menu.waitForFunction(() => document.querySelectorAll("tr[data-item-id]").length === 0);
    assert.equal(await menu.locator("#menu-empty").isVisible(), true);
  } finally {
    await context.close();
  }
});

test("real server boot, 30-second boundary sweep and restart resync availability", { timeout: 90000 }, async (t) => {
  const shop = await Shop.create({
    name: "Timer Availability Canteen",
    slug: "timer-availability",
    isOpen: true,
    isActive: true,
    ...openNowHours(),
  });
  const port = await new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, "127.0.0.1", () => {
      const selected = probe.address().port;
      probe.close(() => resolve(selected));
    });
  });
  const appPath = path.join(__dirname, "..", "..", "server.js");

  function startApp(instancePort) {
    const child = spawn(process.execPath, [appPath], {
      cwd: path.join(__dirname, "..", ".."),
      env: {
        ...process.env,
        MONGODB_URI: mongo.getUri(),
        MONGO_URI: "",
        NODE_ENV: "test",
        SESSION_SECRET: "shop-availability-server-test",
        PORT: String(instancePort),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const lines = createInterface({ input: child.stdout });
    const availabilitySummaries = [];
    const waiters = [];
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    lines.on("line", (line) => {
      const marker = "[shop] availability sync: ";
      const index = line.indexOf(marker);
      if (index === -1) return;
      try {
        availabilitySummaries.push(JSON.parse(line.slice(index + marker.length)));
      } catch {
        return;
      }
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        if (availabilitySummaries.length >= waiters[i].count) {
          waiters[i].resolve(availabilitySummaries);
          waiters.splice(i, 1);
        }
      }
    });
    child.on("exit", (code, signal) => {
      waiters.splice(0).forEach(({ reject }) => reject(new Error(
        `server exited before availability sync (code=${code}, signal=${signal}): ${stderr}`,
      )));
    });
    return {
      child,
      waitForSummaryCount(count) {
        if (availabilitySummaries.length >= count) return Promise.resolve(availabilitySummaries);
        return new Promise((resolve, reject) => waiters.push({ count, resolve, reject }));
      },
      async stop() {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = once(child, "exit");
        child.kill("SIGTERM");
        await exited;
      },
    };
  }

  const app = startApp(port);
  t.after(() => app.stop());
  const bootSummaries = await app.waitForSummaryCount(1);
  assert.ok(bootSummaries[0].scanned >= 1);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.setDefaultTimeout(45000);
  try {
    await page.goto(`http://127.0.0.1:${port}/shops/${shop.slug}`, { waitUntil: "load" });
    await page.waitForFunction(
      (id) => document.querySelector(`[data-shop-id="${id}"]`)?.dataset.shopAvailable === "true",
      String(shop._id),
    );

    await Shop.updateOne(
      { _id: shop._id },
      { $set: { openingTime: closedNowHours().openingTime, closingTime: closedNowHours().closingTime } },
    );
    const timedSummaries = await app.waitForSummaryCount(2);
    assert.ok(timedSummaries[1].emitted >= 1);
    await page.waitForFunction(
      (id) => document.querySelector(`[data-shop-id="${id}"]`)?.dataset.shopAvailable === "false",
      String(shop._id),
    );
    assert.equal((await Shop.findById(shop._id).lean()).isOpen, true);
  } finally {
    await context.close();
    await app.stop();
  }

  // A fresh instance builds its status cache from MongoDB at boot and serves
  // the current state immediately instead of inheriting stale process memory.
  await Shop.updateOne(
    { _id: shop._id },
    { $set: { openingTime: openNowHours().openingTime, closingTime: openNowHours().closingTime } },
  );
  const restartedPort = await new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, "127.0.0.1", () => {
      const selected = probe.address().port;
      probe.close(() => resolve(selected));
    });
  });
  const restarted = startApp(restartedPort);
  t.after(() => restarted.stop());
  const restartSummaries = await restarted.waitForSummaryCount(1);
  assert.ok(restartSummaries[0].emitted >= 1);
  const restartContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const restartPage = await restartContext.newPage();
  try {
    await restartPage.goto(`http://127.0.0.1:${restartedPort}/shops/${shop.slug}`, { waitUntil: "load" });
    assert.match(await restartPage.locator("[data-shop-availability-label]").innerText(), /Open/);
    assert.equal(await restartPage.locator("[data-shop-availability]").getAttribute("data-shop-available"), "true");
  } finally {
    await restartContext.close();
    await restarted.stop();
  }
});

test("vendor pickup UI is progressive at every viewport and preserves polling interactions", async () => {
  await Shop.updateOne(
    { _id: shopClosedHours._id },
    { $set: { isOpen: true, openingTime: "", closingTime: "" } },
  );
  const order = await Order.create({
    customer: student._id,
    shop: shopClosedHours._id,
    items: [{ name: "Pickup UI Meal", price: 100, quantity: 1 }],
    total: 100,
    pickupOtp: "123456",
    status: "ready_for_pickup",
    pickupTime: new Date(Date.now() + 60 * 60 * 1000),
  });
  activeUser = vendorA;
  currentUserId = vendorA._id;
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(15000);
  const pageErrors = [];
  const consoleErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  try {
    await page.goto(`${baseUrl}/vendor/orders/pending`, { waitUntil: "load" });
    const complete = page.locator(`[data-complete-order-form][data-order-id="${order._id}"]`);
    const panel = page.locator("#pickup-verification");
    const heading = page.locator(".pending-orders-hero h1");
    const otp = panel.locator("#global-otp-input");
    const scan = panel.locator("#global-qr-scan-btn");
    const verify = panel.locator('button[type="submit"]');
    assert.equal(await complete.count(), 1);
    assert.equal(await heading.innerText(), "Pending orders");
    assert.equal(await heading.isVisible(), true);
    assert.equal(await heading.evaluate((element) => Boolean(
      element.compareDocumentPosition(document.querySelector("#pickup-verification")) & Node.DOCUMENT_POSITION_FOLLOWING
    )), true, "page heading stays above the pickup panel");
    assert.equal(await complete.locator("button").isVisible(), true);
    assert.equal(await panel.locator("h2").innerText(), "Pickup Verification");
    assert.match(await panel.locator("#ready-count").innerText(), /^1 ready$/i);
    assert.equal(await page.locator('input[name="otp"]').count(), 1);
    assert.equal(await otp.isVisible(), true);
    assert.equal(await scan.isVisible(), true);
    assert.equal(await verify.isVisible(), true);
    assert.equal(await page.locator(".vendor-order-card .verify-disclosure").count(), 0);
    assert.equal(await panel.evaluate((element) => Boolean(
      element.compareDocumentPosition(document.querySelector("#pending-orders-region")) & Node.DOCUMENT_POSITION_FOLLOWING
    )), true);

    for (const width of [320, 375, 390, 768, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        viewport: innerWidth,
        media768: matchMedia("(max-width: 768px)").matches,
        actionsFlexDirection: getComputedStyle(document.querySelector(".vendor-order-card__actions")).flexDirection,
        actionsDisplay: getComputedStyle(document.querySelector(".vendor-order-card__actions")).display,
        actionsGridColumns: getComputedStyle(document.querySelector(".vendor-order-card__actions")).gridTemplateColumns,
        cssLoaded: Array.from(document.styleSheets).some((sheet) => sheet.href && sheet.href.includes("/styles.css")),
        actions: Array.from(document.querySelectorAll(".vendor-order-card__actions > *")).map((element) => ({
          tag: element.tagName,
          className: element.className,
          rect: {
            left: Math.round(element.getBoundingClientRect().left),
            top: Math.round(element.getBoundingClientRect().top),
            width: Math.round(element.getBoundingClientRect().width),
            right: Math.round(element.getBoundingClientRect().right),
          },
          flex: getComputedStyle(element).flex,
          position: getComputedStyle(element).position,
          margin: getComputedStyle(element).margin,
          transform: getComputedStyle(element).transform,
        })),
        offenders: Array.from(document.querySelectorAll("body *"))
          .filter((element) => element.getBoundingClientRect().right > innerWidth + 1)
          .slice(0, 8)
          .map((element) => ({
            tag: element.tagName,
            className: typeof element.className === "string" ? element.className : "",
            right: Math.round(element.getBoundingClientRect().right),
            width: Math.round(element.getBoundingClientRect().width),
            parents: [element.parentElement, element.parentElement?.parentElement, element.parentElement?.parentElement?.parentElement]
              .filter(Boolean)
              .map((parent) => ({
                tag: parent.tagName,
                className: typeof parent.className === "string" ? parent.className : "",
                left: Math.round(parent.getBoundingClientRect().left),
                width: Math.round(parent.getBoundingClientRect().width),
              })),
          })),
      }));
      assert.equal(overflow.scrollWidth <= width, true, `${width}px overflow: ${JSON.stringify(overflow)}`);
      assert.equal(await complete.locator("button").isVisible(), true, `${width}px keeps Complete Order visible`);
      assert.equal(await otp.isVisible(), true, `${width}px keeps global OTP visible`);
      assert.equal(await scan.isVisible(), true, `${width}px keeps Scan QR accessible`);
      assert.equal(await verify.isVisible(), true, `${width}px keeps Verify OTP accessible`);
      const headingBox = await heading.boundingBox();
      assert.equal(
        Boolean(headingBox && headingBox.y >= 0 && headingBox.height > 0 && headingBox.x >= 0 && headingBox.x + headingBox.width <= width),
        true,
        `${width}px keeps the page heading fully inside the viewport: ${JSON.stringify(headingBox)}`,
      );
      if (width >= 768) {
        const [scanTop, verifyTop] = await Promise.all([
          scan.evaluate((button) => Math.round(button.getBoundingClientRect().top)),
          verify.evaluate((button) => Math.round(button.getBoundingClientRect().top)),
        ]);
        assert.equal(scanTop, verifyTop, `${width}px keeps QR and OTP actions side by side`);
      }
    }

    await otp.fill("123");
    await Order.updateOne({ _id: order._id }, { $set: { total: 101 } });
    await page.waitForFunction(
      (id) => document.querySelector(`[data-order-id="${id}"] .cart-total`)?.textContent.includes("101.00"),
      String(order._id),
      { timeout: 12000 },
    );
    assert.equal(await otp.inputValue(), "123");
    assert.equal(await otp.evaluate((input) => document.activeElement === input), true);

    await complete.locator("button").click();
    await page.locator("#handover-card").waitFor();
    assert.equal(await page.locator(".vendor-order-card").count(), 0);
    const completed = await Order.findById(order._id).lean();
    assert.equal(completed.status, "completed");
    assert.equal(completed.pickupMethod, "manual");

    const detailOrder = await Order.create({
      customer: student._id,
      shop: shopClosedHours._id,
      items: [{ name: "Details Meal", price: 50, quantity: 1 }],
      total: 50,
      pickupOtp: "654321",
      status: "ready_for_pickup",
      pickupTime: new Date(Date.now() + 60 * 60 * 1000),
    });
    await page.goto(`${baseUrl}/vendor/orders/${detailOrder._id}`, { waitUntil: "load" });
    assert.equal(await page.locator(`form[action="/vendor/orders/${detailOrder._id}/complete"]`).count(), 1);
    assert.equal(await page.locator(".verify-disclosure input[name=otp]").isVisible(), false);
    for (const width of [320, 375, 390, 768, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `details ${width}px has no horizontal overflow`);
      assert.equal(await page.locator(`form[action="/vendor/orders/${detailOrder._id}/complete"] button`).isVisible(), true);
      assert.equal(await page.locator(".verify-disclosure input[name=otp]").isVisible(), false);
    }
    await page.locator(`form[action="/vendor/orders/${detailOrder._id}/complete"] button`).click();
    await page.waitForURL("**/vendor/orders/pending");
    assert.equal((await Order.findById(detailOrder._id).lean()).status, "completed");
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
  } finally {
    await page.close();
  }
});

test("global OTP verification uses the server and preserves state during an in-flight poll", async () => {
  await Shop.updateOne(
    { _id: shopClosedHours._id },
    { $set: { isOpen: true, openingTime: "", closingTime: "" } },
  );
  const verified = await Order.create({
    customer: student._id,
    shop: shopClosedHours._id,
    items: [{ name: "Global OTP Meal", price: 100, quantity: 1 }],
    total: 100,
    pickupOtp: "123456",
    status: "ready_for_pickup",
    pickupTime: new Date(Date.now() + 60 * 60 * 1000),
  });
  const remaining = await Order.create({
    customer: student._id,
    shop: shopClosedHours._id,
    items: [{ name: "Remaining Meal", price: 80, quantity: 1 }],
    total: 80,
    pickupOtp: "654321",
    status: "ready_for_pickup",
    pickupTime: new Date(Date.now() + 60 * 60 * 1000),
  });
  activeUser = vendorA;
  currentUserId = vendorA._id;
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(15000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  let releaseVerification = () => {};
  try {
    await page.goto(`${baseUrl}/vendor/orders/pending`, { waitUntil: "load" });
    const otp = page.locator("#global-otp-input");
    const verify = page.locator('#global-verify-form button[type="submit"]');

    await otp.fill("000000");
    await verify.click();
    await page.waitForFunction(() => document.querySelector("#global-verify-status")?.textContent.includes("No order waiting"));
    assert.equal((await Order.findById(verified._id).lean()).status, "ready_for_pickup");

    let markVerificationStarted;
    const verificationStarted = new Promise((resolve) => { markVerificationStarted = resolve; });
    const verificationGate = new Promise((resolve) => { releaseVerification = resolve; });
    await page.route("**/vendor/verify", async (route) => {
      markVerificationStarted();
      await verificationGate;
      await route.continue();
    });

    await otp.fill("123456");
    await verify.click();
    await verificationStarted;
    const updatedPoll = page.waitForResponse(async (response) => {
      if (!response.url().endsWith("/vendor/orders/pending.json") || response.status() !== 200) return false;
      const payload = await response.json();
      return payload.orders?.some((item) => item.id === String(remaining._id) && item.total === 81);
    }, { timeout: 15000 });
    await Order.updateOne({ _id: remaining._id }, { $set: { total: 81 } });
    await updatedPoll;
    assert.equal(await otp.inputValue(), "123456");
    assert.equal(await page.locator("#handover-card").count(), 0);

    releaseVerification();
    await page.locator("#handover-card").waitFor();
    await page.waitForFunction(
      (id) => document.querySelector(`[data-order-id="${id}"] .cart-total`)?.textContent.includes("81.00"),
      String(remaining._id),
    );
    assert.equal((await Order.findById(verified._id).lean()).status, "completed");
    assert.equal((await Order.findById(verified._id).lean()).pickupMethod, "otp");
    assert.equal((await Order.findById(remaining._id).lean()).status, "ready_for_pickup");
    assert.equal(await otp.inputValue(), "");
    assert.match(await page.locator("#global-verify-status").getAttribute("class"), /success/);
    assert.deepEqual(pageErrors, []);
  } finally {
    releaseVerification();
    await page.close();
  }
});

test("vendor QR scanner opens, closes and verifies through the global panel", async () => {
  await Shop.updateOne(
    { _id: shopClosedHours._id },
    { $set: { isOpen: true, openingTime: "", closingTime: "" } },
  );
  const order = await Order.create({
    customer: student._id,
    shop: shopClosedHours._id,
    items: [{ name: "QR UI Meal", price: 75, quantity: 1 }],
    total: 75,
    pickupOtp: "654321",
    status: "ready_for_pickup",
    pickupTime: new Date(Date.now() + 60 * 60 * 1000),
  });
  const token = createPickupQr(order);
  activeUser = vendorA;
  currentUserId = vendorA._id;
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(10000);
  await page.addInitScript((rawValue) => {
    window.__qrArmed = false;
    window.__qrStreams = [];
    window.BarcodeDetector = class {
      async detect() { return window.__qrArmed ? [{ rawValue }] : []; }
    };
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          const stream = document.createElement("canvas").captureStream(1);
          window.__qrStreams.push(stream);
          return stream;
        },
      },
    });
    HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
  }, token);
  try {
    await page.goto(`${baseUrl}/vendor/orders/pending`, { waitUntil: "load" });
    const scan = page.locator("#global-qr-scan-btn");
    await scan.click();
    await page.waitForFunction(() => document.querySelector("#global-qr-video")?.style.display !== "none");
    assert.equal(await scan.innerText(), "Close scanner");

    await scan.click();
    assert.equal(await page.locator("#global-qr-video").isVisible(), false);
    assert.equal(await scan.innerText(), "Scan QR");
    assert.equal(await page.evaluate(() => window.__qrStreams[0].getTracks().every((track) => track.readyState === "ended")), true);

    await scan.click();
    await page.waitForFunction(() => document.querySelector("#global-qr-video")?.style.display !== "none");
    await page.evaluate(() => { window.__qrArmed = true; });
    await page.locator("#handover-card").waitFor();
    const completed = await Order.findById(order._id).lean();
    assert.equal(completed.status, "completed");
    assert.equal(completed.pickupMethod, "qr");
    assert.equal(await page.locator("#pickup-verification").isVisible(), true);
    assert.equal(await scan.innerText(), "Scan QR");
    assert.equal(await page.evaluate(() => window.__qrStreams.every((stream) => stream.getTracks().every((track) => track.readyState === "ended"))), true);
  } finally {
    await page.close();
  }
});

test("global OTP remains a native POST fallback without JavaScript", async () => {
  const order = await Order.create({
    customer: student._id,
    shop: shopClosedHours._id,
    items: [{ name: "No-JS Meal", price: 40, quantity: 1 }],
    total: 40,
    pickupOtp: "123456",
    status: "ready_for_pickup",
    pickupTime: new Date(Date.now() + 60 * 60 * 1000),
  });
  activeUser = vendorA;
  currentUserId = vendorA._id;
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    javaScriptEnabled: false,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  try {
    await page.goto(`${baseUrl}/vendor/orders/pending`, { waitUntil: "load" });
    const otpForm = page.locator("#global-verify-form");
    assert.equal(await otpForm.locator('input[name="otp"]').isVisible(), true);
    await otpForm.locator('input[name="otp"]').fill("123456");
    await Promise.all([
      page.waitForURL("**/vendor/orders/pending"),
      otpForm.locator('button[type="submit"]').click({ force: true }),
    ]);
    const completed = await Order.findById(order._id).lean();
    assert.equal(completed.status, "completed");
    assert.equal(completed.pickupMethod, "otp");

    const manualOrder = await Order.create({
      customer: student._id,
      shop: shopClosedHours._id,
      items: [{ name: "No-JS Manual Meal", price: 45, quantity: 1 }],
      total: 45,
      pickupOtp: "654321",
      status: "ready_for_pickup",
      pickupTime: new Date(Date.now() + 60 * 60 * 1000),
    });
    await page.goto(`${baseUrl}/vendor/orders/pending`, { waitUntil: "load" });
    await Promise.all([
      page.waitForURL("**/vendor/orders/pending"),
      page.locator(`form[action="/vendor/orders/${manualOrder._id}/complete"] button`).click({ force: true }),
    ]);
    const manuallyCompleted = await Order.findById(manualOrder._id).lean();
    assert.equal(manuallyCompleted.status, "completed");
    assert.equal(manuallyCompleted.pickupMethod, "manual");
  } finally {
    await context.close();
  }
});

test("add to cart is blocked while the shop is outside its hours", async () => {
  const res = await request("/cart/add", {
    method: "POST",
    user: student,
    form: { menuItemId: String(itemInClosedShop._id), quantity: "1" },
  });

  assert.equal(res.status, 403);
  assert.match(await res.text(), /closed/i);
  assert.equal(res.headers.get("location"), null);
});

test("add to cart succeeds while the shop is within its hours", async () => {
  const item = await MenuItem.create({
    shop: shopOpenHours._id,
    name: "Idli",
    price: 30,
    available: true,
    variants: [{ label: "Regular", price: 30 }],
  });

  const res = await request("/cart/add", {
    method: "POST",
    user: student,
    form: { menuItemId: String(item._id), quantity: "1" },
  });

  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/shops/morning-canteen");
  assert.equal(lastFlash.type, "success");
  assert.match(lastFlash.message, /Added to cart/);
});

test("all order initiation paths reject a shop closed by hours before gateway calls", async () => {
  seedCart = {
    shopId: String(shopClosedHours._id),
    items: [
      {
        menuItemId: String(itemInClosedShop._id),
        quantity: 1,
        variantId: 0,
        variantName: "Regular",
      },
    ],
  };

  for (const pathname of ["/create-razorpay-order", "/easebuzz/initiate", "/phonepe/initiate"]) {
    const res = await request(pathname, {
      method: "POST",
      user: student,
      body: { orderType: "dinein" },
      accept: "application/json",
    });

    assert.equal(res.status, 400, pathname);
    const data = await res.json();
    assert.match(data.error, /closed/i, pathname);
  }

  const testingShop = await Shop.create({
    name: "Closed Testing Shop",
    slug: "testing",
    isOpen: true,
    ...closedNowHours(),
  });
  const testingItem = await MenuItem.create({
    shop: testingShop._id,
    name: "Testing Meal",
    price: 20,
    available: true,
    variants: [{ label: "Regular", price: 20 }],
  });
  seedCart = {
    shopId: String(testingShop._id),
    items: [{ menuItemId: String(testingItem._id), quantity: 1, variantId: 0 }],
  };
  const mock = await request("/orders/checkout", {
    method: "POST",
    user: student,
    form: { orderType: "dinein" },
    accept: "text/html",
  });
  assert.equal(mock.status, 302);
  assert.equal(mock.headers.get("location"), "/cart");
  assert.match(lastFlash.message, /closed/i);
});

test("order initiation passes the hours gate and reaches the gateway check", async () => {
  const item = await MenuItem.create({
    shop: shopOpenHours._id,
    name: "Dosa",
    price: 50,
    available: true,
    variants: [{ label: "Regular", price: 50 }],
  });
  // Morning Canteen uses PhonePe, so the Razorpay route must reject it only
  // AFTER the availability gate — proving the shop was considered open.
  await Shop.updateOne({ _id: shopOpenHours._id }, { $set: { paymentGateway: "phonepe" } });

  seedCart = {
    shopId: String(shopOpenHours._id),
    items: [
      { menuItemId: String(item._id), quantity: 1, variantId: 0, variantName: "Regular" },
    ],
  };

  const res = await request("/create-razorpay-order", {
    method: "POST",
    user: student,
    body: { orderType: "dinein" },
    accept: "application/json",
  });

  assert.equal(res.status, 400);
  const data = await res.json();
  assert.match(data.error, /not using Razorpay/i);
});

test("shops without configured hours keep the manual open/close behaviour", async () => {
  // Manually closed, no hours -> blocked.
  await Shop.updateOne({ _id: shopNoHours._id }, { $set: { isOpen: false } });
  const item = await MenuItem.create({
    shop: shopNoHours._id,
    name: "Tea",
    price: 10,
    available: true,
    variants: [{ label: "Regular", price: 10 }],
  });

  const blocked = await request("/cart/add", {
    method: "POST",
    user: student,
    form: { menuItemId: String(item._id), quantity: "1" },
  });
  assert.equal(blocked.status, 403);
  assert.match(await blocked.text(), /closed/i);

  // Manually opened, no hours -> allowed.
  await Shop.updateOne({ _id: shopNoHours._id }, { $set: { isOpen: true } });
  const allowed = await request("/cart/add", {
    method: "POST",
    user: student,
    form: { menuItemId: String(item._id), quantity: "1" },
  });
  assert.equal(allowed.status, 302);
  assert.equal(lastFlash.type, "success");
});

// --- Admin controls --------------------------------------------------------

test("admin shop form exposes the operating-hours fields", async () => {
  await Shop.updateOne(
    { _id: shopClosedHours._id },
    { $set: { openingTime: "08:00", closingTime: "20:00" } },
  );

  const res = await request(`/admin/shops/${shopClosedHours._id}/edit`, {
    user: adminUser,
    accept: "text/html",
  });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('name="openingTime"'));
  assert.ok(html.includes('name="closingTime"'));
  assert.ok(html.includes('value="08:00"'));
  assert.ok(html.includes('value="20:00"'));
});

test("admin can create a shop with operating hours", async () => {
  // Stub Cloudinary as configured so the upload middleware passes urlencoded
  // requests through to the handler (no file is sent).
  process.env.CLOUDINARY_CLOUD_NAME = "test";
  process.env.CLOUDINARY_API_KEY = "test";
  process.env.CLOUDINARY_API_SECRET = "test";

  const res = await request("/admin/shops", {
    method: "POST",
    user: adminUser,
    form: {
      name: "Admin Cafe",
      slug: "admin-cafe",
      description: "",
      isOpen: "open",
      openingTime: "10:00",
      closingTime: "18:00",
    },
  });

  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/admin/shops");

  const shop = await Shop.findOne({ slug: "admin-cafe" }).lean();
  assert.ok(shop, "shop should be created");
  assert.equal(shop.openingTime, "10:00");
  assert.equal(shop.closingTime, "18:00");
});

test("admin invalid hours are rejected and no shop is created", async () => {
  process.env.CLOUDINARY_CLOUD_NAME = "test";
  process.env.CLOUDINARY_API_KEY = "test";
  process.env.CLOUDINARY_API_SECRET = "test";

  const res = await request("/admin/shops", {
    method: "POST",
    user: adminUser,
    form: {
      name: "Bad Hours Cafe",
      slug: "bad-hours-cafe",
      isOpen: "open",
      openingTime: "09:00",
      closingTime: "09:00",
    },
  });

  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/admin/shops/new");
  const shop = await Shop.findOne({ slug: "bad-hours-cafe" }).lean();
  assert.equal(shop, null);
});

test("students cannot reach the admin shop form", async () => {
  const res = await request(`/admin/shops/${shopClosedHours._id}/edit`, {
    user: student,
    accept: "text/html",
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/");
});

// --- One-click shop status -------------------------------------------------

test("one-click status stays synchronized without reload on desktop and mobile", async () => {
  await Shop.updateOne(
    { _id: shopClosedHours._id },
    { $set: { isOpen: false, openingTime: "", closingTime: "" } },
  );
  activeUser = vendorA;
  currentUserId = vendorA._id;
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const pendingPage = await context.newPage();
  pendingPage.setDefaultTimeout(10000);
  let pendingNavigations = 0;
  pendingPage.on("framenavigated", (frame) => {
    if (frame === pendingPage.mainFrame()) pendingNavigations += 1;
  });

  async function submitToggle(page) {
    const responsePromise = page.waitForResponse(
      (response) => response.url().endsWith("/vendor/shop/toggle") && response.request().method() === "POST",
    );
    await page.locator("[data-shop-status-toggle]").click();
    const response = await responsePromise;
    assert.equal(response.status(), 200, response.headers()["location"] || "toggle response");
    return response.json();
  }

  try {
    await pendingPage.goto(`${baseUrl}/vendor/orders/pending`, { waitUntil: "domcontentloaded" });
    await pendingPage.waitForLoadState("load");
    const pendingToggle = pendingPage.locator("[data-shop-status-toggle]");
    assert.equal(await pendingToggle.count(), 1);
    assert.equal((await pendingPage.locator("[data-shop-status-action]").innerText()).trim(), "SHOP IS CLOSED");
    assert.equal((await pendingPage.locator("[data-shop-status-current]").innerText()).trim(), "Manual availability is off");
    assert.equal(await pendingToggle.getAttribute("aria-pressed"), "false");
    assert.match(await pendingToggle.getAttribute("class"), /shop-status__button--closed/);
    assert.equal(await pendingToggle.evaluate((el) => getComputedStyle(el).borderTopColor), "rgb(248, 113, 113)");
    assert.equal(await pendingToggle.evaluate((el) => getComputedStyle(el.querySelector("[data-shop-status-track]")).backgroundColor), "rgb(248, 113, 113)");
    const desktopBox = await pendingToggle.boundingBox();
    assert.ok(desktopBox.x > 640, "desktop control is in the right side of the header");
    assert.equal(await pendingPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

    const openedStatus = await submitToggle(pendingPage);
    assert.equal(openedStatus.isOpen, true);
    assert.equal(openedStatus.available, true);
    await pendingPage.waitForFunction(() => document.querySelector("[data-shop-status-action]").textContent === "SHOP IS OPEN");
    assert.equal((await pendingPage.locator("[data-shop-status-current]").innerText()).trim(), "Currently accepting orders");
    assert.equal(await pendingToggle.getAttribute("aria-pressed"), "true");
    assert.match(await pendingToggle.getAttribute("class"), /shop-status__button--open/);
    assert.equal(await pendingToggle.evaluate((el) => getComputedStyle(el).borderTopColor), "rgb(34, 197, 94)");
    await pendingPage.waitForFunction(() => getComputedStyle(document.querySelector("[data-shop-status-track]"), "::after").transform === "matrix(1, 0, 0, 1, 20, 0)");
    assert.equal(await pendingToggle.evaluate((el) => getComputedStyle(el.querySelector("[data-shop-status-track]")).backgroundColor), "rgb(22, 163, 74)");
    assert.equal((await Shop.findById(shopClosedHours._id).lean()).isOpen, true);

    await submitToggle(pendingPage);
    await pendingPage.waitForFunction(() => document.querySelector("[data-shop-status-action]").textContent === "SHOP IS CLOSED");
    assert.equal((await Shop.findById(shopClosedHours._id).lean()).isOpen, false);
    assert.equal(pendingNavigations, 1, "toggling never reloads Pending Orders");

    async function assertManualSlider(page, expected) {
      for (const width of [320, 375, 390, 768, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForTimeout(250);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${width}px manual ${expected} overflow`);
        assert.equal((await page.locator("[data-shop-status-action]").innerText()).trim(), expected === "open" ? "SHOP IS OPEN" : "SHOP IS CLOSED");
        const slider = await page.locator("[data-shop-status-toggle]").evaluate((button) => {
          const track = button.querySelector("[data-shop-status-track]");
          return {
            border: getComputedStyle(button).borderTopColor,
            track: getComputedStyle(track).backgroundColor,
            thumb: getComputedStyle(track, "::after").transform,
          };
        });
        if (expected === "open") {
          assert.equal(slider.border, "rgb(34, 197, 94)", `${width}px manual open button is green`);
          assert.equal(slider.track, "rgb(22, 163, 74)", `${width}px manual open slider track is green`);
          assert.equal(slider.thumb, "matrix(1, 0, 0, 1, 20, 0)", `${width}px manual open thumb is in the open position`);
        } else {
          assert.equal(slider.border, "rgb(248, 113, 113)", `${width}px manual closed button is red`);
          assert.equal(slider.track, "rgb(248, 113, 113)", `${width}px manual closed slider track is red`);
          assert.equal(slider.thumb, "none", `${width}px manual closed thumb is in the closed position`);
        }
      }
    }

    await submitToggle(pendingPage);
    await pendingPage.waitForFunction(() => document.querySelector("[data-shop-status-action]").textContent === "SHOP IS OPEN");
    await assertManualSlider(pendingPage, "open");
    await submitToggle(pendingPage);
    await pendingPage.waitForFunction(() => document.querySelector("[data-shop-status-action]").textContent === "SHOP IS CLOSED");
    await assertManualSlider(pendingPage, "closed");

    const menuPage = await context.newPage();
    menuPage.setDefaultTimeout(10000);
    await menuPage.goto(`${baseUrl}/vendor/menu`, { waitUntil: "domcontentloaded" });
    await menuPage.waitForLoadState("load");
    const menuToggle = menuPage.locator("[data-shop-status-toggle]");
    assert.equal(await menuToggle.count(), 1);
    assert.equal((await menuPage.locator("[data-shop-status-action]").innerText()).trim(), "SHOP IS CLOSED");

    const menuResponse = menuPage.waitForResponse(
      (response) => response.url().endsWith("/vendor/shop/toggle") && response.request().method() === "POST",
    );
    await menuToggle.focus();
    await menuToggle.press("Enter");
    assert.equal((await menuResponse).status(), 200);
    await pendingPage.waitForFunction(() => document.querySelector("[data-shop-status-action]").textContent === "SHOP IS OPEN");
    await menuPage.waitForFunction(() => document.querySelector("[data-shop-status-action]").textContent === "SHOP IS OPEN");
    assert.equal((await Shop.findById(shopClosedHours._id).lean()).isOpen, true);

    await submitToggle(pendingPage);
    await menuPage.waitForFunction(() => document.querySelector("[data-shop-status-action]").textContent === "SHOP IS CLOSED");
    assert.equal((await Shop.findById(shopClosedHours._id).lean()).isOpen, false);
    assert.equal(pendingNavigations, 1);

    for (const page of [pendingPage, menuPage]) {
      await page.setViewportSize({ width: 390, height: 844 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const mobileBox = await page.locator("[data-shop-status-toggle]").boundingBox();
      const mobileRootBox = await page.locator("[data-shop-status]").boundingBox();
      assert.ok(mobileBox.width >= mobileRootBox.width - 1, "mobile control spans the available width");
    }
  } finally {
    await context.close();
  }
});

test("shop toggle is single-flight and rolls back with an error when persistence fails", async () => {
  await Shop.updateOne(
    { _id: shopClosedHours._id },
    { $set: { isOpen: false, openingTime: "", closingTime: "" } },
  );
  activeUser = vendorA;
  currentUserId = vendorA._id;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  let requests = 0;
  let releaseRoute;
  let markRouteStarted;
  const routeStarted = new Promise((resolve) => { markRouteStarted = resolve; });
  const routeGate = new Promise((resolve) => { releaseRoute = resolve; });

  try {
    await page.goto(`${baseUrl}/vendor/orders/pending`, { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("load");
    await page.route("**/vendor/shop/toggle", async (route) => {
      requests += 1;
      markRouteStarted();
      await routeGate;
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "Could not save shop status." }),
      });
    });

    const toggle = page.locator("[data-shop-status-toggle]");
    await toggle.evaluate((button) => { button.click(); button.click(); });
    await routeStarted;
    assert.equal(requests, 1);
    assert.equal(await toggle.isDisabled(), true);
    assert.equal(await toggle.getAttribute("aria-busy"), "true");
    assert.equal((await page.locator("[data-shop-status-action]").innerText()).trim(), "SHOP IS CLOSED");
    assert.equal((await page.locator("[data-shop-status-current]").innerText()).trim(), "Saving manual availability…");
    // Paint follows effective availability: while the open request is still
    // pending, the toggle stays Off until the server confirms.
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");

    releaseRoute();
    await page.waitForFunction(() => document.querySelector("[data-shop-status-feedback]").textContent.includes("Could not save"));
    assert.equal((await page.locator("[data-shop-status-action]").innerText()).trim(), "SHOP IS CLOSED");
    assert.equal((await page.locator("[data-shop-status-current]").innerText()).trim(), "Manual availability is off");
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");
    assert.equal(await toggle.isDisabled(), false);
    assert.equal(await page.locator("[data-shop-status-feedback]").getAttribute("role"), "alert");
    assert.equal((await Shop.findById(shopClosedHours._id).lean()).isOpen, false);
  } finally {
    releaseRoute();
    await context.close();
  }
});

test("shop toggle failure does not roll back a newer socket-confirmed status", async () => {
  await Shop.updateOne(
    { _id: shopClosedHours._id },
    { $set: { isOpen: false, openingTime: "", closingTime: "" } },
  );
  activeUser = vendorA;
  currentUserId = vendorA._id;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  let releaseRoute;
  let markRouteStarted;
  const routeStarted = new Promise((resolve) => { markRouteStarted = resolve; });
  const routeGate = new Promise((resolve) => { releaseRoute = resolve; });

  try {
    await page.goto(`${baseUrl}/vendor/orders/pending`, { waitUntil: "load" });
    await page.waitForFunction(() => window._notificationManager?.socket?.connected);
    await page.route("**/vendor/shop/toggle", async (route) => {
      markRouteStarted();
      await routeGate;
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "Could not save shop status." }),
      });
    });

    await page.locator("[data-shop-status-toggle]").click();
    await routeStarted;
    await Shop.updateOne({ _id: shopClosedHours._id }, { $set: { isOpen: true } });
    emitShopStatus(await Shop.findById(shopClosedHours._id));
    releaseRoute();
    await page.waitForFunction(() => document.querySelector("[data-shop-status-feedback]").textContent.includes("Could not save"));
    assert.equal((await page.locator("[data-shop-status-action]").innerText()).trim(), "SHOP IS OPEN");
    assert.equal(await page.locator("[data-shop-status-toggle]").getAttribute("aria-pressed"), "true");
    assert.equal((await Shop.findById(shopClosedHours._id).lean()).isOpen, true);
  } finally {
    releaseRoute();
    await context.close();
  }
});
import "./helpers/notification-modal-test-setup.js";
