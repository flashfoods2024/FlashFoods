import "./helpers/notification-modal-test-setup.js";
import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { chromium } from "@playwright/test";
import { Shop } from "../../models/Shop.js";
import { MenuItem } from "../../models/MenuItem.js";
import { User } from "../../models/User.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.join(__dirname, "..", "..");
const DB_NAME = "closed-shop-cart";
const STUDENT_EMAIL = "closed.shop.student@flashfoods.test";
const STUDENT_PASSWORD = "closedshoppass";

let mongo;
let serverProcess;
let baseUrl;
let browser;
let serverLog = "";
let student;
let openShop;
let openItem;
let manualClosedItem;
let hoursClosedItem;
let inactiveItem;

function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function waitForServer(url, child) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 25000) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited early (${child.exitCode})\n${serverLog}`);
    }
    try {
      const response = await fetch(`${url}/login`, { redirect: "manual" });
      if (response.status === 200) return;
    } catch {
      /* not listening yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Server did not start within 25s\n${serverLog}`);
}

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
  return { openingTime: istHHMM(60), closingTime: istHHMM(180) };
}

async function login(page) {
  await page.goto(`${baseUrl}/login`, { waitUntil: "load" });
  await page.locator('input[name="email"]').fill(STUDENT_EMAIL);
  await page.locator('input[name="password"]').fill(STUDENT_PASSWORD);
  await Promise.all([
    page.waitForURL((url) => url.pathname === "/", { timeout: 15000 }),
    page.locator('button[type="submit"]').click(),
  ]);
}

before(async () => {
  mongo = await MongoMemoryServer.create();
  const uri = mongo.getUri(DB_NAME);
  await mongoose.connect(uri);

  const port = await getFreePort();
  serverProcess = spawn(process.execPath, ["server.js"], {
    cwd: PROJECT_ROOT,
    env: {
      ...process.env,
      NODE_ENV: "test",
      PORT: String(port),
      MONGODB_URI: uri,
      MONGO_URI: "",
      SESSION_SECRET: "closed-shop-test-secret",
      ASSET_VERSION: "test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  serverProcess.stdout.on("data", (chunk) => {
    serverLog += chunk.toString();
  });
  serverProcess.stderr.on("data", (chunk) => {
    serverLog += chunk.toString();
  });
  baseUrl = `http://127.0.0.1:${port}`;
  await waitForServer(baseUrl, serverProcess);
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  if (browser) await browser.close();
  if (serverProcess && serverProcess.exitCode === null) {
    serverProcess.kill("SIGTERM");
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        serverProcess.kill("SIGKILL");
        resolve();
      }, 3000);
      serverProcess.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([Shop.deleteMany({}), MenuItem.deleteMany({}), User.deleteMany({})]);
  student = await User.create({
    name: "Closed Shop Student",
    email: STUDENT_EMAIL,
    phone: "9000000098",
    role: "student",
    passwordHash: await bcrypt.hash(STUDENT_PASSWORD, 4),
  });
  openShop = await Shop.create({
    name: "Open Canteen",
    slug: "open-canteen",
    isOpen: true,
    ...openNowHours(),
  });
  const manualClosedShop = await Shop.create({
    name: "Manual Closed Canteen",
    slug: "manual-closed",
    isOpen: false,
  });
  const hoursClosedShop = await Shop.create({
    name: "Hours Closed Canteen",
    slug: "hours-closed",
    isOpen: true,
    ...closedNowHours(),
  });
  const inactiveShop = await Shop.create({
    name: "Inactive Canteen",
    slug: "inactive-canteen",
    isOpen: true,
    isActive: false,
  });

  openItem = await MenuItem.create({
    shop: openShop._id,
    name: "Open Idli",
    price: 30,
    available: true,
    variants: [{ label: "Regular", price: 30 }],
  });
  manualClosedItem = await MenuItem.create({
    shop: manualClosedShop._id,
    name: "Manual Closed Dosa",
    price: 40,
    available: true,
    variants: [{ label: "Regular", price: 40 }],
  });
  hoursClosedItem = await MenuItem.create({
    shop: hoursClosedShop._id,
    name: "Hours Closed Poha",
    price: 35,
    available: true,
    variants: [{ label: "Regular", price: 35 }],
  });
  inactiveItem = await MenuItem.create({
    shop: inactiveShop._id,
    name: "Inactive Vada",
    price: 25,
    available: true,
    variants: [{ label: "Regular", price: 25 }],
  });
});

test("home featured, menu, direct cart-add, and cart page enforce effective shop-open status", async () => {
  const context = await browser.newContext({ viewport: { width: 1024, height: 900 } });
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith(baseUrl)) return route.continue();
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);

  try {
    await login(page);

    await page.goto(`${baseUrl}/`, { waitUntil: "load" });
    const homeHtml = await page.content();
    assert.match(homeHtml, /Open Idli/);
    assert.doesNotMatch(homeHtml, /Manual Closed Dosa/);
    assert.doesNotMatch(homeHtml, /Hours Closed Poha/);
    assert.doesNotMatch(homeHtml, /Inactive Vada/);
    const card = page.locator(".home-dish-card", { hasText: "Open Idli" });
    assert.equal((await card.locator(".home-dish-open").innerText()).trim(), "Open");
    assert.equal(await card.locator('form[action="/cart/add"]').count(), 1);
    assert.equal(
      await card.locator(`input[name="menuItemId"][value="${openItem._id}"]`).count(),
      1,
    );

    await page.goto(`${baseUrl}/shops/open-canteen`, { waitUntil: "domcontentloaded" });
    assert.equal(await page.locator('form[action="/cart/add"]').count(), 1);
    await page.goto(`${baseUrl}/shops/manual-closed`, { waitUntil: "domcontentloaded" });
    assert.equal(await page.locator('form[action="/cart/add"]').count(), 0);
    const closedRow = page.locator(`tr[data-item-id="${manualClosedItem._id}"]`);
    assert.match(await closedRow.innerText(), /Closed/);

    for (const item of [manualClosedItem, hoursClosedItem, inactiveItem]) {
      const rejected = await context.request.post(`${baseUrl}/cart/add`, {
        form: { menuItemId: String(item._id), quantity: "1" },
        headers: { Accept: "application/json" },
        maxRedirects: 0,
      });
      assert.equal(rejected.status(), 403);
      assert.match((await rejected.json()).error, /currently closed/i);
    }
    const plainRejected = await context.request.post(`${baseUrl}/cart/add`, {
      form: { menuItemId: String(manualClosedItem._id), quantity: "1" },
      headers: { Accept: "text/html" },
      maxRedirects: 0,
    });
    assert.equal(plainRejected.status(), 403);
    assert.match(await plainRejected.text(), /currently closed/i);

    await page.goto(`${baseUrl}/cart`, { waitUntil: "domcontentloaded" });
    assert.match(await page.content(), /Your cart is empty/);

    const added = await context.request.post(`${baseUrl}/cart/add`, {
      form: { menuItemId: String(openItem._id), quantity: "1" },
      maxRedirects: 0,
    });
    assert.equal(added.status(), 302);
    await page.goto(`${baseUrl}/cart`, { waitUntil: "domcontentloaded" });
    assert.match(await page.content(), /Open Idli/);

    await Shop.updateOne({ _id: openShop._id }, { $set: { isOpen: false } });
    await page.goto(`${baseUrl}/cart`, { waitUntil: "domcontentloaded" });
    const notice = page.locator("[data-shop-closed-notice]");
    assert.equal(await notice.count(), 1);
    assert.match(await notice.innerText(), /currently closed/i);
    const payButton = page.locator("#rzp-button");
    assert.equal(await payButton.count(), 1);
    assert.equal(await payButton.isDisabled(), true);
  } finally {
    await context.close();
  }
});
