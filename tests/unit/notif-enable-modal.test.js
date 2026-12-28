import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..", "..");
const SRC = fs.readFileSync(
  path.join(ROOT, "public", "js", "notif-enable-modal.js"),
  "utf8",
);
const PARTIAL = fs.readFileSync(
  path.join(ROOT, "views", "partials", "notification-enable-modal.ejs"),
  "utf8",
);
const HEADER = fs.readFileSync(
  path.join(ROOT, "views", "partials", "header.ejs"),
  "utf8",
);
const STYLES = fs.readFileSync(path.join(ROOT, "public", "styles.css"), "utf8");
const INTENT_URI =
  "intent:#Intent;action=android.settings.APP_NOTIFICATION_SETTINGS;S.android.provider.extra.APP_PACKAGE=in.flashfoods.app;end";
const INSTRUCTIONS =
  "If the prompt doesn't appear again: Settings → Apps → Flash Foods → Notifications → Allow";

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
  };
  return el;
}

function runModal({
  permission = "default",
  role = "vendor",
  storage = memoryStorage(),
  requestResult = permission,
  documentHidden = false,
  noRoot = false,
} = {}) {
  const enableBtn = makeEl();
  const dismissBtn = makeEl();
  const helpBtn = makeEl();
  const instructions = makeEl({ hidden: true });
  const settingsWrap = makeEl({ hidden: true });
  const elements = {
    "[data-notif-enable]": enableBtn,
    "[data-notif-dismiss]": dismissBtn,
    "[data-notif-help]": helpBtn,
    "[data-notif-instructions]": instructions,
    "[data-notif-settings-wrap]": settingsWrap,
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
    getElementById: (id) => (id === "notif-enable-modal" && !noRoot ? root : null),
    addEventListener: (ev, fn) => void (docListeners[ev] = fn),
  };
  const window = {
    __FCM_USER_ID__: "user-1",
    __FCM_VENDOR_ID__: "user-1",
    __FCM_RETRY__: () => {
      retryCalls += 1;
      return Promise.resolve();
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
  vm.runInContext(SRC, sandbox, { filename: "notif-enable-modal.js" });

  return {
    root,
    enableBtn,
    dismissBtn,
    helpBtn,
    instructions,
    settingsWrap,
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

test("modal appears for logged-in role with default/denied permission and granted hides it", () => {
  assert.equal(runModal({ permission: "default" }).root.hidden, false);
  assert.equal(runModal({ permission: "denied" }).root.hidden, false);
  assert.equal(runModal({ permission: "granted" }).root.hidden, true);
  assert.equal(runModal({ role: "admin" }).root.hidden, true);
  assert.equal(runModal({ noRoot: true }).root.hidden, true);
});

test("fcm_token marker does not suppress the modal while permission is not granted", () => {
  const tokenStorage = () =>
    memoryStorage({ "fcm_token:user-1": "registered-token" });

  const withDefault = runModal({
    permission: "default",
    storage: tokenStorage(),
  });
  assert.equal(withDefault.root.hidden, false);

  const withDenied = runModal({
    permission: "denied",
    storage: tokenStorage(),
  });
  assert.equal(withDenied.root.hidden, false);
  assert.equal(withDenied.instructions.hidden, false);
  assert.equal(withDenied.instructions.textContent, INSTRUCTIONS);
  assert.equal(withDenied.settingsWrap.hidden, false);

  const withGranted = runModal({
    permission: "granted",
    storage: tokenStorage(),
  });
  assert.equal(withGranted.root.hidden, true);
});

test("default permission Enable calls requestPermission and on granted hides + registers", async () => {
  const ctx = runModal({ permission: "default", requestResult: "granted" });
  ctx.enableBtn.click();
  assert.equal(ctx.counts().requestCalls, 1);
  await flush();
  assert.equal(ctx.root.hidden, true);
  assert.equal(ctx.counts().retryCalls, 1);
});

test("default permission Enable on denied switches modal to instructions state", async () => {
  const ctx = runModal({ permission: "default", requestResult: "denied" });
  ctx.enableBtn.click();
  await flush();
  assert.equal(ctx.counts().requestCalls, 1);
  assert.equal(ctx.root.hidden, false);
  assert.equal(ctx.instructions.hidden, false);
  assert.equal(ctx.instructions.textContent, INSTRUCTIONS);
  assert.equal(ctx.settingsWrap.hidden, false);
});

test("denied state shows exact fallback instructions and secondary settings anchor without auto-click", () => {
  assert.ok(PARTIAL.includes(INTENT_URI), "settings anchor must keep exact intent URI");
  assert.ok(PARTIAL.includes(INSTRUCTIONS), "partial must contain exact fallback instruction");
  const ctx = runModal({ permission: "denied" });
  assert.equal(ctx.root.hidden, false);
  assert.equal(ctx.instructions.hidden, false);
  assert.equal(ctx.instructions.textContent, INSTRUCTIONS);
  assert.equal(ctx.settingsWrap.hidden, false);
  assert.equal(ctx.settingsWrap.clicks, 0, "settings anchor must never be auto-clicked");
  ctx.enableBtn.click();
  assert.equal(ctx.root.hidden, false);
  assert.equal(ctx.settingsWrap.clicks, 0, "Enable in denied state does not auto-click intent anchor");
});

test("Not now stores 7-day dismissal and suppresses modal for same page session", () => {
  const storage = memoryStorage();
  const first = runModal({ permission: "default", storage });
  assert.equal(first.root.hidden, false);
  first.dismissBtn.click();
  assert.equal(first.root.hidden, true);
  assert.ok(Number(storage.getItem("notif_prompt_dismissed_at")) > 0);

  // Even if storage is cleared/expired in the same tab, do not re-spam.
  storage.removeItem("notif_prompt_dismissed_at");
  first.fireWindow("focus");
  assert.equal(first.root.hidden, true, "dismissed once per page session");

  const second = runModal({ permission: "default", storage: memoryStorage({ notif_prompt_dismissed_at: String(Date.now()) }) });
  assert.equal(second.root.hidden, true, "suppressed within 7 days");

  const third = runModal({
    permission: "default",
    storage: memoryStorage({ notif_prompt_dismissed_at: String(Date.now() - 8 * 24 * 60 * 60 * 1000) }),
  });
  assert.equal(third.root.hidden, false, "shown again after 7 days");
});

test("visibilitychange and focus re-check permission, hide and register on grant", async () => {
  const a = runModal({ permission: "denied" });
  assert.equal(a.root.hidden, false);
  a.setPermission("granted");
  a.fireDocument("visibilitychange");
  await flush();
  assert.equal(a.root.hidden, true);
  assert.equal(a.counts().retryCalls, 1);

  const b = runModal({ permission: "default" });
  b.setPermission("granted");
  b.fireWindow("focus");
  await flush();
  assert.equal(b.root.hidden, true);
  assert.equal(b.counts().retryCalls, 1);
});

test("How to enable? toggles instructions inline without requesting permission", () => {
  const ctx = runModal({ permission: "default" });
  assert.equal(ctx.instructions.hidden, true);
  ctx.helpBtn.click();
  assert.equal(ctx.instructions.hidden, false);
  assert.equal(ctx.instructions.textContent, INSTRUCTIONS);
  ctx.helpBtn.click();
  assert.equal(ctx.instructions.hidden, true);
  assert.equal(ctx.counts().requestCalls, 0);
});

test("modal markup is centered overlay with role-aware copy and existing classes", () => {
  assert.match(HEADER, /include\("\.\/notification-enable-modal"\)/);
  assert.equal(HEADER.includes("notification-enable-prompt"), false);
  assert.equal(fs.existsSync(path.join(ROOT, "views", "partials", "notification-enable-prompt.ejs")), false);
  assert.equal(fs.existsSync(path.join(ROOT, "public", "js", "notif-enable-prompt.js")), false);
  assert.equal(STYLES.includes(".notif-enable-prompt"), false);

  assert.match(PARTIAL, /currentUser && \(currentUser\.role === "vendor" \|\| currentUser\.role === "student"\)/);
  assert.match(PARTIAL, /class="notif-modal" id="notif-enable-modal"/);
  assert.match(PARTIAL, /role="dialog" aria-modal="true"/);
  assert.match(PARTIAL, /Turn on notifications to hear new orders ring\./);
  assert.match(PARTIAL, /Turn on notifications to know when your order is ready\./);
  assert.match(PARTIAL, /data-notif-dismiss>Not now</);
  assert.match(PARTIAL, /data-notif-help>How to enable\?</);
  assert.match(PARTIAL, /class="btn/);
  assert.match(PARTIAL, /notif-enable-modal\.js\?v=.*-notif2/);
  assert.match(STYLES, /\.notif-modal\s*\{[\s\S]*position: fixed;[\s\S]*align-items: center;[\s\S]*justify-content: center;/);
  assert.match(STYLES, /\.notif-modal__card\s*\{[\s\S]*width: min\(100%, 360px\);/);
  assert.match(STYLES, /\.notif-modal__backdrop\s*\{[\s\S]*position: absolute;/);
  assert.match(STYLES, /@media \(max-width: 360px\)/);
  assert.match(SRC, /visibilitychange/);
  assert.match(SRC, /addEventListener\("focus"/);
  assert.equal(/setInterval/.test(SRC), false, "no polling intervals");
  assert.equal(/\.click\(\)/.test(SRC), false, "no auto-click of intent anchor");
});
