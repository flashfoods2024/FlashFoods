import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..", "..");
const SRC = fs.readFileSync(
  path.join(ROOT, "public", "js", "notif-enable-prompt.js"),
  "utf8",
);
const PARTIAL = fs.readFileSync(
  path.join(ROOT, "views", "partials", "notification-enable-prompt.ejs"),
  "utf8",
);
const HEADER = fs.readFileSync(
  path.join(ROOT, "views", "partials", "header.ejs"),
  "utf8",
);
const INTENT_URI =
  "intent:#Intent;action=android.settings.APP_NOTIFICATION_SETTINGS;S.android.provider.extra.APP_PACKAGE=in.flashfoods.app;end";

function memoryStorage(initial) {
  const map = new Map(Object.entries(initial || {}));
  return {
    get length() { return map.size; },
    key: (i) => Array.from(map.keys())[i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
  };
}

async function flush(rounds = 20) {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
}

function makeEl(initial) {
  const attrs = {};
  const listeners = {};
  const el = {
    hidden: false,
    disabled: false,
    textContent: "",
    clicks: 0,
    ...initial,
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    setAttribute: (k, v) => void (attrs[k] = String(v)),
    addEventListener: (ev, fn) => void (listeners[ev] = fn),
    click: () => {
      el.clicks += 1;
      if (listeners.click) listeners.click();
    },
    __fire: (ev) => listeners[ev] && listeners[ev](),
  };
  return el;
}

function runPrompt({
  permission = "default",
  role = "vendor",
  storage = memoryStorage(),
  requestResult = permission,
  retry = null,
  documentHidden = false,
  noRoot = false,
} = {}) {
  const enableBtn = makeEl();
  const settingsLink = makeEl({ hidden: true });
  const dismissBtn = makeEl();
  const helpBtn = makeEl();
  const instructions = makeEl({ hidden: true });
  const elements = {
    "[data-notif-enable]": enableBtn,
    "[data-notif-settings]": settingsLink,
    "[data-notif-dismiss]": dismissBtn,
    "[data-notif-help]": helpBtn,
    "[data-notif-instructions]": instructions,
  };
  const root = {
    hidden: true,
    getAttribute: (k) => (k === "data-role" ? role : null),
    querySelector: (sel) => (noRoot ? null : elements[sel] || null),
  };
  const docListeners = {};
  const winListeners = {};
  let currentPermission = permission;
  let requestCalls = 0;
  let retryCalls = 0;
  const document = {
    readyState: "complete",
    hidden: documentHidden,
    getElementById: (id) => (id === "notif-enable-prompt" && !noRoot ? root : null),
    addEventListener: (ev, fn) => void (docListeners[ev] = fn),
  };
  const window = {
    __FCM_USER_ID__: "user-1",
    __FCM_VENDOR_ID__: "user-1",
    __FCM_RETRY__: () => {
      retryCalls += 1;
      return retry ? retry() : Promise.resolve();
    },
    addEventListener: (ev, fn) => void (winListeners[ev] = fn),
  };
  const Notification = {
    get permission() { return currentPermission; },
    requestPermission: () => {
      requestCalls += 1;
      currentPermission = requestResult;
      return Promise.resolve(requestResult);
    },
  };
  const sandbox = {
    console: { log: () => {}, warn: () => {}, error: () => {} },
    Promise,
    localStorage: storage,
    document,
    window,
    Notification,
    Date,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: "notif-enable-prompt.js" });

  return {
    root,
    enableBtn,
    settingsLink,
    dismissBtn,
    helpBtn,
    instructions,
    storage,
    document,
    window,
    fireDocument: (ev) => docListeners[ev] && docListeners[ev](),
    fireWindow: (ev) => winListeners[ev] && winListeners[ev](),
    setPermission: (p) => void (currentPermission = p),
    setDocumentHidden: (v) => void (document.hidden = v),
    counts: () => ({ requestCalls, retryCalls }),
  };
}

test("banner shows only for logged-in role with default/denied permission and no token", () => {
  assert.equal(runPrompt({ permission: "default" }).root.hidden, false);
  assert.equal(runPrompt({ permission: "denied" }).root.hidden, false);
  assert.equal(runPrompt({ permission: "granted" }).root.hidden, true);
  assert.equal(runPrompt({ role: "admin" }).root.hidden, true);
  assert.equal(runPrompt({ noRoot: true }).root.hidden, true, "no root means no visible banner");
  assert.equal(
    runPrompt({
      permission: "default",
      storage: memoryStorage({ "fcm_token:user-1": "registered-token" }),
    }).root.hidden,
    true,
  );
});

test("default permission Enable calls requestPermission and on granted hides + registers", async () => {
  const ctx = runPrompt({ permission: "default", requestResult: "granted" });
  ctx.enableBtn.click();
  assert.equal(ctx.counts().requestCalls, 1);
  await flush();
  assert.equal(ctx.root.hidden, true);
  assert.equal(ctx.counts().retryCalls, 1);
});

test("default permission Enable on denied shows fallback instructions and settings anchor", async () => {
  const ctx = runPrompt({ permission: "default", requestResult: "denied" });
  ctx.enableBtn.click();
  await flush();
  assert.equal(ctx.counts().requestCalls, 1);
  assert.equal(ctx.root.hidden, false);
  assert.equal(ctx.instructions.hidden, false);
  assert.match(ctx.instructions.textContent, /If Settings didn't open: Settings → Apps → Flash Foods → Notifications → Allow/);
  assert.equal(ctx.settingsLink.hidden, false);
});

test("denied permission Enable uses exact intent:// anchor and fallback instructions", () => {
  assert.ok(PARTIAL.includes(INTENT_URI), "partial must contain exact intent URI");
  const ctx = runPrompt({ permission: "denied" });
  assert.equal(ctx.settingsLink.getAttribute("href"), INTENT_URI);
  assert.equal(ctx.root.hidden, false);
  assert.equal(ctx.instructions.hidden, false);
  ctx.enableBtn.click();
  assert.equal(ctx.settingsLink.hidden, false);
  assert.equal(ctx.settingsLink.clicks, 1);
  assert.match(ctx.instructions.textContent, /If Settings didn't open: Settings → Apps → Flash Foods → Notifications → Allow/);
});

test("Not now dismisses for 7 days and shows again after expiry", () => {
  const storage = memoryStorage();
  const first = runPrompt({ permission: "default", storage });
  assert.equal(first.root.hidden, false);
  first.dismissBtn.click();
  assert.equal(first.root.hidden, true);
  assert.ok(Number(storage.getItem("notif_prompt_dismissed_at")) > 0);

  const second = runPrompt({ permission: "default", storage });
  assert.equal(second.root.hidden, true, "dismissed within 7 days");

  storage.setItem("notif_prompt_dismissed_at", String(Date.now() - 8 * 24 * 60 * 60 * 1000));
  const third = runPrompt({ permission: "default", storage });
  assert.equal(third.root.hidden, false, "shown again after 7 days");
});

test("visibilitychange and focus re-check permission and hide/register after return from Settings", async () => {
  const a = runPrompt({ permission: "denied" });
  assert.equal(a.root.hidden, false);
  a.setPermission("granted");
  a.fireDocument("visibilitychange");
  await flush();
  assert.equal(a.root.hidden, true);
  assert.equal(a.counts().retryCalls, 1);

  const b = runPrompt({ permission: "default" });
  b.setPermission("granted");
  b.fireWindow("focus");
  await flush();
  assert.equal(b.root.hidden, true);
  assert.equal(b.counts().retryCalls, 1);
});

test("How to enable? toggles fallback instruction without requesting permission", () => {
  const ctx = runPrompt({ permission: "default" });
  assert.equal(ctx.instructions.hidden, true);
  ctx.helpBtn.click();
  assert.equal(ctx.instructions.hidden, false);
  assert.match(ctx.instructions.textContent, /Settings → Apps → Flash Foods → Notifications → Allow/);
  ctx.helpBtn.click();
  assert.equal(ctx.instructions.hidden, true);
  assert.equal(ctx.counts().requestCalls, 0);
});

test("shared partial is global for logged-in vendor/student only and uses existing classes", () => {
  assert.match(HEADER, /include\("\.\/notification-enable-prompt"\)/);
  assert.match(PARTIAL, /currentUser && \(currentUser\.role === "vendor" \|\| currentUser\.role === "student"\)/);
  assert.match(PARTIAL, /Enable order alerts — get a ring and popup when a new order arrives\./);
  assert.match(PARTIAL, /Enable order updates — get a popup and sound when your order is ready for pickup\./);
  assert.match(PARTIAL, /🔔 Turn on notifications to hear new orders ring\./);
  assert.match(PARTIAL, /🔔 Turn on notifications to know when your order is ready\./);
  assert.match(PARTIAL, /data-notif-dismiss>Not now</);
  assert.match(PARTIAL, /data-notif-help>How to enable\?</);
  assert.match(PARTIAL, /Settings → Apps → Flash Foods → Notifications → Allow/);
  assert.match(PARTIAL, /class="card notif-enable-prompt"/);
  assert.match(PARTIAL, /class="btn/);
  assert.match(SRC, /visibilitychange/);
  assert.match(SRC, /addEventListener\("focus"/);
  assert.equal(/setInterval|setTimeout\([^)]*refresh/.test(SRC), false, "no polling intervals");
});
