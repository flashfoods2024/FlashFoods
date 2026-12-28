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
import { isShopAvailable } from "../../utils/shop-hours.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.join(__dirname, "..", "..");
const DB_NAME = "closed-shop-no-flash";
const STUDENT_EMAIL = "no.flash.student@flashfoods.test";
const STUDENT_PASSWORD = "noflashpass";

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

let mongo;
let serverProcess;
let baseUrl;
let browser;
let serverLog = "";
let student;
let wellB;
let wellBItem;
let openShop;
let openItem;
let expiredShop;
let expiredItem;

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

async function login(page) {
  await page.goto(`${baseUrl}/login`, { waitUntil: "load" });
  await page.locator('input[name="email"]').fill(STUDENT_EMAIL);
  await page.locator('input[name="password"]').fill(STUDENT_PASSWORD);
  await Promise.all([
    page.waitForURL((url) => url.pathname === "/", { timeout: 15000 }),
    page.locator('button[type="submit"]').click(),
  ]);
}

async function newLoggedInPage(viewport = { width: 1024, height: 900 }) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await login(page);
  return { context, page };
}

function badgeSelector(shopId) {
  return `[data-shop-availability][data-shop-id="${shopId}"] [data-shop-availability-label]`;
}

async function observeBadge(page, shopId) {
  await page.addInitScript((id) => {
    window.__availabilityLog = [];
    const record = () => {
      const root = document.querySelector(
        `[data-shop-availability][data-shop-id="${id}"]`,
      );
      const badge = root && root.querySelector("[data-shop-availability-label]");
      if (!badge) return;
      const value = badge.textContent.trim();
      const log = window.__availabilityLog;
      if (log[log.length - 1] !== value) log.push(value);
    };
    const observer = new MutationObserver(record);
    observer.observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    document.addEventListener("DOMContentLoaded", record);
  }, String(shopId));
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
      SESSION_SECRET: "closed-shop-no-flash-secret",
      ASSET_VERSION: "noflash-test",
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
    name: "No Flash Student",
    email: STUDENT_EMAIL,
    phone: "9000000097",
    role: "student",
    passwordHash: await bcrypt.hash(STUDENT_PASSWORD, 4),
  });

  wellB = await Shop.create({
    name: "Well B",
    slug: "well-b",
    isOpen: true,
    ...closedNowHours(),
  });
  openShop = await Shop.create({
    name: "Open Canteen",
    slug: "open-canteen",
    isOpen: true,
    ...openNowHours(),
  });
  expiredShop = await Shop.create({
    name: "Expired Override Canteen",
    slug: "expired-override-canteen",
    isOpen: false,
    manualOverrideAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
    ...openNowHours(),
  });

  // Well B's live 07:30–18:30 IST window closes at 8:36 PM IST.
  assert.equal(
    isShopAvailable(
      { isOpen: true, openingTime: "07:30", closingTime: "18:30" },
      new Date("2026-12-28T15:06:00.000Z"),
    ),
    false,
  );
  const now = new Date();
  assert.equal(isShopAvailable(wellB, now), false);
  assert.equal(isShopAvailable(openShop, now), true);
  assert.equal(isShopAvailable(expiredShop, now), true);

  wellBItem = await MenuItem.create({
    shop: wellB._id,
    name: "Well B Special",
    price: 50,
    available: true,
    variants: [{ label: "Regular", price: 50 }],
  });
  openItem = await MenuItem.create({
    shop: openShop._id,
    name: "Open Idli",
    price: 30,
    available: true,
    variants: [{ label: "Regular", price: 30 }],
  });
  expiredItem = await MenuItem.create({
    shop: expiredShop._id,
    name: "Expired Override Meal",
    price: 40,
    available: true,
    variants: [{ label: "Regular", price: 40 }],
  });
});

test("Browse renders Closed for Well B immediately and never flips", async () => {
  const { context, page } = await newLoggedInPage();
  try {
    await observeBadge(page, wellB._id);
    const startedAt = Date.now();
    const response = await page.goto(`${baseUrl}/shops`, {
      waitUntil: "domcontentloaded",
    });
    assert.match(response.headers()["cache-control"] || "", /no-store/);
    const badge = page.locator(badgeSelector(wellB._id));
    await badge.waitFor({ state: "visible", timeout: 5000 });
    assert.equal((await badge.innerText()).trim(), "Closed");
    assert.ok(Date.now() - startedAt < 2000, "Browse first paint exceeded budget");

    await page.waitForFunction(() => window.__shopAvailabilitySocket?.connected);
    await page.waitForTimeout(150);
    assert.equal((await badge.innerText()).trim(), "Closed");
    const log = await page.evaluate(() => window.__availabilityLog);
    assert.ok(log.length > 0, "availability badge never observed");
    assert.equal(log[0], "Closed");
    assert.equal(log.includes("Open"), false, `badge flashed Open: ${JSON.stringify(log)}`);
  } finally {
    await context.close();
  }
});

test("shop menu server HTML has no enabled Add for closed Well B", async () => {
  const { context, page } = await newLoggedInPage();
  try {
    const storageState = await context.storageState();
    const noJsContext = await browser.newContext({
      javaScriptEnabled: false,
      storageState,
      viewport: { width: 1024, height: 900 },
    });
    const noJsPage = await noJsContext.newPage();
    try {
      await noJsPage.goto(`${baseUrl}/shops/well-b`, { waitUntil: "domcontentloaded" });
      assert.equal(
        await noJsPage
          .locator(`[data-shop-availability][data-shop-id="${wellB._id}"]`)
          .getAttribute("data-shop-available"),
        "false",
      );
      assert.equal(
        (await noJsPage.locator(badgeSelector(wellB._id)).innerText()).trim(),
        "Closed",
      );
      assert.equal(await noJsPage.locator('form[action="/cart/add"]').count(), 0);
      assert.equal(
        await noJsPage
          .locator("button:not([disabled])")
          .filter({ hasText: /Add/ })
          .count(),
        0,
      );
    } finally {
      await noJsContext.close();
    }

    await page.goto(`${baseUrl}/shops/well-b`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__shopAvailabilitySocket?.connected);
    await page.waitForTimeout(150);
    assert.equal(await page.locator('form[action="/cart/add"]').count(), 0);
    assert.equal(
      await page
        .locator("button:not([disabled])")
        .filter({ hasText: /Add/ })
        .count(),
      0,
    );
  } finally {
    await context.close();
  }
});

test("home featured excludes closed Well B and renders open cards normally", async () => {
  const { context, page } = await newLoggedInPage();
  try {
    await page.goto(`${baseUrl}/`, { waitUntil: "load" });
    const html = await page.content();
    assert.doesNotMatch(html, /Well B Special/);
    assert.doesNotMatch(html, new RegExp(String(wellBItem._id)));
    const openCard = page.locator(".home-dish-card", { hasText: "Open Idli" });
    assert.equal(await openCard.count(), 1);
    assert.equal((await openCard.locator(".home-dish-open").innerText()).trim(), "Open");
    assert.equal(
      await openCard.locator(`input[name="menuItemId"][value="${openItem._id}"]`).count(),
      1,
    );
    assert.equal(await openCard.locator('form[action="/cart/add"]').count(), 1);
  } finally {
    await context.close();
  }
});

test("stale SW cache HTML cannot override network-first navigation", async () => {
  const context = await browser.newContext({ viewport: { width: 1024, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  try {
    await page.goto(`${baseUrl}/shops`, { waitUntil: "load" });
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 3000);
          navigator.serviceWorker.addEventListener(
            "controllerchange",
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
      }
    });
    assert.equal(
      await page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
      true,
      "service worker did not take control",
    );
    const swText = await (await context.request.get(`${baseUrl}/sw.js`)).text();
    assert.match(
      swText,
      /if \(req\.mode === "navigate" \|\| req\.destination === "document"\) \{\s*e\.respondWith\(fetch\(req, \{ cache: "no-store" \}\)\);/,
    );

    const staleHtml = `<!doctype html><html><body><span id="stale-marker">STALE_WELL_B_OPEN_MARKER</span><div data-shop-availability data-shop-id="${wellB._id}" data-shop-available="true"><span data-shop-availability-label>Open</span></div><form action="/cart/add"><button>+ Add</button></form></body></html>`;
    const cacheState = await page.evaluate(async (html) => {
      const keys = await caches.keys();
      for (const key of keys) {
        const cache = await caches.open(key);
        await cache.put(
          "/shops",
          new Response(html, { headers: { "Content-Type": "text/html" } }),
        );
      }
      const hit = await caches.match("/shops");
      return { count: keys.length, text: hit ? await hit.text() : "" };
    }, staleHtml);
    assert.ok(cacheState.count > 0, "no service worker cache names found");
    assert.match(cacheState.text, /STALE_WELL_B_OPEN_MARKER/);

    await observeBadge(page, wellB._id);
    const response = await page.goto(`${baseUrl}/shops`, { waitUntil: "load" });
    const html = await response.text();
    assert.doesNotMatch(html, /STALE_WELL_B_OPEN_MARKER/);
    assert.doesNotMatch(await page.content(), /STALE_WELL_B_OPEN_MARKER/);
    assert.equal(
      (await page.locator(badgeSelector(wellB._id)).innerText()).trim(),
      "Closed",
    );
    const log = await page.evaluate(() => window.__availabilityLog);
    assert.equal(log[0], "Closed");
    assert.equal(log.includes("Open"), false, `stale Open flashed: ${JSON.stringify(log)}`);
  } finally {
    await context.close();
  }
});

test("clicking stale Add while Well B is closed returns 403 and leaves cart empty", async () => {
  const { context, page } = await newLoggedInPage();
  try {
    await page.goto(`${baseUrl}/shops`, { waitUntil: "domcontentloaded" });
    const staleHtml = `<!doctype html><html><body><form method="post" action="/cart/add"><input type="hidden" name="menuItemId" value="${wellBItem._id}"><input type="hidden" name="quantity" value="1"><button type="submit" id="stale-add">+ Add</button></form></body></html>`;
    await page.setContent(staleHtml);
    const clickStartedAt = Date.now();
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().endsWith("/cart/add") && r.request().method() === "POST",
      ),
      page.locator("#stale-add").click(),
    ]);
    const clickElapsed = Date.now() - clickStartedAt;
    assert.ok(clickElapsed < 1000, `stale click took too long: ${clickElapsed}ms`);
    assert.equal(response.status(), 403);
    await page.waitForLoadState("domcontentloaded");
    assert.match(await page.locator("body").innerText(), /currently closed/i);

    const cartResponse = await context.request.get(`${baseUrl}/cart`);
    assert.equal(cartResponse.status(), 200);
    const cartHtml = await cartResponse.text();
    assert.doesNotMatch(cartHtml, /Well B Special/);
    assert.match(cartHtml, /Your cart is empty/);
  } finally {
    await context.close();
  }
});

test("open shop stays Open through socket sync and Add still works", async () => {
  const { context, page } = await newLoggedInPage();
  try {
    await observeBadge(page, openShop._id);
    await observeBadge(page, expiredShop._id);
    await page.goto(`${baseUrl}/shops`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__shopAvailabilitySocket?.connected);
    await page.waitForTimeout(150);

    assert.equal(
      (await page.locator(badgeSelector(openShop._id)).innerText()).trim(),
      "Open",
    );
    assert.equal(
      (await page.locator(badgeSelector(expiredShop._id)).innerText()).trim(),
      "Open",
    );
    const expiredLog = await page.evaluate(
      (id) => {
        const root = document.querySelector(
          `[data-shop-availability][data-shop-id="${id}"]`,
        );
        return root ? root.getAttribute("data-shop-available") : null;
      },
      String(expiredShop._id),
    );
    assert.equal(expiredLog, "true");

    await page.goto(`${baseUrl}/shops/open-canteen`, { waitUntil: "domcontentloaded" });
    const addForm = page.locator(
      `tr[data-item-id="${openItem._id}"] form[action="/cart/add"]`,
    );
    assert.equal(await addForm.count(), 1);
    assert.equal(await addForm.locator('button[type="submit"]').isDisabled(), false);
    const [addResponse] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().endsWith("/cart/add") && r.request().method() === "POST",
      ),
      addForm.locator('button[type="submit"]').click(),
    ]);
    assert.equal(addResponse.status(), 302);
    await page.waitForLoadState("domcontentloaded");
    await page.goto(`${baseUrl}/cart`, { waitUntil: "domcontentloaded" });
    assert.match(await page.content(), /Open Idli/);
  } finally {
    await context.close();
  }
});
