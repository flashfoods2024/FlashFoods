import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { Shop } from "../../models/Shop.js";
import { User } from "../../models/User.js";
import { Order } from "../../models/Order.js";
import { DailyOrderCounter } from "../../models/DailyOrderCounter.js";
import {
  allocateDailyNumber,
  dailyBusinessDateFor,
  formatDailyNumber,
} from "../../utils/daily-order-number.js";
import { createOrderWithInventory } from "../../utils/inventory.js";
import { ensureCriticalIndexes } from "../../utils/db-readiness.js";

let mongo;
let mongoUri;
let shopA;
let shopB;
let student;

before(async () => {
  mongo = await MongoMemoryServer.create();
  mongoUri = mongo.getUri();
  await mongoose.connect(mongoUri);
  await ensureCriticalIndexes();
});

after(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([
    Shop.deleteMany({}),
    User.deleteMany({}),
    Order.deleteMany({}),
    DailyOrderCounter.deleteMany({}),
  ]);
  shopA = await Shop.create({ name: "Shop A", slug: "shop-a-daily" });
  shopB = await Shop.create({ name: "Shop B", slug: "shop-b-daily" });
  student = await User.create({
    name: "Student",
    email: "s.daily@flashfoods.test",
    passwordHash: "h",
    role: "student",
  });
});

function orderData(overrides = {}) {
  return {
    customer: student._id,
    items: [{ name: "Meal", price: 100, quantity: 1 }],
    total: 100,
    pickupOtp: "654321",
    status: "ready_for_pickup",
    ...overrides,
  };
}

// Formatting: zero-padded 001-999, natural expansion past 999.
test("formatDailyNumber pads 1-999 and expands naturally past 999", () => {
  assert.equal(formatDailyNumber(1), "001");
  assert.equal(formatDailyNumber(9), "009");
  assert.equal(formatDailyNumber(999), "999");
  assert.equal(formatDailyNumber(1000), "1000");
  assert.equal(formatDailyNumber(12345), "12345");
  assert.equal(formatDailyNumber(0), null);
  assert.equal(formatDailyNumber(-3), null);
  assert.equal(formatDailyNumber(Number.NaN), null);
});

// IST midnight boundaries: 18:29:59Z is still the prior IST date.
test("dailyBusinessDateFor cuts on Asia/Kolkata midnights, not UTC", () => {
  assert.equal(dailyBusinessDateFor(new Date("2026-06-01T18:29:59.000Z")), "2026-06-01");
  assert.equal(dailyBusinessDateFor(new Date("2026-06-01T18:30:00.000Z")), "2026-06-02");
});

test("allocation is sequential per shop per day", async () => {
  assert.equal(await allocateDailyNumber({ shopId: shopA._id, businessDate: "2026-06-02" }), 1);
  assert.equal(await allocateDailyNumber({ shopId: shopA._id, businessDate: "2026-06-02" }), 2);
  assert.equal(await allocateDailyNumber({ shopId: shopA._id, businessDate: "2026-06-02" }), 3);
});

test("vendor counters are independent", async () => {
  assert.equal(await allocateDailyNumber({ shopId: shopA._id, businessDate: "2026-06-02" }), 1);
  assert.equal(await allocateDailyNumber({ shopId: shopB._id, businessDate: "2026-06-02" }), 1);
  assert.equal(await allocateDailyNumber({ shopId: shopA._id, businessDate: "2026-06-02" }), 2);
});

test("counters reset on a new business date", async () => {
  assert.equal(await allocateDailyNumber({ shopId: shopA._id, businessDate: "2026-06-02" }), 1);
  assert.equal(await allocateDailyNumber({ shopId: shopA._id, businessDate: "2026-06-03" }), 1);
});

test("concurrent allocations never share a number", async () => {
  const results = await Promise.all(
    Array.from({ length: 10 }, () =>
      allocateDailyNumber({ shopId: shopA._id, businessDate: "2026-06-02" }),
    ),
  );
  assert.deepEqual([...results].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test("concurrent first-time counter creation single-wins via retry", async () => {
  const results = await Promise.all([
    allocateDailyNumber({ shopId: shopA._id, businessDate: "2026-06-02" }),
    allocateDailyNumber({ shopId: shopA._id, businessDate: "2026-06-02" }),
  ]);
  assert.deepEqual([...results].sort(), [1, 2]);
  assert.equal(await DailyOrderCounter.countDocuments({ shop: shopA._id }), 1);
});

test("partial unique index coexists with historical orders lacking numbers", async () => {
  await Order.create(orderData({ shop: shopA._id }));
  await Order.create(orderData({ shop: shopA._id }));
  const numbered = await Order.create(
    orderData({ shop: shopA._id, dailyOrderDate: "2026-06-02", dailyOrderNumber: 1 }),
  );
  assert.equal(numbered.dailyOrderNumber, 1);
  // Exact duplicate is rejected.
  await assert.rejects(
    Order.create(orderData({ shop: shopA._id, dailyOrderDate: "2026-06-02", dailyOrderNumber: 1 })),
    /E11000|duplicate key/,
  );
  // Same number on another date or another shop is fine.
  await Order.create(orderData({ shop: shopA._id, dailyOrderDate: "2026-06-03", dailyOrderNumber: 1 }));
  await Order.create(orderData({ shop: shopB._id, dailyOrderDate: "2026-06-02", dailyOrderNumber: 1 }));
});

test("sparse checkoutAttemptId index ignores keyless historical orders", async () => {
  await Order.create(orderData({ shop: shopA._id }));
  await Order.create(orderData({ shop: shopA._id }));
  await Order.create(orderData({ shop: shopA._id, checkoutAttemptId: "550e8400-e29b-41d4-a716-446655440000" }));
  await assert.rejects(
    Order.create(orderData({ shop: shopA._id, checkoutAttemptId: "550e8400-e29b-41d4-a716-446655440000" })),
    /E11000|duplicate key/,
  );
});

test("createOrderWithInventory stamps a sequential daily number and date", async () => {
  const first = await createOrderWithInventory({
    shopId: shopA._id,
    orderData: orderData({ shop: shopA._id, status: "pending_payment" }),
  });
  assert.equal(first.dailyOrderNumber, 1);
  assert.equal(first.dailyOrderDate, dailyBusinessDateFor(new Date()));
  const second = await createOrderWithInventory({
    shopId: shopA._id,
    orderData: orderData({ shop: shopA._id, status: "pending_payment" }),
  });
  assert.equal(second.dailyOrderNumber, 2);
  assert.equal(second.dailyOrderDate, first.dailyOrderDate);
});

test("a failed Order.create leaves a gap that is never reassigned", async () => {
  const first = await createOrderWithInventory({
    shopId: shopA._id,
    orderData: orderData({ shop: shopA._id, status: "pending_payment" }),
  });
  assert.equal(first.dailyOrderNumber, 1);
  // Missing total fails validation AFTER the counter allocated 2.
  await assert.rejects(
    createOrderWithInventory({
      shopId: shopA._id,
      orderData: { ...orderData({ shop: shopA._id }), total: undefined },
    }),
  );
  const second = await createOrderWithInventory({
    shopId: shopA._id,
    orderData: orderData({ shop: shopA._id, status: "pending_payment" }),
  });
  assert.equal(second.dailyOrderNumber, first.dailyOrderNumber + 2);
});

test("readiness gate resolves when indexes can be ensured", async () => {
  await ensureCriticalIndexes();
  const names = (await Order.collection.listIndexes().toArray()).map((index) => index.name);
  assert.ok(names.some((name) => name.includes("dailyOrderDate")), `order indexes present: ${names}`);
  const counterNames = (await DailyOrderCounter.collection.listIndexes().toArray()).map(
    (index) => index.name,
  );
  assert.ok(counterNames.some((name) => name.includes("businessDate")), `counter indexes present: ${counterNames}`);
});

test("readiness gate rejects when Mongo is unreachable (fail closed)", async () => {
  await mongoose.disconnect();
  try {
    await assert.rejects(ensureCriticalIndexes());
  } finally {
    await mongoose.connect(mongoUri);
  }
});
