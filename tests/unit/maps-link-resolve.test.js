import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import vm from "node:vm";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { User } from "../../models/User.js";
import { Shop } from "../../models/Shop.js";
import { attachUser } from "../../middleware/auth.js";
import { mapsLinkRouter } from "../../routes/api/maps-link.js";
import {
  __resetMapsLinkRateLimitForTests,
  __setMapsLinkFetchForTests,
  __setMapsLinkFetchTimeoutMsForTests,
} from "../../routes/api/maps-link.js";
import { vendorRouter } from "../../routes/vendor.js";

let mongo;
let server;
let baseUrl;
let currentUserId = null;
let lastFlash = null;
let admin;
let vendor;
let student;
let shop;

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());

  const app = express();
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(session({ secret: "test-secret", resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => {
    if (currentUserId) req.session.userId = String(currentUserId);
    lastFlash = null;
    req.flash = (type, message) => {
      if (message !== undefined) lastFlash = { type, message };
      return [];
    };
    next();
  });
  app.use(attachUser);
  app.use("/api", mapsLinkRouter);
  app.use(vendorRouter);

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  __setMapsLinkFetchForTests(null);
  __setMapsLinkFetchTimeoutMsForTests(5000);
  __resetMapsLinkRateLimitForTests();
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  __resetMapsLinkRateLimitForTests();
  __setMapsLinkFetchForTests(null);
  __setMapsLinkFetchTimeoutMsForTests(5000);
  currentUserId = null;
  lastFlash = null;
  await Promise.all([User.deleteMany({}), Shop.deleteMany({})]);

  shop = await Shop.create({ name: "Maps Canteen", slug: "maps-canteen" });
  admin = await User.create({
    name: "Admin",
    email: "maps.admin@flashfoods.test",
    passwordHash: "hash",
    role: "admin",
  });
  vendor = await User.create({
    name: "Vendor",
    email: "maps.vendor@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    shop: shop._id,
  });
  student = await User.create({
    name: "Student",
    email: "maps.student@flashfoods.test",
    passwordHash: "hash",
    role: "student",
  });
  await Shop.updateOne({ _id: shop._id }, { $set: { vendor: vendor._id } });
});

async function request(pathname, { method = "GET", user = null, body, form } = {}) {
  currentUserId = user ? user._id : null;
  const init = {
    method,
    redirect: "manual",
    headers: { Accept: "application/json, text/html" },
  };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  } else if (form !== undefined) {
    init.headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(form).toString();
  }
  return fetch(`${baseUrl}${pathname}`, init);
}

async function resolveRequest(url, user = vendor) {
  const res = await request("/api/resolve-maps-link", {
    method: "POST",
    user,
    body: { url },
  });
  const json = await res.json();
  return { res, json };
}

// ---------------------------------------------------------------------------
// Direct URL parsing
// ---------------------------------------------------------------------------

test("extracts coordinates from Google Maps /@lat,lng path", async () => {
  const { res, json } = await resolveRequest(
    "https://www.google.com/maps/place/Shop/@12.9753,77.591,17z/data=!4m2",
  );
  assert.equal(res.status, 200);
  assert.deepEqual(json, { lat: 12.9753, lng: 77.591 });
});

test("extracts coordinates from q, ll, destination and query params", async () => {
  for (const [url, expected] of [
    ["https://www.google.com/maps?q=12.9753,77.591", { lat: 12.9753, lng: 77.591 }],
    ["https://maps.google.com/?ll=12.9753,77.591", { lat: 12.9753, lng: 77.591 }],
    [
      "https://www.google.com/maps/dir/?api=1&destination=12.9753,77.591",
      { lat: 12.9753, lng: 77.591 },
    ],
    ["https://www.google.com/maps?query=12.9753,77.591", { lat: 12.9753, lng: 77.591 }],
  ]) {
    const { res, json } = await resolveRequest(url);
    assert.equal(res.status, 200, url);
    assert.deepEqual(json, expected, url);
  }
});

// ---------------------------------------------------------------------------
// Shortlinks
// ---------------------------------------------------------------------------

test("resolves maps.app.goo.gl shortlink via Location header", async () => {
  const calls = [];
  __setMapsLinkFetchForTests(async (url, options) => {
    calls.push({ url, options });
    return new Response(null, {
      status: 302,
      headers: {
        location:
          "https://www.google.com/maps/place/Shop/@12.9753,77.591,17z/data=!4m2",
      },
    });
  });

  const { res, json } = await resolveRequest("https://maps.app.goo.gl/abc123");
  assert.equal(res.status, 200);
  assert.deepEqual(json, { lat: 12.9753, lng: 77.591 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://maps.app.goo.gl/abc123");
  assert.equal(calls[0].options.redirect, "manual");
});

test("follows up to three redirect hops and parses coords from a later hop", async () => {
  const calls = [];
  __setMapsLinkFetchForTests(async (url, options) => {
    calls.push({ url, options });
    if (calls.length === 1) {
      return new Response(null, {
        status: 302,
        headers: { location: "https://maps.google.com/short-hop" },
      });
    }
    return new Response(null, {
      status: 302,
      headers: {
        location:
          "https://www.google.com/maps/place/Shop/@12.9753,77.591,17z",
      },
    });
  });

  const { res, json } = await resolveRequest("https://goo.gl/maps/abc123");
  assert.equal(res.status, 200);
  assert.deepEqual(json, { lat: 12.9753, lng: 77.591 });
  assert.equal(calls.length, 2);
});

test("returns helpful 400 when shortlink redirect chain has no coordinates", async () => {
  let calls = 0;
  __setMapsLinkFetchForTests(async () => {
    calls += 1;
    return new Response(null, {
      status: 302,
      headers: { location: "https://maps.google.com/short-without-coords" },
    });
  });

  const { res, json } = await resolveRequest("https://maps.app.goo.gl/nope");
  assert.equal(res.status, 400);
  assert.equal(calls, 3, "stops after max 3 hops");
  assert.match(json.error, /Could not extract coordinates/i);
  assert.match(json.error, /place page/i);
});

test("returns 400 (not 500) when resolving times out", async () => {
  __setMapsLinkFetchTimeoutMsForTests(25);
  __setMapsLinkFetchForTests(
    (_url, options) =>
      new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      }),
  );

  const { res, json } = await resolveRequest("https://maps.app.goo.gl/slow");
  assert.equal(res.status, 400);
  assert.match(json.error, /timed out/i);
});

// ---------------------------------------------------------------------------
// Validation / whitelist / error cases
// ---------------------------------------------------------------------------

test("rejects non-whitelisted domains without fetching", async () => {
  let fetched = false;
  __setMapsLinkFetchForTests(async () => {
    fetched = true;
    return new Response(null, { status: 302 });
  });

  for (const url of [
    "https://example.com/maps/@12.9753,77.591",
    "https://www.google.com/evil?q=12.9753,77.591",
    "http://www.google.com/maps/@12.9753,77.591",
    "https://www.google.com.evil.test/maps/@12.9753,77.591",
    "https://google.com/maps/@12.9753,77.591",
  ]) {
    const { res, json } = await resolveRequest(url);
    assert.equal(res.status, 400, url);
    assert.match(json.error, /Only Google Maps links are allowed/i);
  }
  assert.equal(fetched, false);
});

test("returns 400 with helpful error when URL has no coordinates and no redirect", async () => {
  __setMapsLinkFetchForTests(
    async () => new Response("<html></html>", { status: 200 }),
  );
  const { res, json } = await resolveRequest(
    "https://www.google.com/maps/search/cafe",
  );
  assert.equal(res.status, 400);
  assert.match(json.error, /Could not extract coordinates/i);
  assert.match(json.error, /place page/i);
});

test("rejects out-of-range latitude/longitude", async () => {
  for (const url of [
    "https://www.google.com/maps/@91,77,17z",
    "https://www.google.com/maps/@12,-181,17z",
    "https://www.google.com/maps?q=12,181",
  ]) {
    const { res, json } = await resolveRequest(url);
    assert.equal(res.status, 400, url);
    assert.match(json.error, /out of range/i);
  }
});

test("rejects non-string or missing url body", async () => {
  for (const body of [{}, { url: 123 }, { url: null }]) {
    const res = await request("/api/resolve-maps-link", {
      method: "POST",
      user: vendor,
      body,
    });
    assert.equal(res.status, 400);
    const json = await res.json();
    assert.match(json.error, /URL is required/i);
  }
});

// ---------------------------------------------------------------------------
// Auth + rate limit
// ---------------------------------------------------------------------------

test("requires authentication (401) and vendor/admin role (student 403)", async () => {
  let res = await request("/api/resolve-maps-link", {
    method: "POST",
    body: { url: "https://www.google.com/maps/@12.9753,77.591,17z" },
  });
  assert.equal(res.status, 401);

  res = await request("/api/resolve-maps-link", {
    method: "POST",
    user: student,
    body: { url: "https://www.google.com/maps/@12.9753,77.591,17z" },
  });
  assert.equal(res.status, 403);

  res = await request("/api/resolve-maps-link", {
    method: "POST",
    user: admin,
    body: { url: "https://www.google.com/maps/@12.9753,77.591,17z" },
  });
  assert.equal(res.status, 200);
});

test("rate limits to 10 requests/min per user (11th returns 429)", async () => {
  for (let i = 0; i < 10; i += 1) {
    const { res } = await resolveRequest(
      "https://www.google.com/maps/@12.9753,77.591,17z",
    );
    assert.equal(res.status, 200, `request ${i + 1}`);
  }
  const { res, json } = await resolveRequest(
    "https://www.google.com/maps/@12.9753,77.591,17z",
  );
  assert.equal(res.status, 429);
  assert.match(json.error, /Too many/i);
});

// ---------------------------------------------------------------------------
// Picker JS: link input fills lat/lng, Save persists shopLocation
// ---------------------------------------------------------------------------

test("vendor form picker JS resolves pasted link into lat/lng and Save persists shopLocation", async () => {
  const pickerSource = fs.readFileSync(
    new URL("../../public/js/shop-location-picker.js", import.meta.url),
    "utf8",
  );

  function makeEl() {
    return {
      value: "",
      textContent: "",
      listeners: {},
      addEventListener(type, fn) {
        (this.listeners[type] ||= []).push(fn);
      },
      dispatch(type) {
        for (const fn of this.listeners[type] || []) fn({});
      },
    };
  }

  const latInput = makeEl();
  const lngInput = makeEl();
  const useLocationButton = makeEl();
  const status = makeEl();
  const urlInput = makeEl();
  const resolveButton = makeEl();
  const byId = {
    "use-my-location-shop": useLocationButton,
    "shop-location-status": status,
    shopLocationUrl: urlInput,
    "resolve-maps-link": resolveButton,
  };
  let geoSuccess = null;
  let fetchCalls = [];
  const context = {
    document: {
      querySelector(selector) {
        if (selector.includes('name="shopLocationLat"')) return latInput;
        if (selector.includes('name="shopLocationLng"')) return lngInput;
        return null;
      },
      getElementById(id) {
        return byId[id] || null;
      },
    },
    navigator: {
      geolocation: {
        getCurrentPosition(success) {
          geoSuccess = success;
        },
      },
    },
    fetch: async (url, init) => {
      fetchCalls.push({ url, init });
      return {
        ok: true,
        json: async () => ({ lat: 12.9753, lng: 77.591 }),
      };
    },
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(pickerSource, context);

  // Existing Use-my-location button still fills the inputs.
  useLocationButton.dispatch("click");
  geoSuccess({ coords: { latitude: 12.9753, longitude: 77.591 } });
  assert.equal(latInput.value, "12.975300");
  assert.equal(lngInput.value, "77.591000");

  // Paste a link -> debounced resolve -> fills lat/lng.
  latInput.value = "";
  lngInput.value = "";
  urlInput.value = "https://maps.app.goo.gl/abc123";
  urlInput.dispatch("paste");
  await new Promise((resolve) => setTimeout(resolve, 550));
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, "/api/resolve-maps-link");
  assert.equal(fetchCalls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(fetchCalls[0].init.body), {
    url: "https://maps.app.goo.gl/abc123",
  });
  assert.equal(latInput.value, "12.9753");
  assert.equal(lngInput.value, "77.591");
  assert.match(status.textContent, /Location resolved/i);

  // Save through the real vendor handler persists the same values.
  const saveRes = await request("/vendor/menu/delivery", {
    method: "POST",
    user: vendor,
    form: {
      deliveryEnabled: "true",
      deliveryFee: "10",
      shopLocationLat: latInput.value,
      shopLocationLng: lngInput.value,
    },
  });
  assert.equal(saveRes.status, 302);
  assert.equal(lastFlash?.type, "success");
  const saved = await Shop.findById(shop._id).lean();
  assert.deepEqual(saved.shopLocation, { lat: 12.9753, lng: 77.591 });
});

test("picker JS clears coordinates and shows resolver errors", async () => {
  const pickerSource = fs.readFileSync(
    new URL("../../public/js/shop-location-picker.js", import.meta.url),
    "utf8",
  );
  function makeEl() {
    return {
      value: "",
      textContent: "",
      listeners: {},
      addEventListener(type, fn) {
        (this.listeners[type] ||= []).push(fn);
      },
      dispatch(type) {
        for (const fn of this.listeners[type] || []) fn({});
      },
    };
  }
  const latInput = makeEl();
  const lngInput = makeEl();
  const useLocationButton = makeEl();
  const status = makeEl();
  const urlInput = makeEl();
  const resolveButton = makeEl();
  const byId = {
    "use-my-location-shop": useLocationButton,
    "shop-location-status": status,
    shopLocationUrl: urlInput,
    "resolve-maps-link": resolveButton,
  };
  const context = {
    document: {
      querySelector(selector) {
        if (selector.includes('name="shopLocationLat"')) return latInput;
        if (selector.includes('name="shopLocationLng"')) return lngInput;
        return null;
      },
      getElementById(id) {
        return byId[id] || null;
      },
    },
    navigator: { geolocation: { getCurrentPosition() {} } },
    fetch: async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: "Only Google Maps links are allowed." }),
    }),
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(pickerSource, context);

  latInput.value = "12.9753";
  lngInput.value = "77.591";
  urlInput.value = "https://example.com/not-maps";
  urlInput.dispatch("input");
  await new Promise((resolve) => setTimeout(resolve, 550));
  assert.equal(latInput.value, "");
  assert.equal(lngInput.value, "");
  assert.equal(status.textContent, "Only Google Maps links are allowed.");
});
