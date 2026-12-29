import "./helpers/notification-modal-test-setup.js";
import test, { before, after } from "node:test";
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
let vendor;

before(async () => {
  mongo = await MongoMemoryServer.create();
  const uri = mongo.getUri();
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\/?$/);
  assert.notEqual(uri, process.env.MONGODB_URI || "");
  assert.notEqual(uri, process.env.MONGO_URI || "");
  await mongoose.connect(uri);

  const app = express();
  app.set("view engine", "ejs");
  app.set("views", path.join(ROOT, "views"));
  app.use(express.static(path.join(ROOT, "public")));
  app.use(express.urlencoded({ extended: true }));
  app.use(session({ secret: "poll-test", resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => {
    if (req.query.as === "va" && vendor) req.session.userId = String(vendor._id);
    req.flash = () => [];
    next();
  });
  app.use((req, res, next) => {
    const signedIn = vendor && String(vendor._id) === String(req.session.userId || "") ? vendor : null;
    res.locals.currentPath = req.path;
    res.locals.currentUser = signedIn
      ? { id: signedIn._id, role: signedIn.role, name: signedIn.name, phone: signedIn.phone || "" }
      : null;
    res.locals.vendorShop = signedIn ? { name: "Canteen A", slug: "canteen-a" } : null;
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

test("vendor pending poll clears the 5s interval while hidden and restarts on visible", async () => {
  await Promise.all([Shop.deleteMany({}), User.deleteMany({})]);
  const shop = await Shop.create({ name: "Canteen A", slug: "canteen-a" });
  vendor = await User.create({
    name: "Vendor A",
    email: "vendor.poll@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: shop._id,
  });

  const page = await browser.newPage();
  await page.addInitScript(() => {
    window.__pollIntervals = [];
    const origSetInterval = window.setInterval.bind(window);
    const origClearInterval = window.clearInterval.bind(window);
    window.setInterval = function (fn, ms) {
      const id = origSetInterval(fn, ms);
      if (Number(ms) === 5000) window.__pollIntervals.push({ id, active: true });
      return id;
    };
    window.clearInterval = function (id) {
      for (const entry of window.__pollIntervals) {
        if (entry.id === id) entry.active = false;
      }
      return origClearInterval(id);
    };
    window.__pendingFetchCalls = [];
    const origFetch = window.fetch.bind(window);
    window.fetch = function (...args) {
      if (String(args[0] || "").includes("/vendor/orders/pending.json")) {
        window.__pendingFetchCalls.push(Date.now());
      }
      return origFetch(...args);
    };
  });
  await page.route("**/vendor/orders/pending.json", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "cache-control": "no-store" },
      body: JSON.stringify({ orders: [] }),
    });
  });

  try {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await page.goto(`${baseUrl}/vendor/orders/pending?as=va`, { waitUntil: "load" });
    await page.waitForTimeout(150);

    const fetchCalls = () => page.evaluate(() => window.__pendingFetchCalls.length);
    assert.ok((await fetchCalls()) >= 1, "first poll runs immediately on load");
    assert.deepEqual(
      await page.evaluate(() => window.__pollIntervals.map((i) => i.active)),
      [true],
    );

    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    assert.deepEqual(
      await page.evaluate(() => window.__pollIntervals.map((i) => i.active)),
      [false],
    );
    const hiddenCount = await fetchCalls();
    await page.waitForTimeout(250);
    assert.equal(await fetchCalls(), hiddenCount, "no poll fetch while hidden");

    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForTimeout(150);
    assert.ok((await fetchCalls()) > hiddenCount, "becoming visible refreshes immediately");
    assert.deepEqual(
      await page.evaluate(() => window.__pollIntervals.map((i) => i.active)),
      [false, true],
    );
  } finally {
    await page.close();
  }
});
