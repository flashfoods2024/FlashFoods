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
import { MenuItem } from "../../models/MenuItem.js";
import { User } from "../../models/User.js";
import { Order } from "../../models/Order.js";
import { shopsRouter } from "../../routes/shops.js";
import { startOfIstMonth } from "../../utils/admin.js";
import {
  MENU_SORTS,
  filterMenuItemsByBestSellerRank,
  getEffectivePricePaise,
  sortMenuItemsByPrice,
} from "../../utils/menu-sort.js";
import { getShopBestSellerNames } from "../../utils/vendor-analytics.js";
import { formatLocalDateTime, formatPickupTime, getPickupUrgency } from "../../utils/time.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");

let mongo;
let server;
let baseUrl;
let browser;
let shop;
let student;

before(async () => {
  mongo = await MongoMemoryServer.create();
  const memoryUri = mongo.getUri();
  assert.match(memoryUri, /^mongodb:\/\/127\.0\.0\.1:\d+\/?$/, `unexpected test database URI: ${memoryUri}`);
  assert.notEqual(memoryUri, process.env.MONGODB_URI);
  assert.notEqual(memoryUri, process.env.MONGO_URI);
  await mongoose.connect(memoryUri);
  assert.equal(mongoose.connection.host, "127.0.0.1");

  const app = express();
  app.set("view engine", "ejs");
  app.set("views", VIEWS_DIR);
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(express.static(path.join(__dirname, "..", "..", "public")));
  app.use(session({ secret: "menu-sort-dropdown-test", resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => {
    req.flash = () => [];
    next();
  });
  app.use((req, res, next) => {
    res.locals.currentPath = req.path;
    res.locals.currentUser = null;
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
  app.use(shopsRouter);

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
    MenuItem.deleteMany({}),
    User.deleteMany({}),
    Order.deleteMany({}),
  ]);

  shop = await Shop.create({
    name: "Sort Canteen",
    slug: "sort-canteen",
    isOpen: true,
    isActive: true,
  });
  student = await User.create({
    name: "Student",
    email: "sort-student@flashfoods.test",
    passwordHash: "hash",
    role: "student",
  });

  await MenuItem.create([
    { shop: shop._id, name: "Alpha", price: 30, category: "Snacks", foodType: "veg", manualAvailable: true },
    { shop: shop._id, name: "Beta", price: 10, category: "Snacks", foodType: "veg", manualAvailable: true },
    { shop: shop._id, name: "Gamma", price: 20, category: "Drinks", foodType: "veg", manualAvailable: true },
    { shop: shop._id, name: "Delta", price: 5, category: "Snacks", foodType: "veg", manualAvailable: false, available: false },
    {
      shop: shop._id,
      name: "Epsilon",
      price: 50,
      category: "Snacks",
      foodType: "veg",
      manualAvailable: true,
      variants: [{ label: "Small", price: 8 }, { label: "Large", price: 50 }],
    },
    { shop: shop._id, name: "Zeta", price: 100, category: "Drinks", foodType: "veg", manualAvailable: true },
    { shop: shop._id, name: "Eta", price: 40, category: "Snacks", foodType: "veg", manualAvailable: true },
  ]);
});

function rowNames(html) {
  return [...html.matchAll(/data-name="([^"]*)"/g)].map((match) => match[1]);
}

function orderFor(names, { status = "completed", shopId = null } = {}) {
  const items = names.map((name) => ({ name, price: 10, quantity: 1 }));
  return {
    customer: student._id,
    shop: shopId || shop._id,
    items,
    total: items.reduce((sum, item) => sum + item.price * item.quantity, 0),
    pickupOtp: "123456",
    status,
  };
}

// ---------------------------------------------------------------------------
// Pure helpers (no database)
// ---------------------------------------------------------------------------

test("allowlist exposes exactly the three supported sorts", () => {
  assert.deepEqual([...MENU_SORTS].sort(), ["bestsellers", "price_asc", "price_desc"]);
});

test("effective price uses the lowest variant price in integer paise", () => {
  assert.equal(getEffectivePricePaise({ price: 30, variants: [] }), 3000);
  assert.equal(
    getEffectivePricePaise({ price: 50, variants: [{ label: "S", price: 8 }, { label: "L", price: 50 }] }),
    800,
  );
  // Single-variant items (including the schema-default Regular placeholder)
  // price by item.price, mirroring computeCartState.
  assert.equal(getEffectivePricePaise({ price: 30, variants: [{ label: "Regular", price: 0 }] }), 3000);
  assert.equal(getEffectivePricePaise({ price: "bad", variants: [] }), null);
});

test("price asc sorts available by paise and pins unavailable last", () => {
  const items = [
    { name: "c", price: 30, manualAvailable: true, available: true },
    { name: "a", price: 10, manualAvailable: true, available: true },
    { name: "off", price: 1, manualAvailable: false, available: false },
    { name: "b", price: 20, manualAvailable: true, available: true },
  ];
  const names = sortMenuItemsByPrice(items, "asc").map((item) => item.name);
  assert.deepEqual(names, ["a", "b", "c", "off"]);
  assert.deepEqual(items.map((item) => item.name), ["c", "a", "off", "b"]);
});

test("price desc sorts available high-first with name tiebreak, unavailable last", () => {
  const items = [
    { name: "b", price: 20, manualAvailable: true, available: true },
    { name: "a", price: 20, manualAvailable: true, available: true },
    { name: "off", price: 500, manualAvailable: false, available: false },
    { name: "c", price: 10, manualAvailable: true, available: true },
  ];
  const names = sortMenuItemsByPrice(items, "desc").map((item) => item.name);
  assert.deepEqual(names, ["a", "b", "c", "off"]);
});

test("price sorts pin unavailable-today tier above permanently unavailable tier", () => {
  const items = [
    { name: "off", price: 1, manualAvailable: false, available: false },
    { name: "closed-b", price: 500, manualAvailable: true, available: false, categoryClosed: true },
    { name: "high", price: 30, manualAvailable: true, available: true },
    { name: "closed-a", price: 2, manualAvailable: true, available: false, categoryClosed: true },
    { name: "low", price: 10, manualAvailable: true, available: true },
  ];
  assert.deepEqual(
    sortMenuItemsByPrice(items, "asc").map((item) => item.name),
    ["low", "high", "closed-b", "closed-a", "off"],
  );
  assert.deepEqual(
    sortMenuItemsByPrice(items, "desc").map((item) => item.name),
    ["high", "low", "closed-b", "closed-a", "off"],
  );
});

test("best-seller filter keeps rank order and drops unranked items", () => {
  const items = [{ name: "b" }, { name: "a" }, { name: "c" }, { name: "zzz" }];
  const names = filterMenuItemsByBestSellerRank(items, ["a", "b", "c", "ghost"]).map(
    (item) => item.name,
  );
  assert.deepEqual(names, ["a", "b", "c"]);
});

// ---------------------------------------------------------------------------
// Best-seller aggregation wrapper
// ---------------------------------------------------------------------------

test("best-seller wrapper returns [] for invalid shop ids and empty shops", async () => {
  assert.deepEqual(await getShopBestSellerNames("not-an-id"), []);
  assert.deepEqual(await getShopBestSellerNames(shop._id), []);
});

test("best-seller wrapper is completed-only, excludes removed lines, caps at 5", async () => {
  const completed = (name, quantity) => ({
    customer: student._id,
    shop: shop._id,
    items: [{ name, price: 10, quantity }],
    total: 10 * quantity,
    pickupOtp: "123456",
    status: "completed",
  });
  await Order.create([
    completed("Zeta", 10),
    completed("Alpha", 8),
    completed("Beta", 6),
    completed("Gamma", 4),
    completed("Epsilon", 2),
    completed("Eta", 1),
    // Huge but non-completed: must never outrank the completed top 5.
    { ...completed("Eta", 99), status: "paid" },
    // Removed lines are history, not sales.
    {
      customer: student._id,
      shop: shop._id,
      items: [{ name: "Eta", price: 10, quantity: 99, status: "removed" }],
      total: 990,
      pickupOtp: "123456",
      status: "completed",
    },
  ]);
  // Another shop's blockbuster must not leak into this shop's ranking.
  const otherShop = await Shop.create({ name: "Other", slug: "other-sort-shop" });
  await Order.create({ ...completed("Eta", 500), shop: otherShop._id });

  assert.deepEqual(await getShopBestSellerNames(shop._id, 5), [
    "Zeta",
    "Alpha",
    "Beta",
    "Gamma",
    "Epsilon",
  ]);
});

// ---------------------------------------------------------------------------
// Server-rendered ?sort=
// ---------------------------------------------------------------------------

test("price_asc renders available low-first with unavailable pinned bottom", async () => {
  const res = await fetch(`${baseUrl}/shops/${shop.slug}?sort=price_asc`);
  assert.equal(res.status, 200);
  assert.deepEqual(rowNames(await res.text()), [
    "epsilon",
    "beta",
    "gamma",
    "alpha",
    "eta",
    "zeta",
    "delta",
  ]);
});

test("price_desc renders available high-first with unavailable pinned bottom", async () => {
  const res = await fetch(`${baseUrl}/shops/${shop.slug}?sort=price_desc`);
  assert.equal(res.status, 200);
  assert.deepEqual(rowNames(await res.text()), [
    "zeta",
    "eta",
    "alpha",
    "gamma",
    "beta",
    "epsilon",
    "delta",
  ]);
});

test("default and invalid sorts use current IST-month sales with tiebreak and zero-sales fallback", async () => {
  const now = new Date();
  const monthStart = startOfIstMonth(now);
  const thisMonth = new Date((monthStart.getTime() + now.getTime()) / 2);
  const lastMonth = new Date(monthStart.getTime() - 60 * 1000);
  const future = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const order = ({ createdAt, items, status = "completed", shopId: orderShop = shop._id }) => ({
    shop: orderShop,
    status,
    createdAt,
    items: items.map(([name, quantity, itemStatus = "active"]) => ({
      name,
      price: 10,
      quantity,
      status: itemStatus,
    })),
  });
  await Order.collection.insertMany([
    order({ createdAt: thisMonth, items: [["Zeta", 5]] }),
    order({ createdAt: thisMonth, items: [["Alpha", 3]] }),
    order({ createdAt: thisMonth, items: [["Alpha", 2]] }),
    order({ createdAt: thisMonth, items: [["Beta", 2]] }),
    order({ createdAt: thisMonth, items: [["Epsilon", 9, "removed"]] }),
    order({ createdAt: lastMonth, items: [["Gamma", 9]] }),
    order({ createdAt: thisMonth, items: [["Eta", 9]], status: "paid" }),
    order({ createdAt: future, items: [["Beta", 9]] }),
  ]);

  const defaultRes = await fetch(`${baseUrl}/shops/${shop.slug}`);
  assert.equal(defaultRes.status, 200);
  const expectedDefault = ["alpha", "zeta", "beta", "epsilon", "eta", "gamma", "delta"];
  assert.deepEqual(rowNames(await defaultRes.text()), expectedDefault);

  const invalidRes = await fetch(`${baseUrl}/shops/${shop.slug}?sort=not-a-sort`);
  assert.equal(invalidRes.status, 200);
  assert.deepEqual(rowNames(await invalidRes.text()), expectedDefault);
});

test("price sorts and ?sort=bestsellers are unchanged when monthly sales exist", async () => {
  const now = new Date();
  const monthStart = startOfIstMonth(now);
  const thisMonth = new Date((monthStart.getTime() + now.getTime()) / 2);
  const lastMonth = new Date(monthStart.getTime() - 60 * 1000);
  const future = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const order = ({ createdAt, items, status = "completed" }) => ({
    shop: shop._id,
    status,
    createdAt,
    items: items.map(([name, quantity, itemStatus = "active"]) => ({
      name,
      price: 10,
      quantity,
      status: itemStatus,
    })),
  });
  await Order.collection.insertMany([
    order({ createdAt: thisMonth, items: [["Zeta", 5]] }),
    order({ createdAt: thisMonth, items: [["Alpha", 3]] }),
    order({ createdAt: thisMonth, items: [["Alpha", 2]] }),
    order({ createdAt: thisMonth, items: [["Beta", 2]] }),
    order({ createdAt: lastMonth, items: [["Gamma", 9]] }),
    order({ createdAt: thisMonth, items: [["Eta", 9]], status: "paid" }),
    order({ createdAt: future, items: [["Beta", 9]] }),
  ]);

  const asc = await fetch(`${baseUrl}/shops/${shop.slug}?sort=price_asc`);
  assert.equal(asc.status, 200);
  assert.deepEqual(rowNames(await asc.text()), [
    "epsilon",
    "beta",
    "gamma",
    "alpha",
    "eta",
    "zeta",
    "delta",
  ]);

  const desc = await fetch(`${baseUrl}/shops/${shop.slug}?sort=price_desc`);
  assert.equal(desc.status, 200);
  assert.deepEqual(rowNames(await desc.text()), [
    "zeta",
    "eta",
    "alpha",
    "gamma",
    "beta",
    "epsilon",
    "delta",
  ]);

  const best = await fetch(`${baseUrl}/shops/${shop.slug}?sort=bestsellers`);
  assert.equal(best.status, 200);
  // All-time completed totals: Gamma 9 (last month counts here), Alpha 5,
  // Zeta 5, Beta 2; non-completed and future orders excluded.
  assert.deepEqual(rowNames(await best.text()), ["gamma", "alpha", "zeta", "beta"]);
});

test("unknown sort falls back to the default availability order", async () => {
  const res = await fetch(`${baseUrl}/shops/${shop.slug}?sort=price_sideways`);
  assert.equal(res.status, 200);
  const names = rowNames(await res.text());
  // Default: name order inside each partition; Delta is the only unavailable item.
  assert.deepEqual(names, ["alpha", "beta", "epsilon", "eta", "gamma", "zeta", "delta"]);
});

test("bestsellers renders exactly the top 5 completed-order items in rank order", async () => {
  const completed = (name, quantity) => ({
    customer: student._id,
    shop: shop._id,
    items: [{ name, price: 10, quantity }],
    total: 10 * quantity,
    pickupOtp: "123456",
    status: "completed",
  });
  await Order.create([
    completed("Zeta", 10),
    completed("Alpha", 8),
    completed("Beta", 6),
    completed("Gamma", 4),
    completed("Epsilon", 2),
    completed("Eta", 1),
  ]);
  const res = await fetch(`${baseUrl}/shops/${shop.slug}?sort=bestsellers`);
  assert.equal(res.status, 200);
  assert.deepEqual(rowNames(await res.text()), ["zeta", "alpha", "beta", "gamma", "epsilon"]);
});

// ---------------------------------------------------------------------------
// Client behaviour on the sorted DOM
// ---------------------------------------------------------------------------

test("search and veg chips still filter the price-sorted DOM", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${baseUrl}/shops/${shop.slug}?sort=price_asc`, {
      waitUntil: "domcontentloaded",
    });
    const selected = await page.evaluate(() => document.getElementById("menu-sort").value);
    assert.equal(selected, "price_asc");

    await page.fill("[data-menu-search]", "eta");
    await page.waitForTimeout(300);
    const searched = await page.evaluate(() =>
      Array.from(document.querySelectorAll("#import-table tbody tr"))
        .filter((row) => !row.classList.contains("is-hidden"))
        .map((row) => row.getAttribute("data-name")),
    );
    // "eta" matches beta + zeta by substring, in price_asc DOM order.
    assert.deepEqual(searched, ["beta", "eta", "zeta"]);

    await page.fill("[data-menu-search]", "");
    await page.waitForTimeout(300);
    await page.click('.filter-btn[data-filter="veg"]');
    const visible = await page.evaluate(() =>
      Array.from(document.querySelectorAll("#import-table tbody tr"))
        .filter((row) => !row.classList.contains("is-hidden"))
        .map((row) => row.getAttribute("data-name")),
    );
    // Filtering hides nothing here (all fixtures are veg) and keeps server order.
    assert.deepEqual(visible, ["epsilon", "beta", "gamma", "alpha", "eta", "zeta", "delta"]);
  } finally {
    await page.close();
  }
});

test("custom sort owns row order: live availability no-ops, toggle navigates", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${baseUrl}/shops/${shop.slug}`, { waitUntil: "domcontentloaded" });
    assert.equal(await page.evaluate(() => document.getElementById("menu-sort-wrap").hidden), true);

    await page.click("#menu-sort-toggle");
    assert.equal(await page.evaluate(() => document.getElementById("menu-sort-wrap").hidden), false);

    await Promise.all([
      page.waitForURL("**/shops/sort-canteen?sort=price_desc"),
      page.selectOption("#menu-sort", "price_desc"),
    ]);
    await page.waitForLoadState("domcontentloaded");
    await page.waitForFunction(
      () => document.getElementById("menu-sort")?.value === "price_desc",
    );
    const order = await page.evaluate(() =>
      Array.from(document.querySelectorAll("#import-table tbody tr")).map((row) =>
        row.getAttribute("data-name"),
      ),
    );
    assert.deepEqual(order[0], "zeta");

    // Mirrors the socket handler: with a custom sort the rows must not move.
    await page.evaluate(() => {
      const row = document.querySelector('#import-table tbody tr[data-name="beta"]');
      row.setAttribute("data-available", "false");
      window.__menuTable.sortByAvailability();
    });
    const after = await page.evaluate(() =>
      Array.from(document.querySelectorAll("#import-table tbody tr")).map((row) =>
        row.getAttribute("data-name"),
      ),
    );
    assert.deepEqual(after, order);
  } finally {
    await page.close();
  }
});
