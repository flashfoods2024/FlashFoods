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
import { User } from "../../models/User.js";
import { OtpChallenge } from "../../models/OtpChallenge.js";
import { authRouter } from "../../routes/auth.js";
import { attachUser } from "../../middleware/auth.js";
import { emailTransport } from "../../utils/email.js";
import {
  formatLocalDateTime,
  formatPickupTime,
  getPickupUrgency,
} from "../../utils/time.js";

// Manual registration is a second entry point into the existing phone + email
// OTP pipeline. These tests pin the shared guarantees: no User before a verified
// code, one bcrypt hash at rest, the same caps, and a regenerated session.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");

process.env.SESSION_SECRET = "test-session-secret";
process.env.OTP_SECRET = "test-otp-secret";
process.env.APP_URL = "https://flashfoods.test";

const SESSION_COOKIE = "connect.sid";
const EMAIL = "manual.student@flashfoods.test";
const PASSWORD = "password123";
const PHONE = "9001234567";

let mongo;
let server;
let baseUrl;

const originalSendOtp = emailTransport.sendOtp;
const originalSendPasswordReset = emailTransport.sendPasswordReset;

let sentOtps;
let sentResetEmails;
let deliveryFails;

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([User.init(), OtpChallenge.init()]);

  const app = express();
  app.set("view engine", "ejs");
  app.set("views", VIEWS_DIR);
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(session({ secret: "test-secret", resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => {
    // session.regenerate() replaces the session mid-request, so the flash
    // bucket must be created on demand.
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
  await Promise.all([User.deleteMany({}), OtpChallenge.deleteMany({})]);
  sentOtps = [];
  sentResetEmails = [];
  deliveryFails = false;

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

/** Runs the two manual steps up to the emailed code. */
async function startManual(
  client,
  { email = EMAIL, password = PASSWORD, phone = PHONE } = {},
) {
  const stepOne = await client.request("POST", "/signup/manual", {
    email,
    password,
  });
  assert.equal(stepOne.location, "/signup/phone");
  const stepTwo = await client.request("POST", "/signup/manual/phone", { phone });
  return { stepOne, stepTwo };
}

async function currentChallenge() {
  return OtpChallenge.findOne({ purpose: "manual-registration" }).lean();
}

test("the signup page offers Google and the manual email/password form", async () => {
  const page = await createClient().request("GET", "/signup");

  assert.equal(page.status, 200);
  assert.match(page.text, /Continue with Google/);
  assert.match(page.text, /\/auth\/google\/register/);
  assert.match(page.text, /action="\/signup\/manual"/);
  assert.match(page.text, /name="email"/);
  assert.match(page.text, /name="password"/);
  assert.match(page.text, /id="pw-signup"/);
});

test("step 1 validates the email and password without creating anything", async () => {
  const client = createClient();

  const badEmail = await client.request("POST", "/signup/manual", {
    email: "not-an-email",
    password: PASSWORD,
  });
  assert.equal(badEmail.location, "/signup");

  const shortPassword = await client.request("POST", "/signup/manual", {
    email: EMAIL,
    password: "12345",
  });
  assert.equal(shortPassword.location, "/signup");

  assert.equal(await User.countDocuments({}), 0);
  assert.equal(await OtpChallenge.countDocuments({}), 0);
  assert.equal(sentOtps.length, 0);
});

test("an existing password account or Google-only account cannot be registered again", async () => {
  await User.create({
    name: "Existing",
    email: EMAIL,
    passwordHash: await bcrypt.hash("oldpassword", 4),
    role: "student",
  });
  await User.create({
    name: "Google Only",
    email: "google.only@flashfoods.test",
    role: "student",
    googleId: "google-sub-only",
  });

  for (const email of [EMAIL, "google.only@flashfoods.test"]) {
    const client = createClient();
    const res = await client.request("POST", "/signup/manual", {
      email: email.toUpperCase(),
      password: PASSWORD,
    });

    assert.equal(res.location, "/login");
    assert.equal(await User.countDocuments({ email: email.toLowerCase() }), 1);
  }

  assert.equal(await OtpChallenge.countDocuments({}), 0);
});

test("step 2 issues one manual challenge holding only a bcrypt hash", async () => {
  const client = createClient();
  const { stepTwo } = await startManual(client);

  assert.equal(stepTwo.location, "/signup/verify");
  assert.equal(sentOtps.length, 1);
  assert.equal(sentOtps[0].email, EMAIL);

  const challenge = await currentChallenge();
  assert.ok(challenge);
  assert.equal(challenge.purpose, "manual-registration");
  assert.equal(challenge.email, EMAIL);
  assert.equal(challenge.googleId, undefined);
  assert.equal(challenge.phone, PHONE);
  assert.equal(challenge.name, "manual.student");
  assert.equal(challenge.consumedAt, null);
  assert.match(challenge.otpHash, /^[a-f0-9]{64}$/);
  assert.notEqual(challenge.otpHash, sentOtps[0].otp);
  assert.ok(await bcrypt.compare(PASSWORD, challenge.passwordHash));
  assert.ok(!JSON.stringify(challenge).includes(PASSWORD));

  // No account exists until the code is verified.
  assert.equal(await User.countDocuments({}), 0);
});

test("an invalid mobile number sends no code and creates no challenge", async () => {
  const client = createClient();
  await client.request("POST", "/signup/manual", {
    email: EMAIL,
    password: PASSWORD,
  });

  const res = await client.request("POST", "/signup/manual/phone", {
    phone: "12345",
  });

  assert.equal(res.location, "/signup/phone");
  assert.equal(sentOtps.length, 0);
  assert.equal(await OtpChallenge.countDocuments({}), 0);
});

test("a failed delivery leaves no usable challenge", async () => {
  deliveryFails = true;
  const client = createClient();
  await startManual(client);

  assert.equal(await OtpChallenge.countDocuments({}), 0);
  assert.equal(await User.countDocuments({}), 0);
});

test("verifying the code creates exactly one student that can log in", async () => {
  const client = createClient();
  await startManual(client);
  const code = sentOtps[0].otp;
  const registrationCookie = client.cookie;

  const verify = await client.request("POST", "/signup/manual/verify", {
    otp: code,
    role: "admin",
    email: "injected@flashfoods.test",
    name: "Injected Name",
    googleId: "injected-google-sub",
  });

  assert.equal(verify.status, 302);
  assert.equal(verify.location, "/");
  assert.notEqual(client.cookie, registrationCookie);

  const user = await User.findOne({ email: EMAIL });
  assert.equal(await User.countDocuments({}), 1);
  assert.equal(user.role, "student");
  assert.equal(user.name, "manual.student");
  assert.equal(user.phone, PHONE);
  assert.equal(user.googleId, undefined);
  assert.ok(await bcrypt.compare(PASSWORD, user.passwordHash));
  assert.equal(await User.countDocuments({ email: "injected@flashfoods.test" }), 0);

  // The temporary registration state is gone.
  const verifyPage = await client.request("GET", "/signup/verify");
  assert.equal(verifyPage.location, "/signup");

  // The exact password chosen at signup works immediately.
  const loginClient = createClient();
  const bad = await loginClient.request("POST", "/login", {
    email: EMAIL,
    password: "wrongpassword",
  });
  assert.equal(bad.location, "/login");

  const login = await loginClient.request("POST", "/login", {
    email: EMAIL.toUpperCase(),
    password: PASSWORD,
  });
  assert.equal(login.location, "/");
  assert.equal(
    JSON.parse((await loginClient.request("GET", "/")).text).user.id,
    String(user._id),
  );
});

test("an incorrect code creates no account and the correct code still works", async () => {
  const client = createClient();
  await startManual(client);
  const code = sentOtps[0].otp;
  const wrongCode = code === "000000" ? "111111" : "000000";

  const wrong = await client.request("POST", "/signup/manual/verify", {
    otp: wrongCode,
  });
  assert.equal(wrong.location, "/signup/verify");
  assert.equal(await User.countDocuments({}), 0);
  assert.equal((await currentChallenge()).attempts, 1);

  const right = await client.request("POST", "/signup/manual/verify", { otp: code });
  assert.equal(right.location, "/");
  assert.equal(await User.countDocuments({}), 1);
});

test("an expired code cannot be used", async () => {
  const client = createClient();
  await startManual(client);

  await OtpChallenge.updateOne(
    { purpose: "manual-registration" },
    { $set: { expiresAt: new Date(Date.now() - 1000) } },
  );

  const res = await client.request("POST", "/signup/manual/verify", {
    otp: sentOtps[0].otp,
  });

  assert.equal(res.location, "/signup/phone");
  assert.equal(await User.countDocuments({}), 0);
});

test("a consumed code cannot be replayed", async () => {
  const client = createClient();
  await startManual(client);

  const first = await client.request("POST", "/signup/manual/verify", {
    otp: sentOtps[0].otp,
  });
  assert.equal(first.location, "/");

  const replayClient = createClient();
  replayClient.cookie = client.cookie;
  const replay = await replayClient.request("POST", "/signup/manual/verify", {
    otp: sentOtps[0].otp,
  });

  assert.equal(replay.location, "/signup");
  assert.equal(await User.countDocuments({}), 1);
});

test("the pre-registration cookie cannot create a second account", async () => {
  const client = createClient();
  await startManual(client);
  const code = sentOtps[0].otp;
  const registrationCookie = client.cookie;

  await client.request("POST", "/signup/manual/verify", { otp: code });
  assert.equal(await User.countDocuments({}), 1);

  const replayClient = createClient();
  replayClient.cookie = registrationCookie;
  const replay = await replayClient.request("POST", "/signup/manual/verify", {
    otp: code,
  });

  assert.equal(replay.location, "/signup");
  assert.equal(await User.countDocuments({}), 1);
});

test("verification attempts are capped", async () => {
  const client = createClient();
  await startManual(client);
  const code = sentOtps[0].otp;
  const wrongCode = code === "000000" ? "111111" : "000000";

  for (let i = 0; i < 5; i += 1) {
    await client.request("POST", "/signup/manual/verify", { otp: wrongCode });
  }

  const res = await client.request("POST", "/signup/manual/verify", { otp: code });

  assert.equal(res.location, "/signup/phone");
  assert.equal(await User.countDocuments({}), 0);
  assert.equal((await currentChallenge()).attempts, 5);
});

test("resend respects the cooldown and a new code invalidates the old one", async () => {
  const client = createClient();
  await startManual(client);
  const firstCode = sentOtps[0].otp;

  const blocked = await client.request("POST", "/signup/manual/resend", {});
  assert.equal(blocked.location, "/signup/verify");
  assert.equal(sentOtps.length, 1);

  await OtpChallenge.updateOne(
    { purpose: "manual-registration" },
    { $set: { lastSentAt: new Date(Date.now() - 61 * 1000) } },
  );

  const resent = await client.request("POST", "/signup/manual/resend", {});
  assert.equal(resent.location, "/signup/verify");
  assert.equal(sentOtps.length, 2);
  const secondCode = sentOtps[1].otp;

  if (firstCode !== secondCode) {
    const stale = await client.request("POST", "/signup/manual/verify", {
      otp: firstCode,
    });
    assert.equal(stale.location, "/signup/verify");
  }

  const fresh = await client.request("POST", "/signup/manual/verify", {
    otp: secondCode,
  });
  assert.equal(fresh.location, "/");
  assert.equal(await User.countDocuments({}), 1);
});

test("an account created after the challenge cannot be duplicated by verification", async () => {
  const client = createClient();
  await startManual(client);

  await User.create({
    name: "Racer",
    email: EMAIL,
    passwordHash: await bcrypt.hash("racerpassword", 4),
    role: "student",
  });

  const res = await client.request("POST", "/signup/manual/verify", {
    otp: sentOtps[0].otp,
  });

  assert.equal(res.location, "/login");
  assert.equal(await User.countDocuments({}), 1);
  assert.equal(await User.countDocuments({ email: EMAIL }), 1);
});

test("cancelling clears the pending challenge and state", async () => {
  const client = createClient();
  await startManual(client);
  assert.ok(await currentChallenge());

  const cancel = await client.request("POST", "/signup/manual/cancel", {});
  assert.equal(cancel.location, "/signup");
  assert.equal(await OtpChallenge.countDocuments({}), 0);

  const verifyPage = await client.request("GET", "/signup/verify");
  assert.equal(verifyPage.location, "/signup");
  const phonePage = await client.request("GET", "/signup/phone");
  assert.equal(phonePage.location, "/signup");
  assert.equal(await User.countDocuments({}), 0);
});

test("the phone and verify screens refuse a flow that was never started", async () => {
  const client = createClient();

  assert.equal((await client.request("GET", "/signup/phone")).location, "/signup");
  assert.equal((await client.request("GET", "/signup/verify")).location, "/signup");
  assert.equal(
    (await client.request("POST", "/signup/manual/phone", { phone: PHONE })).location,
    "/signup",
  );
  assert.equal(
    (await client.request("POST", "/signup/manual/verify", { otp: "123456" })).location,
    "/signup",
  );

  assert.equal(await User.countDocuments({}), 0);
  assert.equal(await OtpChallenge.countDocuments({}), 0);
});

test("password reset can still set a password on an existing Google-only account", async () => {
  await User.create({
    name: "Google Only",
    email: "google.only@flashfoods.test",
    role: "student",
    googleId: "google-sub-only",
  });

  const client = createClient();
  await client.request("POST", "/forgot-password", {
    email: "google.only@flashfoods.test",
  });
  assert.equal(sentResetEmails.length, 1);

  const token = sentResetEmails[0].url.split("/reset-password/")[1];
  const reset = await client.request("POST", `/reset-password/${token}`, {
    password: "newpassword",
    confirmPassword: "newpassword",
  });
  assert.equal(reset.location, "/login");

  const login = await client.request("POST", "/login", {
    email: "google.only@flashfoods.test",
    password: "newpassword",
  });
  assert.equal(login.location, "/");

  const user = await User.findOne({ email: "google.only@flashfoods.test" });
  assert.equal(user.googleId, "google-sub-only");
  assert.ok(await bcrypt.compare("newpassword", user.passwordHash));
});
