import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";

import { Promotion } from "../../models/Promotion.js";
import { PromotionClick } from "../../models/PromotionClick.js";
import { User } from "../../models/User.js";
import { adminRouter } from "../../routes/admin.js";
import { promotionsRouter } from "../../routes/promotions.js";
import { formatPickupTime, formatLocalDateTime, getPickupUrgency } from "../../utils/time.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");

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
  await mongoose.connect(mongo.getUri("promotion-clicks-test"));

  app = express();
  app.set("view engine", "ejs");
  app.set("views", VIEWS_DIR);
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(
    session({
      secret: "promotion-clicks-test",
      resave: false,
      saveUninitialized: false,
    }),
  );
  app.use((req, res, next) => {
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
  await Promise.all([
    Promotion.deleteMany({}),
    PromotionClick.deleteMany({}),
    User.deleteMany({}),
  ]);
  activeUser = null;
  lastFlash = null;

  admin = await User.create({
    name: "Admin",
    email: "admin@flashfoods.test",
    passwordHash: "hash",
    role: "admin",
  });
  student = await User.create({
    name: "Click Student",
    email: "clicker@flashfoods.test",
    phone: "9000000001",
    passwordHash: "hash",
    role: "student",
  });
});

async function request(pathname, { method = "GET", user = null } = {}) {
  activeUser = user;
  return fetch(`${baseUrl}${pathname}`, {
    method,
    redirect: "manual",
    headers: { Accept: "text/html,application/json" },
  });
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

test("logged-in student click increments clicks and snapshots clicker details", async () => {
  const promo = await Promotion.create(promotionData({ linkUrl: "/orders" }));
  const before = Date.now();

  const response = await request(`/promotions/${promo._id}/click`, { user: student });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/orders");
  assert.equal((await Promotion.findById(promo._id).lean()).clicks, 1);

  const rows = await PromotionClick.find({ promotion: promo._id }).lean();
  assert.equal(rows.length, 1);
  assert.equal(String(rows[0].promotion), String(promo._id));
  assert.equal(String(rows[0].user), String(student._id));
  assert.equal(rows[0].name, "Click Student");
  assert.equal(rows[0].email, "clicker@flashfoods.test");
  assert.equal(rows[0].phone, "9000000001");
  assert.ok(rows[0].clickedAt instanceof Date);
  assert.ok(rows[0].clickedAt.getTime() >= before - 1000);

  await User.updateOne(
    { _id: student._id },
    { $set: { name: "Renamed Student", email: "renamed@flashfoods.test", phone: "9999999999" } },
  );
  const snapshot = await PromotionClick.findById(rows[0]._id).lean();
  assert.equal(snapshot.name, "Click Student");
  assert.equal(snapshot.email, "clicker@flashfoods.test");
  assert.equal(snapshot.phone, "9000000001");
});

test("guest click creates a record with null user and empty snapshot fields", async () => {
  const promo = await Promotion.create(promotionData());

  const response = await request(`/promotions/${promo._id}/click`);
  assert.equal(response.status, 302);
  assert.equal((await Promotion.findById(promo._id).lean()).clicks, 1);

  const rows = await PromotionClick.find({ promotion: promo._id }).lean();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].user, null);
  assert.equal(rows[0].name, "");
  assert.equal(rows[0].email, "");
  assert.equal(rows[0].phone, "");
});

test("admin clicks page renders details, summary, old-click note and non-admin is blocked", async () => {
  const promo = await Promotion.create(promotionData({ clicks: 5 }));
  const clickedAt = new Date("2026-12-12T09:15:00.000Z");
  await PromotionClick.create([
    {
      promotion: promo._id,
      user: student._id,
      name: "Click Student",
      email: "clicker@flashfoods.test",
      phone: "9000000001",
      clickedAt,
    },
    {
      promotion: promo._id,
      user: null,
      name: "",
      email: "",
      phone: "",
      clickedAt: new Date(clickedAt.getTime() + 60_000),
    },
  ]);

  const listResponse = await request("/admin/promotions", { user: admin });
  assert.equal(listResponse.status, 200);
  const listHtml = await listResponse.text();
  assert.match(listHtml, new RegExp(`href="/admin/promotions/${promo._id}/clicks"`));
  assert.match(listHtml, />Details</);

  const response = await request(`/admin/promotions/${promo._id}/clicks`, { user: admin });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Click Student/);
  assert.match(html, /clicker@flashfoods\.test/);
  assert.match(html, /9000000001/);
  assert.match(html, new RegExp(formatLocalDateTime(clickedAt).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(html, /Guest/);
  assert.match(html, /Total clicks: 5/);
  assert.match(html, /Recorded events: 2/);
  assert.match(html, /Unique users: 1/);
  assert.match(html, /3 earlier clicks were recorded before detail tracking/);
  assert.match(html, /href="\/admin\/promotions"/);

  const studentResponse = await request(`/admin/promotions/${promo._id}/clicks`, {
    user: student,
  });
  assert.equal(studentResponse.status, 302);
  assert.equal(lastFlash?.type, "error");

  const guestResponse = await request(`/admin/promotions/${promo._id}/clicks`);
  assert.equal(guestResponse.status, 302);
});

test("expired and disabled promotions 404 and record no click details", async () => {
  const expired = await Promotion.create(
    promotionData({ endsAt: new Date(Date.now() - 3600_000) }),
  );
  const disabled = await Promotion.create(promotionData({ isActive: false }));

  for (const promotion of [expired, disabled]) {
    const response = await request(`/promotions/${promotion._id}/click`);
    assert.equal(response.status, 404);
    assert.equal((await Promotion.findById(promotion._id).lean()).clicks, 0);
  }
  assert.equal(await PromotionClick.countDocuments(), 0);
});

test("one click redirects and records exactly one detail row", async () => {
  const promo = await Promotion.create(promotionData({ linkUrl: "/shops" }));

  const response = await request(`/promotions/${promo._id}/click`, { user: student });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/shops");
  assert.equal(await PromotionClick.countDocuments({ promotion: promo._id }), 1);
});
