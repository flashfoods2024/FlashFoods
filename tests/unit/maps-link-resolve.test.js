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
// Picker JS: Use-my-location fills lat/lng and notifies autosave listeners
// ---------------------------------------------------------------------------

test("vendor form picker JS fills lat/lng on geolocation, dispatches input events and Save persists", async () => {
  const pickerSource = fs.readFileSync(
    new URL("../../public/js/shop-location-picker.js", import.meta.url),
    "utf8",
  );

  function makeEl() {
    return {
      value: "",
      textContent: "",
      listeners: {},
      inputEvents: 0,
      addEventListener(type, fn) {
        (this.listeners[type] ||= []).push(fn);
      },
      dispatch(type, event) {
        for (const fn of this.listeners[type] || []) fn(event || {});
      },
      dispatchEvent(event) {
        if (event && event.type === "input") this.inputEvents += 1;
        return true;
      },
    };
  }

  const latInput = makeEl();
  const lngInput = makeEl();
  const useLocationButton = makeEl();
  const status = makeEl();
  const byId = { "use-my-location-shop": useLocationButton, "shop-location-status": status };
  let geoSuccess = null;
  const context = {
    Event: function FakeEvent(type, init) {
      this.type = type;
      this.bubbles = Boolean(init && init.bubbles);
    },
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
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(pickerSource, context);

  useLocationButton.dispatch("click");
  geoSuccess({ coords: { latitude: 12.9753, longitude: 77.591 } });
  assert.equal(latInput.value, "12.975300");
  assert.equal(lngInput.value, "77.591000");
  assert.equal(latInput.inputEvents, 1);
  assert.equal(lngInput.inputEvents, 1);
  assert.match(status.textContent, /Location filled/);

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

test("picker JS shows permission denied on geolocation failure without changing inputs", () => {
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
      dispatchEvent() {
        return true;
      },
    };
  }
  const latInput = makeEl();
  const lngInput = makeEl();
  const useLocationButton = makeEl();
  const status = makeEl();
  const byId = { "use-my-location-shop": useLocationButton, "shop-location-status": status };
  let geoError = null;
  const context = {
    Event: function FakeEvent(type) {
      this.type = type;
    },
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
        getCurrentPosition(_success, error) {
          geoError = error;
        },
      },
    },
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(pickerSource, context);

  latInput.value = "12.9753";
  lngInput.value = "77.591";
  useLocationButton.dispatch("click");
  geoError({ code: 1 });
  assert.equal(status.textContent, "Location permission denied.");
  assert.equal(latInput.value, "12.9753");
  assert.equal(lngInput.value, "77.591");
});

// ---------------------------------------------------------------------------
// Google Maps iframe embed URLs
// ---------------------------------------------------------------------------

test("extracts coordinates from embed pb !2d(lng)!3d(lat) order", async () => {
  const { res, json } = await resolveRequest(
    "https://www.google.com/maps/embed?pb=!1m14!1m12!1m3!1d123!2d77.591!3d12.9753!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1",
  );
  assert.equal(res.status, 200);
  assert.deepEqual(json, { lat: 12.9753, lng: 77.591 });
});

test("extracts coordinates from embed pb !3d(lat)!2d(lng) reversed order", async () => {
  const { res, json } = await resolveRequest(
    "https://maps.google.com/maps/embed?pb=!1m14!1m12!1m3!1d123!3d12.9753!2d77.591!2m3!1f0!2f0!3f0",
  );
  assert.equal(res.status, 200);
  assert.deepEqual(json, { lat: 12.9753, lng: 77.591 });
});

test("extracts coordinates from embed ll query param", async () => {
  const { res, json } = await resolveRequest(
    "https://www.google.com/maps/embed?pb=abc123&ll=12.9753,77.591",
  );
  assert.equal(res.status, 200);
  assert.deepEqual(json, { lat: 12.9753, lng: 77.591 });
});

test("returns clear 400 error for embed URL without coordinates", async () => {
  const { res, json } = await resolveRequest(
    "https://www.google.com/maps/embed?pb=abc123",
  );
  assert.equal(res.status, 400);
  assert.equal(
    json.error,
    "Embed link has no coordinates — paste the link from the place page (Share → Copy link) or use Use my current location.",
  );
  assert.match(json.error, /Embed link has no coordinates/i);
  assert.match(json.error, /place page/i);
  assert.match(json.error, /Use my current location/i);
});

test("rejects out-of-range coordinates from embed pb", async () => {
  const { res, json } = await resolveRequest(
    "https://www.google.com/maps/embed?pb=!1m14!2d77.591!3d91.0",
  );
  assert.equal(res.status, 400);
  assert.match(json.error, /out of range/i);
});

test("rejects non-Google embed iframe src URL", async () => {
  const { res, json } = await resolveRequest(
    "https://example.com/maps/embed?pb=!1m14!2d77.591!3d12.9753",
  );
  assert.equal(res.status, 400);
  assert.match(json.error, /Only Google Maps links are allowed/i);
});

// ---------------------------------------------------------------------------
// Place-pin preference + low-zoom rejection
// ---------------------------------------------------------------------------

const LOW_ZOOM_ERROR =
  "Link resolves to a zoomed-out map view, not the shop's exact pin. Open the shop in Google Maps → tap Share → Copy link (from the place page), or use Use my current location.";
const OWNER_PLACE_URL =
  "https://www.google.com/maps/place/Romo+Kitchen/@13.0105669,77.3854663,55496m/data=!3m1!1e3!4m6!3m5!1s0x3bae3d0025abc5cb:0x200532eda799b00b!8m2!3d13.0368395!4d77.5034947!16s%2Fg%2F11w1q5n6g7!18m1!1e1?entry=tts";

test("prefers !8m2 data-block place pin over far-away @ viewport centre", async () => {
  const { res, json } = await resolveRequest(OWNER_PLACE_URL);
  assert.equal(res.status, 200);
  assert.deepEqual(json, { lat: 13.0368395, lng: 77.5034947 });
});

test("prefers generic !3d/!4d data-block pin over @ viewport centre", async () => {
  const { res, json } = await resolveRequest(
    "https://www.google.com/maps/place/Shop/@13.0105669,77.3854663,55496m/data=!3m1!1e3!3d12.9753!4d77.591",
  );
  assert.equal(res.status, 200);
  assert.deepEqual(json, { lat: 12.9753, lng: 77.591 });
});

test("rejects low-zoom place URL with only @lat,lng,55496m and no data pin", async () => {
  const { res, json } = await resolveRequest(
    "https://www.google.com/maps/place/Romo+Kitchen/@13.0105669,77.3854663,55496m",
  );
  assert.equal(res.status, 400);
  assert.equal(json.error, LOW_ZOOM_ERROR);
});

test("accepts high-zoom place URL with only @lat,lng,17z and no data pin", async () => {
  const { res, json } = await resolveRequest(
    "https://www.google.com/maps/place/Shop/@12.9753,77.591,17z",
  );
  assert.equal(res.status, 200);
  assert.deepEqual(json, { lat: 12.9753, lng: 77.591 });
});

test("accepts @lat,lng with camera distance <= 200m and rejects > 200m", async () => {
  const near = await resolveRequest(
    "https://www.google.com/maps/place/Shop/@12.9753,77.591,180m",
  );
  assert.equal(near.res.status, 200);
  assert.deepEqual(near.json, { lat: 12.9753, lng: 77.591 });

  const far = await resolveRequest(
    "https://www.google.com/maps/place/Shop/@12.9753,77.591,300m",
  );
  assert.equal(far.res.status, 400);
  assert.equal(far.json.error, LOW_ZOOM_ERROR);
});

test("owner shortlink redirect resolves and uses data-block pin, not @ viewport centre", async () => {
  const calls = [];
  __setMapsLinkFetchForTests(async (url, options) => {
    calls.push({ url, options });
    return new Response(null, {
      status: 302,
      headers: { location: OWNER_PLACE_URL },
    });
  });
  const { res, json } = await resolveRequest(
    "https://maps.app.goo.gl/T6kzLXSXLvZSrobz6",
  );
  assert.equal(res.status, 200);
  assert.deepEqual(json, { lat: 13.0368395, lng: 77.5034947 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://maps.app.goo.gl/T6kzLXSXLvZSrobz6");
});

test("rejects low-zoom embed with only !2d/!3d centre and 55km camera distance", async () => {
  const { res, json } = await resolveRequest(
    "https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d55496!2d77.3854663!3d13.0105669!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1",
  );
  assert.equal(res.status, 400);
  assert.equal(json.error, LOW_ZOOM_ERROR);
});

test("embed place marker !8m2!3d/!4d is preferred over low-zoom map centre", async () => {
  const { res, json } = await resolveRequest(
    "https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d55496!2d77.3854663!3d13.0105669!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1!3m3!1m2!1s0x3bae3d0025abc5cb%3A0x200532eda799b00b!2sRomo+Kitchen!8m2!3d13.0368395!4d77.5034947!5e0!3m2!1sen!2sin",
  );
  assert.equal(res.status, 200);
  assert.deepEqual(json, { lat: 13.0368395, lng: 77.5034947 });
});
