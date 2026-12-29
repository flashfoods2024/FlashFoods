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
import { shopsRouter } from "../../routes/shops.js";
import {
  decorateMenuItem,
  getMenuItemAvailabilityTier,
  isMenuItemOrderable,
} from "../../utils/inventory.js";
import { sortMenuItemsByAvailability } from "../../utils/menu-sort.js";
import { formatLocalDateTime, formatPickupTime, getPickupUrgency } from "../../utils/time.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");

let mongo;
let server;
let baseUrl;
let browser;
let shop;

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
  app.use(session({ secret: "menu-availability-sort-test", resave: false, saveUninitialized: false }));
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
  await Promise.all([Shop.deleteMany({}), MenuItem.deleteMany({})]);

  shop = await Shop.create({
    name: "Sorting Canteen",
    slug: "sorting-canteen",
    isOpen: true,
    isActive: true,
  });

  // Insertion order deliberately differs from the route's name order so the
  // test cannot pass by accident from the seed sequence.
  await MenuItem.create([
    { shop: shop._id, name: "Veg Sandwich", price: 60, category: "Snacks", foodType: "veg", manualAvailable: true },
    { shop: shop._id, name: "Badam Milk", price: 40, category: "Drinks", foodType: "veg", manualAvailable: false, available: false },
    { shop: shop._id, name: "Paneer Roll", price: 90, category: "Snacks", foodType: "veg", manualAvailable: true },
    { shop: shop._id, name: "Cold Coffee", price: 70, category: "Drinks", foodType: "veg", manualAvailable: true, inventoryEnabled: true, inventoryStock: 0, available: false },
    { shop: shop._id, name: "French Fries", price: 50, category: "Snacks", foodType: "veg", manualAvailable: true },
    { shop: shop._id, name: "Egg Roll", price: 80, category: "Snacks", foodType: "non-veg", manualAvailable: false, available: false },
    { shop: shop._id, name: "Veg Puff", price: 30, category: "Snacks", foodType: "veg", manualAvailable: false, available: false },
  ]);
});

function plainItem(name, { manualAvailable = true, stock = null } = {}) {
  if (stock === null) {
    return { _id: name, name, manualAvailable, available: manualAvailable };
  }
  return {
    _id: name,
    name,
    manualAvailable,
    available: manualAvailable && stock > 0,
    inventoryEnabled: true,
    inventoryStock: stock,
  };
}

function names(items) {
  return items.map((item) => item.name);
}

function rowNames(html) {
  return [...html.matchAll(/data-name="([^"]*)"/g)].map((match) => match[1]);
}

// ---------------------------------------------------------------------------
// Stable availability partition (no database)
// ---------------------------------------------------------------------------

test("mixed availability is partitioned with the existing order kept inside each group", () => {
  const items = [
    plainItem("Badam Milk", { manualAvailable: false }),
    plainItem("Veg Sandwich"),
    plainItem("Cold Coffee", { manualAvailable: false }),
    plainItem("Paneer Roll"),
    plainItem("French Fries"),
  ];

  assert.deepEqual(names(sortMenuItemsByAvailability(items)), [
    "Veg Sandwich",
    "Paneer Roll",
    "French Fries",
    "Badam Milk",
    "Cold Coffee",
  ]);
});

function tierItem(name, { manualAvailable = true, stock = null, categoryClosed = false } = {}) {
  return {
    _id: name,
    name,
    manualAvailable,
    available: manualAvailable && !categoryClosed && (stock === null || stock > 0),
    categoryClosed,
    ...(stock !== null ? { inventoryEnabled: true, inventoryStock: stock } : {}),
  };
}

test("3-tier availability order: available -> unavailable today -> permanently unavailable", () => {
  const items = [
    tierItem("Permanent Manual", { manualAvailable: false }),
    tierItem("Closed A", { categoryClosed: true }),
    tierItem("Available A"),
    tierItem("Permanent Stock", { stock: 0 }),
    tierItem("Closed B", { categoryClosed: true }),
    tierItem("Available B"),
    tierItem("Closed Manual", { categoryClosed: true, manualAvailable: false }),
    tierItem("Closed Stock", { categoryClosed: true, stock: 0 }),
  ];
  assert.deepEqual(
    names(sortMenuItemsByAvailability(items)),
    [
      "Available A",
      "Available B",
      "Closed A",
      "Closed B",
      "Permanent Manual",
      "Permanent Stock",
      "Closed Manual",
      "Closed Stock",
    ],
  );
  assert.equal(getMenuItemAvailabilityTier(items[1]), 1);
  assert.equal(getMenuItemAvailabilityTier(items[0]), 2);
  assert.equal(getMenuItemAvailabilityTier(items[6]), 2);
  assert.equal(getMenuItemAvailabilityTier(items[7]), 2);
});

test("monthlySales sorts tiers 0 and 1 by quantity desc, ties/zero keep base order, tier 2 stays pinned/unchanged", () => {
  const items = [
    tierItem("Permanent Manual", { manualAvailable: false }),
    tierItem("Closed High", { categoryClosed: true }),
    tierItem("Zero B"),
    tierItem("Top Seller"),
    tierItem("Closed Low", { categoryClosed: true }),
    tierItem("Tie A"),
    tierItem("Tie B"),
    tierItem("Zero A"),
    tierItem("Permanent Stock", { stock: 0 }),
  ];
  const monthlySales = new Map([
    ["Top Seller", 10],
    ["Tie A", 4],
    ["Tie B", 4],
    ["Closed High", 500],
    ["Closed Low", 999],
    ["Permanent Manual", 999],
    ["Permanent Stock", 999],
    ["Zero B", 0],
  ]);
  const sorted = sortMenuItemsByAvailability(items, { monthlySales });
  assert.deepEqual(names(sorted), [
    "Top Seller",
    "Tie A",
    "Tie B",
    "Zero B",
    "Zero A",
    "Closed Low",
    "Closed High",
    "Permanent Manual",
    "Permanent Stock",
  ]);
  // Plain-object maps are accepted too; input order remains untouched.
  assert.deepEqual(
    names(
      sortMenuItemsByAvailability(
        [tierItem("No Sales B"), tierItem("Seller A"), tierItem("No Sales A")],
        { monthlySales: { "Seller A": 3 } },
      ),
    ),
    ["Seller A", "No Sales B", "No Sales A"],
  );
  assert.deepEqual(names(items), [
    "Permanent Manual",
    "Closed High",
    "Zero B",
    "Top Seller",
    "Closed Low",
    "Tie A",
    "Tie B",
    "Zero A",
    "Permanent Stock",
  ]);
});

test("monthlySales tier 1 tiebreak keeps input order and tier 2 is unchanged", () => {
  const items = [
    tierItem("Tier2 First", { manualAvailable: false }),
    tierItem("Closed Low", { categoryClosed: true }),
    tierItem("Closed Tie A", { categoryClosed: true }),
    tierItem("Closed High", { categoryClosed: true }),
    tierItem("Closed Tie B", { categoryClosed: true }),
    tierItem("Tier2 Second", { stock: 0 }),
  ];
  const monthlySales = new Map([
    ["Closed Low", 1],
    ["Closed Tie A", 5],
    ["Closed High", 50],
    ["Closed Tie B", 5],
    ["Tier2 First", 999],
    ["Tier2 Second", 999],
  ]);
  assert.deepEqual(names(sortMenuItemsByAvailability(items, { monthlySales })), [
    "Closed High",
    "Closed Tie A",
    "Closed Tie B",
    "Closed Low",
    "Tier2 First",
    "Tier2 Second",
  ]);
  // No monthlySales -> byte-identical existing availability order.
  assert.deepEqual(names(sortMenuItemsByAvailability(items)), [
    "Closed Low",
    "Closed Tie A",
    "Closed High",
    "Closed Tie B",
    "Tier2 First",
    "Tier2 Second",
  ]);
});

test("decorateMenuItem exposes availabilityTier without changing existing flags", () => {
  const timings = [{ category: "Breakfast", startTime: "09:00", endTime: "11:00" }];
  const base = {
    name: "Idli",
    category: "Breakfast",
    price: 40,
    manualAvailable: true,
    inventoryEnabled: true,
    inventoryStock: 5,
  };
  const open = decorateMenuItem(
    { ...base },
    { categoryTimings: timings, now: new Date("2026-12-16T04:30:00.000Z") }, // 10:00 IST
  );
  assert.equal(open.available, true);
  assert.equal(open.categoryClosed, false);
  assert.equal(open.availabilityTier, 0);
  const closed = decorateMenuItem(
    { ...base },
    { categoryTimings: timings, now: new Date("2026-12-16T06:30:00.000Z") }, // 12:00 IST
  );
  assert.equal(closed.available, false);
  assert.equal(closed.categoryClosed, true);
  assert.equal(closed.outOfStock, false);
  assert.equal(closed.availabilityTier, 1);
  const closedManualOff = decorateMenuItem(
    { ...base, manualAvailable: false },
    { categoryTimings: timings, now: new Date("2026-12-16T06:30:00.000Z") },
  );
  assert.equal(closedManualOff.available, false);
  assert.equal(closedManualOff.categoryClosed, true);
  assert.equal(closedManualOff.availabilityTier, 2);
});

test("an entirely available menu keeps its existing order", () => {
  const items = [plainItem("C"), plainItem("A"), plainItem("B")];
  assert.deepEqual(names(sortMenuItemsByAvailability(items)), ["C", "A", "B"]);
});

test("an entirely unavailable menu keeps its existing order", () => {
  const items = [
    plainItem("C", { manualAvailable: false }),
    plainItem("A", { manualAvailable: false }),
    plainItem("B", { manualAvailable: false }),
  ];
  assert.deepEqual(names(sortMenuItemsByAvailability(items)), ["C", "A", "B"]);
});

test("out-of-stock tracked items are unavailable even when the vendor left them available", () => {
  const outOfStock = plainItem("Cold Coffee", { stock: 0 });
  const inStock = plainItem("Paneer Roll", { stock: 2 });
  assert.equal(isMenuItemOrderable(outOfStock), false);
  assert.equal(isMenuItemOrderable(inStock), true);

  assert.deepEqual(
    names(sortMenuItemsByAvailability([outOfStock, inStock])),
    ["Paneer Roll", "Cold Coffee"],
  );
});

test("the input array and its items are never mutated", () => {
  const items = Object.freeze([
    Object.freeze(plainItem("Badam Milk", { manualAvailable: false })),
    Object.freeze(plainItem("Veg Sandwich")),
    Object.freeze(plainItem("Cold Coffee", { stock: 0 })),
    Object.freeze(plainItem("Paneer Roll")),
  ]);
  const before = names(items);

  const sorted = sortMenuItemsByAvailability(items);

  assert.notEqual(sorted, items, "a new array is returned");
  assert.deepEqual(names(items), before, "input order is preserved");
  assert.equal(items[0].available, false, "item objects are not rewritten");
  assert.equal(sorted.length, items.length);
});

test("every item is retained exactly once and repeated sorting is stable", () => {
  const items = [
    plainItem("Badam Milk", { manualAvailable: false }),
    plainItem("Veg Sandwich"),
    plainItem("Cold Coffee", { stock: 0 }),
    plainItem("Paneer Roll"),
    plainItem("French Fries"),
    plainItem("Egg Roll", { manualAvailable: false }),
  ];

  const onceSorted = sortMenuItemsByAvailability(items);
  assert.equal(onceSorted.length, items.length);
  assert.deepEqual(
    new Set(names(onceSorted)).size,
    items.length,
    "no row is duplicated",
  );
  assert.deepEqual(names(sortMenuItemsByAvailability(onceSorted)), names(onceSorted));
});

// ---------------------------------------------------------------------------
// Server-rendered student menu
// ---------------------------------------------------------------------------

test("student menu renders every available item before every unavailable item", async () => {
  const res = await fetch(`${baseUrl}/shops/${shop.slug}`, { headers: { Accept: "text/html" } });
  assert.equal(res.status, 200);
  const html = await res.text();

  // Name order inside each group is the route's existing `name: 1` order.
  assert.deepEqual(rowNames(html), [
    "french fries",
    "paneer roll",
    "veg sandwich",
    "badam milk",
    "cold coffee",
    "egg roll",
    "veg puff",
  ]);

  const availableCount = (html.match(/data-available="true"/g) || []).length;
  const unavailableCount = (html.match(/data-available="false"/g) || []).length;
  assert.equal(availableCount, 3);
  assert.equal(unavailableCount, 4);
  assert.equal(availableCount + unavailableCount, 7, "no item omitted");
});

test("search and category filters keep availability priority in the rendered DOM", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${baseUrl}/shops/${shop.slug}`, { waitUntil: "domcontentloaded" });

    await page.fill("[data-menu-search]", "roll");
    await page.waitForTimeout(300);
    const searched = await page.evaluate(() =>
      Array.from(document.querySelectorAll("#import-table tbody tr"))
        .filter((row) => !row.classList.contains("is-hidden"))
        .map((row) => row.getAttribute("data-name")),
    );
    assert.deepEqual(searched, ["paneer roll", "egg roll"]);

    await page.fill("[data-menu-search]", "");
    await page.waitForTimeout(300);
    await page.click('.filter-btn[data-filter="veg"]');
    const filtered = await page.evaluate(() =>
      Array.from(document.querySelectorAll("#import-table tbody tr"))
        .filter((row) => !row.classList.contains("is-hidden"))
        .map((row) => row.getAttribute("data-name")),
    );
    // Badam Milk and Cold Coffee are also veg; they stay last because they
    // are unavailable.
    assert.deepEqual(filtered, [
      "french fries",
      "paneer roll",
      "veg sandwich",
      "badam milk",
      "cold coffee",
      "veg puff",
    ]);
  } finally {
    await page.close();
  }
});

test("a restocked middle item returns to its alphabetical place and refresh agrees", async () => {
  const page = await browser.newPage();
  const rowNames = () =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll("#import-table tbody tr")).map((row) =>
        row.getAttribute("data-name"),
      ),
    );

  try {
    await page.goto(`${baseUrl}/shops/${shop.slug}`, { waitUntil: "domcontentloaded" });

    assert.deepEqual(await rowNames(), [
      "french fries",
      "paneer roll",
      "veg sandwich",
      "badam milk",
      "cold coffee",
      "egg roll",
      "veg puff",
    ]);

    // Badam Milk is alphabetically first but starts unavailable. Restocking it
    // live must put it before the available rows, not after them.
    await page.evaluate(() => {
      const row = document.querySelector('#import-table tbody tr[data-name="badam milk"]');
      row.setAttribute("data-available", "true");
      window.__menuTable.sortByAvailability();
    });
    assert.deepEqual(await rowNames(), [
      "badam milk",
      "french fries",
      "paneer roll",
      "veg sandwich",
      "cold coffee",
      "egg roll",
      "veg puff",
    ]);

    await page.evaluate(() => {
      const row = document.querySelector('#import-table tbody tr[data-name="badam milk"]');
      row.setAttribute("data-available", "false");
      window.__menuTable.sortByAvailability();
    });
    assert.deepEqual(await rowNames(), [
      "french fries",
      "paneer roll",
      "veg sandwich",
      "badam milk",
      "cold coffee",
      "egg roll",
      "veg puff",
    ]);

    // A second middle-of-the-alphabet item proves the fix is not specific to
    // the first fixture row or its original data-index.
    await page.evaluate(() => {
      const row = document.querySelector('#import-table tbody tr[data-name="egg roll"]');
      row.setAttribute("data-available", "true");
      window.__menuTable.sortByAvailability();
    });
    assert.deepEqual(await rowNames(), [
      "egg roll",
      "french fries",
      "paneer roll",
      "veg sandwich",
      "badam milk",
      "cold coffee",
      "veg puff",
    ]);

    // The server render uses the same pre-partition order after a real restock.
    await MenuItem.updateOne(
      { shop: shop._id, name: "Badam Milk" },
      { $set: { manualAvailable: true, available: true } },
    );
    await page.reload({ waitUntil: "domcontentloaded" });
    assert.deepEqual(await rowNames(), [
      "badam milk",
      "french fries",
      "paneer roll",
      "veg sandwich",
      "cold coffee",
      "egg roll",
      "veg puff",
    ]);
  } finally {
    await page.close();
  }
});

test("a live availability update reorders the row without duplicating or dropping it", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${baseUrl}/shops/${shop.slug}`, { waitUntil: "domcontentloaded" });

    const before = await page.evaluate(() => ({
      count: document.querySelectorAll("#import-table tbody tr").length,
      order: Array.from(document.querySelectorAll("#import-table tbody tr")).map((row) =>
        row.getAttribute("data-name"),
      ),
    }));

    // Mirrors the socket handler: update the row's effective availability,
    // then re-apply the same stable ordering.
    await page.evaluate(() => {
      const row = document.querySelector('#import-table tbody tr[data-name="french fries"]');
      row.setAttribute("data-available", "false");
      window.__menuTable.sortByAvailability();
    });

    const afterUnavailable = await page.evaluate(() => ({
      count: document.querySelectorAll("#import-table tbody tr").length,
      order: Array.from(document.querySelectorAll("#import-table tbody tr")).map((row) =>
        row.getAttribute("data-name"),
      ),
    }));
    assert.equal(afterUnavailable.count, before.count, "no row duplicated or dropped");
    // French Fries returns to its pre-partition alphabetical place among the
    // unavailable rows (after Egg Roll), not to the front of that group.
    assert.deepEqual(afterUnavailable.order, [
      "paneer roll",
      "veg sandwich",
      "badam milk",
      "cold coffee",
      "egg roll",
      "french fries",
      "veg puff",
    ]);

    await page.evaluate(() => {
      const row = document.querySelector('#import-table tbody tr[data-name="french fries"]');
      row.setAttribute("data-available", "true");
      window.__menuTable.sortByAvailability();
    });
    const afterAvailable = await page.evaluate(() =>
      Array.from(document.querySelectorAll("#import-table tbody tr")).map((row) =>
        row.getAttribute("data-name"),
      ),
    );
    assert.deepEqual(
      afterAvailable,
      ["french fries", "paneer roll", "veg sandwich", "badam milk", "cold coffee", "egg roll", "veg puff"],
      "it returns to its original place in the available group",
    );
  } finally {
    await page.close();
  }
});
