import "./helpers/notification-modal-test-setup.js";
import test, { before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { chromium } from "@playwright/test";

import { User } from "../../models/User.js";
import { Shop } from "../../models/Shop.js";
import { MenuItem } from "../../models/MenuItem.js";
import { shopsRouter } from "../../routes/shops.js";
import { menuRouter } from "../../routes/menu.js";
import { vendorRouter } from "../../routes/vendor.js";
import { vendorInventoryRouter } from "../../routes/vendor-inventory.js";
import { adminRouter } from "../../routes/admin.js";
import { initSocket } from "../../socket/index.js";
import { FOOD_TYPE_OPTIONS, parseFoodType } from "../../utils/food-type.js";
import { serializeMenuItem } from "../../utils/inventory.js";
import { formatLocalDateTime, formatPickupTime, getPickupUrgency } from "../../utils/time.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");

let mongo;
let server;
let baseUrl;
let browser;
let activeUser = null;
let lastFlash = null;

let vendor;
let otherVendor;
let student;
let admin;
let shop;
let otherShop;
let vegItem;
let eggItem;
let nonVegItem;
let bothItem;
let legacyItem;
let otherShopItem;

const savedEnv = {};

before(async () => {
  for (const key of ["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"]) {
    savedEnv[key] = process.env[key];
    process.env[key] = "test";
  }

  mongo = await MongoMemoryServer.create();
  const memoryUri = mongo.getUri();
  // Fail-closed isolation proof: this suite may only run against the ephemeral
  // in-memory server created above; no configured/shared database is touched.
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
  app.use(session({ secret: "menu-food-type-test", resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => {
    if (activeUser) {
      req.session.userId = String(activeUser._id);
      req.user = activeUser;
    } else {
      delete req.session.userId;
      req.user = undefined;
    }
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
      ? { id: activeUser._id, role: activeUser.role, name: activeUser.name, phone: activeUser.phone || "" }
      : null;
    res.locals.vendorShop = activeUser?.role === "vendor"
      ? { name: shop?.name || "Shop", slug: shop?.slug || "food-type-canteen" }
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

  app.use(shopsRouter);
  app.use(menuRouter);
  app.use(vendorRouter);
  app.use(vendorInventoryRouter);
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
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}),
    Shop.deleteMany({}),
    MenuItem.deleteMany({}),
  ]);
  activeUser = null;
  lastFlash = null;

  shop = await Shop.create({
    name: "Food Type Canteen",
    slug: "food-type-canteen",
    isOpen: true,
    isActive: true,
  });
  otherShop = await Shop.create({
    name: "Other Food Canteen",
    slug: "other-food-canteen",
    isOpen: true,
    isActive: true,
  });
  vendor = await User.create({
    name: "Food Type Vendor",
    email: "food-type-vendor@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: shop._id,
  });
  otherVendor = await User.create({
    name: "Other Food Vendor",
    email: "other-food-vendor@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: otherShop._id,
  });
  student = await User.create({
    name: "Food Type Student",
    email: "food-type-student@flashfoods.test",
    passwordHash: "hash",
    role: "student",
  });
  admin = await User.create({
    name: "Food Type Admin",
    email: "food-type-admin@flashfoods.test",
    passwordHash: "hash",
    role: "admin",
  });
  await Shop.updateOne({ _id: shop._id }, { $set: { vendor: vendor._id } });
  await Shop.updateOne({ _id: otherShop._id }, { $set: { vendor: otherVendor._id } });

  vegItem = await MenuItem.create({
    shop: shop._id,
    name: "Paneer Tikka",
    category: "Snacks",
    price: 120,
    foodType: "veg",
    available: true,
    manualAvailable: true,
    inventoryEnabled: true,
    inventoryStock: 12,
    defaultStock: 30,
    prepTimeMinutes: 7,
    variants: [{ label: "Regular", price: 120 }],
  });
  eggItem = await MenuItem.create({
    shop: shop._id,
    name: "Egg Puff",
    category: "Snacks",
    price: 40,
    foodType: "egg",
    available: true,
    manualAvailable: true,
    variants: [{ label: "Regular", price: 40 }],
  });
  nonVegItem = await MenuItem.create({
    shop: shop._id,
    name: "Chicken Roll",
    category: "Snacks",
    price: 150,
    foodType: "non-veg",
    available: true,
    manualAvailable: true,
    variants: [{ label: "Regular", price: 150 }],
  });
  bothItem = await MenuItem.create({
    shop: shop._id,
    name: "Veg or Chicken Combo",
    category: "Meals",
    price: 200,
    foodType: "both",
    available: true,
    manualAvailable: true,
    variants: [{ label: "Regular", price: 200 }],
  });
  // Legacy record written before classification existed: no `foodType` at all.
  const legacyInsert = await MenuItem.collection.insertOne({
    shop: shop._id,
    name: "Legacy Thali",
    category: "Meals",
    description: "",
    price: 90,
    image: "",
    available: true,
    manualAvailable: true,
    variants: [{ label: "Regular", price: 90 }],
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  legacyItem = { _id: legacyInsert.insertedId };
  otherShopItem = await MenuItem.create({
    shop: otherShop._id,
    name: "Other Shop Dosa",
    category: "Snacks",
    price: 60,
    foodType: "veg",
    variants: [{ label: "Regular", price: 60 }],
  });
});

afterEach(() => {
  activeUser = null;
});

async function request(pathname, { method = "GET", user = null, body, form, accept = "text/html,application/json" } = {}) {
  activeUser = user;
  const init = { method, redirect: "manual", headers: { Accept: accept } };
  if (form !== undefined) {
    init.headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(form).toString();
  } else if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return fetch(`${baseUrl}${pathname}`, init);
}

function editSection(html, itemId) {
  const start = html.indexOf(`data-item-row data-item-id="${itemId}"`);
  assert.ok(start !== -1, `menu card for ${itemId} not rendered`);
  const end = html.indexOf("</article>", start);
  return html.slice(start, end);
}

function isCheckedFor(section, value) {
  return new RegExp(`value="${value}" checked`).test(section);
}

// The vendor edits items on the Inventory page, which renders one
// <article data-inv-card> per item with its own food-type radios.
function inventorySection(html, itemId) {
  const start = html.indexOf(`data-item-id="${itemId}"`);
  assert.ok(start !== -1, `inventory card for ${itemId} not rendered`);
  const end = html.indexOf("</article>", start);
  return html.slice(start, end);
}

function inventoryCheckedFoodType(section, value) {
  return new RegExp(`name="foodType-[^"]*" value="${value}" checked`).test(section);
}

// ---------------------------------------------------------------------------
// Taxonomy and serialization
// ---------------------------------------------------------------------------

test("canonical taxonomy exposes the three vendor choices and rejects unknown input", () => {
  assert.deepEqual(FOOD_TYPE_OPTIONS.map((option) => option.value), ["veg", "egg", "non-veg", "both"]);
  assert.deepEqual(FOOD_TYPE_OPTIONS.map((option) => option.label), ["Veg", "Egg", "Non-Veg", "Both"]);
  assert.match(
    FOOD_TYPE_OPTIONS.find((option) => option.value === "both").hint,
    /vegetarian and non-vegetarian variants/,
  );
  assert.deepEqual(parseFoodType("both"), { ok: true, value: "both", provided: true });
  assert.deepEqual(parseFoodType("VEG"), { ok: true, value: "veg", provided: true });
  assert.deepEqual(parseFoodType(" non-veg "), { ok: true, value: "non-veg", provided: true });
  assert.deepEqual(parseFoodType(""), { ok: true, value: "unknown", provided: false });
  assert.equal(parseFoodType("seafood").ok, false);
  assert.equal(parseFoodType("veg-item").ok, false);
  assert.equal(serializeMenuItem(vegItem).foodType, "veg");
  assert.equal(serializeMenuItem(vegItem).foodTypeLabel, "Veg");
});

// ---------------------------------------------------------------------------
// Create: Veg / Egg / Non-Veg persistence (acceptance criteria 1-3)
// ---------------------------------------------------------------------------

test("creating a Veg item persists foodType=veg", async () => {
  const response = await request(`/admin/vendors/${vendor._id}/menu`, {
    method: "POST",
    user: admin,
    form: { name: "Veg Cutlet", price: "60", category: "Snacks", foodType: "veg" },
  });
  assert.equal(response.status, 302);
  const created = await MenuItem.findOne({ shop: shop._id, name: "Veg Cutlet" }).lean();
  assert.equal(created.foodType, "veg");
});

test("creating an Egg item persists foodType=egg", async () => {
  const response = await request(`/admin/vendors/${vendor._id}/menu`, {
    method: "POST",
    user: admin,
    form: { name: "Egg Curry", price: "90", category: "Meals", foodType: "egg" },
  });
  assert.equal(response.status, 302);
  const created = await MenuItem.findOne({ shop: shop._id, name: "Egg Curry" }).lean();
  assert.equal(created.foodType, "egg");
});

test("creating a Non-Veg item persists foodType=non-veg", async () => {
  const response = await request(`/admin/vendors/${vendor._id}/menu`, {
    method: "POST",
    user: admin,
    form: { name: "Chicken Biryani", price: "180", category: "Meals", foodType: "non-veg" },
  });
  assert.equal(response.status, 302);
  const created = await MenuItem.findOne({ shop: shop._id, name: "Chicken Biryani" }).lean();
  assert.equal(created.foodType, "non-veg");
});

test("creating without a food type keeps the optional legacy behaviour", async () => {
  const response = await request(`/admin/vendors/${vendor._id}/menu`, {
    method: "POST",
    user: admin,
    form: { name: "Mystery Dish", price: "70", category: "Meals" },
  });
  assert.equal(response.status, 302);
  const created = await MenuItem.findOne({ shop: shop._id, name: "Mystery Dish" }).lean();
  assert.equal(created.foodType, "unknown");
});

test("the Inventory add form offers Veg, Egg, Non-Veg and Both", async () => {
  const response = await request("/vendor/inventory", { user: vendor });
  assert.equal(response.status, 200);
  const html = await response.text();
  const start = html.indexOf("data-inv-add");
  assert.ok(start !== -1, "add item panel not rendered");
  const section = html.slice(start, html.indexOf("</details>", start));
  for (const value of ["veg", "egg", "non-veg", "both"]) {
    assert.match(
      section,
      new RegExp(`name="foodType" value="${value}"`),
      `add form is missing the ${value} option`,
    );
  }
});

test("creating an item from the Inventory page persists foodType=both", async () => {
  const response = await request("/vendor/inventory/items", {
    method: "POST",
    user: vendor,
    form: { name: "Veg or Chicken Roll", price: "110", category: "Snacks", foodType: "both" },
  });
  assert.equal(response.status, 302);
  const created = await MenuItem.findOne({ shop: shop._id, name: "Veg or Chicken Roll" }).lean();
  assert.equal(created.foodType, "both");
});

test("creating an item from the Inventory page without a food type stores unknown", async () => {
  const response = await request("/vendor/inventory/items", {
    method: "POST",
    user: vendor,
    form: { name: "Mystery Roll", price: "80", category: "Snacks" },
  });
  assert.equal(response.status, 302);
  const created = await MenuItem.findOne({ shop: shop._id, name: "Mystery Roll" }).lean();
  assert.equal(created.foodType, "unknown");
});

test("the Inventory page rejects an invalid food type", async () => {
  const response = await request("/vendor/inventory/items", {
    method: "POST",
    user: vendor,
    form: { name: "Seafood Platter", price: "250", category: "Meals", foodType: "seafood" },
  });
  assert.equal(response.status, 302);
  assert.equal(await MenuItem.countDocuments({ shop: shop._id, name: "Seafood Platter" }), 0);
});

// ---------------------------------------------------------------------------
// Edit: preselect and change (acceptance criteria 2-3, 5)
// ---------------------------------------------------------------------------

test("the edit form preselects the saved classification and nothing else", async () => {
  const response = await request("/vendor/inventory", { user: vendor });
  assert.equal(response.status, 200);
  const html = await response.text();

  const vegSection = inventorySection(html, vegItem._id);
  assert.match(vegSection, /data-inv-edit-foodtype data-saved="veg"/);
  assert.equal(inventoryCheckedFoodType(vegSection, "veg"), true);
  assert.equal(inventoryCheckedFoodType(vegSection, "egg"), false);
  assert.equal(inventoryCheckedFoodType(vegSection, "non-veg"), false);

  const nonVegSection = inventorySection(html, nonVegItem._id);
  assert.equal(inventoryCheckedFoodType(nonVegSection, "non-veg"), true);
  assert.equal(inventoryCheckedFoodType(nonVegSection, "veg"), false);

  // The vendor menu page is settings only: no item list and no add form.
  const settings = await request("/vendor/menu", { user: vendor });
  assert.equal(settings.status, 200);
  const settingsHtml = await settings.text();
  assert.equal(settingsHtml.includes("data-menu-items-section"), false);
  assert.equal(settingsHtml.includes("Add new item"), false);
});

test("changing Veg to Egg persists and returns the updated classification", async () => {
  const response = await request(`/vendor/menu/${vegItem._id}`, {
    method: "PATCH",
    user: vendor,
    accept: "application/json",
    form: { name: "Paneer Tikka", description: "", category: "Snacks", price: "120", foodType: "egg" },
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.item.foodType, "egg");
  assert.equal(body.item.foodTypeLabel, "Egg");

  const stored = await MenuItem.findById(vegItem._id).lean();
  assert.equal(stored.foodType, "egg");
  // Unrelated fields are preserved by the same edit.
  assert.equal(stored.name, "Paneer Tikka");
  assert.equal(stored.category, "Snacks");
  assert.equal(stored.inventoryStock, 12);
  assert.equal(stored.defaultStock, 30);
  assert.equal(stored.prepTimeMinutes, 7);
  assert.equal(stored.inventoryEnabled, true);
});

test("a menu edit that omits foodType leaves the saved classification unchanged", async () => {
  const response = await request(`/vendor/menu/${eggItem._id}`, {
    method: "PATCH",
    user: vendor,
    accept: "application/json",
    form: { name: "Egg Puff Deluxe", description: "", category: "Snacks", price: "45" },
  });
  assert.equal(response.status, 200);
  assert.equal((await MenuItem.findById(eggItem._id).lean()).foodType, "egg");
});

test("the shared admin menu manager reads and saves the same classification", async () => {
  const render = await request(`/admin/vendors/${vendor._id}/menu`, { user: admin });
  assert.equal(render.status, 200);
  const html = await render.text();
  assert.match(html, /data-add-foodtype/);
  assert.match(editSection(html, vegItem._id), /data-edit-foodtype data-saved="veg"/);

  const response = await request(`/admin/vendors/${vendor._id}/menu/${vegItem._id}`, {
    method: "PATCH",
    user: admin,
    accept: "application/json",
    form: { name: "Paneer Tikka", description: "", category: "Snacks", price: "130", foodType: "non-veg" },
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).item.foodTypeLabel, "Non-Veg");
  assert.equal((await MenuItem.findById(vegItem._id).lean()).foodType, "non-veg");
});

// ---------------------------------------------------------------------------
// Existing filter chips (acceptance criteria 4-5)
// ---------------------------------------------------------------------------

async function openStorefront(page) {
  activeUser = student;
  await page.goto(`${baseUrl}/shops/${shop.slug}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#filter-bar");
}

function visibleRowNames(page) {
  return page.locator("#import-table tbody tr:not(.is-hidden)").allInnerTexts();
}

test("Veg, Egg and Non-Veg chips show only their matching items", async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));

  try {
    await openStorefront(page);

    await page.locator(".filter-btn[data-filter='veg']").click();
    let names = await visibleRowNames(page);
    assert.equal(names.length, 1);
    assert.match(names[0], /Paneer Tikka/);

    await page.locator(".filter-btn[data-filter='egg']").click();
    names = await visibleRowNames(page);
    assert.equal(names.length, 1);
    assert.match(names[0], /Egg Puff/);

    await page.locator(".filter-btn[data-filter='non-veg']").click();
    names = await visibleRowNames(page);
    assert.equal(names.length, 1);
    assert.match(names[0], /Chicken Roll/);

    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});

test("All restores the complete menu including the unclassified legacy item", async () => {
  const context = await browser.newContext({ viewport: { width: 393, height: 852 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);

  try {
    await openStorefront(page);
    assert.equal((await visibleRowNames(page)).length, 5);

    await page.locator(".filter-btn[data-filter='veg']").click();
    assert.equal((await visibleRowNames(page)).length, 1);

    await page.locator(".filter-btn[data-filter='all']").click();
    const names = await visibleRowNames(page);
    assert.equal(names.length, 5);
    assert.ok(names.some((text) => /Legacy Thali/.test(text)), "legacy item missing under All");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 1, `mobile horizontal overflow: ${overflow}px`);
  } finally {
    await context.close();
  }
});

test("search and the food-type filter combine", async () => {
  const context = await browser.newContext({ viewport: { width: 393, height: 852 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);

  try {
    await openStorefront(page);
    const search = page.locator("[data-menu-search]");

    await search.fill("paneer");
    await page.waitForTimeout(300);
    assert.equal((await visibleRowNames(page)).length, 1);

    await page.locator(".filter-btn[data-filter='veg']").click();
    assert.equal((await visibleRowNames(page)).length, 1);

    await page.locator(".filter-btn[data-filter='egg']").click();
    assert.equal((await visibleRowNames(page)).length, 0);
    assert.equal(await page.locator("#menu-empty").isVisible(), true);

    await page.locator(".filter-btn[data-filter='all']").click();
    assert.equal((await visibleRowNames(page)).length, 1);

    await search.fill("");
    await page.waitForTimeout(300);
    assert.equal((await visibleRowNames(page)).length, 5);
  } finally {
    await context.close();
  }
});

test("an unclassified legacy item is never inferred into a classification", async () => {
  const stored = await MenuItem.collection.findOne({ _id: legacyItem._id });
  assert.equal(Object.prototype.hasOwnProperty.call(stored, "foodType"), false);

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);

  try {
    await openStorefront(page);
    for (const filter of ["veg", "egg", "non-veg"]) {
      await page.locator(`.filter-btn[data-filter='${filter}']`).click();
      const names = await visibleRowNames(page);
      assert.equal(names.length, 1, `legacy item leaked into ${filter}`);
      assert.ok(!names.some((text) => /Legacy Thali/.test(text)));
    }

    await page.locator(".filter-btn[data-filter='all']").click();
    assert.ok((await visibleRowNames(page)).some((text) => /Legacy Thali/.test(text)));
  } finally {
    await context.close();
  }
});

// ---------------------------------------------------------------------------
// Both (Veg & Non-Veg) classification
// ---------------------------------------------------------------------------

test("creating a Both item persists foodType=both and preselects it on edit", async () => {
  const response = await request(`/admin/vendors/${vendor._id}/menu`, {
    method: "POST",
    user: admin,
    form: { name: "Veg or Chicken Wrap", price: "140", category: "Snacks", foodType: "both" },
  });
  assert.equal(response.status, 302);
  const created = await MenuItem.findOne({ shop: shop._id, name: "Veg or Chicken Wrap" }).lean();
  assert.equal(created.foodType, "both");

  const render = await request("/vendor/inventory", { user: vendor });
  const html = await render.text();
  const section = inventorySection(html, created._id);
  assert.match(section, /data-inv-edit-foodtype data-saved="both"/);
  assert.equal(inventoryCheckedFoodType(section, "both"), true);
  assert.equal(inventoryCheckedFoodType(section, "veg"), false);
  assert.equal(inventoryCheckedFoodType(section, "non-veg"), false);
});

test("editing a Veg item to Both persists and returns the Both label", async () => {
  const response = await request(`/vendor/menu/${vegItem._id}`, {
    method: "PATCH",
    user: vendor,
    accept: "application/json",
    form: { name: "Paneer Tikka", description: "", category: "Snacks", price: "120", foodType: "both" },
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.item.foodType, "both");
  assert.equal(body.item.foodTypeLabel, "Both");
  const stored = await MenuItem.findById(vegItem._id).lean();
  assert.equal(stored.foodType, "both");
  assert.equal(stored.inventoryStock, 12);
  assert.equal(stored.defaultStock, 30);
  assert.equal(stored.prepTimeMinutes, 7);
});

test("editing a Both item to Non-Veg persists", async () => {
  const response = await request(`/vendor/menu/${bothItem._id}`, {
    method: "PATCH",
    user: vendor,
    accept: "application/json",
    form: { name: "Veg or Chicken Combo", description: "", category: "Meals", price: "210", foodType: "non-veg" },
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).item.foodType, "non-veg");
  assert.equal((await MenuItem.findById(bothItem._id).lean()).foodType, "non-veg");
});

test("the Both chip shows only Both items and never leaks into Veg or Non-Veg", async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));

  try {
    await openStorefront(page);

    await page.locator(".filter-btn[data-filter='both']").click();
    let names = await visibleRowNames(page);
    assert.equal(names.length, 1);
    assert.match(names[0], /Veg or Chicken Combo/);
    assert.equal(
      (await page.locator("#import-table tbody tr:not(.is-hidden) .ft-badge").first().textContent()).trim(),
      "Both",
    );

    await page.locator(".filter-btn[data-filter='veg']").click();
    names = await visibleRowNames(page);
    assert.equal(names.length, 1);
    assert.ok(!names.some((text) => /Veg or Chicken Combo/.test(text)), "Both leaked into Veg");

    await page.locator(".filter-btn[data-filter='non-veg']").click();
    names = await visibleRowNames(page);
    assert.equal(names.length, 1);
    assert.ok(!names.some((text) => /Veg or Chicken Combo/.test(text)), "Both leaked into Non-Veg");

    await page.locator(".filter-btn[data-filter='egg']").click();
    names = await visibleRowNames(page);
    assert.equal(names.length, 1);
    assert.ok(!names.some((text) => /Veg or Chicken Combo/.test(text)), "Both leaked into Egg");

    await page.locator(".filter-btn[data-filter='all']").click();
    names = await visibleRowNames(page);
    assert.equal(names.length, 5);
    assert.ok(names.some((text) => /Veg or Chicken Combo/.test(text)), "Both missing under All");

    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});

test("search and the Both filter combine", async () => {
  const context = await browser.newContext({ viewport: { width: 393, height: 852 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);

  try {
    await openStorefront(page);
    const search = page.locator("[data-menu-search]");

    await search.fill("combo");
    await page.waitForTimeout(300);
    assert.equal((await visibleRowNames(page)).length, 1);

    await page.locator(".filter-btn[data-filter='both']").click();
    assert.equal((await visibleRowNames(page)).length, 1);

    await page.locator(".filter-btn[data-filter='veg']").click();
    assert.equal((await visibleRowNames(page)).length, 0);
    assert.equal(await page.locator("#menu-empty").isVisible(), true);

    await page.locator(".filter-btn[data-filter='both']").click();
    assert.equal((await visibleRowNames(page)).length, 1);

    // Clearing the query keeps the active Both filter.
    await search.fill("");
    await page.waitForTimeout(300);
    assert.equal((await visibleRowNames(page)).length, 1);

    await page.locator(".filter-btn[data-filter='all']").click();
    assert.equal((await visibleRowNames(page)).length, 5);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 1, `mobile horizontal overflow: ${overflow}px`);
  } finally {
    await context.close();
  }
});

// ---------------------------------------------------------------------------
// Server-side validation and ownership (acceptance criteria 6-7)
// ---------------------------------------------------------------------------

test("an invalid food type is rejected on create and nothing is written", async () => {
  const before = await MenuItem.countDocuments({ shop: shop._id });
  const response = await request(`/admin/vendors/${vendor._id}/menu`, {
    method: "POST",
    user: admin,
    form: { name: "Seafood Platter", price: "250", category: "Meals", foodType: "seafood" },
  });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), `/admin/vendors/${vendor._id}/menu`);
  assert.equal(lastFlash?.type, "error");
  assert.match(lastFlash?.message || "", /Food type/);
  assert.equal(await MenuItem.countDocuments({ shop: shop._id }), before);
  assert.equal(await MenuItem.countDocuments({ name: "Seafood Platter" }), 0);
});

test("an invalid food type is rejected on edit and the stored value is unchanged", async () => {
  const response = await request(`/vendor/menu/${vegItem._id}`, {
    method: "PATCH",
    user: vendor,
    accept: "application/json",
    form: { name: "Paneer Tikka", description: "", category: "Snacks", price: "120", foodType: "veg-ish" },
  });
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.match(body.error, /Food type/);
  assert.equal((await MenuItem.findById(vegItem._id).lean()).foodType, "veg");
});

test("a vendor cannot edit another shop's menu item", async () => {
  const response = await request(`/vendor/menu/${otherShopItem._id}`, {
    method: "PATCH",
    user: vendor,
    accept: "application/json",
    form: { name: "Hijacked Dosa", description: "", category: "Snacks", price: "1", foodType: "non-veg" },
  });
  assert.equal(response.status, 404);
  const stored = await MenuItem.findById(otherShopItem._id).lean();
  assert.equal(stored.name, "Other Shop Dosa");
  assert.equal(stored.foodType, "veg");
  assert.equal(stored.price, 60);
});

// ---------------------------------------------------------------------------
// End-to-end browser flow (Definition of Done)
// ---------------------------------------------------------------------------

test("vendor reclassifies an item from Inventory and the storefront chip follows", async () => {
  // The vendor menu page is settings only, so the item is created elsewhere and
  // reclassified from the Inventory page, which owns item editing.
  const created = await request(`/admin/vendors/${vendor._id}/menu`, {
    method: "POST",
    user: admin,
    form: { name: "Veg Burger", price: "99", category: "Snacks", foodType: "veg" },
  });
  assert.equal(created.status, 302);
  const item = await MenuItem.findOne({ shop: shop._id, name: "Veg Burger" }).lean();
  assert.ok(item, "item was not created");
  assert.equal(item.foodType, "veg");

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));

  try {
    activeUser = vendor;

    // Settings page: no item list and no "add new item" form.
    await page.goto(`${baseUrl}/vendor/menu`, { waitUntil: "domcontentloaded" });
    assert.equal(await page.locator("[data-item-row]").count(), 0);
    assert.equal(await page.locator("form:has([data-add-foodtype])").count(), 0);

    await page.goto(`${baseUrl}/vendor/inventory`, { waitUntil: "domcontentloaded" });
    const card = page.locator(`[data-inv-card][data-item-id="${item._id}"]`);
    const waitSaved = async (foodType) => {
      await page.waitForFunction(
        ([id, expected]) => {
          const el = document.querySelector(`[data-inv-card][data-item-id="${id}"]`);
          const editForm = el?.querySelector("[data-inv-edit-form]");
          const group = el?.querySelector("[data-inv-edit-foodtype]");
          return !!editForm?.hidden && group?.getAttribute("data-saved") === expected;
        },
        [String(item._id), foodType],
      );
    };

    // Edit: saved value is preselected, Veg -> Egg.
    await card.locator("[data-inv-edit]").click();
    assert.equal(await card.locator("[data-inv-edit-foodtype] input[value='veg']").isChecked(), true);
    await card.locator(".ft-choice__option--egg span").click();
    await card.locator("[data-inv-save]").click();
    await waitSaved("egg");
    assert.equal((await MenuItem.findById(item._id).lean()).foodType, "egg");

    // Reload proves persistence; then Egg -> Both in the same session.
    await page.reload({ waitUntil: "domcontentloaded" });
    await card.locator("[data-inv-edit]").click();
    assert.equal(await card.locator("[data-inv-edit-foodtype] input[value='egg']").isChecked(), true);
    assert.equal(await card.locator("[data-inv-edit-foodtype] input[value='veg']").isChecked(), false);
    await card.locator(".ft-choice__option--both span").click();
    await card.locator("[data-inv-save]").click();
    await waitSaved("both");
    assert.equal((await MenuItem.findById(item._id).lean()).foodType, "both");

    // Student storefront: Both includes it, Egg does not.
    await page.goto(`${baseUrl}/shops/${shop.slug}`, { waitUntil: "domcontentloaded" });
    await page.locator(".filter-btn[data-filter='both']").click();
    let names = await page.locator("#import-table tbody tr:not(.is-hidden)").allInnerTexts();
    assert.ok(names.some((text) => /Veg Burger/.test(text)), "reclassified item missing from Both");

    await page.locator(".filter-btn[data-filter='egg']").click();
    names = await page.locator("#import-table tbody tr:not(.is-hidden)").allInnerTexts();
    assert.ok(!names.some((text) => /Veg Burger/.test(text)), "Both item still appears under Egg");

    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});
