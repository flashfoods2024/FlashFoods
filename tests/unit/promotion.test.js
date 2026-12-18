import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import ejs from "ejs";

import { Promotion } from "../../models/Promotion.js";
import { User } from "../../models/User.js";
import { adminRouter } from "../../routes/admin.js";
import { promotionsRouter } from "../../routes/promotions.js";
import { promotionImageStorage } from "../../config/cloudinary.js";
import {
  activePromotionQuery,
  formatIstDateTimeInput,
  isPromotionLive,
  isSafePromotionLink,
  normalizePromotionInput,
  parseIstDateTimeInput,
  safePromotionLink,
} from "../../utils/promotions.js";
import { formatPickupTime, formatLocalDateTime, getPickupUrgency } from "../../utils/time.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");

// ---------------------------------------------------------------------------
// Pure logic
// ---------------------------------------------------------------------------

test("promotion input normalises fields and defaults", () => {
  const result = normalizePromotionInput({
    title: "  Lunch deal  ",
    subtitle: " Flat 20% off ",
    linkUrl: " /shops ",
    ctaLabel: "",
    sortOrder: "3",
    isActive: "true",
    startsAt: "2026-12-12T09:00",
    endsAt: "2026-12-12T18:00",
  });
  assert.equal(result.ok, true);
  assert.equal(result.value.title, "Lunch deal");
  assert.equal(result.value.subtitle, "Flat 20% off");
  assert.equal(result.value.linkUrl, "/shops");
  assert.equal(result.value.ctaLabel, "Order now");
  assert.equal(result.value.sortOrder, 3);
  assert.equal(result.value.isActive, true);
  assert.equal(result.value.startsAt.toISOString(), "2026-12-12T03:30:00.000Z");
});

test("promotion input rejects bad titles, links, order and windows", () => {
  assert.equal(normalizePromotionInput({}).ok, false);
  assert.equal(normalizePromotionInput({ title: "x", linkUrl: "javascript:alert(1)" }).ok, false);
  assert.equal(normalizePromotionInput({ title: "x", sortOrder: "-1" }).ok, false);
  assert.equal(normalizePromotionInput({ title: "x", sortOrder: "1.5" }).ok, false);
  assert.equal(normalizePromotionInput({ title: "x", startsAt: "2026-02-31T10:00" }).ok, false);
  assert.equal(
    normalizePromotionInput({
      title: "x",
      startsAt: "2026-12-12T18:00",
      endsAt: "2026-12-12T09:00",
    }).ok,
    false,
  );
  const off = normalizePromotionInput({ title: "x", isActive: "false" });
  assert.equal(off.value.isActive, false);
});

test("IST date helpers round-trip a datetime-local value", () => {
  const parsed = parseIstDateTimeInput("2026-12-12T09:00");
  assert.equal(parsed.toISOString(), "2026-12-12T03:30:00.000Z");
  assert.equal(formatIstDateTimeInput(parsed), "2026-12-12T09:00");
  assert.equal(parseIstDateTimeInput(""), null);
  assert.equal(parseIstDateTimeInput("not-a-date"), null);
});

test("promotion links are guarded against unsafe schemes", () => {
  assert.equal(isSafePromotionLink("/shops"), true);
  assert.equal(isSafePromotionLink("https://example.com/deal"), true);
  assert.equal(isSafePromotionLink("javascript:alert(1)"), false);
  assert.equal(isSafePromotionLink("data:text/html,hi"), false);
  assert.equal(isSafePromotionLink("//evil.example.com"), false);
  assert.equal(safePromotionLink("javascript:alert(1)"), "/shops");
  assert.equal(safePromotionLink(""), "/shops");
  assert.equal(safePromotionLink("/orders"), "/orders");
});

test("liveness mirrors the query so the carousel and click endpoint agree", () => {
  const now = new Date("2026-12-12T10:00:00.000Z");
  const live = { isActive: true, startsAt: null, endsAt: null };
  const future = { isActive: true, startsAt: new Date("2026-12-13T00:00:00.000Z"), endsAt: null };
  const expired = { isActive: true, startsAt: null, endsAt: new Date("2026-12-12T09:00:00.000Z") };
  const off = { isActive: false, startsAt: null, endsAt: null };

  assert.equal(isPromotionLive(live, now), true);
  assert.equal(isPromotionLive(future, now), false);
  assert.equal(isPromotionLive(expired, now), false);
  assert.equal(isPromotionLive(off, now), false);
  assert.deepEqual(activePromotionQuery(now), {
    isActive: true,
    $and: [
      { $or: [{ startsAt: null }, { startsAt: { $lte: now } }] },
      { $or: [{ endsAt: null }, { endsAt: { $gt: now } }] },
    ],
  });
});

test("promotion upload storage targets a 3:1 1200x400 banner transform", () => {
  assert.deepEqual(promotionImageStorage.params.transformation, [
    { width: 1200, height: 400, crop: "fill", gravity: "auto", quality: "auto", fetch_format: "auto" },
  ]);
  assert.equal(promotionImageStorage.params.folder, "fast-food/promotions");
  const transform = promotionImageStorage.params.transformation[0];
  assert.equal(transform.width / transform.height, 3);
});

// ---------------------------------------------------------------------------
// App harness
// ---------------------------------------------------------------------------

let mongo;
let server;
let baseUrl;
let app;
let activeUser = null;
let lastFlash = null;
let admin;
let student;

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri("promotion-test"));

  app = express();
  app.set("view engine", "ejs");
  app.set("views", VIEWS_DIR);
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(
    session({
      secret: "promotion-test",
      resave: false,
      saveUninitialized: false,
    }),
  );
  app.use((req, res, next) => {
    // requireAuth reads the session id, so the injected user must also be the
    // session owner for the admin router to accept the request.
    req.user = activeUser;
    if (activeUser) req.session.userId = String(activeUser._id);
    else delete req.session.userId;
    next();
  });
  app.use((req, res, next) => {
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
      ? { id: activeUser._id, role: activeUser.role, name: activeUser.name }
      : null;
    res.locals.vendorShop = null;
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
  app.use(promotionsRouter);
  app.use("/admin", adminRouter);

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([Promotion.deleteMany({}), User.deleteMany({})]);
  activeUser = null;
  lastFlash = null;

  admin = await User.create({
    name: "Admin",
    email: "admin@flashfoods.test",
    passwordHash: "hash",
    role: "admin",
  });
  student = await User.create({
    name: "Student",
    email: "student@flashfoods.test",
    passwordHash: "hash",
    role: "student",
  });
});

async function request(pathname, { method = "GET", user = null, form, accept } = {}) {
  activeUser = user;
  const init = {
    method,
    redirect: "manual",
    headers: { Accept: accept || "text/html,application/json" },
  };
  if (form !== undefined) {
    init.headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(form).toString();
  }
  return fetch(`${baseUrl}${pathname}`, init);
}

function promotionData(overrides = {}) {
  return {
    title: "Lunch combo",
    subtitle: "Any two items",
    imageUrl: "https://res.cloudinary.com/demo/promotions/lunch.jpg",
    imagePublicId: "fast-food/promotions/lunch",
    linkUrl: "/shops",
    ctaLabel: "Order now",
    sortOrder: 1,
    isActive: true,
    startsAt: null,
    endsAt: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Admin CRUD
// ---------------------------------------------------------------------------

test("admins see the promotions list with schedule and click count", async () => {
  await Promotion.create(
    promotionData({ startsAt: new Date("2026-12-12T03:30:00.000Z"), clicks: 4 }),
  );
  const response = await request("/admin/promotions", { user: admin });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Lunch combo/);
  assert.match(html, /12 Dec 2026/);
  assert.match(html, /Promotions/);
  assert.match(html, />4</);
});

test("the promotion form renders create and edit modes", async () => {
  const created = await Promotion.create(promotionData());
  const createResponse = await request("/admin/promotions/new", { user: admin });
  assert.equal(createResponse.status, 200);
  const createHtml = await createResponse.text();
  assert.match(createHtml, /name="startsAt"/);
  assert.match(createHtml, /Banners in 3:1 \(e\.g\. 2400×800 or 1200×400\) fit edge-to-edge/);

  const editResponse = await request(`/admin/promotions/${created._id}/edit`, { user: admin });
  assert.equal(editResponse.status, 200);
  const html = await editResponse.text();
  assert.match(html, /value="Lunch combo"/);
  assert.match(html, /value="\/shops"/);
  assert.match(html, /Banners in 3:1 \(e\.g\. 2400×800 or 1200×400\) fit edge-to-edge/);
});

test("students cannot reach the admin promotion pages", async () => {
  const response = await request("/admin/promotions", { user: student });
  assert.equal(response.status, 302);
  assert.equal(lastFlash?.type, "error");
});

test("an edit saves the fields and keeps the existing image", async () => {
  const created = await Promotion.create(promotionData());
  const response = await request(`/admin/promotions/${created._id}/edit`, {
    method: "POST",
    user: admin,
    form: {
      title: "Updated banner",
      subtitle: "",
      linkUrl: "https://example.com/deal",
      ctaLabel: "Grab it",
      sortOrder: "5",
      startsAt: "",
      endsAt: "",
    },
  });
  assert.equal(response.status, 302);

  const stored = await Promotion.findById(created._id).lean();
  assert.equal(stored.title, "Updated banner");
  assert.equal(stored.linkUrl, "https://example.com/deal");
  assert.equal(stored.ctaLabel, "Grab it");
  assert.equal(stored.sortOrder, 5);
  assert.equal(stored.isActive, false);
  assert.equal(stored.imageUrl, created.imageUrl);
});

test("an invalid edit is rejected and the stored row does not change", async () => {
  const created = await Promotion.create(promotionData());
  const response = await request(`/admin/promotions/${created._id}/edit`, {
    method: "POST",
    user: admin,
    form: { title: "", linkUrl: "/shops" },
  });
  assert.equal(response.status, 302);
  assert.equal(lastFlash?.type, "error");

  const stored = await Promotion.findById(created._id).lean();
  assert.equal(stored.title, "Lunch combo");
});

test("toggle flips the active flag and delete removes the row", async () => {
  const created = await Promotion.create(promotionData());

  const toggle = await request(`/admin/promotions/${created._id}/toggle`, {
    method: "POST",
    user: admin,
  });
  assert.equal(toggle.status, 302);
  assert.equal((await Promotion.findById(created._id).lean()).isActive, false);

  const removed = await request(`/admin/promotions/${created._id}/delete`, {
    method: "POST",
    user: admin,
  });
  assert.equal(removed.status, 302);
  assert.equal(await Promotion.countDocuments(), 0);
});

test("creating without a promotion image is refused", async () => {
  const response = await request("/admin/promotions", {
    method: "POST",
    user: admin,
    form: { title: "No image", linkUrl: "/shops" },
  });
  // Upload middleware fails first when Cloudinary is not configured.
  assert.equal(response.status, 302);
  assert.equal(lastFlash?.type, "error");
  assert.equal(await Promotion.countDocuments(), 0);
});

// ---------------------------------------------------------------------------
// Click tracking
// ---------------------------------------------------------------------------

test("a live promotion click counts once and redirects to its link", async () => {
  const created = await Promotion.create(promotionData({ linkUrl: "/orders" }));
  const response = await request(`/promotions/${created._id}/click`);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/orders");
  assert.equal((await Promotion.findById(created._id).lean()).clicks, 1);
});

test("a scheduled-off promotion does not count or redirect", async () => {
  const future = await Promotion.create(
    promotionData({ startsAt: new Date(Date.now() + 3600_000) }),
  );
  const expired = await Promotion.create(
    promotionData({ endsAt: new Date(Date.now() - 3600_000) }),
  );
  const off = await Promotion.create(promotionData({ isActive: false }));

  for (const promotion of [future, expired, off]) {
    const response = await request(`/promotions/${promotion._id}/click`);
    assert.equal(response.status, 404);
    assert.equal((await Promotion.findById(promotion._id).lean()).clicks, 0);
  }
});

test("an unsafe stored link falls back to the shop list", async () => {
  const created = await Promotion.create(promotionData({ linkUrl: "javascript:alert(1)" }));
  const response = await request(`/promotions/${created._id}/click`);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/shops");
});

test("an invalid promotion id returns 404", async () => {
  const response = await request("/promotions/not-an-id/click");
  assert.equal(response.status, 404);
});

// ---------------------------------------------------------------------------
// Student carousel
// ---------------------------------------------------------------------------

test("the carousel partial renders image-only slides and dots only when multiple exist", async () => {
  const partial = path.join(VIEWS_DIR, "partials", "promo-carousel.ejs");

  const empty = await ejs.renderFile(partial, { promotions: [] });
  assert.equal(empty.trim(), "");

  const single = await ejs.renderFile(partial, {
    promotions: [{ _id: "abc123", title: "One", subtitle: "Sub", imageUrl: "/x.jpg", ctaLabel: "Go", linkUrl: "/shops" }],
  });
  assert.doesNotMatch(single, /Partnered with|section-head/);
  assert.match(single, /promo-carousel/);
  assert.match(single, /href="\/promotions\/abc123\/click"/);
  assert.match(single, /<img[^>]*class="promo-slide__img"[^>]*src="\/x\.jpg"[^>]*alt="One"/s);
  assert.match(single, /\/js\/promo-carousel\.js/);
  assert.doesNotMatch(single, /promo-slide__body|promo-slide__title|promo-slide__sub|promo-slide__cta/);
  assert.doesNotMatch(single, />One<|>Sub<|>Go/);
  assert.doesNotMatch(single, /promo-carousel__dot/);
  assert.doesNotMatch(single, /target="_blank"/);

  const multiple = await ejs.renderFile(partial, {
    promotions: [
      { _id: "a1", title: "One", subtitle: "Sub", imageUrl: "/x.jpg", ctaLabel: "Go", linkUrl: "/shops" },
      { _id: "b2", title: "Two", subtitle: "", imageUrl: "/y.jpg", ctaLabel: "Go", linkUrl: "https://example.com" },
    ],
  });
  assert.doesNotMatch(multiple, /Partnered with/);
  assert.match(multiple, /alt="One"/);
  assert.match(multiple, /alt="Two"/);
  assert.match(multiple, /data-promo-dot="0"/);
  assert.match(multiple, /data-promo-dot="1"/);
  assert.match(multiple, /target="_blank" rel="noopener"/);
  assert.doesNotMatch(multiple, /promo-slide__body|promo-slide__title|promo-slide__sub|promo-slide__cta/);
  assert.doesNotMatch(multiple, />One<|>Two<|>Sub<|>Go/);
});

test("only scheduled and active promotions are picked up by the home query", async () => {
  const now = new Date();
  await Promotion.create(promotionData({ title: "Live" }));
  await Promotion.create(promotionData({ title: "Later", startsAt: new Date(now.getTime() + 3600_000) }));
  await Promotion.create(promotionData({ title: "Over", endsAt: new Date(now.getTime() - 3600_000) }));
  await Promotion.create(promotionData({ title: "Off", isActive: false }));

  const rows = await Promotion.find(activePromotionQuery(now)).sort({ sortOrder: 1 }).lean();
  assert.deepEqual(rows.map((row) => row.title), ["Live"]);
});
