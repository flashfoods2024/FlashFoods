import test, { before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { OAuth2Client } from "google-auth-library";
import { User } from "../../models/User.js";
import { OtpChallenge } from "../../models/OtpChallenge.js";
import { authRouter } from "../../routes/auth.js";
import {
  attachUser,
  requireAdmin,
  requireStudent,
  requireVendor,
} from "../../middleware/auth.js";
import { emailTransport } from "../../utils/email.js";
import {
  googleRedirectUriProblem,
  verifyGoogleIdToken,
} from "../../utils/google-auth.js";
import {
  formatLocalDateTime,
  formatPickupTime,
  getPickupUrgency,
} from "../../utils/time.js";

// Focused coverage for the Google-only student registration and Google login
// flow. Google is stubbed at OAuth2Client#getToken/#verifyIdToken; one test
// deliberately uses the real library to prove a malformed token is rejected.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");

process.env.GOOGLE_CLIENT_ID = "test-client-id.apps.googleusercontent.com";
process.env.GOOGLE_CLIENT_SECRET = "test-client-secret-value";
process.env.APP_URL = "https://flashfoods.test";
process.env.SESSION_SECRET = "test-session-secret";
process.env.OTP_SECRET = "test-otp-secret";

const GOOGLE_AUTHORIZATION_HOST = "https://accounts.google.com";
const SESSION_COOKIE = "connect.sid";

let mongo;
let server;
let baseUrl;

const originalGetToken = OAuth2Client.prototype.getToken;
const originalVerifyIdToken = OAuth2Client.prototype.verifyIdToken;
const originalSendOtp = emailTransport.sendOtp;
const originalSendPasswordReset = emailTransport.sendPasswordReset;

let nextGoogle;
let verifyCalls;
let getTokenCalls;
let sentOtps;
let deliveryFails;
let sentResetEmails;

function googlePayload(overrides = {}) {
  return {
    iss: "https://accounts.google.com",
    aud: process.env.GOOGLE_CLIENT_ID,
    sub: "google-sub-default",
    email: "google.student@flashfoods.test",
    email_verified: true,
    name: "Google Student",
    exp: Math.floor(Date.now() / 1000) + 600,
    ...overrides,
  };
}

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  // Unique indexes must exist before the duplicate/link conflict tests run.
  await Promise.all([User.init(), OtpChallenge.init()]);

  const app = express();
  app.set("view engine", "ejs");
  app.set("views", VIEWS_DIR);
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(session({ secret: "test-secret", resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => {
    // connect-flash initialises lazily; session.regenerate() replaces the
    // session object mid-request, so the bucket must be re-created on demand.
    req.flash = (type, message) => {
      req.session.flashMessages = req.session.flashMessages || {
        success: [],
        error: [],
      };
      if (!req.session.flashMessages[type]) req.session.flashMessages[type] = [];
      if (message) {
        req.session.flashMessages[type].push(message);
        return req.session.flashMessages[type].length;
      }
      const messages = req.session.flashMessages[type];
      req.session.flashMessages[type] = [];
      return messages;
    };
    next();
  });
  app.use(attachUser);
  app.use((req, res, next) => {
    res.locals.currentPath = req.path;
    res.locals.currentUser = req.user
      ? {
          id: req.user._id,
          role: req.user.role,
          name: req.user.name,
          phone: req.user.phone || "",
          createdAt: req.user.createdAt,
        }
      : null;
    res.locals.vendorShop = null;
    res.locals.cartCount = 0;
    res.locals.flash = {
      success: req.flash("success"),
      error: req.flash("error"),
    };
    res.locals.env = {};
    res.locals.firebaseConfig = null;
    res.locals.appVersion = { version: "test", buildId: "test", buildTimestamp: null };
    res.locals.assetVersion = "test";
    res.locals.formatPickupTime = formatPickupTime;
    res.locals.formatLocalDateTime = formatLocalDateTime;
    res.locals.getPickupUrgency = getPickupUrgency;
    next();
  });
  app.use(authRouter);
  app.get("/", (req, res) => {
    res.json({
      user: req.user
        ? { id: String(req.user._id), role: req.user.role, name: req.user.name }
        : null,
    });
  });
  app.get("/student-only", requireStudent, (req, res) => res.json({ ok: true }));
  app.get("/vendor-only", requireVendor, (req, res) => res.json({ ok: true }));
  app.get("/admin-only", requireAdmin, (req, res) => res.json({ ok: true }));

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  OAuth2Client.prototype.getToken = originalGetToken;
  OAuth2Client.prototype.verifyIdToken = originalVerifyIdToken;
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([User.deleteMany({}), OtpChallenge.deleteMany({})]);

  verifyCalls = [];
  getTokenCalls = [];
  sentOtps = [];
  deliveryFails = false;
  sentResetEmails = [];
  nextGoogle = {
    payload: googlePayload(),
    getTokenError: null,
    verifyError: null,
  };

  OAuth2Client.prototype.getToken = async function (options) {
    getTokenCalls.push(options);
    if (nextGoogle.getTokenError) throw nextGoogle.getTokenError;
    return { tokens: { id_token: "stub-id-token" } };
  };
  OAuth2Client.prototype.verifyIdToken = async function (options) {
    verifyCalls.push(options);
    if (nextGoogle.verifyError) throw nextGoogle.verifyError;
    return { getPayload: () => ({ ...nextGoogle.payload }) };
  };

  emailTransport.sendOtp = async (email, otp) => {
    sentOtps.push({ email, otp });
    return !deliveryFails;
  };
  emailTransport.sendPasswordReset = async (email, url) => {
    sentResetEmails.push({ email, url });
    return true;
  };
});

afterEach(() => {
  emailTransport.sendOtp = originalSendOtp;
  emailTransport.sendPasswordReset = originalSendPasswordReset;
});

function createClient() {
  let cookie = "";
  async function request(method, url, body) {
    const headers = {};
    if (body) headers["Content-Type"] = "application/x-www-form-urlencoded";
    if (cookie) headers.Cookie = cookie;

    const res = await fetch(baseUrl + url, {
      method,
      headers,
      body: body ? new URLSearchParams(body).toString() : undefined,
      redirect: "manual",
    });

    const rawCookies =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : [res.headers.get("set-cookie")].filter(Boolean);
    for (const raw of rawCookies) {
      const pair = raw.split(";")[0];
      if (pair.startsWith(`${SESSION_COOKIE}=`)) cookie = pair;
    }

    return {
      status: res.status,
      location: res.headers.get("location"),
      text: await res.text(),
    };
  }
  return {
    request,
    get cookie() {
      return cookie;
    },
    set cookie(value) {
      cookie = value;
    },
  };
}

async function startGoogle(client, intent) {
  const res = await client.request(
    "GET",
    intent === "register" ? "/auth/google/register" : "/auth/google/login",
  );
  assert.equal(res.status, 302);
  const url = new URL(res.location);
  return { res, url, state: url.searchParams.get("state") };
}

async function googleCallback(client, state, { code = "auth-code", error } = {}) {
  const params = new URLSearchParams();
  if (state !== undefined) params.set("state", state);
  if (code) params.set("code", code);
  if (error) params.set("error", error);
  return client.request(
    "GET",
    `/auth/google/callback?${params.toString()}`,
  );
}

/** Runs the Google registration steps up to the emailed code. */
async function startRegistration(client, { payload, phone = "9001234567" } = {}) {
  nextGoogle.payload = payload || googlePayload();
  const { state } = await startGoogle(client, "register");
  const callback = await googleCallback(client, state);
  assert.equal(callback.location, "/signup/phone");
  const phoneStep = await client.request("POST", "/signup/google/phone", { phone });
  return { phoneStep };
}

async function currentChallenge() {
  return OtpChallenge.findOne({ purpose: "student-registration" }).lean();
}

/**
 * A temporary session holding OAuth/registration state is expected; what must
 * never exist after a failure is an authenticated user.
 */
async function assertUnauthenticated(client) {
  const home = await client.request("GET", "/");
  assert.equal(JSON.parse(home.text).user, null);
}

// ---------------------------------------------------------------------------
// Google ID-token verification
// ---------------------------------------------------------------------------

test("a valid Google identity is accepted and the configured audience is required", async () => {
  nextGoogle.payload = googlePayload({ sub: "google-sub-verify" });

  const identity = await verifyGoogleIdToken("stub-id-token");

  assert.equal(verifyCalls.at(-1).audience, process.env.GOOGLE_CLIENT_ID);
  assert.equal(verifyCalls.at(-1).idToken, "stub-id-token");
  assert.deepEqual(
    {
      googleId: identity.googleId,
      email: identity.email,
      name: identity.name,
    },
    {
      googleId: "google-sub-verify",
      email: "google.student@flashfoods.test",
      name: "Google Student",
    },
  );
});

test("an unverified Google email is rejected", async () => {
  nextGoogle.payload = googlePayload({ email_verified: false });
  await assert.rejects(
    () => verifyGoogleIdToken("stub-id-token"),
    (err) => err.code === "email_not_verified",
  );
});

test("a foreign issuer is rejected", async () => {
  nextGoogle.payload = googlePayload({ iss: "https://evil.example" });
  await assert.rejects(
    () => verifyGoogleIdToken("stub-id-token"),
    (err) => err.code === "invalid_token",
  );
});

test("an expired Google token is rejected", async () => {
  nextGoogle.payload = googlePayload({
    exp: Math.floor(Date.now() / 1000) - 30,
  });
  await assert.rejects(
    () => verifyGoogleIdToken("stub-id-token"),
    (err) => err.code === "expired_token",
  );
});

test("a payload without a subject is rejected", async () => {
  nextGoogle.payload = googlePayload({ sub: "" });
  await assert.rejects(
    () => verifyGoogleIdToken("stub-id-token"),
    (err) => err.code === "invalid_token",
  );
});

test("the real Google verifier rejects a malformed token instead of decoding it", async () => {
  const stubbed = OAuth2Client.prototype.verifyIdToken;
  OAuth2Client.prototype.verifyIdToken = originalVerifyIdToken;
  try {
    await assert.rejects(
      () => verifyGoogleIdToken("not-a-real-jwt"),
      (err) => err.code === "invalid_token",
    );
  } finally {
    OAuth2Client.prototype.verifyIdToken = stubbed;
  }
});

// ---------------------------------------------------------------------------
// Signup surface
// ---------------------------------------------------------------------------

test("the signup page offers Google and manual email signup, creating nothing yet", async () => {
  const client = createClient();

  const page = await client.request("GET", "/signup");
  assert.equal(page.status, 200);
  assert.match(page.text, /Continue with Google/);
  assert.match(page.text, /\/auth\/google\/register/);
  assert.match(page.text, /action="\/signup\/manual"/);
  assert.ok(page.text.includes('name="password"'));
  assert.ok(page.text.includes('name="email"'));

  // Step 1 holds a pending hash only: no account and no code exist yet.
  const manual = await client.request("POST", "/signup/manual", {
    name: "Manual Student",
    email: "manual.signup@flashfoods.test",
    password: "password123",
    role: "admin",
  });
  assert.equal(manual.status, 302);
  assert.equal(manual.location, "/signup/phone");
  assert.equal(
    await User.countDocuments({ email: "manual.signup@flashfoods.test" }),
    0,
  );
  assert.equal(await OtpChallenge.countDocuments({}), 0);
});

test("the login page shows Google sign-in and keeps the email/password form", async () => {
  const page = await createClient().request("GET", "/login");
  assert.match(page.text, /Continue with Google/);
  assert.match(page.text, /\/auth\/google\/login/);
  assert.match(page.text, /name="email"/);
  assert.match(page.text, /name="password"/);
  assert.match(page.text, /action="\/login"/);
});

// ---------------------------------------------------------------------------
// Google login
// ---------------------------------------------------------------------------

test("Google sign-in starts at Google with state + PKCE and no client secret", async () => {
  const client = createClient();
  const { url, state } = await startGoogle(client, "login");

  assert.equal(url.origin, GOOGLE_AUTHORIZATION_HOST);
  assert.equal(url.searchParams.get("client_id"), process.env.GOOGLE_CLIENT_ID);
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.ok(url.searchParams.get("code_challenge"));
  assert.ok(state);
  assert.ok(!url.toString().includes(process.env.GOOGLE_CLIENT_SECRET));
});

test("Google login rotates the session id and authenticates the linked student", async () => {
  const user = await User.create({
    name: "Linked Student",
    email: "linked.student@flashfoods.test",
    role: "student",
    googleId: "google-sub-linked",
    phone: "9000000001",
  });

  nextGoogle.payload = googlePayload({
    sub: "google-sub-linked",
    email: "linked.student@flashfoods.test",
    name: "Linked Student",
  });

  const client = createClient();
  // A pre-authentication session exists before the Google round-trip.
  await client.request("POST", "/login", {
    email: "nobody@flashfoods.test",
    password: "wrong",
  });
  const preLoginCookie = client.cookie;
  assert.ok(preLoginCookie.startsWith(`${SESSION_COOKIE}=`));

  const { state } = await startGoogle(client, "login");
  const res = await googleCallback(client, state, { code: "code-login" });

  assert.equal(res.status, 302);
  assert.equal(res.location, "/");
  assert.ok(client.cookie.startsWith(`${SESSION_COOKIE}=`));
  assert.notEqual(client.cookie, preLoginCookie);

  const home = await client.request("GET", "/");
  assert.deepEqual(JSON.parse(home.text).user, {
    id: String(user._id),
    role: "student",
    name: "Linked Student",
  });
});

test("Google login links an existing password student without touching the account", async () => {
  const passwordHash = await bcrypt.hash("password123", 4);
  const user = await User.create({
    name: "Existing Student",
    email: "existing.student@flashfoods.test",
    passwordHash,
    role: "student",
    phone: "9000000002",
  });

  nextGoogle.payload = googlePayload({
    sub: "google-sub-existing",
    email: "EXISTING.STUDENT@flashfoods.test",
    name: "Different Google Name",
  });

  const client = createClient();
  const { state } = await startGoogle(client, "login");
  const res = await googleCallback(client, state);

  assert.equal(res.location, "/");

  const linked = await User.findById(user._id);
  assert.equal(linked.googleId, "google-sub-existing");
  assert.equal(linked.passwordHash, passwordHash);
  assert.equal(linked.name, "Existing Student");
  assert.equal(linked.phone, "9000000002");
  assert.equal(linked.role, "student");
  assert.equal(linked.email, "existing.student@flashfoods.test");
  assert.equal(String(linked._id), String(user._id));

  // The existing password still works after linking.
  const passwordClient = createClient();
  const passwordLogin = await passwordClient.request("POST", "/login", {
    email: "existing.student@flashfoods.test",
    password: "password123",
  });
  assert.equal(passwordLogin.location, "/");
});

test("a different Google identity cannot replace an existing link", async () => {
  const user = await User.create({
    name: "Locked Student",
    email: "locked.student@flashfoods.test",
    passwordHash: await bcrypt.hash("password123", 4),
    role: "student",
    googleId: "google-sub-original",
  });

  nextGoogle.payload = googlePayload({
    sub: "google-sub-attacker",
    email: "locked.student@flashfoods.test",
  });

  const client = createClient();
  const { state } = await startGoogle(client, "login");
  const res = await googleCallback(client, state);

  assert.equal(res.location, "/login");

  // Read the flash before any other page render consumes it.
  const page = await client.request("GET", "/login");
  assert.match(page.text, /already linked to a different Google account/);
  await assertUnauthenticated(client);

  const unchanged = await User.findById(user._id);
  assert.equal(unchanged.googleId, "google-sub-original");
});

test("Google login never authenticates or converts vendor or admin accounts", async () => {
  const admin = await User.create({
    name: "Admin",
    email: "admin.google@flashfoods.test",
    passwordHash: await bcrypt.hash("password123", 4),
    role: "admin",
  });
  const vendor = await User.create({
    name: "Vendor",
    email: "vendor.google@flashfoods.test",
    passwordHash: await bcrypt.hash("password123", 4),
    role: "vendor",
  });

  for (const account of [admin, vendor]) {
    nextGoogle.payload = googlePayload({
      sub: `google-sub-${account.role}`,
      email: account.email,
    });
    const client = createClient();
    const { state } = await startGoogle(client, "login");
    const res = await googleCallback(client, state);

    assert.equal(res.location, "/login");
    await assertUnauthenticated(client);

    const unchanged = await User.findById(account._id);
    assert.equal(unchanged.role, account.role);
    assert.equal(unchanged.googleId, undefined);
    assert.ok(unchanged.passwordHash);
  }
});

test("Google login for an unknown email creates no account", async () => {
  nextGoogle.payload = googlePayload({
    sub: "google-sub-unknown",
    email: "unknown.student@flashfoods.test",
  });

  const client = createClient();
  const { state } = await startGoogle(client, "login");
  const res = await googleCallback(client, state);

  assert.equal(res.location, "/login");
  assert.equal(await User.countDocuments({}), 0);
  await assertUnauthenticated(client);
});

test("Google login rejects a mismatched state and never authenticates", async () => {
  await User.create({
    name: "Linked Student",
    email: "linked.student@flashfoods.test",
    role: "student",
    googleId: "google-sub-linked",
  });

  nextGoogle.payload = googlePayload({ sub: "google-sub-linked" });

  const client = createClient();
  await startGoogle(client, "login");
  const res = await googleCallback(client, "forged-state-value");

  assert.equal(res.location, "/login");
  await assertUnauthenticated(client);
});

test("Google OAuth state is single use", async () => {
  await User.create({
    name: "Linked Student",
    email: "linked.student@flashfoods.test",
    role: "student",
    googleId: "google-sub-linked",
  });
  nextGoogle.payload = googlePayload({ sub: "google-sub-linked" });

  const client = createClient();
  const { state } = await startGoogle(client, "login");
  const first = await googleCallback(client, state);
  assert.equal(first.location, "/");

  const replayClient = createClient();
  replayClient.cookie = client.cookie;
  // A second use of the same state is impossible because it was consumed.
  const second = await googleCallback(replayClient, state);
  assert.equal(second.location, "/login");
});

test("a provider cancellation returns to login without a session", async () => {
  const client = createClient();
  const { state } = await startGoogle(client, "login");
  const res = await googleCallback(client, state, { code: "", error: "access_denied" });

  assert.equal(res.location, "/login");
  await assertUnauthenticated(client);
});

test("a failed code exchange leaves the user unauthenticated", async () => {
  await User.create({
    name: "Linked Student",
    email: "linked.student@flashfoods.test",
    role: "student",
    googleId: "google-sub-linked",
  });
  nextGoogle.getTokenError = new Error("invalid_grant");

  const client = createClient();
  const { state } = await startGoogle(client, "login");
  const res = await googleCallback(client, state);

  assert.equal(res.location, "/login");
  const home = await client.request("GET", "/");
  assert.equal(JSON.parse(home.text).user, null);
});

// ---------------------------------------------------------------------------
// Google registration
// ---------------------------------------------------------------------------

test("Google registration creates a student only after the emailed code is verified", async () => {
  nextGoogle.payload = googlePayload({
    sub: "google-sub-new",
    email: "new.student@flashfoods.test",
    name: "New Student",
  });

  const client = createClient();
  const { state } = await startGoogle(client, "register");
  const callback = await googleCallback(client, state);
  assert.equal(callback.location, "/signup/phone");
  assert.equal(await User.countDocuments({}), 0);

  const phoneStep = await client.request("POST", "/signup/google/phone", {
    phone: "+91 90012 34567",
  });
  assert.equal(phoneStep.location, "/signup/verify");

  assert.equal(sentOtps.length, 1);
  assert.equal(sentOtps[0].email, "new.student@flashfoods.test");

  const challenge = await currentChallenge();
  assert.ok(challenge);
  assert.notEqual(challenge.otpHash, sentOtps[0].otp);
  assert.match(challenge.otpHash, /^[a-f0-9]{64}$/);
  assert.equal(challenge.phone, "9001234567");
  assert.equal(challenge.googleId, "google-sub-new");
  assert.equal(challenge.name, "New Student");
  assert.equal(challenge.consumedAt, null);
  // No account exists before verification.
  assert.equal(await User.countDocuments({}), 0);

  const registrationCookie = client.cookie;
  const verify = await client.request("POST", "/signup/google/verify", {
    otp: sentOtps[0].otp,
    role: "admin",
    name: "Injected Name",
    email: "injected@flashfoods.test",
  });

  assert.equal(verify.location, "/");
  assert.ok(verify.status === 302);
  assert.notEqual(client.cookie, registrationCookie);

  const user = await User.findOne({ email: "new.student@flashfoods.test" });
  assert.ok(user);
  assert.equal(user.role, "student");
  assert.equal(user.name, "New Student");
  assert.equal(user.phone, "9001234567");
  assert.equal(user.googleId, "google-sub-new");
  assert.equal(user.passwordHash, undefined);
  assert.equal(await User.countDocuments({ email: "injected@flashfoods.test" }), 0);
  assert.equal(await User.countDocuments({}), 1);

  const home = await client.request("GET", "/");
  assert.equal(JSON.parse(home.text).user.role, "student");

  // Temporary registration state is gone after completion.
  const verifyPage = await client.request("GET", "/signup/verify");
  assert.equal(verifyPage.location, "/signup");
});

test("registration is refused when the verified email already has an account", async () => {
  const existing = await User.create({
    name: "Existing",
    email: "taken.student@flashfoods.test",
    passwordHash: await bcrypt.hash("password123", 4),
    role: "student",
  });

  nextGoogle.payload = googlePayload({
    sub: "google-sub-taken",
    email: "TAKEN.STUDENT@flashfoods.test",
  });

  const client = createClient();
  const { state } = await startGoogle(client, "register");
  const res = await googleCallback(client, state);

  assert.equal(res.location, "/login");
  await assertUnauthenticated(client);
  assert.equal(await User.countDocuments({}), 1);
  const unchanged = await User.findById(existing._id);
  assert.equal(unchanged.googleId, undefined);
});

test("registration rejects an invalid mobile number before sending a code", async () => {
  const client = createClient();
  await startRegistration(client, { phone: "12345" });

  assert.equal(sentOtps.length, 0);
  assert.equal(await OtpChallenge.countDocuments({}), 0);
});

test("a failed OTP delivery leaves no usable challenge", async () => {
  deliveryFails = true;

  const client = createClient();
  nextGoogle.payload = googlePayload({ sub: "google-sub-mailfail" });
  const { state } = await startGoogle(client, "register");
  await googleCallback(client, state);

  const res = await client.request("POST", "/signup/google/phone", {
    phone: "9001234567",
  });

  assert.equal(res.location, "/signup/phone");
  assert.equal(await OtpChallenge.countDocuments({}), 0);
  assert.equal(await User.countDocuments({}), 0);
});

test("an incorrect code creates no account and the correct code still works", async () => {
  const client = createClient();
  await startRegistration(client);
  const code = sentOtps[0].otp;
  const wrongCode = code === "000000" ? "111111" : "000000";

  const wrong = await client.request("POST", "/signup/google/verify", {
    otp: wrongCode,
  });
  assert.equal(wrong.location, "/signup/verify");
  assert.equal(await User.countDocuments({}), 0);
  assert.equal((await currentChallenge()).attempts, 1);

  const right = await client.request("POST", "/signup/google/verify", { otp: code });
  assert.equal(right.location, "/");
  assert.equal(await User.countDocuments({}), 1);
});

test("an expired code cannot be used", async () => {
  const client = createClient();
  await startRegistration(client);

  await OtpChallenge.updateOne(
    { purpose: "student-registration" },
    { $set: { expiresAt: new Date(Date.now() - 1000) } },
  );

  const res = await client.request("POST", "/signup/google/verify", {
    otp: sentOtps[0].otp,
  });

  assert.equal(res.location, "/signup/phone");
  assert.equal(await User.countDocuments({}), 0);
});

test("a used code cannot be replayed", async () => {
  const client = createClient();
  await startRegistration(client);

  await OtpChallenge.updateOne(
    { purpose: "student-registration" },
    { $set: { consumedAt: new Date() } },
  );

  const res = await client.request("POST", "/signup/google/verify", {
    otp: sentOtps[0].otp,
  });

  assert.equal(res.location, "/signup");
  assert.equal(await User.countDocuments({}), 0);
});

test("a completed registration cannot be replayed with the old session cookie", async () => {
  const client = createClient();
  await startRegistration(client);
  const code = sentOtps[0].otp;
  const registrationCookie = client.cookie;

  const first = await client.request("POST", "/signup/google/verify", { otp: code });
  assert.equal(first.location, "/");

  const replayClient = createClient();
  replayClient.cookie = registrationCookie;
  const replay = await replayClient.request("POST", "/signup/google/verify", {
    otp: code,
  });

  assert.equal(replay.location, "/signup");
  assert.equal(await User.countDocuments({}), 1);
});

test("verification attempts are capped", async () => {
  const client = createClient();
  await startRegistration(client);
  const code = sentOtps[0].otp;
  const wrongCode = code === "000000" ? "111111" : "000000";

  for (let i = 0; i < 5; i += 1) {
    await client.request("POST", "/signup/google/verify", { otp: wrongCode });
  }

  const res = await client.request("POST", "/signup/google/verify", { otp: code });

  assert.equal(res.location, "/signup/phone");
  assert.equal(await User.countDocuments({}), 0);
  assert.equal((await currentChallenge()).attempts, 5);
});

test("resend respects the cooldown and a new code invalidates the old one", async () => {
  const client = createClient();
  await startRegistration(client);
  const firstCode = sentOtps[0].otp;

  const blocked = await client.request("POST", "/signup/google/resend", {});
  assert.equal(blocked.location, "/signup/verify");
  assert.equal(sentOtps.length, 1);

  // Age the challenge past the cooldown, then resend.
  await OtpChallenge.updateOne(
    { purpose: "student-registration" },
    { $set: { lastSentAt: new Date(Date.now() - 61 * 1000) } },
  );

  const resent = await client.request("POST", "/signup/google/resend", {});
  assert.equal(resent.location, "/signup/verify");
  assert.equal(sentOtps.length, 2);
  const secondCode = sentOtps[1].otp;

  if (firstCode !== secondCode) {
    const stale = await client.request("POST", "/signup/google/verify", {
      otp: firstCode,
    });
    assert.equal(stale.location, "/signup/verify");
  }

  const fresh = await client.request("POST", "/signup/google/verify", {
    otp: secondCode,
  });
  assert.equal(fresh.location, "/");
  assert.equal(await User.countDocuments({}), 1);
});

test("a concurrent account creation during registration cannot duplicate the email", async () => {
  const client = createClient();
  await startRegistration(client);

  // Simulate another request creating the same account after the challenge.
  await User.create({
    name: "Racer",
    email: "google.student@flashfoods.test",
    passwordHash: await bcrypt.hash("password123", 4),
    role: "student",
  });

  const res = await client.request("POST", "/signup/google/verify", {
    otp: sentOtps[0].otp,
  });

  assert.equal(res.location, "/login");
  assert.equal(await User.countDocuments({}), 1);
  const home = await client.request("GET", "/");
  assert.equal(JSON.parse(home.text).user, null);
});

test("registration steps require a verified Google identity", async () => {
  const client = createClient();

  const phonePage = await client.request("GET", "/signup/phone");
  assert.equal(phonePage.location, "/signup");

  const verifyPage = await client.request("GET", "/signup/verify");
  assert.equal(verifyPage.location, "/signup");

  const phonePost = await client.request("POST", "/signup/google/phone", {
    phone: "9001234567",
  });
  assert.equal(phonePost.location, "/signup");

  const verifyPost = await client.request("POST", "/signup/google/verify", {
    otp: "123456",
  });
  assert.equal(verifyPost.location, "/signup");

  assert.equal(await User.countDocuments({}), 0);
  assert.equal(await OtpChallenge.countDocuments({}), 0);
});

test("cancelling clears the pending registration", async () => {
  const client = createClient();
  await startRegistration(client);
  assert.ok(await currentChallenge());

  const cancel = await client.request("POST", "/signup/google/cancel", {});
  assert.equal(cancel.location, "/signup");
  assert.equal(await OtpChallenge.countDocuments({}), 0);

  const verifyPage = await client.request("GET", "/signup/verify");
  assert.equal(verifyPage.location, "/signup");
  assert.equal(await User.countDocuments({}), 0);
});

// ---------------------------------------------------------------------------
// Existing authentication preserved
// ---------------------------------------------------------------------------

test("email and password login still works and rejects bad credentials", async () => {
  const user = await User.create({
    name: "Password Student",
    email: "password.student@flashfoods.test",
    passwordHash: await bcrypt.hash("password123", 4),
    role: "student",
  });

  const client = createClient();
  const bad = await client.request("POST", "/login", {
    email: "password.student@flashfoods.test",
    password: "nope",
  });
  assert.equal(bad.location, "/login");
  const unauthenticated = await client.request("GET", "/");
  assert.equal(JSON.parse(unauthenticated.text).user, null);

  const good = await client.request("POST", "/login", {
    email: "password.student@flashfoods.test",
    password: "password123",
  });
  assert.equal(good.location, "/");
  const authenticated = await client.request("GET", "/");
  assert.equal(JSON.parse(authenticated.text).user.id, String(user._id));
});

test("a Google-only account cannot sign in with a password", async () => {
  await User.create({
    name: "Google Only",
    email: "google.only@flashfoods.test",
    role: "student",
    googleId: "google-sub-only",
  });

  const client = createClient();
  const res = await client.request("POST", "/login", {
    email: "google.only@flashfoods.test",
    password: "anything",
  });

  assert.equal(res.location, "/login");
  const page = await client.request("GET", "/login");
  assert.match(page.text, /Invalid credentials/);
});

test("vendor login still lands on Pending Orders", async () => {
  const shop = await mongoose.connection.collection("shops").insertOne({
    name: "Shop",
    slug: "vendor-login-shop",
  });
  await User.create({
    name: "Vendor",
    email: "vendor.login@flashfoods.test",
    passwordHash: await bcrypt.hash("password123", 4),
    role: "vendor",
    shop: shop.insertedId,
  });

  const res = await createClient().request("POST", "/login", {
    email: "vendor.login@flashfoods.test",
    password: "password123",
  });

  assert.equal(res.location, "/vendor/orders/pending");
});

test("admin and student password logins still establish the correct role session", async () => {
  await User.create({
    name: "Admin",
    email: "admin.login@flashfoods.test",
    passwordHash: await bcrypt.hash("password123", 4),
    role: "admin",
  });
  const student = await User.create({
    name: "Student",
    email: "student.login@flashfoods.test",
    passwordHash: await bcrypt.hash("password123", 4),
    role: "student",
  });

  const adminClient = createClient();
  const adminLogin = await adminClient.request("POST", "/login", {
    email: "admin.login@flashfoods.test",
    password: "password123",
  });
  assert.equal(adminLogin.location, "/");
  assert.equal(
    JSON.parse((await adminClient.request("GET", "/")).text).user.role,
    "admin",
  );
  assert.equal((await adminClient.request("GET", "/admin-only")).status, 200);

  const studentClient = createClient();
  const studentLogin = await studentClient.request("POST", "/login", {
    email: "student.login@flashfoods.test",
    password: "password123",
  });
  assert.equal(studentLogin.location, "/");
  assert.equal(
    JSON.parse((await studentClient.request("GET", "/")).text).user.id,
    String(student._id),
  );
  // A student session never reaches an admin-guarded route.
  assert.equal(
    (await studentClient.request("GET", "/admin-only")).location,
    "/",
  );
});

test("Google authentication fails gracefully when OAuth credentials are missing", async () => {
  await User.create({
    name: "Graceful Student",
    email: "graceful.student@flashfoods.test",
    passwordHash: await bcrypt.hash("password123", 4),
    role: "student",
  });

  const savedClientId = process.env.GOOGLE_CLIENT_ID;
  const savedClientSecret = process.env.GOOGLE_CLIENT_SECRET;
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;

  try {
    const loginClient = createClient();
    const loginStart = await loginClient.request("GET", "/auth/google/login");
    assert.equal(loginStart.status, 302);
    assert.equal(loginStart.location, "/login");
    const loginPage = await loginClient.request("GET", "/login");
    assert.equal(loginPage.status, 200);
    assert.match(loginPage.text, /not configured/i);
    await assertUnauthenticated(loginClient);

    const registerClient = createClient();
    const registerStart = await registerClient.request(
      "GET",
      "/auth/google/register",
    );
    assert.equal(registerStart.status, 302);
    assert.equal(registerStart.location, "/signup");
    const signupPage = await registerClient.request("GET", "/signup");
    assert.equal(signupPage.status, 200);
    assert.match(signupPage.text, /not configured/i);
    await assertUnauthenticated(registerClient);

    // A stray callback cannot crash or authenticate.
    const callbackClient = createClient();
    const callback = await callbackClient.request(
      "GET",
      "/auth/google/callback?state=abc&code=def",
    );
    assert.equal(callback.status, 302);
    assert.equal(callback.location, "/login");
    await assertUnauthenticated(callbackClient);

    // The application stays fully usable: password login still succeeds.
    const passwordLogin = await loginClient.request("POST", "/login", {
      email: "graceful.student@flashfoods.test",
      password: "password123",
    });
    assert.equal(passwordLogin.location, "/");
    assert.equal(
      JSON.parse((await loginClient.request("GET", "/")).text).user.role,
      "student",
    );
  } finally {
    if (savedClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = savedClientId;
    if (savedClientSecret === undefined)
      delete process.env.GOOGLE_CLIENT_SECRET;
    else process.env.GOOGLE_CLIENT_SECRET = savedClientSecret;
  }
});

test("the redirect-URI guard classifies production configurations", () => {
  const production = { appUrl: "https://flashfoods.test", nodeEnv: "production" };

  assert.equal(googleRedirectUriProblem(undefined, production), "missing");
  assert.equal(googleRedirectUriProblem("not a url", production), "invalid");
  assert.equal(
    googleRedirectUriProblem("http://flashfoods.test/auth/google/callback", production),
    "not_https",
  );
  assert.equal(
    googleRedirectUriProblem("http://localhost:3000/auth/google/callback", production),
    "not_https",
  );
  assert.equal(
    googleRedirectUriProblem("https://localhost:3000/auth/google/callback", production),
    "origin_mismatch",
  );
  assert.equal(
    googleRedirectUriProblem("https://other.example/auth/google/callback", production),
    "origin_mismatch",
  );
  assert.equal(
    googleRedirectUriProblem("https://flashfoods.test/auth/google/callback", production),
    null,
  );
  // Development keeps the documented localhost callback.
  assert.equal(
    googleRedirectUriProblem("http://localhost:3000/auth/google/callback", {
      nodeEnv: "development",
    }),
    null,
  );
});

test("a production deployment refuses an OAuth callback on a developer machine", async () => {
  const saved = {
    nodeEnv: process.env.NODE_ENV,
    appUrl: process.env.APP_URL,
    redirectUri: process.env.GOOGLE_OAUTH_REDIRECT_URI,
  };
  process.env.NODE_ENV = "production";
  process.env.APP_URL = "https://flashfoods.test";
  process.env.GOOGLE_OAUTH_REDIRECT_URI =
    "http://localhost:3000/auth/google/callback";

  try {
    const client = createClient();
    const start = await client.request("GET", "/auth/google/login");
    assert.equal(start.status, 302);
    assert.equal(start.location, "/login");
    const page = await client.request("GET", "/login");
    assert.match(page.text, /not configured/i);
    await assertUnauthenticated(client);

    const register = await client.request("GET", "/auth/google/register");
    assert.equal(register.status, 302);
    assert.equal(register.location, "/signup");
  } finally {
    if (saved.nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = saved.nodeEnv;
    process.env.APP_URL = saved.appUrl;
    if (saved.redirectUri === undefined)
      delete process.env.GOOGLE_OAUTH_REDIRECT_URI;
    else process.env.GOOGLE_OAUTH_REDIRECT_URI = saved.redirectUri;
  }
});

test("a production deployment accepts the callback on the application origin", async () => {
  const saved = {
    nodeEnv: process.env.NODE_ENV,
    appUrl: process.env.APP_URL,
    redirectUri: process.env.GOOGLE_OAUTH_REDIRECT_URI,
  };
  process.env.NODE_ENV = "production";
  process.env.APP_URL = "https://flashfoods.test";
  process.env.GOOGLE_OAUTH_REDIRECT_URI =
    "https://flashfoods.test/auth/google/callback";

  try {
    const client = createClient();
    const start = await client.request("GET", "/auth/google/login");
    assert.equal(start.status, 302);
    const url = new URL(start.location);
    assert.equal(url.origin, GOOGLE_AUTHORIZATION_HOST);
    assert.equal(
      url.searchParams.get("redirect_uri"),
      "https://flashfoods.test/auth/google/callback",
    );
  } finally {
    if (saved.nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = saved.nodeEnv;
    process.env.APP_URL = saved.appUrl;
    if (saved.redirectUri === undefined)
      delete process.env.GOOGLE_OAUTH_REDIRECT_URI;
    else process.env.GOOGLE_OAUTH_REDIRECT_URI = saved.redirectUri;
  }
});

test("login and register emit the same Google authorization request", async () => {
  const saved = {
    nodeEnv: process.env.NODE_ENV,
    appUrl: process.env.APP_URL,
    redirectUri: process.env.GOOGLE_OAUTH_REDIRECT_URI,
  };
  process.env.NODE_ENV = "production";
  process.env.APP_URL = "https://flashfoods.test";
  delete process.env.GOOGLE_OAUTH_REDIRECT_URI;

  try {
    const client = createClient();
    const login = await client.request("GET", "/auth/google/login");
    const register = await client.request("GET", "/auth/google/register");
    assert.equal(login.status, 302);
    assert.equal(register.status, 302);

    const loginUrl = new URL(login.location);
    const registerUrl = new URL(register.location);
    assert.equal(loginUrl.origin, GOOGLE_AUTHORIZATION_HOST);
    assert.equal(registerUrl.origin, GOOGLE_AUTHORIZATION_HOST);

    // Google validates the authorization request itself: the two flows must be
    // indistinguishable to it. Only the per-attempt state and PKCE challenge
    // may differ, so a login can never be rejected where registration worked.
    assert.notEqual(
      loginUrl.searchParams.get("state"),
      registerUrl.searchParams.get("state"),
    );
    assert.notEqual(
      loginUrl.searchParams.get("code_challenge"),
      registerUrl.searchParams.get("code_challenge"),
    );
    for (const url of [loginUrl, registerUrl]) {
      url.searchParams.set("state", "<state>");
      url.searchParams.set("code_challenge", "<challenge>");
    }
    assert.equal(loginUrl.toString(), registerUrl.toString());
    assert.deepEqual([...loginUrl.searchParams], [...registerUrl.searchParams]);
  } finally {
    if (saved.nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = saved.nodeEnv;
    process.env.APP_URL = saved.appUrl;
    if (saved.redirectUri === undefined)
      delete process.env.GOOGLE_OAUTH_REDIRECT_URI;
    else process.env.GOOGLE_OAUTH_REDIRECT_URI = saved.redirectUri;
  }
});

test("local development may still use the localhost OAuth callback", async () => {
  const saved = {
    nodeEnv: process.env.NODE_ENV,
    redirectUri: process.env.GOOGLE_OAUTH_REDIRECT_URI,
  };
  process.env.NODE_ENV = "development";
  process.env.GOOGLE_OAUTH_REDIRECT_URI =
    "http://localhost:3000/auth/google/callback";

  try {
    const client = createClient();
    const start = await client.request("GET", "/auth/google/login");
    assert.equal(start.status, 302);
    assert.equal(
      new URL(start.location).searchParams.get("redirect_uri"),
      "http://localhost:3000/auth/google/callback",
    );
  } finally {
    if (saved.nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = saved.nodeEnv;
    if (saved.redirectUri === undefined)
      delete process.env.GOOGLE_OAUTH_REDIRECT_URI;
    else process.env.GOOGLE_OAUTH_REDIRECT_URI = saved.redirectUri;
  }
});

test("password reset issues a single-use token and the new password works", async () => {
  await User.create({
    name: "Reset Student",
    email: "reset.student@flashfoods.test",
    passwordHash: await bcrypt.hash("oldpassword", 4),
    role: "student",
  });

  const client = createClient();
  const request = await client.request("POST", "/forgot-password", {
    email: "reset.student@flashfoods.test",
  });
  assert.equal(request.location, "/forgot-password");
  assert.equal(sentResetEmails.length, 1);

  const token = sentResetEmails[0].url.split("/reset-password/")[1];
  assert.ok(token);

  const reset = await client.request("POST", `/reset-password/${token}`, {
    password: "newpassword",
    confirmPassword: "newpassword",
  });
  assert.equal(reset.location, "/login");

  const login = await client.request("POST", "/login", {
    email: "reset.student@flashfoods.test",
    password: "newpassword",
  });
  assert.equal(login.location, "/");

  const reused = await client.request("POST", `/reset-password/${token}`, {
    password: "anotherpassword",
    confirmPassword: "anotherpassword",
  });
  assert.equal(reused.location, "/forgot-password");
});

test("logout invalidates the session", async () => {
  await User.create({
    name: "Linked Student",
    email: "linked.student@flashfoods.test",
    role: "student",
    googleId: "google-sub-linked",
  });
  nextGoogle.payload = googlePayload({ sub: "google-sub-linked" });

  const client = createClient();
  const { state } = await startGoogle(client, "login");
  await googleCallback(client, state);
  assert.ok(JSON.parse((await client.request("GET", "/")).text).user);

  const logout = await client.request("POST", "/logout", {});
  assert.equal(logout.location, "/");

  const home = await client.request("GET", "/");
  assert.equal(JSON.parse(home.text).user, null);
});

test("role guards still separate student and vendor surfaces", async () => {
  await User.create({
    name: "Linked Student",
    email: "linked.student@flashfoods.test",
    role: "student",
    googleId: "google-sub-linked",
  });
  nextGoogle.payload = googlePayload({ sub: "google-sub-linked" });

  const client = createClient();
  const { state } = await startGoogle(client, "login");
  await googleCallback(client, state);

  const vendorOnly = await client.request("GET", "/vendor-only");
  assert.equal(vendorOnly.location, "/");
  const studentOnly = await client.request("GET", "/student-only");
  assert.equal(studentOnly.status, 200);
});
