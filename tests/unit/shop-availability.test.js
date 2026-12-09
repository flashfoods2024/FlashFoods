import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { Shop } from "../../models/Shop.js";
import {
  shopAvailabilityPayload,
  recordShopAvailability,
  synchronizeShopAvailability,
} from "../../utils/shop-availability.js";
import {
  effectiveManualOpen,
  isManualOverrideExpired,
  isShopAvailable,
  getShopAvailability,
} from "../../utils/shop-hours.js";

let mongo;
let shopNumber = 0;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workerPath = path.join(__dirname, "..", "fixtures", "shop-availability-worker.mjs");

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});

beforeEach(async () => {
  await Shop.deleteMany({});
});

after(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

function atIst(hour, minute = 0) {
  return new Date(Date.UTC(2026, 8, 20, hour, minute - 330));
}

async function createShop(fields = {}) {
  shopNumber += 1;
  return Shop.create({
    name: `Availability Shop ${shopNumber}`,
    slug: `availability-shop-${shopNumber}`,
    ...fields,
  });
}

test("payload follows same-day opening-inclusive and closing-exclusive boundaries", () => {
  const shop = {
    _id: "shop-same-day",
    isOpen: true,
    isActive: true,
    openingTime: "9:00",
    closingTime: "17:00",
  };

  const opening = shopAvailabilityPayload(shop, atIst(9));
  assert.equal(opening.available, true);
  assert.equal(opening.label, "Open");
  assert.equal(opening.reason, "open");
  assert.equal(opening.openingTime, "09:00");
  assert.equal(opening.closingTime, "17:00");

  const closing = shopAvailabilityPayload(shop, atIst(17));
  assert.equal(closing.available, false);
  assert.equal(closing.label, "Closed");
  assert.equal(closing.reason, "hours");
});

test("overnight payload uses the existing shop-hours contract", () => {
  const shop = {
    _id: "shop-overnight",
    isOpen: true,
    isActive: true,
    openingTime: "22:00",
    closingTime: "02:00",
  };

  assert.equal(shopAvailabilityPayload(shop, atIst(23)).available, true);
  assert.equal(shopAvailabilityPayload(shop, atIst(1)).available, true);
  assert.equal(shopAvailabilityPayload(shop, atIst(2)).available, false);
});

test("manual close remains closed at opening, active false wins, and no hours fall back to manual state", () => {
  const manuallyClosed = shopAvailabilityPayload(
    {
      _id: "shop-manual-close",
      isOpen: false,
      isActive: true,
      openingTime: "09:00",
      closingTime: "17:00",
    },
    atIst(9),
  );
  assert.equal(manuallyClosed.isOpen, false);
  assert.equal(manuallyClosed.available, false);
  assert.equal(manuallyClosed.reason, "manual");

  const inactive = shopAvailabilityPayload(
    { _id: "shop-inactive", isOpen: true, isActive: false },
    atIst(12),
  );
  assert.equal(inactive.isOpen, true);
  assert.equal(inactive.isActive, false);
  assert.equal(inactive.available, false);
  assert.equal(inactive.reason, "inactive");

  const noHours = shopAvailabilityPayload(
    { _id: "shop-no-hours", isOpen: true, isActive: true },
    atIst(12),
  );
  assert.equal(noHours.available, true);
  assert.equal(noHours.reason, "open");
  assert.equal(noHours.configured, false);
  assert.equal(noHours.openingTime, null);
  assert.equal(noHours.hoursLabel, "Hours not set");
});

test("a manual close from a previous IST day expires at midnight and follows the schedule", () => {
  const yesterdayClose = new Date(atIst(9).getTime() - 24 * 60 * 60 * 1000);
  const expired = {
    _id: "shop-expired-close",
    isOpen: false,
    manualOverrideAt: yesterdayClose,
    isActive: true,
    openingTime: "09:00",
    closingTime: "17:00",
  };

  assert.equal(isManualOverrideExpired(expired, atIst(10)), true);
  assert.equal(effectiveManualOpen(expired, atIst(10)), true);
  assert.equal(isShopAvailable(expired, atIst(10)), true);
  assert.equal(getShopAvailability(expired, atIst(10)).available, true);
  const payload = shopAvailabilityPayload(expired, atIst(10));
  assert.equal(payload.available, true);
  assert.equal(payload.reason, "open");
  assert.equal(payload.isOpen, false, "persisted manual value is kept for the next toggle");

  const sameDay = {
    ...expired,
    _id: "shop-same-day-close",
    manualOverrideAt: atIst(8),
  };
  assert.equal(isManualOverrideExpired(sameDay, atIst(10)), false);
  assert.equal(isShopAvailable(sameDay, atIst(10)), false);
  assert.equal(shopAvailabilityPayload(sameDay, atIst(10)).reason, "manual");

  const legacy = {
    _id: "shop-legacy-close",
    isOpen: false,
    isActive: true,
    openingTime: "09:00",
    closingTime: "17:00",
  };
  assert.equal(isManualOverrideExpired(legacy, atIst(10)), false);
  assert.equal(isShopAvailable(legacy, atIst(10)), false);
});

test("recording is a no-op for repeats but detects manual and normalized-hours changes", () => {
  const shop = {
    _id: "shop-signature",
    isOpen: true,
    isActive: true,
    openingTime: "09:00",
    closingTime: "17:00",
  };
  const now = atIst(10);

  assert.equal(recordShopAvailability(shop, now), true);
  assert.equal(recordShopAvailability(shop, now), false);
  assert.equal(
    recordShopAvailability({ ...shop, openingTime: "9:00" }, now),
    false,
  );

  const widerHours = { ...shop, openingTime: "08:00", closingTime: "18:00" };
  assert.equal(recordShopAvailability(widerHours, now), true);

  const manualClose = { ...widerHours, isOpen: false };
  assert.equal(recordShopAvailability(manualClose, now), true);

  const scheduledClosed = {
    ...shop,
    _id: "shop-manual-signature",
    openingTime: "11:00",
    closingTime: "17:00",
  };
  assert.equal(recordShopAvailability(scheduledClosed, now), true);
  assert.equal(
    recordShopAvailability({ ...scheduledClosed, isOpen: false }, now),
    true,
  );
});

test("sweep emits only changed payloads at a shared opening boundary with a narrow projection", async () => {
  const shop = await createShop({
    isOpen: true,
    isActive: true,
    openingTime: "09:00",
    closingTime: "17:00",
  });
  const storedBefore = await Shop.findById(shop._id).lean();
  const events = [];
  let observedShopKeys;
  const onChange = async (changedShop, payload) => {
    observedShopKeys = Object.keys(changedShop).sort();
    events.push({ shopId: String(changedShop._id), payload });
  };

  const before = await synchronizeShopAvailability({
    onChange,
    now: atIst(8, 59),
  });
  const atOpening = await synchronizeShopAvailability({
    onChange,
    now: atIst(9),
  });
  const repeat = await synchronizeShopAvailability({
    onChange,
    now: atIst(9),
  });

  assert.deepEqual(before, { scanned: 1, emitted: 1, failed: 0 });
  assert.deepEqual(atOpening, { scanned: 1, emitted: 1, failed: 0 });
  assert.deepEqual(repeat, { scanned: 1, emitted: 0, failed: 0 });
  assert.deepEqual(events.map(({ payload }) => payload.available), [false, true]);
  assert.equal(events[0].shopId, String(shop._id));
  assert.deepEqual(observedShopKeys, [
    "_id",
    "closingTime",
    "isActive",
    "isOpen",
    "manualOverrideAt",
    "openingTime",
    "updatedAt",
  ]);
  assert.deepEqual(Object.keys(events[0].payload).sort(), [
    "available",
    "closingTime",
    "configured",
    "hoursLabel",
    "isActive",
    "isOpen",
    "label",
    "openingTime",
    "reason",
  ]);
  const storedAfter = await Shop.findById(shop._id).lean();
  assert.deepEqual(storedAfter, storedBefore);
});

test("callback errors are counted, retried later, and do not hide later shops", async () => {
  const shops = [];
  for (let i = 0; i < 3; i += 1) shops.push(await createShop());
  const failedShopId = String(shops[0]._id);
  const called = [];
  const summary = await synchronizeShopAvailability({
    onChange: async (shop) => {
      called.push(String(shop._id));
      if (String(shop._id) === failedShopId) {
        throw new Error("broadcast failed");
      }
    },
    now: atIst(12),
  });

  assert.deepEqual(summary, { scanned: 3, emitted: 2, failed: 1 });
  assert.deepEqual(called, [
    String(shops[0]._id),
    String(shops[1]._id),
    String(shops[2]._id),
  ]);

  const retry = [];
  const retrySummary = await synchronizeShopAvailability({
    onChange: async (shop) => retry.push(String(shop._id)),
    now: atIst(12),
  });
  assert.deepEqual(retrySummary, { scanned: 3, emitted: 1, failed: 0 });
  assert.deepEqual(retry, [failedShopId]);
});

test("payload and record do not mutate shop objects or expose unrelated fields", () => {
  const shop = Object.freeze({
    _id: "shop-immutable",
    name: "Private-ish display field",
    email: "vendor@example.test",
    isOpen: true,
    isActive: true,
    openingTime: "09:00",
    closingTime: "17:00",
  });
  const before = { ...shop };
  const payload = shopAvailabilityPayload(shop, atIst(12));
  assert.equal(Object.hasOwn(payload, "name"), false);
  assert.equal(Object.hasOwn(payload, "email"), false);
  assert.equal(recordShopAvailability(shop, atIst(12)), true);
  assert.equal(recordShopAvailability(shop, atIst(12)), false);

  assert.deepEqual(shop, before);
});

test("older sweep observations cannot replace a newer route write", () => {
  const older = {
    _id: "shop-write-order",
    isOpen: true,
    isActive: true,
    updatedAt: new Date("2026-09-20T07:00:00.000Z"),
  };
  const newer = {
    ...older,
    isOpen: false,
    updatedAt: new Date("2026-09-20T07:01:00.000Z"),
  };

  assert.equal(recordShopAvailability(older, atIst(12)), true);
  assert.equal(recordShopAvailability(newer, atIst(12, 1)), true);
  assert.equal(recordShopAvailability(older, atIst(12, 2)), false);
  assert.equal(recordShopAvailability(newer, atIst(12, 1)), false);

  const sameDatabaseVersion = {
    _id: "shop-evaluation-order",
    isOpen: true,
    isActive: true,
    openingTime: "09:00",
    closingTime: "17:00",
    updatedAt: new Date("2026-09-20T07:00:00.000Z"),
  };
  assert.equal(recordShopAvailability(sameDatabaseVersion, atIst(8, 59)), true);
  assert.equal(recordShopAvailability(sameDatabaseVersion, atIst(9)), true);
  assert.equal(recordShopAvailability(sameDatabaseVersion, atIst(8, 59)), false);
  assert.equal(recordShopAvailability(sameDatabaseVersion, atIst(9)), false);
});

test("independent app processes each publish the same scheduled boundary", { timeout: 60000 }, async () => {
  const shop = await createShop({
    isOpen: true,
    isActive: true,
    openingTime: "09:00",
    closingTime: "17:00",
  });
  const times = [atIst(16, 59).toISOString(), atIst(17).toISOString()];

  function runWorker() {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [workerPath], {
        env: {
          ...process.env,
          MONGODB_URI: mongo.getUri(),
          SHOP_AVAILABILITY_TIMES: JSON.stringify(times),
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk) => { stdout += chunk; });
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      child.once("error", reject);
      child.once("exit", (code) => {
        if (code !== 0) return reject(new Error(stderr || `worker exited ${code}`));
        try {
          resolve(JSON.parse(stdout.trim()));
        } catch (error) {
          reject(error);
        }
      });
    });
  }

  const [workerA, workerB] = await Promise.all([runWorker(), runWorker()]);
  for (const result of [workerA, workerB]) {
    assert.deepEqual(result.events.map((event) => event.available), [true, false]);
    assert.ok(result.events.every((event) => event.shopId === String(shop._id)));
    assert.equal(result.before.emitted, 1);
    assert.equal(result.after.emitted, 1);
  }
});
