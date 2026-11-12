import crypto from "crypto";
import { OAuth2Client } from "google-auth-library";

/**
 * Google OAuth 2.0 (authorization code + PKCE) and ID-token verification.
 *
 * The browser only ever handles an authorization code and an opaque state
 * value; no Google token is rendered into a page. Identity is established by
 * `OAuth2Client#verifyIdToken`, which validates the JWT signature against
 * Google's JWKS and checks `aud`, `iss` and `exp`; this module adds explicit
 * issuer/expiry assertions and the `email_verified` requirement.
 */

const GOOGLE_AUTHORIZATION_ENDPOINT =
  "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_SCOPES = "openid email profile";
const STATE_BYTES = 32;
const CODE_VERIFIER_BYTES = 32;
// Google documents both spellings of the issuer claim.
const ALLOWED_ISSUERS = new Set([
  "accounts.google.com",
  "https://accounts.google.com",
]);

export class GoogleAuthError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = "GoogleAuthError";
    this.code = code;
  }
}

export function googleAuthConfig() {
  const clientId = String(process.env.GOOGLE_CLIENT_ID || "").trim();
  const clientSecret = String(process.env.GOOGLE_CLIENT_SECRET || "").trim();
  return {
    clientId,
    clientSecret,
    configured: Boolean(clientId && clientSecret),
  };
}

/**
 * The callback URL is configuration, never a client-supplied value. In
 * production it must be configured: a Host-header-derived URL would let an
 * attacker aim the authorization code at a host they control.
 */
export function resolveGoogleRedirectUri(req) {
  const explicit = String(process.env.GOOGLE_OAUTH_REDIRECT_URI || "").trim();
  if (explicit) return explicit;

  const appUrl = String(process.env.APP_URL || "").trim().replace(/\/+$/, "");
  if (appUrl) return `${appUrl}/auth/google/callback`;

  if (process.env.NODE_ENV === "production") return null;

  const host = req?.get?.("host");
  return host ? `${req.protocol}://${host}/auth/google/callback` : null;
}

/**
 * A production OAuth callback must live on the application's own HTTPS origin.
 * The state, PKCE verifier and session cookie belong to the origin that started
 * the flow, so a callback on another origin (typically a developer's
 * `http://localhost:3000`) can never complete it: the code arrives at a server
 * that cannot validate the state and the user is sent back to a login page.
 * Returns null when the configuration is acceptable, otherwise a short reason.
 */
export function googleRedirectUriProblem(redirectUri, options = {}) {
  if (!redirectUri) return "missing";

  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV;
  // Development deliberately allows a localhost callback; only a deployed
  // production process must not depend on another machine.
  if (nodeEnv !== "production") return null;

  let redirect;
  try {
    redirect = new URL(String(redirectUri));
  } catch {
    return "invalid";
  }
  if (redirect.protocol !== "https:") return "not_https";

  const appUrl = String(options.appUrl ?? process.env.APP_URL ?? "")
    .trim()
    .replace(/\/+$/, "");
  if (!appUrl) return null;

  let app;
  try {
    app = new URL(appUrl);
  } catch {
    return null;
  }
  if (redirect.origin !== app.origin) return "origin_mismatch";

  return null;
}

function createClient(redirectUri) {
  const { clientId, clientSecret } = googleAuthConfig();
  if (!clientId || !clientSecret) {
    throw new GoogleAuthError(
      "not_configured",
      "Google sign-in is not configured.",
    );
  }
  return new OAuth2Client({ clientId, clientSecret, redirectUri });
}

export function createOAuthState() {
  return crypto.randomBytes(STATE_BYTES).toString("hex");
}

export function createCodeVerifier() {
  return crypto.randomBytes(CODE_VERIFIER_BYTES).toString("base64url");
}

export function codeChallengeFor(verifier) {
  return crypto.createHash("sha256").update(verifier).digest("base64url");
}

export function oauthStatesMatch(expected, actual) {
  const a = String(expected || "");
  const b = String(actual || "");
  if (!a || !b || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

export function buildGoogleAuthorizationUrl({
  clientId,
  redirectUri,
  state,
  codeChallenge,
}) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GOOGLE_SCOPES,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    prompt: "select_account",
    access_type: "online",
  });
  return `${GOOGLE_AUTHORIZATION_ENDPOINT}?${params.toString()}`;
}

/**
 * Verifies a Google ID token and returns the identity fields the application
 * is allowed to trust. Fails closed on every check.
 */
export async function verifyGoogleIdToken(idToken) {
  const { clientId } = googleAuthConfig();
  if (!clientId) {
    throw new GoogleAuthError(
      "not_configured",
      "Google sign-in is not configured.",
    );
  }

  let payload;
  try {
    const client = new OAuth2Client({ clientId });
    const ticket = await client.verifyIdToken({
      idToken: String(idToken || ""),
      audience: clientId,
    });
    payload = ticket?.getPayload?.();
  } catch {
    // Provider errors can echo token fragments; never propagate the message.
    throw new GoogleAuthError(
      "invalid_token",
      "Google could not verify this sign-in.",
    );
  }

  if (!payload || !payload.sub || !payload.email) {
    throw new GoogleAuthError(
      "invalid_token",
      "Google did not return a usable identity.",
    );
  }
  if (!ALLOWED_ISSUERS.has(String(payload.iss || ""))) {
    throw new GoogleAuthError(
      "invalid_token",
      "Google did not issue this identity.",
    );
  }
  if (typeof payload.exp !== "number" || payload.exp * 1000 <= Date.now()) {
    throw new GoogleAuthError("expired_token", "This Google sign-in expired.");
  }
  if (payload.email_verified !== true) {
    throw new GoogleAuthError(
      "email_not_verified",
      "The Google email address is not verified.",
    );
  }

  const email = String(payload.email).trim().toLowerCase();
  if (!email) {
    throw new GoogleAuthError(
      "invalid_token",
      "Google did not return a usable email address.",
    );
  }

  return {
    googleId: String(payload.sub),
    email,
    name: String(payload.name || "").trim(),
    picture: payload.picture ? String(payload.picture) : "",
  };
}

/**
 * Exchanges an authorization code (with its PKCE verifier) for tokens, then
 * verifies the returned ID token. Only the verified identity leaves here.
 */
export async function exchangeGoogleCodeForIdentity({
  code,
  codeVerifier,
  redirectUri,
}) {
  if (!code || !codeVerifier || !redirectUri) {
    throw new GoogleAuthError(
      "invalid_request",
      "The Google sign-in request is incomplete.",
    );
  }

  const client = createClient(redirectUri);
  let tokens;
  try {
    ({ tokens } = await client.getToken({
      code: String(code),
      codeVerifier: String(codeVerifier),
      redirectUri,
    }));
  } catch {
    throw new GoogleAuthError(
      "code_exchange_failed",
      "Could not complete Google sign-in.",
    );
  }

  const idToken = tokens?.id_token;
  if (!idToken) {
    throw new GoogleAuthError(
      "missing_id_token",
      "Google did not return an identity token.",
    );
  }
  return verifyGoogleIdToken(idToken);
}
