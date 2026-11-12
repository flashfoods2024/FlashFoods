import crypto from "crypto";
import express from "express";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { User } from "../models/User.js";
import {
  MANUAL_REGISTRATION_PURPOSE,
  OtpChallenge,
  REGISTRATION_PURPOSE,
} from "../models/OtpChallenge.js";
import { requireDb } from "../middleware/requireDb.js";
import { emailTransport } from "../utils/email.js";
import { validateIndianPhone } from "../utils/phone.js";
import { generateOtp } from "../utils/otp.js";
import { signaturesMatch } from "../utils/signature.js";
import {
  GoogleAuthError,
  buildGoogleAuthorizationUrl,
  codeChallengeFor,
  createCodeVerifier,
  createOAuthState,
  exchangeGoogleCodeForIdentity,
  googleAuthConfig,
  googleRedirectUriProblem,
  oauthStatesMatch,
  resolveGoogleRedirectUri,
} from "../utils/google-auth.js";

export const authRouter = express.Router();

// ---------------------------------------------------------------------------
// Google sign-in / student registration (Google or email + password)
// ---------------------------------------------------------------------------
const OAUTH_INTENT_LOGIN = "login";
const OAUTH_INTENT_REGISTER = "register";
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const REGISTRATION_STATE_TTL_MS = 30 * 60 * 1000;
const REGISTRATION_OTP_TTL_MS = 10 * 60 * 1000;
const MANUAL_PASSWORD_MIN_LENGTH = 6;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const REGISTRATION_OTP_MAX_ATTEMPTS = 5;
const REGISTRATION_OTP_MAX_SENDS = 5;
const REGISTRATION_OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const REGISTRATION_OTP_PATTERN = /^\d{6}$/;

const GENERIC_GOOGLE_ERROR =
  "We could not verify your Google account. Please try again.";
const GENERIC_ERROR = "Something went wrong. Please try again.";

// Both credentials converge on the same challenge, code screens and account
// creation; only the purpose, session slot and form endpoints differ.
const REGISTRATION_FLOWS = {
  google: {
    purpose: REGISTRATION_PURPOSE,
    sessionKey: "googleRegistration",
    phoneAction: "/signup/google/phone",
    verifyAction: "/signup/google/verify",
    resendAction: "/signup/google/resend",
    cancelAction: "/signup/google/cancel",
  },
  manual: {
    purpose: MANUAL_REGISTRATION_PURPOSE,
    sessionKey: "manualRegistration",
    phoneAction: "/signup/manual/phone",
    verifyAction: "/signup/manual/verify",
    resendAction: "/signup/manual/resend",
    cancelAction: "/signup/manual/cancel",
  },
};

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

/**
 * A 6-digit code has only 1e6 possibilities, so a plain hash would be
 * reversible from a database dump. The keyed hash (server secret + purpose +
 * email) makes the stored value useless without the running application.
 */
function registrationOtpHash(purpose, email, otp) {
  const secret =
    process.env.OTP_SECRET || process.env.SESSION_SECRET || "dev-otp-secret";
  return crypto
    .createHmac("sha256", secret)
    .update(`${purpose}:${normalizeEmail(email)}:${String(otp)}`)
    .digest("hex");
}

function clearRegistrationState(req) {
  if (!req.session) return;
  delete req.session.googleRegistration;
  delete req.session.manualRegistration;
  delete req.session.otpChallengeId;
}

/** Returns the pending registration for one flow, expiring stale state. */
function readRegistrationState(req, flowName) {
  const flow = REGISTRATION_FLOWS[flowName];
  const pending = req.session?.[flow.sessionKey];
  if (!pending || !pending.email) return null;
  if (flowName === "google" && !pending.googleId) return null;
  if (
    !pending.startedAt ||
    Date.now() - Number(pending.startedAt) > REGISTRATION_STATE_TTL_MS
  ) {
    clearRegistrationState(req);
    return null;
  }
  return pending;
}

/** Which flow started the current registration, if any. */
function activeRegistrationFlow(req) {
  if (readRegistrationState(req, "google")) return "google";
  if (readRegistrationState(req, "manual")) return "manual";
  return null;
}

/**
 * Anti-fixation: mint a fresh session id before the user becomes authenticated.
 * Regeneration also discards every temporary OAuth/registration value.
 */
async function establishStudentSession(
  req,
  res,
  user,
  successMessage = "Logged in.",
) {
  if (!user || user.role !== "student" || user.isActive === false) {
    req.flash("error", "This account cannot sign in here.");
    return res.redirect("/login");
  }

  const regenError = await new Promise((resolve) =>
    req.session.regenerate((err) => resolve(err)),
  );
  if (regenError) {
    req.flash("error", "Could not start a secure session. Please try again.");
    return res.redirect("/login");
  }

  req.session.userId = String(user._id);
  req.flash("success", successMessage);
  return res.redirect("/");
}

/**
 * Issues (or replaces) the single live registration code for an email.
 * The cooldown and send cap are part of the atomic update filter, so two
 * concurrent requests cannot both issue a valid code.
 */
async function issueRegistrationOtp({
  purpose,
  email,
  googleId,
  passwordHash,
  name,
  phone,
}) {
  const pendingEmail = normalizeEmail(email);
  const now = new Date();
  const cutoff = new Date(now.getTime() - REGISTRATION_OTP_RESEND_COOLDOWN_MS);
  const code = generateOtp();
  // Each purpose carries only its own identity material: a verified Google
  // subject or a pending bcrypt hash.
  const identity =
    purpose === REGISTRATION_PURPOSE ? { googleId } : { passwordHash };
  const fields = {
    ...identity,
    name,
    phone,
    otpHash: registrationOtpHash(purpose, pendingEmail, code),
    attempts: 0,
    consumedAt: null,
    lastSentAt: now,
    expiresAt: new Date(now.getTime() + REGISTRATION_OTP_TTL_MS),
  };

  const current = await OtpChallenge.findOne({
    purpose,
    email: pendingEmail,
  }).lean();

  if (current) {
    const expiresAt = new Date(current.expiresAt || 0).getTime();
    const expired = expiresAt <= now.getTime();

    if (!expired && current.sendCount >= REGISTRATION_OTP_MAX_SENDS) {
      return {
        ok: false,
        reason: "too_many_sends",
        challengeId: String(current._id),
      };
    }

    const filter = { _id: current._id };
    const update = { $set: { purpose, ...fields } };
    if (expired) {
      update.$set.sendCount = 1;
    } else {
      filter.lastSentAt = { $lte: cutoff };
      filter.sendCount = { $lt: REGISTRATION_OTP_MAX_SENDS };
      update.$inc = { sendCount: 1 };
    }

    const challenge = await OtpChallenge.findOneAndUpdate(filter, update, {
      new: true,
    });
    if (challenge) return { ok: true, challenge, code };

    const latest = await OtpChallenge.findById(current._id).lean();
    if (!latest) {
      return { ok: false, reason: "cooldown", retryAfterSeconds: 1 };
    }
    const lastSentAt = new Date(latest.lastSentAt || now).getTime();
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil(
        (REGISTRATION_OTP_RESEND_COOLDOWN_MS - (now.getTime() - lastSentAt)) /
          1000,
      ),
    );
    return {
      ok: false,
      reason: "cooldown",
      retryAfterSeconds,
      challengeId: String(latest._id),
    };
  }

  try {
    const challenge = await OtpChallenge.create({
      purpose,
      email: pendingEmail,
      ...fields,
      sendCount: 1,
    });
    return { ok: true, challenge, code };
  } catch (err) {
    if (err?.code === 11000) {
      // A concurrent request created the challenge first; exactly one code is
      // live, so the caller is told to wait instead of issuing another.
      return {
        ok: false,
        reason: "cooldown",
        retryAfterSeconds: Math.ceil(REGISTRATION_OTP_RESEND_COOLDOWN_MS / 1000),
      };
    }
    throw err;
  }
}

/**
 * Consumes one verification attempt and, on a match, atomically marks the
 * challenge used so the same code can never be replayed.
 */
async function verifyRegistrationCode({ purpose, challengeId, email, code }) {
  const pendingEmail = normalizeEmail(email);
  const now = new Date();

  const challenge = await OtpChallenge.findOneAndUpdate(
    {
      _id: challengeId,
      purpose,
      email: pendingEmail,
      consumedAt: null,
      expiresAt: { $gt: now },
      attempts: { $lt: REGISTRATION_OTP_MAX_ATTEMPTS },
    },
    { $inc: { attempts: 1 } },
    { new: true },
  ).lean();

  if (!challenge) {
    const latest = await OtpChallenge.findById(challengeId).lean();
    if (!latest) return { ok: false, reason: "expired" };
    if (latest.consumedAt) return { ok: false, reason: "used" };
    if (new Date(latest.expiresAt || 0).getTime() <= now.getTime()) {
      return { ok: false, reason: "expired" };
    }
    return { ok: false, reason: "too_many_attempts" };
  }

  if (
    !signaturesMatch(
      challenge.otpHash,
      registrationOtpHash(purpose, pendingEmail, code),
    )
  ) {
    return {
      ok: false,
      reason: "incorrect",
      attemptsLeft: Math.max(
        0,
        REGISTRATION_OTP_MAX_ATTEMPTS - challenge.attempts,
      ),
    };
  }

  const consumed = await OtpChallenge.findOneAndUpdate(
    { _id: challengeId, consumedAt: null },
    { $set: { consumedAt: now } },
    { new: true },
  ).lean();
  if (!consumed) return { ok: false, reason: "used" };

  return { ok: true, challenge: consumed };
}

/**
 * Google login: authenticate an existing account only. A first Google sign-in
 * for an existing password student links the verified Google subject and
 * changes nothing else on the account.
 */
async function handleGoogleLogin(identity, req, res) {
  const email = normalizeEmail(identity.email);

  let user = await User.findOne({ googleId: identity.googleId });
  if (user) {
    if (user.role !== "student") {
      req.flash(
        "error",
        "This account must be signed in with its email and password.",
      );
      return res.redirect("/login");
    }
    if (user.isActive === false) {
      req.flash("error", "This account has been disabled.");
      return res.redirect("/login");
    }
    return establishStudentSession(req, res, user);
  }

  user = await User.findOne({ email });
  if (!user) {
    // Account creation belongs to the registration flow, never to login.
    req.flash(
      "error",
      "No account was found for this Google account. Please create an account first.",
    );
    return res.redirect("/login");
  }
  if (user.role !== "student") {
    req.flash(
      "error",
      "This account must be signed in with its email and password.",
    );
    return res.redirect("/login");
  }
  if (user.isActive === false) {
    req.flash("error", "This account has been disabled.");
    return res.redirect("/login");
  }
  if (user.googleId && user.googleId !== identity.googleId) {
    req.flash(
      "error",
      "This account is already linked to a different Google account. Please sign in with your email and password.",
    );
    return res.redirect("/login");
  }
  if (user.googleId === identity.googleId) {
    return establishStudentSession(req, res, user);
  }

  // First Google sign-in for this account: link the verified subject with an
  // atomic conditional update so a concurrent link can never be overwritten.
  let linked;
  try {
    linked = await User.findOneAndUpdate(
      {
        _id: user._id,
        role: "student",
        $or: [{ googleId: { $exists: false } }, { googleId: null }, { googleId: "" }],
      },
      { $set: { googleId: identity.googleId } },
      { new: true },
    );
  } catch (err) {
    if (err?.code === 11000) {
      req.flash(
        "error",
        "This Google account is already linked to another Flash Foods account. Please sign in with your email and password.",
      );
      return res.redirect("/login");
    }
    throw err;
  }

  if (!linked) {
    const fresh = await User.findById(user._id).lean();
    if (
      fresh &&
      fresh.role === "student" &&
      fresh.isActive !== false &&
      fresh.googleId === identity.googleId
    ) {
      // A concurrent request linked the same identity: idempotent success.
      return establishStudentSession(req, res, fresh);
    }
    req.flash(
      "error",
      "This account is already linked to a different Google account. Please sign in with your email and password.",
    );
    return res.redirect("/login");
  }

  return establishStudentSession(req, res, linked);
}

/** Google registration: the verified identity starts the phone + OTP steps. */
async function handleGoogleRegistration(identity, req, res) {
  const email = normalizeEmail(identity.email);

  const existing = await User.findOne({
    $or: [{ googleId: identity.googleId }, { email }],
  })
    .select("_id")
    .lean();

  if (existing) {
    req.flash(
      "error",
      "An account with this email already exists. Please log in with your existing account.",
    );
    return res.redirect("/login");
  }

  req.session.googleRegistration = {
    googleId: identity.googleId,
    email,
    name: identity.name || email.split("@")[0],
    startedAt: Date.now(),
  };
  delete req.session.otpChallengeId;

  return res.redirect("/signup/phone");
}

function beginGoogleFlow(intent) {
  return (req, res) => {
    const config = googleAuthConfig();
    const redirectUri = resolveGoogleRedirectUri(req);
    const redirectProblem = googleRedirectUriProblem(redirectUri);
    const failureRedirect =
      intent === OAUTH_INTENT_REGISTER ? "/signup" : "/login";

    if (!config.configured || !redirectUri || redirectProblem) {
      if (redirectProblem && config.configured) {
        // A deployed process pointed at a foreign callback (for example a
        // developer's localhost) would send every user into a handshake that
        // cannot complete. Refuse it and leave an actionable server log; the
        // URL itself is configuration, never a secret.
        console.error(
          `[auth] Google OAuth redirect URI rejected (${redirectProblem}); it must be the https origin of APP_URL.`,
        );
      }
      req.flash(
        "error",
        "Google sign-in is not configured for this deployment.",
      );
      return res.redirect(failureRedirect);
    }

    const state = createOAuthState();
    const codeVerifier = createCodeVerifier();
    req.session.googleOAuth = {
      state,
      codeVerifier,
      intent,
      redirectUri,
      createdAt: Date.now(),
    };

    return res.redirect(
      buildGoogleAuthorizationUrl({
        clientId: config.clientId,
        redirectUri,
        state,
        codeChallenge: codeChallengeFor(codeVerifier),
      }),
    );
  };
}

// ---------------------------------------------------------------------------
// Student registration: Google or manual email/password
// ---------------------------------------------------------------------------

authRouter.get("/signup", (req, res) => {
  return res.render("auth/signup", { pageTitle: "Sign Up" });
});

// Manual step 1: validate the address/password and keep only a bcrypt hash in
// the session. No User exists yet; the phone + code steps still follow.
authRouter.post("/signup/manual", requireDb, async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const password = String(req.body?.password || "");

    if (!EMAIL_PATTERN.test(email)) {
      req.flash("error", "Enter a valid email address.");
      return res.redirect("/signup");
    }
    if (password.length < MANUAL_PASSWORD_MIN_LENGTH) {
      req.flash(
        "error",
        `Password must be at least ${MANUAL_PASSWORD_MIN_LENGTH} characters.`,
      );
      return res.redirect("/signup");
    }

    const existing = await User.findOne({ email }).select("_id").lean();
    if (existing) {
      req.flash(
        "error",
        "An account with this email already exists. Please log in with your existing account.",
      );
      return res.redirect("/login");
    }

    const passwordHash = await bcrypt.hash(password, 10);
    clearRegistrationState(req);
    req.session.manualRegistration = {
      email,
      // Manual signup collects no name; the account starts with the email
      // local part, exactly like a Google identity without a display name.
      name: email.split("@")[0],
      passwordHash,
      startedAt: Date.now(),
    };
    return res.redirect("/signup/phone");
  } catch (err) {
    console.error("[auth] Manual signup start failed:", err?.message || err);
    req.flash("error", GENERIC_ERROR);
    return res.redirect("/signup");
  }
});

authRouter.get("/signup/phone", (req, res) => {
  const flowName = activeRegistrationFlow(req);
  const pending = flowName ? readRegistrationState(req, flowName) : null;
  if (!flowName || !pending) {
    req.flash("error", "Please start your account creation again.");
    return res.redirect("/signup");
  }
  return res.render("auth/signup-phone", {
    pageTitle: "Create Account",
    verifiedEmail: pending.email,
    mode: flowName,
  });
});

/**
 * Phone step shared by both flows: validate the number, refuse an account that
 * appeared meanwhile, then issue the single live code for this purpose.
 */
function registrationPhoneHandler(flowName) {
  const flow = REGISTRATION_FLOWS[flowName];

  return async (req, res) => {
    try {
      const pending = readRegistrationState(req, flowName);
      if (!pending) {
        req.flash("error", "Please start your account creation again.");
        return res.redirect("/signup");
      }

      const phone = validateIndianPhone(req.body?.phone);
      if (!phone) {
        req.flash("error", "Enter a valid 10-digit Indian mobile number.");
        return res.redirect("/signup/phone");
      }

      const existing = await User.findOne({
        $or:
          flowName === "google"
            ? [{ email: pending.email }, { googleId: pending.googleId }]
            : [{ email: pending.email }],
      })
        .select("_id")
        .lean();
      if (existing) {
        clearRegistrationState(req);
        req.flash(
          "error",
          "An account with this email already exists. Please log in with your existing account.",
        );
        return res.redirect("/login");
      }

      const issued = await issueRegistrationOtp({
        purpose: flow.purpose,
        email: pending.email,
        googleId: pending.googleId,
        passwordHash: pending.passwordHash,
        name: pending.name,
        phone,
      });

      if (!issued.ok) {
        const message =
          issued.reason === "too_many_sends"
            ? "Too many verification codes were requested. Please wait a few minutes and try again."
            : `Please wait ${issued.retryAfterSeconds} seconds before requesting another code.`;
        req.flash("error", message);
        return res.redirect(
          issued.challengeId ? "/signup/verify" : "/signup/phone",
        );
      }

      // The code leaves the server only inside this delivery call.
      const delivered = await emailTransport.sendOtp(
        pending.email,
        issued.code,
      );
      if (!delivered) {
        await OtpChallenge.deleteOne({ _id: issued.challenge._id });
        req.flash(
          "error",
          "We could not send the verification email. Please try again in a moment.",
        );
        return res.redirect("/signup/phone");
      }

      req.session.otpChallengeId = String(issued.challenge._id);
      req.session[flow.sessionKey] = { ...pending, phone };
      req.flash("success", `We sent a 6-digit code to ${pending.email}.`);
      return res.redirect("/signup/verify");
    } catch (err) {
      console.error(
        "[auth] Registration code request failed:",
        err?.message || err,
      );
      req.flash("error", GENERIC_ERROR);
      return res.redirect("/signup/phone");
    }
  };
}

authRouter.post(
  "/signup/google/phone",
  requireDb,
  registrationPhoneHandler("google"),
);
authRouter.post(
  "/signup/manual/phone",
  requireDb,
  registrationPhoneHandler("manual"),
);

authRouter.get("/signup/verify", async (req, res) => {
  try {
    const flowName = activeRegistrationFlow(req);
    const pending = flowName ? readRegistrationState(req, flowName) : null;
    if (!flowName || !pending) {
      req.flash("error", "Please start your account creation again.");
      return res.redirect("/signup");
    }

    const challengeId = req.session?.otpChallengeId;
    if (!challengeId || !mongoose.isValidObjectId(challengeId)) {
      return res.redirect("/signup/phone");
    }

    let resendWaitSeconds = 0;
    const challenge = await OtpChallenge.findById(challengeId)
      .select("lastSentAt")
      .lean();
    if (challenge?.lastSentAt) {
      const elapsed = Date.now() - new Date(challenge.lastSentAt).getTime();
      resendWaitSeconds = Math.max(
        0,
        Math.ceil((REGISTRATION_OTP_RESEND_COOLDOWN_MS - elapsed) / 1000),
      );
    }

    return res.render("auth/signup-verify", {
      pageTitle: "Verify Email",
      verifiedEmail: pending.email,
      resendWaitSeconds,
      maxAttempts: REGISTRATION_OTP_MAX_ATTEMPTS,
      mode: flowName,
    });
  } catch (err) {
    console.error("[auth] Verification page failed:", err?.message || err);
    req.flash("error", GENERIC_ERROR);
    return res.redirect("/signup/phone");
  }
});

/**
 * Verification step shared by both flows: one atomic code consumption, one
 * account created from the verified challenge, one regenerated session.
 */
function registrationVerifyHandler(flowName) {
  const flow = REGISTRATION_FLOWS[flowName];

  return async (req, res) => {
    try {
      const pending = readRegistrationState(req, flowName);
      const challengeId = req.session?.otpChallengeId;

      if (!pending || !pending.phone) {
        req.flash("error", "Please start your account creation again.");
        return res.redirect("/signup");
      }
      if (!challengeId || !mongoose.isValidObjectId(challengeId)) {
        req.flash(
          "error",
          "Your verification code expired. Please request a new one.",
        );
        return res.redirect("/signup/phone");
      }

      const code = String(req.body?.otp || "").replace(/\s+/g, "");
      if (!REGISTRATION_OTP_PATTERN.test(code)) {
        req.flash("error", "Enter the 6-digit code we emailed you.");
        return res.redirect("/signup/verify");
      }

      const result = await verifyRegistrationCode({
        purpose: flow.purpose,
        challengeId,
        email: pending.email,
        code,
      });

      if (!result.ok) {
        if (result.reason === "used") {
          clearRegistrationState(req);
          req.flash(
            "error",
            "This code has already been used. Please start again.",
          );
          return res.redirect("/signup");
        }
        if (result.reason === "expired") {
          req.flash(
            "error",
            "Your verification code expired. Please request a new one.",
          );
          return res.redirect("/signup/phone");
        }
        if (result.reason === "too_many_attempts") {
          req.flash(
            "error",
            "Too many incorrect attempts. Please request a new code.",
          );
          return res.redirect("/signup/phone");
        }
        req.flash(
          "error",
          `Incorrect code. ${result.attemptsLeft} attempt(s) left.`,
        );
        return res.redirect("/signup/verify");
      }

      // A concurrent signup may have claimed the address after the code was
      // issued; re-check before creation and still rely on the unique index.
      const email = normalizeEmail(result.challenge.email);
      const existing = await User.findOne({ email }).select("_id").lean();
      if (existing) {
        clearRegistrationState(req);
        req.flash(
          "error",
          "An account with this email already exists. Please log in with your existing account.",
        );
        return res.redirect("/login");
      }

      // The account is built only from the verified challenge and a literal
      // server-side role; no client field can influence identity or role.
      if (
        (flowName === "google" && !result.challenge.googleId) ||
        (flowName === "manual" && !result.challenge.passwordHash)
      ) {
        req.flash("error", GENERIC_ERROR);
        return res.redirect("/signup");
      }

      let user;
      try {
        user = await User.create({
          name: result.challenge.name,
          email,
          phone: result.challenge.phone,
          role: "student",
          ...(flowName === "google"
            ? { googleId: String(result.challenge.googleId) }
            : { passwordHash: result.challenge.passwordHash }),
        });
      } catch (err) {
        if (err?.code === 11000) {
          clearRegistrationState(req);
          req.flash(
            "error",
            "An account with this email already exists. Please log in with your existing account.",
          );
          return res.redirect("/login");
        }
        throw err;
      }

      return await establishStudentSession(
        req,
        res,
        user,
        "Welcome to Flash Foods! Your account is ready.",
      );
    } catch (err) {
      console.error(
        "[auth] Registration verification failed:",
        err?.message || err,
      );
      req.flash("error", GENERIC_ERROR);
      return res.redirect("/signup/verify");
    }
  };
}

authRouter.post(
  "/signup/google/verify",
  requireDb,
  registrationVerifyHandler("google"),
);
authRouter.post(
  "/signup/manual/verify",
  requireDb,
  registrationVerifyHandler("manual"),
);

function registrationResendHandler(flowName) {
  const flow = REGISTRATION_FLOWS[flowName];

  return async (req, res) => {
    try {
      const pending = readRegistrationState(req, flowName);
      if (!pending || !pending.phone) {
        req.flash("error", "Please enter your mobile number again to continue.");
        return res.redirect(pending ? "/signup/phone" : "/signup");
      }

      const issued = await issueRegistrationOtp({
        purpose: flow.purpose,
        email: pending.email,
        googleId: pending.googleId,
        passwordHash: pending.passwordHash,
        name: pending.name,
        phone: pending.phone,
      });

      if (!issued.ok) {
        const message =
          issued.reason === "too_many_sends"
            ? "Too many verification codes were requested. Please wait a few minutes and try again."
            : `Please wait ${issued.retryAfterSeconds} seconds before requesting another code.`;
        req.flash("error", message);
        return res.redirect("/signup/verify");
      }

      const delivered = await emailTransport.sendOtp(pending.email, issued.code);
      if (!delivered) {
        await OtpChallenge.deleteOne({ _id: issued.challenge._id });
        req.flash(
          "error",
          "We could not send the verification email. Please try again in a moment.",
        );
        return res.redirect("/signup/phone");
      }

      req.session.otpChallengeId = String(issued.challenge._id);
      req.flash("success", `We sent a new code to ${pending.email}.`);
      return res.redirect("/signup/verify");
    } catch (err) {
      console.error("[auth] Resend failed:", err?.message || err);
      req.flash("error", GENERIC_ERROR);
      return res.redirect("/signup/verify");
    }
  };
}

authRouter.post(
  "/signup/google/resend",
  requireDb,
  registrationResendHandler("google"),
);
authRouter.post(
  "/signup/manual/resend",
  requireDb,
  registrationResendHandler("manual"),
);

function registrationCancelHandler() {
  return async (req, res) => {
    const challengeId = req.session?.otpChallengeId;
    clearRegistrationState(req);
    try {
      if (challengeId && mongoose.isValidObjectId(challengeId)) {
        await OtpChallenge.deleteOne({ _id: challengeId, consumedAt: null });
      }
    } catch (err) {
      console.error("[auth] Cancel cleanup failed:", err?.message || err);
    }
    req.flash("success", "Account creation cancelled.");
    return res.redirect("/signup");
  };
}

authRouter.post("/signup/google/cancel", registrationCancelHandler());
authRouter.post("/signup/manual/cancel", registrationCancelHandler());

// ---------------------------------------------------------------------------
// Google login
// ---------------------------------------------------------------------------

authRouter.get("/auth/google/login", beginGoogleFlow(OAUTH_INTENT_LOGIN));
authRouter.get(
  "/auth/google/register",
  beginGoogleFlow(OAUTH_INTENT_REGISTER),
);

authRouter.get("/auth/google/callback", requireDb, async (req, res) => {
  const pending = req.session?.googleOAuth;
  const intent =
    pending?.intent === OAUTH_INTENT_REGISTER
      ? OAUTH_INTENT_REGISTER
      : OAUTH_INTENT_LOGIN;
  const failureRedirect =
    intent === OAUTH_INTENT_REGISTER ? "/signup" : "/login";

  // One-shot: this state can never be replayed, whatever the outcome.
  if (req.session) delete req.session.googleOAuth;

  if (!pending) {
    req.flash("error", "Your Google sign-in request expired. Please try again.");
    return res.redirect(failureRedirect);
  }
  if (
    !pending.createdAt ||
    Date.now() - Number(pending.createdAt) > OAUTH_STATE_TTL_MS
  ) {
    req.flash("error", "Your Google sign-in request expired. Please try again.");
    return res.redirect(failureRedirect);
  }
  if (!oauthStatesMatch(pending.state, String(req.query.state || ""))) {
    req.flash("error", "Your Google sign-in request could not be verified. Please try again.");
    return res.redirect(failureRedirect);
  }
  if (req.query.error) {
    req.flash("error", "Google sign-in was cancelled.");
    return res.redirect(failureRedirect);
  }

  const code = String(req.query.code || "");
  if (!code) {
    req.flash("error", "Google did not return a sign-in code.");
    return res.redirect(failureRedirect);
  }

  let identity;
  try {
    identity = await exchangeGoogleCodeForIdentity({
      code,
      codeVerifier: pending.codeVerifier,
      redirectUri: pending.redirectUri || resolveGoogleRedirectUri(req),
    });
  } catch (err) {
    // Never log the code, tokens or a provider message (it can echo them).
    console.error(
      "[auth] Google sign-in failed:",
      err instanceof GoogleAuthError ? err.code : "unexpected_error",
    );
    req.flash(
      "error",
      err instanceof GoogleAuthError && err.code === "email_not_verified"
        ? "Your Google email address is not verified, so it cannot be used to sign in."
        : GENERIC_GOOGLE_ERROR,
    );
    return res.redirect(failureRedirect);
  }

  try {
    if (intent === OAUTH_INTENT_REGISTER) {
      return await handleGoogleRegistration(identity, req, res);
    }
    return await handleGoogleLogin(identity, req, res);
  } catch (err) {
    console.error(
      "[auth] Google account resolution failed:",
      err?.message || err,
    );
    req.flash("error", GENERIC_ERROR);
    return res.redirect(failureRedirect);
  }
});

// ---------------------------------------------------------------------------
// Email + password login (unchanged) and password reset
// ---------------------------------------------------------------------------

authRouter.get("/login", (req, res) => {
  return res.render("auth/login", { pageTitle: "Login" });
});

authRouter.post("/login", requireDb, async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    req.flash("error", "Email and password are required.");
    return res.redirect("/login");
  }

  const user = await User.findOne({ email: String(email).toLowerCase().trim() });
  if (!user) {
    req.flash("error", "Invalid credentials.");
    return res.redirect("/login");
  }

  if (user.isActive === false) {
    req.flash("error", "This account has been disabled.");
    return res.redirect("/login");
  }

  // Google-registered accounts have no password. Fail closed and keep the
  // message identical to any other bad credential.
  if (!user.passwordHash) {
    req.flash("error", "Invalid credentials.");
    return res.redirect("/login");
  }

  const ok = await bcrypt.compare(String(password), user.passwordHash);
  if (!ok) {
    req.flash("error", "Invalid credentials.");
    return res.redirect("/login");
  }

  // Anti-fixation: mint a fresh session ID before authenticating, so any
  // pre-planted session cookie becomes useless.
  const regenError = await new Promise((resolve) =>
    req.session.regenerate((err) => resolve(err)),
  );
  if (regenError) {
    req.flash("error", "Could not start a secure session. Please try again.");
    return res.redirect("/login");
  }

  req.session.userId = String(user._id);

  req.flash("success", "Logged in.");
  if (user.role === "vendor") {
    return res.redirect("/vendor/orders/pending");
  }
  return res.redirect("/");
});

authRouter.get("/forgot-password", (req, res) => {
  return res.render("auth/forgot-password", { pageTitle: "Forgot Password" });
});

authRouter.post("/forgot-password", requireDb, async (req, res) => {
  const { email } = req.body || {};

  const msg = "If an account with that email exists, a password reset link has been sent.";

  if (!email) {
    req.flash("error", "Please enter your email address.");
    return res.redirect("/forgot-password");
  }

  const user = await User.findOne({ email: String(email).toLowerCase().trim() });

  if (user) {
    const resetToken = crypto.randomBytes(32).toString("hex");
    const hashedToken = crypto.createHash("sha256").update(resetToken).digest("hex");

    user.resetPasswordToken = hashedToken;
    user.resetPasswordExpires = new Date(Date.now() + 15 * 60 * 1000);
    await user.save();

    const appUrl = (process.env.APP_URL || "").replace(/\/+$/, "");
    const resetUrl = `${appUrl}/reset-password/${resetToken}`;
    await emailTransport.sendPasswordReset(user.email, resetUrl);
  }

  req.flash("success", msg);
  return res.redirect("/forgot-password");
});

authRouter.get("/reset-password/:token", requireDb, async (req, res) => {
  const { token } = req.params;
  const hashedToken = crypto.createHash("sha256").update(token).digest("hex");

  const user = await User.findOne({
    resetPasswordToken: hashedToken,
    resetPasswordExpires: { $gt: new Date() },
  });

  if (!user) {
    req.flash("error", "Password reset link is invalid or has expired.");
    return res.redirect("/forgot-password");
  }

  return res.render("auth/reset-password", { pageTitle: "Reset Password", token });
});

authRouter.post("/reset-password/:token", requireDb, async (req, res) => {
  const { token } = req.params;
  const { password, confirmPassword } = req.body || {};

  const hashedToken = crypto.createHash("sha256").update(token).digest("hex");

  const user = await User.findOne({
    resetPasswordToken: hashedToken,
    resetPasswordExpires: { $gt: new Date() },
  });

  if (!user) {
    req.flash("error", "Password reset link is invalid or has expired.");
    return res.redirect("/forgot-password");
  }

  if (!password || password.length < 6) {
    req.flash("error", "Password must be at least 6 characters.");
    return res.redirect(`/reset-password/${token}`);
  }

  if (password !== confirmPassword) {
    req.flash("error", "Passwords do not match.");
    return res.redirect(`/reset-password/${token}`);
  }

  user.passwordHash = await bcrypt.hash(String(password), 10);
  user.resetPasswordToken = undefined;
  user.resetPasswordExpires = undefined;
  await user.save();

  // Password changed — user is redirected to login and must re-authenticate.
  //
  // Targeted session invalidation (destroying all sessions for this user)
  // is not implemented because the default MemoryStore does not support
  // querying sessions by userId. To enable that, migrate to a store that
  // supports filtering by session data (e.g. connect-mongo) and iterate
  // over sessions to destroy those matching this user's ID.

  req.flash("success", "Password has been reset successfully. Please log in with your new password.");
  return res.redirect("/login");
});

authRouter.post("/logout", (req, res) => {
  req.session.destroy(() => res.redirect("/"));
});
