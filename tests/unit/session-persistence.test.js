import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { User } from "../../models/User.js";
import { Shop } from "../../models/Shop.js";
import { authRouter } from "../../routes/auth.js";
import {
  attachUser,
  requireAdmin,
  requireAuth,
  requireStudent,
  requireVendor,
} from "../../middleware/auth.js";
import {
  createSessionStore,
  SESSION_TTL_MS,
  sessionMiddleware,
} from "../../config/session.js";

// Locks the persistent-session contract: sessions live in MongoDB, the cookie
// carries a seven-day expiry, activity renews it, and a genuinely new Node.js
// process (or a second instance) can still authenticate the browser.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");
const WORKER_PATH = path.join(__dirname, "..", "fixtures", "session-persistence-worker.mjs");
const DB_NAME = "flashfoods_session_test";
const WORKER_SECRET = "session-persistence-worker-secret";

let mongo;
let apps = [];
let stores = [];

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri(DB_NAME));
});

after(async () => {
  for (const app of apps) await stopApp(app);
  // Let connect-mongo finish its TTL index creation before the shared client
  // is closed; otherwise the driver throws MongoClientClosedError on shutdown.
  await Promise.allSettled(stores.map((store) => store.collectionP));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  for (const app of apps) await stopApp(app);
  apps = [];
  await Promise.all([User.deleteMany({}), Shop.deleteMany({})]);
  await mongoose.connection.db.collection("sessions").deleteMany({});
});

// Test fetches opt out of keep-alive: an unread response body otherwise holds
// the socket open and makes server.close() wait ~3s, which leaves stale
// connections around between app restarts.
function request(url, options = {}) {
  return fetch(url, {
    ...options,
    headers: { Connection: "close", ...(options.headers || {}) },
  });
}

// Mirrors the production middleware order: session -> flash -> attachUser ->
// real auth routes -> protected probes guarded by the real role middleware.
async function startApp() {
  const app = express();
  app.set("view engine", "ejs");
  app.set("views", VIEWS_DIR);
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  const store = createSessionStore();
  stores.push(store);
  app.use(sessionMiddleware({ secret: "test-secret", isProduction: false, store }));
  app.use((req, _res, next) => {
    req.flash = () => [];
    next();
  });
  app.use(attachUser);
  app.use(authRouter);

  app.get("/account", requireAuth, (req, res) =>
    res.json({ id: String(req.user._id), role: req.user.role }),
  );
  app.get("/student-only", requireAuth, requireStudent, (_req, res) => res.send("student"));
  app.get("/vendor-only", requireAuth, requireVendor, (_req, res) => res.send("vendor"));
  app.get("/admin-only", requireAuth, requireAdmin, (_req, res) => res.send("admin"));
  app.post("/test/cart", (req, res) => {
    req.session.cart = { shopId: null, items: [{ menuItem: "m1", quantity: 2 }] };
    res.json({ ok: true });
  });
  app.get("/test/cart", (req, res) => res.json(req.session.cart || null));

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const instance = { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
  apps.push(instance);
  return instance;
}

async function stopApp(instance) {
  if (!instance.server.listening) return;
  const closed = once(instance.server, "close");
  instance.server.close();
  instance.server.closeAllConnections();
  await closed;
}

async function login(baseUrl, email, password) {
  const res = await request(`${baseUrl}/login`, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ email, password }).toString(),
  });
  await res.arrayBuffer();
  return res;
}

function sessionCookie(res) {
  const raw = res.headers.get("set-cookie") || "";
  return raw.split(";")[0];
}

function cookieExpiry(res) {
  const raw = res.headers.get("set-cookie") || "";
  const match = /Expires=([^;]+)/.exec(raw);
  assert.ok(match, `expected an Expires attribute in: ${raw}`);
  return new Date(match[1]);
}

async function sessionsInDb() {
  return mongoose.connection.db.collection("sessions").find().toArray();
}

function startWorker(uri) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WORKER_PATH], {
      env: {
        ...process.env,
        MONGODB_URI: uri,
        SESSION_SECRET: WORKER_SECRET,
        NODE_ENV: "test",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`session worker did not start within 30s: ${stderr}`));
    }, 30_000);
    const onExit = (code, signal) => {
      clearTimeout(timer);
      reject(
        new Error(
          `session worker exited before listening (code=${code}, signal=${signal}): ${stderr}`,
        ),
      );
    };
    child.once("exit", onExit);
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      const match = /WORKER_PORT=(\d+)/.exec(stdout);
      if (!match) return;
      clearTimeout(timer);
      child.removeListener("exit", onExit);
      resolve({ child, baseUrl: `http://127.0.0.1:${match[1]}` });
    });
  });
}

async function stopWorker(worker) {
  if (!worker) return;
  const { child } = worker;
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
}

let password = "studentpass";
let student;
let vendor;
let admin;

beforeEach(async () => {
  const shop = await Shop.create({ name: "Shop", slug: "shop-session" });
  [student, vendor, admin] = await Promise.all([
    User.create({
      name: "Student",
      email: "student.session@flashfoods.test",
      passwordHash: await bcrypt.hash(password, 4),
      role: "student",
    }),
    User.create({
      name: "Vendor",
      email: "vendor.session@flashfoods.test",
      passwordHash: await bcrypt.hash(password, 4),
      role: "vendor",
      shop: shop._id,
    }),
    User.create({
      name: "Admin",
      email: "admin.session@flashfoods.test",
      passwordHash: await bcrypt.hash(password, 4),
      role: "admin",
    }),
  ]);
});

test("login creates a MongoDB session and a seven-day persistent cookie", async () => {
  const app = await startApp();
  const res = await login(app.baseUrl, student.email, password);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/");
  assert.match(sessionCookie(res), /connect\.sid=/);

  const expires = cookieExpiry(res);
  const remaining = expires.getTime() - Date.now();
  assert.ok(remaining > SESSION_TTL_MS - 60_000 && remaining <= SESSION_TTL_MS,
    `cookie expiry ${remaining}ms should be ~7 days`);

  const docs = await sessionsInDb();
  assert.equal(docs.length, 1);
  const sessionExpiry = new Date(docs[0].expires).getTime() - Date.now();
  assert.ok(sessionExpiry > SESSION_TTL_MS - 60_000 && sessionExpiry <= SESSION_TTL_MS,
    `server expiry ${sessionExpiry}ms should be ~7 days`);
});

test("a session survives a real Node.js process restart", async (t) => {
  const uri = mongo.getUri(DB_NAME);
  const first = await startWorker(uri);
  t.after(() => stopWorker(first));

  const loginRes = await login(first.baseUrl, student.email, password);
  assert.equal(loginRes.status, 302);
  const cookie = sessionCookie(loginRes);
  assert.match(cookie, /^connect\.sid=/);

  const cartRes = await request(`${first.baseUrl}/test/cart`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ shopId: null, items: [{ menuItem: "m1", quantity: 2 }] }),
  });
  assert.equal(cartRes.status, 200);
  await cartRes.arrayBuffer();

  // The session ID in the signed cookie is the connect-mongo document _id.
  const sid = decodeURIComponent(cookie.slice(cookie.indexOf("=") + 1))
    .replace(/^s:/, "")
    .split(".")[0];
  const doc = await mongoose.connection.db.collection("sessions").findOne({ _id: sid });
  assert.ok(doc, "process A must have written a session document");
  const saved = JSON.parse(doc.session);
  assert.equal(saved.userId, String(student._id));
  assert.deepEqual(saved.cart, { shopId: null, items: [{ menuItem: "m1", quantity: 2 }] });

  const exitedA = once(first.child, "exit");
  first.child.kill("SIGKILL");
  const [, signalA] = await exitedA;
  assert.equal(signalA, "SIGKILL", "process A must be terminated, not just detached");

  const second = await startWorker(uri);
  t.after(() => stopWorker(second));
  const res = await request(`${second.baseUrl}/account`, {
    redirect: "manual",
    headers: { Cookie: cookie },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.id, String(student._id));
  assert.equal(body.role, "student");
  assert.equal(body.name, student.name);
  assert.deepEqual(body.cart, { shopId: null, items: [{ menuItem: "m1", quantity: 2 }] });
});

test("two application instances share the same session", async () => {
  const first = await startApp();
  const second = await startApp();
  const loginRes = await login(first.baseUrl, student.email, password);
  const cookie = sessionCookie(loginRes);

  const onSecond = await request(`${second.baseUrl}/account`, {
    redirect: "manual",
    headers: { Cookie: cookie },
  });
  assert.equal(onSecond.status, 200);
  assert.equal((await onSecond.json()).id, String(student._id));

  // Session-held cart state is shared too.
  const cartWrite = await request(`${first.baseUrl}/test/cart`, {
    method: "POST",
    redirect: "manual",
    headers: { Cookie: cookie },
  });
  assert.equal(cartWrite.status, 200);
  await cartWrite.arrayBuffer();
  const cartRead = await request(`${second.baseUrl}/test/cart`, {
    redirect: "manual",
    headers: { Cookie: cookie },
  });
  assert.deepEqual(await cartRead.json(), {
    shopId: null,
    items: [{ menuItem: "m1", quantity: 2 }],
  });
});

test("valid activity rolls the cookie and the stored expiry forward", async () => {
  const app = await startApp();
  const loginRes = await login(app.baseUrl, student.email, password);
  const cookie = sessionCookie(loginRes);
  const firstExpiry = new Date((await sessionsInDb())[0].expires).getTime();

  // Let the wall clock move so the refreshed timestamp is measurably later.
  await new Promise((resolve) => setTimeout(resolve, 1100));

  const active = await request(`${app.baseUrl}/account`, {
    redirect: "manual",
    headers: { Cookie: cookie },
  });
  assert.equal(active.status, 200);
  const renewed = cookieExpiry(active);
  assert.ok(renewed.getTime() > firstExpiry, "renewed cookie expiry should move forward");

  const secondExpiry = new Date((await sessionsInDb())[0].expires).getTime();
  assert.ok(secondExpiry > firstExpiry + 1000,
    `expiry should move forward (${firstExpiry} -> ${secondExpiry})`);
});

test("an expired session requires authentication again", async () => {
  const app = await startApp();
  const loginRes = await login(app.baseUrl, student.email, password);
  const cookie = sessionCookie(loginRes);

  await mongoose.connection.db.collection("sessions").updateMany({}, {
    $set: { expires: new Date(Date.now() - 1000) },
  });

  const res = await request(`${app.baseUrl}/account`, {
    redirect: "manual",
    headers: { Cookie: cookie },
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/login");
});

test("logout destroys the stored session", async () => {
  const app = await startApp();
  const loginRes = await login(app.baseUrl, student.email, password);
  const cookie = sessionCookie(loginRes);
  assert.equal((await sessionsInDb()).length, 1);

  const logout = await request(`${app.baseUrl}/logout`, {
    method: "POST",
    redirect: "manual",
    headers: { Cookie: cookie },
  });
  assert.equal(logout.status, 302);
  await logout.arrayBuffer();
  assert.equal((await sessionsInDb()).length, 0);

  const after = await request(`${app.baseUrl}/account`, {
    redirect: "manual",
    headers: { Cookie: cookie },
  });
  assert.equal(after.status, 302);
  assert.equal(after.headers.get("location"), "/login");
});

test("password login still authenticates role-protected routes", async () => {
  const app = await startApp();

  const studentRes = await login(app.baseUrl, student.email, password);
  const studentCookie = sessionCookie(studentRes);
  const studentAllowed = await request(`${app.baseUrl}/student-only`, {
    redirect: "manual",
    headers: { Cookie: studentCookie },
  });
  assert.equal(studentAllowed.status, 200);
  const studentDenied = await request(`${app.baseUrl}/vendor-only`, {
    redirect: "manual",
    headers: { Cookie: studentCookie },
  });
  assert.equal(studentDenied.status, 302);
  assert.equal(studentDenied.headers.get("location"), "/");

  const vendorRes = await login(app.baseUrl, vendor.email, password);
  assert.equal(vendorRes.headers.get("location"), "/vendor/orders/pending");
  const vendorCookie = sessionCookie(vendorRes);
  const vendorAllowed = await request(`${app.baseUrl}/vendor-only`, {
    redirect: "manual",
    headers: { Cookie: vendorCookie },
  });
  assert.equal(vendorAllowed.status, 200);
  const vendorDenied = await request(`${app.baseUrl}/admin-only`, {
    redirect: "manual",
    headers: { Cookie: vendorCookie },
  });
  assert.equal(vendorDenied.status, 302);

  const adminRes = await login(app.baseUrl, admin.email, password);
  const adminCookie = sessionCookie(adminRes);
  const adminAllowed = await request(`${app.baseUrl}/admin-only`, {
    redirect: "manual",
    headers: { Cookie: adminCookie },
  });
  assert.equal(adminAllowed.status, 200);
  const adminDenied = await request(`${app.baseUrl}/student-only`, {
    redirect: "manual",
    headers: { Cookie: adminCookie },
  });
  assert.equal(adminDenied.status, 302);
});

// The harness stubs req.flash (production connect-flash writes a session even
// for guests), so this checks the express-session contract only.
test("an anonymous request is redirected without an uninitialized session", async () => {
  const app = await startApp();
  const res = await request(`${app.baseUrl}/account`, { redirect: "manual" });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/login");
  assert.equal(res.headers.get("set-cookie"), null);
  assert.equal((await sessionsInDb()).length, 0);
});
