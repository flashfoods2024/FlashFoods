import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..", "..");
const PROMPT_SRC = fs.readFileSync(
  path.join(ROOT, "public", "js", "vendor-notifications-prompt.js"),
  "utf8",
);
const PROMPT_EJS = fs.readFileSync(
  path.join(ROOT, "views", "partials", "vendor-notifications-prompt.ejs"),
  "utf8",
);
const PENDING_EJS = fs.readFileSync(
  path.join(ROOT, "views", "vendor", "pending-orders.ejs"),
  "utf8",
);
const HEADER_EJS = fs.readFileSync(
  path.join(ROOT, "views", "partials", "header.ejs"),
  "utf8",
);
const SW_TEMPLATE_SRC = fs.readFileSync(
  path.join(ROOT, "public", "sw.template.js"),
  "utf8",
);
const FCM_SW_SRC = fs.readFileSync(
  path.join(ROOT, "public", "firebase-messaging-sw.js"),
  "utf8",
);
const FIREBASE_CLIENT_SRC = fs.readFileSync(
  path.join(ROOT, "public", "js", "firebase-client.js"),
  "utf8",
);
const TWA_DELEGATION_SRC = fs.readFileSync(
  path.join(
    ROOT,
    "android",
    "flashfoods-twa",
    "app",
    "src",
    "main",
    "java",
    "in",
    "flashfoods",
    "app",
    "DelegationService.java",
  ),
  "utf8",
);

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, v),
  };
}

async function flush(rounds = 20) {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
}

function runPrompt({
  permission = "default",
  token = null,
  requestResult = permission,
} = {}) {
  const localStorage = memoryStorage();
  if (token) localStorage.setItem("fcm_token:vendor-1", token);
  const card = { hidden: true };
  const btn = {
    disabled: false,
    textContent: "",
    listeners: {},
    addEventListener(ev, fn) { this.listeners[ev] = fn; },
    click() { return this.listeners.click && this.listeners.click(); },
  };
  const statusEl = { textContent: "" };
  const elements = {
    "vendor-notifications-card": card,
    "vendor-notifications-btn": btn,
    "vendor-notifications-status": statusEl,
  };
  let requestPermissionCalls = 0;
  let retryCalls = 0;
  let permissionValue = permission;
  const Notification = {
    get permission() { return permissionValue; },
    requestPermission: () => {
      requestPermissionCalls += 1;
      permissionValue = requestResult;
      return Promise.resolve(requestResult);
    },
  };
  const sandbox = {
    Promise,
    String,
    setTimeout: (fn) => { fn(); return 0; },
    setInterval: () => 1,
    clearInterval: () => {},
    localStorage,
    document: { getElementById: (id) => elements[id] || null },
    Notification,
    window: {
      __FCM_USER_ID__: "vendor-1",
      __FCM_RETRY__: () => {
        retryCalls += 1;
        permissionValue = "granted";
        localStorage.setItem("fcm_token:vendor-1", "registered-token");
        return Promise.resolve();
      },
    },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(PROMPT_SRC, sandbox, { filename: "vendor-notifications-prompt.js" });
  return {
    card,
    btn,
    statusEl,
    localStorage,
    click: async () => {
      btn.click();
      await flush();
    },
    counts: () => ({ requestPermissionCalls, retryCalls }),
  };
}

test("vendor prompt appears when permission is default and registers after the click", async () => {
  const ctx = runPrompt({ permission: "default", requestResult: "granted" });
  assert.equal(ctx.card.hidden, false);
  assert.equal(ctx.btn.textContent, "Turn on order notifications");

  await ctx.click();

  const { requestPermissionCalls, retryCalls } = ctx.counts();
  assert.equal(requestPermissionCalls, 1);
  assert.equal(retryCalls, 1);
  assert.equal(ctx.btn.disabled, false);
  assert.equal(ctx.statusEl.textContent, "Order notifications are on.");
  assert.equal(ctx.localStorage.getItem("fcm_token:vendor-1"), "registered-token");
  assert.equal(ctx.card.hidden, true);
});

test("vendor prompt stays hidden when permission is granted and a token is cached", () => {
  const ctx = runPrompt({ permission: "granted", token: "cached-token" });
  assert.equal(ctx.card.hidden, true);
  assert.deepEqual(ctx.counts(), { requestPermissionCalls: 0, retryCalls: 0 });
});

test("denied permission explains the block and never calls retry", async () => {
  const ctx = runPrompt({ permission: "denied", requestResult: "denied" });
  assert.equal(ctx.card.hidden, false);
  assert.equal(ctx.btn.textContent, "Retry notifications");
  assert.match(ctx.statusEl.textContent, /blocked/i);

  await ctx.click();

  const { requestPermissionCalls, retryCalls } = ctx.counts();
  assert.equal(requestPermissionCalls, 1);
  assert.equal(retryCalls, 0);
  assert.match(ctx.statusEl.textContent, /blocked/i);
  assert.equal(ctx.btn.disabled, false);
});

test("vendor header exposes explicit vendor FCM endpoints and prompt markup exists", () => {
  assert.match(
    HEADER_EJS,
    /currentUser\.role === "vendor"[\s\S]*window\.__FCM_REGISTER_URL__ = "\/api\/fcm\/register"/,
  );
  assert.match(
    HEADER_EJS,
    /window\.__FCM_UNREGISTER_URL__ = "\/api\/fcm\/unregister"/,
  );
  assert.match(PROMPT_EJS, /id="vendor-notifications-card"/);
  assert.match(PROMPT_EJS, /id="vendor-notifications-btn"/);
  assert.match(PROMPT_EJS, /vendor-notifications-prompt\.js/);
  assert.match(PENDING_EJS, /id="vendor-sound-prompt"/);
  assert.match(PENDING_EJS, /id="vendor-sound-enable-btn"/);
  assert.match(PENDING_EJS, /gestureEvents = \["pointerdown", "touchstart", "click", "keydown"\]/);
  assert.match(PENDING_EJS, /prime\(audio\)/);
});

test("vendor alerts stay prominent while student order-ready is sound+popup only", () => {
  for (const source of [SW_TEMPLATE_SRC, FCM_SW_SRC, FIREBASE_CLIENT_SRC]) {
    assert.match(source, /isStudentOrderReady = data\.type === "order_ready"/);
    assert.match(source, /requireInteraction: !isStudentOrderReady/);
    assert.match(source, /silent: false/);
    assert.match(source, /vibrate: isStudentOrderReady \? \[200\] : \[400, 200, 400, 200, 400\]/);
  }
  assert.match(SW_TEMPLATE_SRC, /Your order is ready for pickup\./);
  assert.match(FIREBASE_CLIENT_SRC, /Your order is ready for pickup\./);
  assert.match(SW_TEMPLATE_SRC, /url\.pathname === "\/js\/firebase-client\.js"/);
  assert.match(SW_TEMPLATE_SRC, /fetch\(req, \{ cache: "no-store" \}\)/);
  assert.match(SW_TEMPLATE_SRC, /if \(payload\.notification\) return;/);
  assert.match(FCM_SW_SRC, /if \(payload\.notification\) return;/);
});

test("TWA delegation loops a custom vendor ringtone but leaves student one-shot", () => {
  const twaRoot = path.join(ROOT, "android", "flashfoods-twa", "app", "src", "main");
  const manifest = fs.readFileSync(path.join(twaRoot, "AndroidManifest.xml"), "utf8");
  const gradle = fs.readFileSync(
    path.join(ROOT, "android", "flashfoods-twa", "app", "build.gradle"),
    "utf8",
  );
  assert.match(manifest, /\.DelegationService/);
  assert.match(manifest, /android:scheme="upi"/);
  assert.ok(fs.existsSync(path.join(twaRoot, "res", "raw", "ringing_sound.mp3")));
  assert.match(gradle, /enableNotifications: true/);
  assert.match(TWA_DELEGATION_SRC, /IMPORTANCE_HIGH/);
  assert.match(TWA_DELEGATION_SRC, /R\.raw\.ringing_sound/);
  assert.match(TWA_DELEGATION_SRC, /USAGE_NOTIFICATION_RINGTONE/);
  assert.match(TWA_DELEGATION_SRC, /FLAG_INSISTENT/);
  assert.match(TWA_DELEGATION_SRC, /flags &= ~Notification\.FLAG_ONLY_ALERT_ONCE/);
  assert.match(TWA_DELEGATION_SRC, /getActiveNotifications/);
  assert.match(
    TWA_DELEGATION_SRC,
    /isVendorNewOrder[\s\S]*super\.onNotifyNotificationWithChannel/,
  );
});

test("TWA student order-ready uses a HIGH importance heads-up channel without insistent flag", () => {
  assert.match(TWA_DELEGATION_SRC, /STUDENT_CHANNEL_ID = "flashfoods_student_order_ready_v2"/);
  assert.match(TWA_DELEGATION_SRC, /STUDENT_CHANNEL_NAME = "Order ready heads-up"/);
  assert.match(TWA_DELEGATION_SRC, /STUDENT_CHANNEL_NAME[\s\S]*NotificationManager\.IMPORTANCE_HIGH/);
  assert.match(TWA_DELEGATION_SRC, /setPriority\(Notification\.PRIORITY_HIGH\)/);
  assert.match(TWA_DELEGATION_SRC, /setDefaults\(Notification\.DEFAULT_SOUND \| Notification\.DEFAULT_VIBRATE\)/);
  assert.match(TWA_DELEGATION_SRC, /setAutoCancel\(true\)/);
  assert.match(TWA_DELEGATION_SRC, /setVisibility\(Notification\.VISIBILITY_PUBLIC\)/);
  assert.match(TWA_DELEGATION_SRC, /setOnlyAlertOnce\(false\)/);
  assert.match(TWA_DELEGATION_SRC, /setGroupAlertBehavior\(Notification\.GROUP_ALERT_ALL\)/);
  assert.match(TWA_DELEGATION_SRC, /USAGE_NOTIFICATION/);
  assert.match(TWA_DELEGATION_SRC, /ready\.flags &= ~Notification\.FLAG_INSISTENT/);
  assert.match(TWA_DELEGATION_SRC, /ready\.flags &= ~Notification\.FLAG_ONLY_ALERT_ONCE/);
});
