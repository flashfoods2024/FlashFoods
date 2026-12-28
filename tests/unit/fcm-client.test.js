import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Regression: the vendored Firebase Messaging SDK (v9+ compat) removed
// `messaging.onTokenRefresh`. Calling it threw a synchronous TypeError that
// aborted firebase-client.js BEFORE the initial token registration ran, so
// vendors silently never registered for push. These tests execute the real
// file with a messaging stub shaped like the loaded SDK (no onTokenRefresh)
// and prove init completes and registration proceeds.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_SRC = fs.readFileSync(
  path.join(__dirname, "..", "..", "public", "js", "firebase-client.js"),
  "utf8",
);

function memoryStorage(initial) {
  const map = new Map(Object.entries(initial || {}));
  return {
    get length() { return map.size; },
    key: (index) => Array.from(map.keys())[index] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

async function flush(rounds = 20) {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
}

// Poll-wait for an async condition (timers + promise chains) instead of
// hoping a fixed flush count suffices under parallel-test load.
async function waitFor(fn, tries = 200) {
  for (let i = 0; i < tries; i++) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.ok(fn(), "condition never became true");
}

async function runClient({ permission = "granted", storedToken = null, messagingExtra = {}, getTokenImpl = null, serviceWorkerImpl = null, failPost = null, noBody = false, recoveryMarker = null, sharedStorage = null, seed = null } = {}) {
  const fetchCalls = [];
  const logLines = [];
  let reloads = 0;
  const deletedDatabases = [];
  let unsubscribed = 0;
  const sessionStorage = memoryStorage();
  if (recoveryMarker) sessionStorage.setItem("fcm_subscription_recovery:vendor-1", recoveryMarker);
  const localStorage = sharedStorage || memoryStorage();
  if (seed) {
    for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, v);
  }
  if (storedToken) localStorage.setItem("fcm_token:vendor-1", storedToken);
  const indexedDBStub = {
    deleteDatabase: (name) => {
      deletedDatabases.push(name);
      const req = {};
      Promise.resolve().then(() => {
        if (typeof req.onsuccess === "function") req.onsuccess();
      });
      return req;
    },
  };
  const defaultRegistration = {
    scope: "https://x.test/",
    active: {},
    installing: null,
    waiting: null,
    pushManager: {
      getSubscription: () => Promise.resolve({
        unsubscribe: () => {
          unsubscribed += 1;
          return Promise.resolve(true);
        },
      }),
    },
  };

  // Minimal document stub for the offline banner path.
  const elements = {};
  const docHandlers = {};
  function makeEl() {
    const handlers = {};
    const el = {
      id: "",
      textContent: "",
      style: {},
      parentNode: null,
      setAttribute: () => {},
      addEventListener: (ev, fn) => void (handlers[ev] = fn),
      click: () => handlers.click && handlers.click(),
    };
    return el;
  }
  const bodyObj = {
      appendChild: (el) => {
        if (el.id) elements[el.id] = el;
        el.parentNode = bodyObj;
      },
      removeChild: (el) => {
        if (el.id && elements[el.id] === el) delete elements[el.id];
        el.parentNode = null;
        return el;
      },
    };
  const documentStub = {
    getElementById: (id) => elements[id] || null,
    createElement: () => makeEl(),
    addEventListener: (ev, fn) => void (docHandlers[ev] = fn),
    removeEventListener: (ev) => void delete docHandlers[ev],
    // Test hook: fire a DOM event (e.g. DOMContentLoaded for late mount).
    __fire: (ev, arg) => docHandlers[ev] && docHandlers[ev](arg),
    // Test hook: simulate <head> execution (no body yet), then parsing done.
    __setBody: () => void (documentStub.body = bodyObj),
    body: noBody ? null : bodyObj,
  };

  let onMessageHandler = null;
  let getTokenCalls = 0;
  const messaging = {
    // NOTE: deliberately no onTokenRefresh — mirrors the loaded v9+ compat SDK.
    onMessage: (fn) => void (onMessageHandler = fn),
    getToken: () => {
      getTokenCalls += 1;
      return getTokenImpl ? getTokenImpl() : Promise.resolve("fresh-fcm-token");
    },
    ...messagingExtra,
  };

  const sandbox = {
    console: { error: () => {}, log: (m) => void logLines.push(String(m)), warn: () => {} },
    localStorage,
    sessionStorage,
    indexedDB: indexedDBStub,
    document: documentStub,
    setTimeout,
    clearTimeout,
    fetch: (url, init) => {
      fetchCalls.push({ url, body: init?.body });
      const regPosts = fetchCalls.filter((c) => c.url === "/api/fcm/register").length;
      if (url === "/api/fcm/register" && (failPost === "always" || (failPost === "once" && regPosts === 1))) {
        return Promise.reject(new Error("network down"));
      }
      return Promise.resolve({ ok: true });
    },
    Notification: {
      permission,
      requestPermission: () => Promise.resolve(permission),
    },
    navigator: {
      userAgent: "test-agent",
      serviceWorker: serviceWorkerImpl || {
        ready: Promise.resolve(defaultRegistration),
        getRegistration: () => Promise.resolve(defaultRegistration),
        register: () => Promise.resolve(defaultRegistration),
      },
    },
    firebase: {
      apps: [],
      initializeApp: () => ({}),
      messaging: () => messaging,
    },
  };
  sandbox.window = {
    __FIREBASE_CONFIG__: { apiKey: "x", vapidKey: "vkey" },
    __FCM_USER_ID__: "vendor-1",
    __FCM_REGISTER_RETRY_MS__: 0,
    location: { reload: () => void (reloads += 1) },
    // The client probes capabilities on `window`.
    Notification: sandbox.Notification,
    navigator: sandbox.navigator,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  let thrown = null;
  try {
    vm.runInContext(CLIENT_SRC, sandbox, { filename: "firebase-client.js" });
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  } catch (err) {
    thrown = err;
  }
  const banner = sandbox.document.getElementById("fcm-off-banner");
  return { thrown, fetchCalls, localStorage, sessionStorage, getTokenCalls, onMessageHandler, banner, windowRef: sandbox.window, logLines, document: documentStub, reloads: () => reloads, deletedDatabases, unsubscribed: () => unsubscribed };
}

test("init completes without TypeError on SDKs lacking onTokenRefresh", async () => {
  const { thrown } = await runClient();
  assert.equal(thrown, null, thrown ? `threw: ${thrown.message}` : "unexpected throw");
});

test("logout unregisters the stored device token and clears local binding", async () => {
  const ctx = await runClient();
  const token = ctx.localStorage.getItem("fcm_token:vendor-1");
  assert.ok(token, "client registered a token first");
  const start = ctx.fetchCalls.length;

  let prevented = false;
  let submitted = false;
  const form = {
    getAttribute(name) {
      return name === "action" ? "/logout" : null;
    },
    setAttribute() {},
    submit() {
      submitted = true;
    },
  };
  ctx.document.__fire("submit", {
    target: form,
    preventDefault() {
      prevented = true;
    },
  });

  await waitFor(() => submitted);
  assert.equal(prevented, true, "logout waits for unregister");
  assert.equal(submitted, true, "logout still proceeds");
  const unreg = ctx.fetchCalls.slice(start).find((c) => c.url === "/api/fcm/unregister");
  assert.ok(unreg, "logout should POST the unregister endpoint");
  assert.deepEqual(JSON.parse(unreg.body), { token });
  assert.equal(ctx.localStorage.getItem("fcm_token:vendor-1"), null);
  assert.equal(ctx.localStorage.getItem("fcm_vendor"), null);
});

test("fresh registration calls getToken and POSTs the token to the register endpoint", async () => {
  const { thrown, fetchCalls, localStorage, getTokenCalls } = await runClient();
  assert.equal(thrown, null);
  assert.equal(getTokenCalls, 1);
  const reg = fetchCalls.find((c) => c.url === "/api/fcm/register");
  assert.ok(reg, `expected register POST, got: ${JSON.stringify(fetchCalls)}`);
  assert.equal(JSON.parse(reg.body).token, "fresh-fcm-token");
  assert.equal(localStorage.getItem("fcm_token:vendor-1"), "fresh-fcm-token");
});

test("foreground onMessage handler is still registered", async () => {
  const { thrown, onMessageHandler } = await runClient();
  assert.equal(thrown, null);
  assert.equal(typeof onMessageHandler, "function");
});

test("cached token + granted permission re-registers (self-heal, no skip)", async () => {
  const { thrown, getTokenCalls, fetchCalls, localStorage, logLines } = await runClient({ storedToken: "cached-token" });
  assert.equal(thrown, null);
  assert.equal(getTokenCalls, 1, "every app open refreshes the binding");
  const regs = fetchCalls.filter((c) => c.url === "/api/fcm/register");
  assert.equal(regs.length, 1, "idempotent upsert keeps lastSeenAt fresh");
  assert.equal(localStorage.getItem("fcm_token:vendor-1"), "fresh-fcm-token");
  assert.ok(
    logLines.some((l) => l.includes("[FCM] auto-register role=vendor token=fresh-fc")),
    `expected auto-register log, got: ${JSON.stringify(logLines)}`,
  );
});

test("window.__FCM_RETRY__ re-runs registration on demand (opt-in card hook)", async () => {
  const ctx = await runClient();
  assert.equal(ctx.thrown, null);
  assert.equal(typeof ctx.windowRef.__FCM_RETRY__, "function");
  const before = ctx.fetchCalls.filter((c) => c.url === "/api/fcm/register").length;
  await ctx.windowRef.__FCM_RETRY__();
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
  const after = ctx.fetchCalls.filter((c) => c.url === "/api/fcm/register").length;
  assert.equal(after, before + 1, "manual retry must register exactly once more");
});

test("getToken failure registers nothing and shows no banner", async () => {
  const failure = new Error("Registration failed - push service error");
  const ctx = await runClient({ getTokenImpl: () => Promise.reject(failure) });
  assert.equal(ctx.thrown, null);
  assert.equal(ctx.banner, null, "retired banner must never mount");
  assert.equal(
    ctx.fetchCalls.filter((c) => c.url === "/api/fcm/register").length,
    0,
    "no registration POST on failure",
  );
});

test("stale token-subscribe failure triggers one push-state recovery reload", async () => {
  const failure = new Error("Request is missing required authentication credential");
  failure.code = "messaging/token-subscribe-failed";
  const ctx = await runClient({ getTokenImpl: () => Promise.reject(failure) });
  assert.equal(ctx.thrown, null);
  assert.equal(ctx.getTokenCalls, 1);
  assert.equal(ctx.reloads(), 1, "recoverable failure reloads once after clearing stale state");
  assert.equal(ctx.sessionStorage.getItem("fcm_subscription_recovery:vendor-1"), "1");
  assert.equal(
    ctx.fetchCalls.filter((c) => c.url === "/api/fcm/register").length,
    0,
  );
});

test("manual retry clears recovery marker and can recover after a failed auto-reload", async () => {
  let calls = 0;
  const ctx = await runClient({
    recoveryMarker: "1",
    getTokenImpl: () => {
      calls += 1;
      if (calls === 1) {
        const failure = new Error("Request is missing required authentication credential");
        failure.code = "messaging/token-subscribe-failed";
        return Promise.reject(failure);
      }
      return Promise.resolve("recovered-after-manual");
    },
  });
  assert.equal(ctx.reloads(), 0, "marker prevents a second automatic reload");
  await ctx.windowRef.__FCM_RETRY__();
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
  assert.equal(
    ctx.fetchCalls.filter((c) => c.url === "/api/fcm/register").length,
    1,
    "manual retry registers the recovered token",
  );
  assert.equal(
    ctx.localStorage.getItem("fcm_token:vendor-1"),
    "recovered-after-manual",
  );
  assert.equal(ctx.sessionStorage.getItem("fcm_subscription_recovery:vendor-1"), null);
});

test("manual retry via __FCM_RETRY__ recovers after a getToken failure", async () => {
  let attempts = 0;
  const ctx = await runClient({
    getTokenImpl: () => (++attempts === 1
      ? Promise.reject(new Error("Registration failed - push service error"))
      : Promise.resolve("recovered-token")),
  });
  assert.equal(ctx.banner, null, "retired banner must never mount");
  await ctx.windowRef.__FCM_RETRY__();
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
  const regs = ctx.fetchCalls.filter((c) => c.url === "/api/fcm/register");
  assert.equal(regs.length, 1, "manual retry must register exactly once");
  assert.equal(JSON.parse(regs[0].body).token, "recovered-token");
});

test("subscribe waits for SW activation: getToken runs only after activated", async () => {
  // Simulates the proven laptop failure: a registration exists but no
  // worker is active yet (installing). getToken/subscribe must not run
  // until the worker fires activated — otherwise the browser throws
  // "Subscription failed - no active Service Worker".
  const listeners = {};
  const worker = {
    state: "installing",
    addEventListener: (ev, fn) => void (listeners[ev] = fn),
  };
  const reg = { scope: "https://x.test/", active: null, installing: worker, waiting: null };
  let getTokenCalls = 0;
  const ctx = await runClient({
    permission: "granted",
    getTokenImpl: () => {
      getTokenCalls += 1;
      assert.equal(worker.state, "activated", "getToken must not run before activation");
      return Promise.resolve("post-activation-token");
    },
    serviceWorkerImpl: {
      ready: Promise.resolve(reg),
      getRegistration: () => Promise.resolve(reg),
      register: () => Promise.resolve(reg),
    },
  });
  assert.equal(ctx.thrown, null);
  assert.equal(getTokenCalls, 0, "getToken must wait while worker is installing");
  // Flip the worker live and flush: registration must now proceed.
  worker.state = "activated";
  reg.active = {};
  listeners.statechange({ target: worker });
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
  assert.equal(getTokenCalls, 1, "getToken runs exactly once after activation");
  const regs = ctx.fetchCalls.filter((c) => c.url === "/api/fcm/register");
  assert.equal(regs.length, 1);
  assert.equal(JSON.parse(regs[0].body).token, "post-activation-token");
});

test("no banner is injected when the script runs in <head> (no body yet)", async () => {
  const ctx = await runClient({ permission: "denied", noBody: true });
  assert.equal(ctx.thrown, null);
  assert.equal(ctx.document.getElementById("fcm-off-banner"), null, "nothing injected without a body");
  ctx.document.__setBody();
  ctx.document.__fire("DOMContentLoaded");
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  assert.equal(ctx.document.getElementById("fcm-off-banner"), null, "retired banner must never mount");
});

test("denied permission subscribes to nothing and shows no banner", async () => {
  const ctx = await runClient({ permission: "denied" });
  assert.equal(ctx.thrown, null);
  assert.equal(ctx.getTokenCalls, 0, "never prompts or subscribes when denied");
  assert.equal(ctx.banner, null, "no banner when permission is not granted");
  await ctx.windowRef.__FCM_RETRY__();
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
  assert.equal(ctx.getTokenCalls, 0, "retry while denied still never subscribes");
  assert.equal(ctx.banner, null, "retry while denied shows no banner");
});

test("failed register POST retries once after delay, then succeeds silently", async () => {
  const ctx = await runClient({ failPost: "once" });
  assert.equal(ctx.thrown, null);
  await waitFor(() => ctx.fetchCalls.filter((c) => c.url === "/api/fcm/register").length === 2);
  assert.equal(ctx.localStorage.getItem("fcm_token:vendor-1"), "fresh-fcm-token");
  assert.equal(ctx.banner, null, "no banner when the retry succeeds");
});

test("register POST failing twice retries once and shows no banner", async () => {
  const ctx = await runClient({ failPost: "always" });
  assert.equal(ctx.thrown, null);
  await waitFor(() => ctx.fetchCalls.filter((c) => c.url === "/api/fcm/register").length === 2);
  assert.equal(
    ctx.fetchCalls.filter((c) => c.url === "/api/fcm/register").length,
    2,
    "exactly one retry, then give up silently",
  );
  assert.equal(ctx.document.getElementById("fcm-off-banner"), null, "retired banner must never mount");
});

test("PUSH_VERSION mismatch runs full migration: unsub, clear IDB/FCM markers, fresh token, register, new version", async () => {
  const ctx = await runClient({
    seed: {
      fcm_push_subscription_version: "sdk-default-v1",
      "fcm_token:old-user": "old-token",
      fcm_vendor: "old-user",
      "fcm_token:vendor-1": "stale-token",
      "unrelated-key": "keep-me",
    },
  });
  assert.equal(ctx.thrown, null);
  await waitFor(() => ctx.localStorage.getItem("fcm_push_subscription_version") === "sdk-default-v2");
  assert.ok(ctx.deletedDatabases.includes("firebase-messaging-database"));
  assert.ok(ctx.deletedDatabases.includes("firebase-installations-database"));
  assert.equal(ctx.unsubscribed(), 1);
  assert.equal(ctx.localStorage.getItem("fcm_token:old-user"), null);
  assert.equal(ctx.localStorage.getItem("fcm_token:vendor-1"), "fresh-fcm-token");
  assert.equal(ctx.localStorage.getItem("fcm_vendor"), "vendor-1");
  assert.equal(ctx.localStorage.getItem("unrelated-key"), "keep-me");
  assert.equal(ctx.getTokenCalls, 1);
  const regs = ctx.fetchCalls.filter((c) => c.url === "/api/fcm/register");
  assert.equal(regs.length, 1);
  assert.equal(JSON.parse(regs[0].body).token, "fresh-fcm-token");
});

test("matching PUSH_VERSION is idempotent: later load skips migration cleanup", async () => {
  const sharedStorage = memoryStorage({
    fcm_push_subscription_version: "sdk-default-v2",
    "fcm_token:vendor-1": "cached-token",
  });
  const ctx = await runClient({ sharedStorage });
  assert.equal(ctx.thrown, null);
  await waitFor(() => ctx.fetchCalls.some((c) => c.url === "/api/fcm/register"));
  assert.equal(ctx.unsubscribed(), 0, "no unsubscribe when already migrated");
  assert.equal(ctx.deletedDatabases.length, 0, "no IDB deletion when already migrated");
  assert.equal(ctx.getTokenCalls, 1);
  assert.equal(ctx.localStorage.getItem("fcm_push_subscription_version"), "sdk-default-v2");
  assert.equal(ctx.localStorage.getItem("fcm_token:vendor-1"), "fresh-fcm-token");
});

test("migration stops after 3 failures and shows Repair notifications hint", async () => {
  const ctx = await runClient({
    noBody: true,
    seed: {
      fcm_push_subscription_version: "sdk-default-v1",
      fcm_migration_failures: "3",
    },
  });
  assert.equal(ctx.thrown, null);
  assert.equal(ctx.getTokenCalls, 0, "no repeated automatic subscribe after failure cap");
  assert.equal(ctx.fetchCalls.filter((c) => c.url === "/api/fcm/register").length, 0);
  assert.equal(ctx.windowRef.__FCM_NEEDS_REPAIR__, true);
  assert.equal(ctx.localStorage.getItem("fcm_push_subscription_version"), "sdk-default-v1");
});

test("repair notifications forces migration, fresh token, re-register, and preserves unrelated keys", async () => {
  const sharedStorage = memoryStorage({
    fcm_push_subscription_version: "sdk-default-v2",
    "fcm_token:vendor-1": "cached-token",
    "unrelated-key": "keep-me",
  });
  let tokenSeq = 0;
  let deleteTokenCalls = 0;
  const ctx = await runClient({
    sharedStorage,
    getTokenImpl: () => Promise.resolve("token-" + (++tokenSeq)),
    messagingExtra: {
      deleteToken: () => {
        deleteTokenCalls += 1;
        return Promise.resolve();
      },
    },
  });
  assert.equal(ctx.thrown, null);
  await waitFor(() => ctx.fetchCalls.some((c) => c.url === "/api/fcm/register"));
  const beforeUnsub = ctx.unsubscribed();
  const beforeDeletes = ctx.deletedDatabases.length;
  const beforeRegs = ctx.fetchCalls.filter((c) => c.url === "/api/fcm/register").length;

  const result = await ctx.windowRef.__FCM_REPAIR__();
  await waitFor(() => ctx.fetchCalls.filter((c) => c.url === "/api/fcm/register").length === beforeRegs + 1);
  assert.equal(result.ok, true);
  assert.equal(result.status, "repaired");
  assert.equal(deleteTokenCalls, 1);
  assert.ok(ctx.unsubscribed() > beforeUnsub);
  assert.ok(ctx.deletedDatabases.length > beforeDeletes);
  assert.equal(ctx.localStorage.getItem("fcm_push_subscription_version"), "sdk-default-v2");
  assert.equal(ctx.localStorage.getItem("fcm_token:vendor-1"), "token-2");
  assert.equal(ctx.localStorage.getItem("unrelated-key"), "keep-me");
  const regs = ctx.fetchCalls.filter((c) => c.url === "/api/fcm/register");
  assert.equal(JSON.parse(regs[regs.length - 1].body).token, "token-2");
});

test("repair notifications reports permission blocked when denied", async () => {
  const ctx = await runClient({ permission: "denied" });
  const result = await ctx.windowRef.__FCM_REPAIR__();
  assert.equal(result.ok, false);
  assert.equal(result.status, "permission-blocked");
  assert.match(result.message, /permission blocked/i);
  assert.match(result.message, /Settings/);
});

test("Repair notifications button markup exists on vendor and student profile pages", () => {
  const vendorProfile = fs.readFileSync(
    path.join(__dirname, "..", "..", "views", "vendor", "profile.ejs"),
    "utf8",
  );
  const studentProfile = fs.readFileSync(
    path.join(__dirname, "..", "..", "views", "profile", "index.ejs"),
    "utf8",
  );
  for (const src of [vendorProfile, studentProfile]) {
    assert.match(src, /data-repair-notifications/);
    assert.match(src, />Repair notifications</);
    assert.match(src, /data-repair-status/);
  }
});
