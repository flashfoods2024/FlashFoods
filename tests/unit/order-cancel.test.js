import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { Order } from "../../models/Order.js";
import { cancelOrderPaid } from "../../utils/order-cancel.js";

let mongo;
let shopId;

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});

after(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await Order.deleteMany({});
  shopId = new mongoose.Types.ObjectId();
});

async function mkPaidOrder(overrides = {}) {
  return Order.create({
    customer: new mongoose.Types.ObjectId(),
    shop: shopId,
    items: [{ name: "A", price: 100, quantity: 1 }],
    total: 100,
    pickupOtp: "123456",
    status: "paid",
    paymentNote: "razorpay",
    razorpayPaymentId: "pay_abc",
    amountChargedPaise: 10000,
    refundStatus: "none",
    ...overrides,
  });
}

test("duplicate concurrent cancels trigger exactly one refund", async () => {
  const order = await mkPaidOrder();
  let refundCalls = 0;
  const refundFn = async () => {
    refundCalls++;
    await new Promise((r) => setTimeout(r, 25)); // widen the race window
    return { id: "rfnd_1" };
  };

  const [a, b] = await Promise.all([
    cancelOrderPaid({ orderId: String(order._id), shopId: String(shopId), refundFn }),
    cancelOrderPaid({ orderId: String(order._id), shopId: String(shopId), refundFn }),
  ]);

  const oks = [a, b].filter((r) => r.ok);
  assert.equal(oks.length, 1, "exactly one cancel should win the claim");
  assert.equal(refundCalls, 1, "the gateway must be called exactly once");

  const doc = await Order.findById(order._id).lean();
  assert.equal(doc.status, "cancelled");
  assert.equal(doc.refundStatus, "completed");
  assert.equal(doc.refundId, "rfnd_1");
  assert.ok(doc.refundProcessedAt instanceof Date);
});

test("a failed refund is not automatically retried (manual reconciliation)", async () => {
  const order = await mkPaidOrder();
  let refundCalls = 0;
  const refundFn = async () => {
    refundCalls++;
    throw new Error("gateway down");
  };

  const first = await cancelOrderPaid({
    orderId: String(order._id),
    shopId: String(shopId),
    refundFn,
  });
  assert.equal(first.ok, false);
  assert.equal(first.reason, "refund_failed");

  // A retry must NOT reach the gateway again.
  const second = await cancelOrderPaid({
    orderId: String(order._id),
    shopId: String(shopId),
    refundFn,
  });
  assert.equal(second.ok, false);
  assert.equal(second.reason, "conflict");
  assert.equal(refundCalls, 1, "failed refund must not be retried automatically");

  const doc = await Order.findById(order._id).lean();
  assert.equal(doc.status, "paid");
  assert.equal(doc.refundStatus, "failed");
});

test("mock orders cancel without touching a gateway", async () => {
  const order = await mkPaidOrder({ paymentNote: "mock", razorpayPaymentId: "" });
  let refundCalls = 0;
  const result = await cancelOrderPaid({
    orderId: String(order._id),
    shopId: String(shopId),
    refundFn: async () => {
      refundCalls++;
      return {};
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.refunded, false);
  assert.equal(refundCalls, 0);
  const doc = await Order.findById(order._id).lean();
  assert.equal(doc.status, "cancelled");
});

test("cancel rejects orders that are not paid", async () => {
  const order = await mkPaidOrder({ status: "accepted" });
  const result = await cancelOrderPaid({
    orderId: String(order._id),
    shopId: String(shopId),
    refundFn: async () => ({}),
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "invalid_status");
});

test("a failed refund persists the exact error into the paymentRecovery ledger", async () => {
  const order = await mkPaidOrder();
  const refundFn = async () => {
    throw new Error("Authentication failed");
  };

  const result = await cancelOrderPaid({
    orderId: String(order._id),
    shopId: String(shopId),
    refundFn,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "refund_failed");

  const doc = await Order.findById(order._id).lean();
  assert.equal(doc.refundStatus, "failed");
  assert.equal(doc.paymentRecovery.state, "manual_review");
  assert.equal(doc.paymentRecovery.reason, "refund_failed");
  assert.equal(doc.paymentRecovery.lastError, "Authentication failed");
});

test("a Razorpay-shaped error (no .message) persists the description, never [object Object]", async () => {
  const order = await mkPaidOrder();
  const refundFn = async () => {
    // Razorpay SDK normalizeError throws { statusCode, error: { code, description } }.
    throw {
      statusCode: 400,
      error: { code: "BAD_REQUEST_ERROR", description: "Payment not found" },
    };
  };

  await cancelOrderPaid({
    orderId: String(order._id),
    shopId: String(shopId),
    refundFn,
  });

  const doc = await Order.findById(order._id).lean();
  assert.equal(doc.refundStatus, "failed");
  assert.equal(doc.paymentRecovery.lastError, "Payment not found");
});

test("retry refunds a failed order once and cancels it", async () => {
  const order = await mkPaidOrder({ refundStatus: "failed" });
  let refundCalls = 0;
  const refundFn = async () => {
    refundCalls++;
    return { id: "rfnd_2" };
  };

  const result = await cancelOrderPaid({
    orderId: String(order._id),
    shopId: String(shopId),
    refundFn,
    retry: true,
  });
  assert.equal(result.ok, true);
  assert.equal(result.refunded, true);
  assert.equal(refundCalls, 1);

  const doc = await Order.findById(order._id).lean();
  assert.equal(doc.status, "cancelled");
  assert.equal(doc.refundStatus, "completed");
  assert.equal(doc.refundId, "rfnd_2");
  assert.equal(doc.paymentRecovery.state, "refunded");
});

test("retry is refused unless the order is in refundStatus failed", async () => {
  const order = await mkPaidOrder(); // refundStatus "none"
  let refundCalls = 0;
  const result = await cancelOrderPaid({
    orderId: String(order._id),
    shopId: String(shopId),
    refundFn: async () => {
      refundCalls++;
      return {};
    },
    retry: true,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "invalid_status");
  assert.equal(refundCalls, 0);
});

test("concurrent retries reach the gateway exactly once", async () => {
  const order = await mkPaidOrder({ refundStatus: "failed" });
  let refundCalls = 0;
  const refundFn = async () => {
    refundCalls++;
    await new Promise((r) => setTimeout(r, 25));
    return { id: "rfnd_3" };
  };

  const [a, b] = await Promise.all([
    cancelOrderPaid({ orderId: String(order._id), shopId: String(shopId), refundFn, retry: true }),
    cancelOrderPaid({ orderId: String(order._id), shopId: String(shopId), refundFn, retry: true }),
  ]);

  const oks = [a, b].filter((r) => r.ok);
  assert.equal(oks.length, 1, "exactly one retry should win the claim");
  assert.equal(refundCalls, 1, "the gateway must be called exactly once");
});

test("retry finalizes when the gateway reports the money already refunded", async () => {
  const order = await mkPaidOrder({ refundStatus: "failed" });
  const result = await cancelOrderPaid({
    orderId: String(order._id),
    shopId: String(shopId),
    // refundViaRazorpay returns this sentinel when amount_refunded >= charged.
    refundFn: async () => ({ id: "" }),
    retry: true,
  });
  assert.equal(result.ok, true);
  const doc = await Order.findById(order._id).lean();
  assert.equal(doc.status, "cancelled");
  assert.equal(doc.refundStatus, "completed");
  assert.equal(doc.refundId, "");
});
