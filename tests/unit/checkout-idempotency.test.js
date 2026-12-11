import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { Shop } from "../../models/Shop.js";
import { User } from "../../models/User.js";
import { Order } from "../../models/Order.js";
import { createOrderWithInventory } from "../../utils/inventory.js";
import {
  checkoutInProgressBody,
  findReusableCheckout,
  isDuplicateCheckoutAttempt,
  normalizeCheckoutAttemptId,
  razorpayReuseResponse,
  resolveCheckoutAttemptId,
} from "../../utils/checkout-idempotency.js";

const KEY = "550e8400-e29b-41d4-a716-446655440000";

let mongo;
let shopA;
let shopB;
let student;
let otherStudent;

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});

after(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([Shop.deleteMany({}), User.deleteMany({}), Order.deleteMany({})]);
  shopA = await Shop.create({ name: "Shop A", slug: "shop-a-idem" });
  shopB = await Shop.create({ name: "Shop B", slug: "shop-b-idem" });
  student = await User.create({
    name: "Student",
    email: "s.idem@flashfoods.test",
    passwordHash: "h",
    role: "student",
  });
  otherStudent = await User.create({
    name: "Other",
    email: "o.idem@flashfoods.test",
    passwordHash: "h",
    role: "student",
  });
});

function pendingOrderData(overrides = {}) {
  return {
    customer: student._id,
    shop: shopA._id,
    items: [{ name: "Meal", price: 100, quantity: 1 }],
    total: 100,
    pickupOtp: "654321",
    status: "pending_payment",
    razorpayOrderId: `order_test_${Math.random().toString(36).slice(2)}`,
    ...overrides,
  };
}

test("normalizeCheckoutAttemptId accepts UUID-shaped keys and rejects junk", () => {
  assert.equal(normalizeCheckoutAttemptId(KEY), KEY);
  assert.equal(normalizeCheckoutAttemptId("  short  "), null);
  assert.equal(normalizeCheckoutAttemptId(""), null);
  assert.equal(normalizeCheckoutAttemptId(null), null);
  assert.equal(normalizeCheckoutAttemptId("x".repeat(65)), null);
  assert.equal(normalizeCheckoutAttemptId("not a key!"), null);
});

test("findReusableCheckout returns only pending_payment orders of the same customer and shop", async () => {
  const pending = await createOrderWithInventory({
    shopId: shopA._id,
    orderData: { ...pendingOrderData(), checkoutAttemptId: KEY },
  });
  const found = await findReusableCheckout({
    checkoutAttemptId: KEY,
    customerId: student._id,
    shopId: shopA._id,
  });
  assert.equal(String(found._id), String(pending._id));
  assert.equal(found.dailyOrderNumber, pending.dailyOrderNumber);

  assert.equal(
    await findReusableCheckout({ checkoutAttemptId: KEY, customerId: otherStudent._id, shopId: shopA._id }),
    null,
  );
  assert.equal(
    await findReusableCheckout({ checkoutAttemptId: KEY, customerId: student._id, shopId: shopB._id }),
    null,
  );
  assert.equal(await findReusableCheckout({ checkoutAttemptId: null, customerId: student._id, shopId: shopA._id }), null);
});

test("findReusableCheckout ignores paid and cancelled orders", async () => {
  for (const status of ["paid", "cancelled"]) {
    await Order.deleteMany({});
    await createOrderWithInventory({
      shopId: shopA._id,
      orderData: { ...pendingOrderData(), status, checkoutAttemptId: KEY },
    });
    assert.equal(
      await findReusableCheckout({ checkoutAttemptId: KEY, customerId: student._id, shopId: shopA._id }),
      null,
      `${status} orders are never reused`,
    );
  }
});

test("isDuplicateCheckoutAttempt matches only the checkoutAttemptId index", () => {
  assert.equal(isDuplicateCheckoutAttempt({ code: 11000, keyPattern: { checkoutAttemptId: 1 } }), true);
  assert.equal(
    isDuplicateCheckoutAttempt({ code: 11000, keyValue: { checkoutAttemptId: KEY } }),
    true,
  );
  assert.equal(isDuplicateCheckoutAttempt({ code: 11000, keyPattern: { razorpayOrderId: 1 } }), false);
  assert.equal(isDuplicateCheckoutAttempt({ code: 11001 }), false);
  assert.equal(isDuplicateCheckoutAttempt(new Error("boom")), false);
});

test("resolveCheckoutAttemptId reuses pending, mints fresh for stale keys", async () => {
  const fresh = "660e8400-e29b-41d4-a716-446655440001";
  assert.deepEqual(
    await resolveCheckoutAttemptId({ checkoutAttemptId: fresh, customerId: student._id, shopId: shopA._id }),
    { checkoutAttemptId: fresh },
  );

  const pending = await createOrderWithInventory({
    shopId: shopA._id,
    orderData: { ...pendingOrderData(), checkoutAttemptId: KEY },
  });
  const reused = await resolveCheckoutAttemptId({
    checkoutAttemptId: KEY,
    customerId: student._id,
    shopId: shopA._id,
  });
  assert.equal(String(reused.reusable._id), String(pending._id));

  // Key now belongs to a finished (paid) order: mint fresh, never re-store.
  await Order.updateOne({ _id: pending._id }, { $set: { status: "paid" } });
  const rotated = await resolveCheckoutAttemptId({
    checkoutAttemptId: KEY,
    customerId: student._id,
    shopId: shopA._id,
  });
  assert.ok(!("reusable" in rotated));
  assert.ok(rotated.checkoutAttemptId && rotated.checkoutAttemptId !== KEY);
});

test("duplicate key creation fails closed and the winner keeps its number", async () => {
  const first = await createOrderWithInventory({
    shopId: shopA._id,
    orderData: { ...pendingOrderData(), checkoutAttemptId: KEY },
  });
  const second = createOrderWithInventory({
    shopId: shopA._id,
    orderData: { ...pendingOrderData(), checkoutAttemptId: KEY },
  });
  await assert.rejects(second, /E11000|duplicate key/);
  try {
    await second;
    assert.fail("expected the duplicate create to reject");
  } catch (error) {
    assert.equal(isDuplicateCheckoutAttempt(error), true);
  }
  const winner = await findReusableCheckout({
    checkoutAttemptId: KEY,
    customerId: student._id,
    shopId: shopA._id,
  });
  assert.equal(String(winner._id), String(first._id));
  assert.equal(winner.dailyOrderNumber, first.dailyOrderNumber);
});

test("concurrent same-key creates produce exactly one order", async () => {
  const attempts = [
    createOrderWithInventory({ shopId: shopA._id, orderData: { ...pendingOrderData(), checkoutAttemptId: KEY } }),
    createOrderWithInventory({ shopId: shopA._id, orderData: { ...pendingOrderData(), checkoutAttemptId: KEY } }),
  ];
  const results = await Promise.allSettled(attempts);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
  assert.equal(await Order.countDocuments({ checkoutAttemptId: KEY }), 1);
});

test("razorpayReuseResponse rebuilds the initiate contract server-side", () => {
  const body = razorpayReuseResponse({ razorpayOrderId: "order_abc", total: 250 }, "key_123");
  assert.deepEqual(body, { id: "order_abc", amount: 25000, currency: "INR", key_id: "key_123" });
});

test("checkoutInProgressBody carries the 409 reuse code and order id", () => {
  const body = checkoutInProgressBody({ _id: new mongoose.Types.ObjectId("64f000000000000000000001") });
  assert.equal(body.code, "CHECKOUT_IN_PROGRESS");
  assert.equal(body.orderId, "64f000000000000000000001");
});
