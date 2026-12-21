import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(
  path.join(__dirname, "..", "..", "public", "js", "notification-manager.js"),
  "utf8",
);

function loadManager() {
  const calls = [];
  const socket = {
    on() {},
    emit() {},
    disconnect() {},
  };
  const context = vm.createContext({
    console,
    performance: { now: () => 0 },
    HTMLMediaElement: { HAVE_CURRENT_DATA: 2 },
    Audio: class {
      constructor() {
        this.readyState = 2;
        this.networkState = 1;
      }
      addEventListener() {}
      load() {}
      play() {
        return Promise.resolve();
      }
      pause() {}
    },
    document: {
      title: "Flash Foods",
      visibilityState: "visible",
      hidden: false,
      addEventListener() {},
    },
    window: {
      FlashFoodsNative: {
        showVendorNotification(title, body, orderId) {
          calls.push(["show", title, body, orderId]);
        },
        cancelVendorNotification(orderId) {
          calls.push(["cancel", orderId]);
        },
      },
      location: { pathname: "/vendor/orders/pending" },
    },
    io() {
      return socket;
    },
  });

  vm.runInContext(source, context);
  const NotificationManager = vm.runInContext("NotificationManager", context);
  const manager = new NotificationManager("shop-1");
  manager.updateTitle = () => {};
  manager.updateSound = () => {};
  return { manager, calls };
}

test("native vendor notification appears with the first pending count", () => {
  const { manager, calls } = loadManager();

  manager.pendingOrderCount = 2;
  manager.updateState();

  assert.deepEqual(calls, [
    ["show", "New Order", "2 pending orders", "vendor-shop-1"],
  ]);
});

test("native vendor notification cancels when pending count reaches zero", () => {
  const { manager, calls } = loadManager();

  manager.pendingOrderCount = 0;
  manager.updateState();

  assert.deepEqual(calls, [["cancel", "vendor-shop-1"]]);
});
