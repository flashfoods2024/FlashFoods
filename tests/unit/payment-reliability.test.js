// Payment reliability regression suite.
//
// Covers the failure mode from Build/Reports/FLASHFOODS_PAYMENT_FAILURE_ROOT_CAUSE_AUDIT.md:
// a captured Razorpay payment that the browser callback never reported. Every
// channel (browser verification, webhook, reconciliation) is exercised against
// an in-memory MongoDB and a fake gateway — no network, no real payment, no real
// refund.

import test, { before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import crypto from "crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { Shop } from "../../models/Shop.js";
import { User } from "../../models/User.js";
import { MenuItem } from "../../models/MenuItem.js";
import { Order } from "../../models/Order.js";
import { PickupSlotBooking } from "../../models/PickupSlotBooking.js";
import { webhooksRouter } from "../../routes/webhooks.js";
import { ordersRouter } from "../../routes/orders.js";
import { setRazorpayGatewayForTests, resetRazorpayGateway } from "../../utils/razorpay-gateway.js";
import {
  PENDING_PAYMENT_TTL_MS,
  expireStalePendingPaymentOrders,
} from "../../utils/inventory.js";
import {
  collectPendingPaymentHoldIds,
  reconcilePendingRazorpayPayments,
  reconcilePendingRazorpayPayment,
} from "../../utils/payment-reconciliation.js";
import { describePaymentState } from "../../utils/payment-confirmation.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIEWS_DIR = path.join(__dirname, "..", "..", "views");

const KEY_SECRET = "test_key_secret_value";
const WEBHOOK_SECRET = "test_webhook_secret_value";

let mongo;
let server;
let baseUrl;

let student;
let otherStudent;
let shop;
let customShop; // vendor-owned Razorpay account with no webhook secret
let item;

let orderCounter = 0;

// Fake gateway. Every payment path goes through utils/razorpay-gateway.js, so a
// single replacement covers browser verification, webhook and reconciliation.
const gateway = {
  payment: null,
  paymentError: null,
  orderPayments: [],
  orderPaymentsError: null,
  amountRefunded: 0,
  refundError: null,
  refundIds: [],
  calls: { fetchPayment: 0, orderPayments: 0, refund: 0 },
};

function resetGateway(overrides = {}) {
  gateway.payment = null;
  gateway.paymentError = null;
  gateway.orderPayments = [];
  gateway.orderPaymentsError = null;
  gateway.amountRefunded = 0;
  gateway.refundError = null;
  gateway.refundIds = [];
  gateway.calls = { fetchPayment: 0, orderPayments: 0, refund: 0 };
  Object.assign(gateway, overrides);
}

function capturedPayment({
  razorpayOrderId,
  paymentId = "pay_test_1",
  amount = 8800,
  currency = "INR",
  status = "captured",
} = {}) {
  return {
    id: paymentId,
    order_id: razorpayOrderId,
    amount,
    currency,
    status,
    captured: status === "captured",
    amount_refunded: 0,
  };
}

before(async () => {
  process.env.RAZORPAY_KEY_ID = "rzp_test_key_id";
  process.env.RAZORPAY_KEY_SECRET = KEY_SECRET;
  process.env.RAZORPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;

  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());

  const app = express();
  app.set("view engine", "ejs");
  app.set("views", VIEWS_DIR);
  // Webhooks must be mounted before JSON parsing, exactly like server.js.
  app.use(webhooksRouter);
  app.use(express.json());
  app.use(session({ secret: "test-secret", resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => {
    // Concurrent requests need independent identities, so the acting user is
    // carried on the request rather than in a shared variable.
    const testUser = req.get("x-test-user");
    if (testUser) req.session.userId = testUser;
    req.flash = () => [];
    next();
  });
  app.use(ordersRouter);

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  resetRazorpayGateway();
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([
    Shop.deleteMany({}),
    User.deleteMany({}),
    MenuItem.deleteMany({}),
    Order.deleteMany({}),
    PickupSlotBooking.deleteMany({}),
  ]);
  orderCounter = 0;
  resetGateway();

  setRazorpayGatewayForTests({
    fetchPayment: async () => {
      gateway.calls.fetchPayment += 1;
      if (gateway.paymentError) throw gateway.paymentError;
      return { ...(gateway.payment || {}), amount_refunded: gateway.amountRefunded };
    },
    fetchOrderPayments: async () => {
      gateway.calls.orderPayments += 1;
      if (gateway.orderPaymentsError) throw gateway.orderPaymentsError;
      return { entity: "collection", count: gateway.orderPayments.length, items: gateway.orderPayments };
    },
    refundPayment: async (_instance, paymentId, params) => {
      gateway.calls.refund += 1;
      if (gateway.refundError) throw gateway.refundError;
      const refundId = `rfnd_test_${gateway.calls.refund}`;
      gateway.refundIds.push({ paymentId, params, refundId });
      return { id: refundId, payment_id: paymentId, amount: params?.amount };
    },
  });

  shop = await Shop.create({
    name: "Payment Test Canteen",
    slug: "payment-test-canteen",
    openingTime: "00:00",
    closingTime: "23:59",
    paymentGateway: "razorpay",
    pickupSlots: { enabled: false },
  });
  customShop = await Shop.create({
    name: "Vendor Owned Canteen",
    slug: "payment-test-vendor-owned",
    openingTime: "00:00",
    closingTime: "23:59",
    paymentGateway: "razorpay",
    paymentConfigured: true,
    paymentSettings: {
      razorpay: { keyId: "rzp_test_vendor_key", keySecret: "vendor_key_secret" },
    },
  });

  student = await User.create({
    name: "Student",
    email: "payment-student@flashfoods.test",
    passwordHash: "hash",
    role: "student",
  });
  otherStudent = await User.create({
    name: "Other Student",
    email: "payment-other@flashfoods.test",
    passwordHash: "hash",
    role: "student",
  });

  item = await MenuItem.create({
    shop: shop._id,
    name: "Combo Meal",
    price: 88,
    available: true,
    inventoryEnabled: true,
    inventoryStock: 10,
    variants: [{ label: "Regular", price: 88 }],
  });
});

afterEach(() => {
  resetRazorpayGateway();
});

// --- helpers ---------------------------------------------------------------

function futurePickup(minutes = 45) {
  return new Date(Date.now() + minutes * 60 * 1000);
}

async function createOrder({
  status = "pending_payment",
  paymentNote = "pending",
  total = 88,
  razorpayOrderId,
  pickupTime = futurePickup(),
  shopId = null,
  ageMs = 0,
  refundStatus = "none",
  razorpayPaymentId = "",
  amountChargedPaise = null,
  cancellationActor = null,
  paymentRecovery = undefined,
  paymentReconciliation = undefined,
} = {}) {
  orderCounter += 1;
  const order = await Order.create({
    customer: student._id,
    shop: shopId || shop._id,
    items: [{ menuItem: item._id, name: "Combo Meal", price: total, quantity: 1 }],
    total,
    status,
    paymentNote,
    pickupOtp: "123456",
    razorpayOrderId: razorpayOrderId || `order_test_${orderCounter}_${Date.now()}`,
    pickupTime,
    refundStatus,
    razorpayPaymentId,
    amountChargedPaise,
    cancellationActor,
    ...(paymentRecovery ? { paymentRecovery } : {}),
    ...(paymentReconciliation ? { paymentReconciliation } : {}),
  });
  if (ageMs > 0) {
    // Native driver update: Mongoose treats createdAt as immutable on updates.
    await Order.collection.updateOne(
      { _id: order._id },
      { $set: { createdAt: new Date(Date.now() - ageMs) } },
    );
  }
  return order;
}

async function request(
  pathname,
  { method = "GET", user = null, json, rawBody, headers = {} } = {},
) {
  const init = {
    method,
    redirect: "manual",
    headers: {
      Accept: "application/json",
      ...(user ? { "x-test-user": String(user._id) } : {}),
      ...headers,
    },
  };
  if (json !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(json);
  } else if (rawBody !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = rawBody;
  }
  const response = await fetch(`${baseUrl}${pathname}`, init);
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, body };
}

function signPayment(orderId, paymentId) {
  return crypto.createHmac("sha256", KEY_SECRET).update(`${orderId}|${paymentId}`).digest("hex");
}

function verifyRequest(order, paymentId, { user = student, signature } = {}) {
  return request("/verify-payment", {
    method: "POST",
    user,
    json: {
      razorpay_order_id: order.razorpayOrderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: signature || signPayment(order.razorpayOrderId, paymentId),
    },
  });
}

function captureEvent({
  razorpayOrderId,
  paymentId = "pay_test_1",
  amount = 8800,
  currency = "INR",
  status = "captured",
  event = "payment.captured",
  errorCode = "BAD_REQUEST_ERROR",
  errorDescription = "Payment failed due to insufficient funds",
  createdAt = Math.floor(Date.now() / 1000),
}) {
  return {
    entity: "event",
    event,
    created_at: createdAt,
    payload: {
      payment: {
        entity: {
          id: paymentId,
          order_id: razorpayOrderId,
          amount,
          currency,
          status,
          captured: status === "captured",
          ...(event === "payment.failed"
            ? { error_code: errorCode, error_description: errorDescription }
            : {}),
        },
      },
      ...(event === "order.paid"
        ? { order: { entity: { id: razorpayOrderId, status: "paid" } } }
        : {}),
    },
  };
}

// `payment.failed` carries the failed attempt, not the order's fate.
function failedEvent(razorpayOrderId, paymentId) {
  return captureEvent({
    razorpayOrderId,
    paymentId,
    status: "failed",
    event: "payment.failed",
  });
}

function failedGatewayPayment(razorpayOrderId, paymentId) {
  return {
    id: paymentId,
    order_id: razorpayOrderId,
    amount: 8800,
    currency: "INR",
    status: "failed",
    captured: false,
    amount_refunded: 0,
  };
}

function webhookRequest(
  eventBody,
  { eventId = "evt_test_1", secret = WEBHOOK_SECRET, signature } = {},
) {
  const raw = JSON.stringify(eventBody);
  const sig =
    signature || crypto.createHmac("sha256", secret).update(raw).digest("hex");
  return request("/webhooks/razorpay", {
    method: "POST",
    rawBody: raw,
    headers: {
      "x-razorpay-signature": sig,
      "x-razorpay-event-id": eventId,
    },
  });
}

async function freshOrder(id) {
  return Order.findById(id).lean();
}

// --- browser verification ---------------------------------------------------

test("cart-free verification confirms the order and deducts stock once", async () => {
  const order = await createOrder();
  const payment = capturedPayment({ razorpayOrderId: order.razorpayOrderId });
  resetGateway({ payment });

  const response = await verifyRequest(order, payment.id);

  assert.equal(response.status, 200);
  assert.equal(response.body.success, true);
  assert.equal(String(response.body.orderId), String(order._id));

  const stored = await freshOrder(order._id);
  assert.equal(stored.status, "paid");
  assert.equal(stored.paymentConfirmedVia, "browser_verify");
  assert.equal(stored.transactionId, payment.id);
  assert.equal(stored.amountChargedPaise, 8800);
  assert.equal(stored.inventoryDeduction.status, "deducted");
  assert.equal(stored.inventoryDeduction.items.length, 1);
  assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 9);
});

test("repeated verification confirms exactly once", async () => {
  const order = await createOrder();
  const payment = capturedPayment({ razorpayOrderId: order.razorpayOrderId });
  resetGateway({ payment });

  const first = await verifyRequest(order, payment.id);
  const second = await verifyRequest(order, payment.id);

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(second.body.success, true);
  assert.equal(String(second.body.orderId), String(order._id));

  const stored = await freshOrder(order._id);
  assert.equal(stored.status, "paid");
  assert.equal(stored.inventoryDeduction.items.length, 1);
  assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 9);
});

test("an invalid signature never confirms the order", async () => {
  const order = await createOrder();
  resetGateway({ payment: capturedPayment({ razorpayOrderId: order.razorpayOrderId }) });

  const response = await verifyRequest(order, "pay_test_1", {
    signature: "0".repeat(64),
  });

  assert.equal(response.status, 400);
  assert.equal(response.body.code, "INVALID_SIGNATURE");
  assert.equal((await freshOrder(order._id)).status, "pending_payment");
  assert.equal(gateway.calls.fetchPayment, 0);
});

test("a captured payment with the wrong amount is rejected and tracked", async () => {
  const order = await createOrder();
  const payment = capturedPayment({ razorpayOrderId: order.razorpayOrderId, amount: 100 });
  resetGateway({ payment });

  const response = await verifyRequest(order, payment.id);

  assert.equal(response.status, 409);
  assert.equal(response.body.code, "PAYMENT_NOT_VERIFIED");

  const stored = await freshOrder(order._id);
  assert.equal(stored.status, "pending_payment");
  assert.equal(stored.paymentRecovery.state, "manual_review");
  assert.equal(stored.paymentRecovery.reason, "verification_amount_mismatch");
});

test("a captured payment in the wrong currency is rejected", async () => {
  const order = await createOrder();
  const payment = capturedPayment({ razorpayOrderId: order.razorpayOrderId, currency: "USD" });
  resetGateway({ payment });

  const response = await verifyRequest(order, payment.id);

  assert.equal(response.status, 409);
  assert.equal(response.body.code, "PAYMENT_NOT_VERIFIED");
  const stored = await freshOrder(order._id);
  assert.equal(stored.status, "pending_payment");
  assert.equal(stored.paymentRecovery.state, "manual_review");
});

test("an authorized (uncaptured) payment is reported pending, not failed", async () => {
  const order = await createOrder();
  const payment = capturedPayment({
    razorpayOrderId: order.razorpayOrderId,
    status: "authorized",
  });
  resetGateway({ payment });

  const response = await verifyRequest(order, payment.id);

  assert.equal(response.status, 409);
  assert.equal(response.body.pending, true);
  assert.equal(response.body.code, "PAYMENT_PENDING");
  assert.equal((await freshOrder(order._id)).status, "pending_payment");
});

test("a gateway error is retryable and does not change the order", async () => {
  const order = await createOrder();
  resetGateway({ paymentError: new Error("socket hang up") });

  const response = await verifyRequest(order, "pay_test_1");

  assert.equal(response.status, 502);
  assert.equal(response.body.code, "GATEWAY_UNAVAILABLE");
  assert.equal((await freshOrder(order._id)).status, "pending_payment");
});

test("verification of an already paid order never re-hits the gateway", async () => {
  const order = await createOrder();
  const payment = capturedPayment({ razorpayOrderId: order.razorpayOrderId });
  resetGateway({ payment });
  await verifyRequest(order, payment.id);
  const callsAfterFirst = gateway.calls.fetchPayment;

  const replay = await verifyRequest(order, payment.id);

  assert.equal(replay.status, 200);
  assert.equal(replay.body.success, true);
  assert.equal(gateway.calls.fetchPayment, callsAfterFirst);
});

test("browser verification and webhook racing confirm the order once", async () => {
  const order = await createOrder();
  const payment = capturedPayment({ razorpayOrderId: order.razorpayOrderId });
  resetGateway({ payment });

  const [verifyResponse, webhookResponse] = await Promise.all([
    verifyRequest(order, payment.id),
    webhookRequest(captureEvent({ razorpayOrderId: order.razorpayOrderId }), {
      eventId: "evt_race_1",
    }),
  ]);

  assert.equal(verifyResponse.status, 200);
  assert.equal(webhookResponse.status, 200);

  const stored = await freshOrder(order._id);
  assert.equal(stored.status, "paid");
  assert.equal(stored.inventoryDeduction.items.length, 1);
  assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 9);
});

// --- webhook ---------------------------------------------------------------

test("payment.captured confirms a pending order without the browser", async () => {
  const order = await createOrder();

  const response = await webhookRequest(
    captureEvent({ razorpayOrderId: order.razorpayOrderId }),
    { eventId: "evt_capture_1" },
  );

  assert.equal(response.status, 200);
  assert.equal(response.body.outcome, "confirmed");

  const stored = await freshOrder(order._id);
  assert.equal(stored.status, "paid");
  assert.equal(stored.paymentConfirmedVia, "webhook");
  assert.equal(stored.webhookEventId, "evt_capture_1");
  assert.equal(stored.inventoryDeduction.items.length, 1);
});

test("a duplicate webhook delivery is acknowledged without repeating work", async () => {
  const order = await createOrder();
  const event = captureEvent({ razorpayOrderId: order.razorpayOrderId });

  const first = await webhookRequest(event, { eventId: "evt_duplicate_1" });
  const second = await webhookRequest(event, { eventId: "evt_duplicate_1" });

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(second.body.duplicate, true);
  assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 9);
});

test("an invalid webhook signature is rejected", async () => {
  const order = await createOrder();

  const response = await webhookRequest(
    captureEvent({ razorpayOrderId: order.razorpayOrderId }),
    { eventId: "evt_bad_sig", signature: "f".repeat(64) },
  );

  assert.equal(response.status, 400);
  assert.equal((await freshOrder(order._id)).status, "pending_payment");
});

test("a vendor-owned shop without a webhook secret fails closed", async () => {
  const order = await createOrder({ shopId: customShop._id });

  const response = await webhookRequest(
    captureEvent({ razorpayOrderId: order.razorpayOrderId }),
    { eventId: "evt_missing_secret" },
  );

  assert.equal(response.status, 503);
  assert.equal((await freshOrder(order._id)).status, "pending_payment");
});

// A failed payment attempt is history, not a terminal order failure: Razorpay
// allows another attempt against the same Razorpay order id.

async function reserveSlotFor(order) {
  await PickupSlotBooking.create({
    shop: order.shop,
    slotStart: order.pickupTime,
    booked: 1,
  });
}

function vendorPendingOrders(shopId) {
  // Same match as routes/vendor.js#getPendingOrders.
  return Order.find({
    shop: shopId,
    status: { $in: ["paid", "accepted", "ready_for_pickup"] },
  }).lean();
}

test("a failed payment attempt keeps the order payable and its pickup slot reserved", async () => {
  const order = await createOrder({ pickupTime: futurePickup(45) });
  await reserveSlotFor(order);

  const response = await webhookRequest(failedEvent(order.razorpayOrderId, "pay_fail_1"), {
    eventId: "evt_failed_1",
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.outcome, "attempt_recorded");
  assert.equal(response.body.orderStillPayable, true);

  const stored = await freshOrder(order._id);
  assert.equal(stored.status, "pending_payment");
  assert.equal(stored.paymentNote, "pending"); // canonical payment state untouched
  assert.equal(stored.refundStatus, "none");
  assert.equal(stored.paymentAttempts.length, 1);
  assert.equal(stored.paymentAttempts[0].paymentId, "pay_fail_1");
  assert.equal(stored.paymentAttempts[0].status, "failed");
  assert.equal(stored.paymentAttempts[0].errorCode, "BAD_REQUEST_ERROR");
  assert.ok(stored.paymentAttempts[0].at instanceof Date);
  assert.equal(stored.paymentAttempts[0].eventId, "evt_failed_1");

  const booking = await PickupSlotBooking.findOne({
    shop: shop._id,
    slotStart: order.pickupTime,
  }).lean();
  assert.equal(booking.booked, 1); // slot still held
  assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 10); // no stock touched
  assert.equal(gateway.calls.fetchPayment, 0); // no gateway work needed
});

test("a failed attempt followed by a capture confirms the same order once", async () => {
  const order = await createOrder({ pickupTime: futurePickup(30) });
  await reserveSlotFor(order);

  await webhookRequest(failedEvent(order.razorpayOrderId, "pay_fail_a"), {
    eventId: "evt_retry_fail",
  });
  const captured = await webhookRequest(
    captureEvent({ razorpayOrderId: order.razorpayOrderId, paymentId: "pay_ok_a" }),
    { eventId: "evt_retry_capture" },
  );
  const replay = await webhookRequest(
    captureEvent({ razorpayOrderId: order.razorpayOrderId, paymentId: "pay_ok_a" }),
    { eventId: "evt_retry_capture_replay" },
  );

  assert.equal(captured.status, 200);
  assert.equal(captured.body.outcome, "confirmed");
  assert.equal(replay.body.outcome, "already_confirmed"); // vendor work not repeated

  const stored = await freshOrder(order._id);
  assert.equal(stored.status, "paid");
  assert.equal(stored.razorpayPaymentId, "pay_ok_a");
  assert.equal(stored.paymentConfirmedVia, "webhook");
  assert.equal(stored.inventoryDeduction.items.length, 1);
  assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 9);
  assert.equal(await Order.countDocuments({}), 1); // no duplicate order

  // The Vendor Portal's pending query finds exactly this order.
  const pending = await vendorPendingOrders(shop._id);
  assert.equal(pending.length, 1);
  assert.equal(String(pending[0]._id), String(order._id));
});

test("a delayed payment.failed never downgrades a paid order", async () => {
  const order = await createOrder({
    status: "paid",
    paymentNote: "pay_ok_b",
    razorpayPaymentId: "pay_ok_b",
    pickupTime: futurePickup(20),
  });

  const response = await webhookRequest(failedEvent(order.razorpayOrderId, "pay_late_fail"), {
    eventId: "evt_delayed_failed",
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.orderStatus, "paid");

  const stored = await freshOrder(order._id);
  assert.equal(stored.status, "paid");
  assert.equal(stored.refundStatus, "none");
  assert.equal(gateway.calls.refund, 0);
  assert.equal(stored.paymentAttempts.length, 1); // recorded as history only
});

test("several failed attempts keep one payable order and its slot", async () => {
  const order = await createOrder();
  await reserveSlotFor(order);

  for (const [index, paymentId] of ["pay_f1", "pay_f2", "pay_f3"].entries()) {
    const response = await webhookRequest(failedEvent(order.razorpayOrderId, paymentId), {
      eventId: `evt_multi_fail_${index}`,
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.orderStatus, "pending_payment");
  }

  const stored = await freshOrder(order._id);
  assert.equal(stored.status, "pending_payment");
  assert.deepEqual(
    stored.paymentAttempts.map((attempt) => attempt.paymentId),
    ["pay_f1", "pay_f2", "pay_f3"],
  );
  assert.equal(await Order.countDocuments({}), 1);
  const booking = await PickupSlotBooking.findOne({
    shop: shop._id,
    slotStart: order.pickupTime,
  }).lean();
  assert.equal(booking.booked, 1);

  const captured = await webhookRequest(
    captureEvent({ razorpayOrderId: order.razorpayOrderId, paymentId: "pay_finally_ok" }),
    { eventId: "evt_multi_capture" },
  );
  assert.equal(captured.body.outcome, "confirmed");
  assert.equal((await freshOrder(order._id)).status, "paid");
  assert.equal(await Order.countDocuments({}), 1);
});

test("a duplicate payment.failed delivery records one attempt", async () => {
  const order = await createOrder();
  const event = failedEvent(order.razorpayOrderId, "pay_dup_fail");

  const first = await webhookRequest(event, { eventId: "evt_dup_fail" });
  const second = await webhookRequest(event, { eventId: "evt_dup_fail" });

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(second.body.duplicate, true);

  const stored = await freshOrder(order._id);
  assert.equal(stored.paymentAttempts.length, 1);
  assert.equal(stored.status, "pending_payment");
});

test("failed attempts do not block expiry once the gateway proves no capture", async () => {
  const order = await createOrder({
    ageMs: PENDING_PAYMENT_TTL_MS + 60 * 1000,
    pickupTime: futurePickup(10),
  });
  await webhookRequest(failedEvent(order.razorpayOrderId, "pay_fail_exp"), {
    eventId: "evt_fail_exp",
  });

  // The gateway reports the failed attempt and no capture for this order.
  resetGateway({
    orderPayments: [failedGatewayPayment(order.razorpayOrderId, "pay_fail_exp")],
  });

  const guard = await collectPendingPaymentHoldIds();
  assert.equal(guard.ok, true);
  assert.deepEqual(guard.holdOrderIds, []);

  const expiry = await expireStalePendingPaymentOrders({ skipOrderIds: guard.holdOrderIds });
  assert.equal(expiry.expired.length, 1);
  const stored = await freshOrder(order._id);
  assert.equal(stored.status, "cancelled");
  assert.equal(stored.paymentAttempts.length, 1); // history preserved
});

test("a capture recovers an order the old handler cancelled on a failed attempt", async () => {
  // Legacy rows: the previous handler cancelled the order and wrote the failed
  // payment id into paymentNote. Those orders must still be recoverable.
  const order = await createOrder({
    status: "cancelled",
    paymentNote: "pay_legacy_failure",
    cancellationActor: "system",
    pickupTime: futurePickup(20),
  });

  const response = await webhookRequest(
    captureEvent({ razorpayOrderId: order.razorpayOrderId, paymentId: "pay_legacy_recovered" }),
    { eventId: "evt_legacy_recover" },
  );

  assert.equal(response.status, 200);
  assert.equal(response.body.outcome, "recovered");

  const stored = await freshOrder(order._id);
  assert.equal(stored.status, "paid");
  assert.equal(stored.razorpayPaymentId, "pay_legacy_recovered");
  assert.equal(stored.inventoryDeduction.items.length, 1);
});

test("order.paid confirms only when its payment entity is captured", async () => {
  const capturedOrder = await createOrder({ razorpayOrderId: "order_paid_captured" });
  const authorizedOrder = await createOrder({ razorpayOrderId: "order_paid_authorized" });

  const capturedResponse = await webhookRequest(
    captureEvent({
      razorpayOrderId: capturedOrder.razorpayOrderId,
      event: "order.paid",
    }),
    { eventId: "evt_order_paid_1" },
  );
  const authorizedResponse = await webhookRequest(
    captureEvent({
      razorpayOrderId: authorizedOrder.razorpayOrderId,
      event: "order.paid",
      status: "authorized",
    }),
    { eventId: "evt_order_paid_2" },
  );

  assert.equal(capturedResponse.status, 200);
  assert.equal(authorizedResponse.status, 200);
  assert.equal((await freshOrder(capturedOrder._id)).status, "paid");
  assert.equal((await freshOrder(authorizedOrder._id)).status, "pending_payment");
});

test("payment.authorized is acknowledged but never confirms", async () => {
  const order = await createOrder();

  const response = await webhookRequest(
    captureEvent({
      razorpayOrderId: order.razorpayOrderId,
      status: "authorized",
      event: "payment.authorized",
    }),
    { eventId: "evt_authorized_1" },
  );

  assert.equal(response.status, 200);
  assert.equal((await freshOrder(order._id)).status, "pending_payment");
});

// --- late capture after expiry ---------------------------------------------

test("a late capture on an expired order is recovered into a live order", async () => {
  const order = await createOrder({
    status: "cancelled",
    paymentNote: "payment_expired",
    pickupTime: futurePickup(30),
    ageMs: PENDING_PAYMENT_TTL_MS + 5 * 60 * 1000,
  });
  resetGateway({ payment: capturedPayment({ razorpayOrderId: order.razorpayOrderId }) });

  const response = await webhookRequest(
    captureEvent({ razorpayOrderId: order.razorpayOrderId, paymentId: "pay_late_1" }),
    { eventId: "evt_late_recover" },
  );

  assert.equal(response.status, 200);
  assert.equal(response.body.outcome, "recovered");

  const stored = await freshOrder(order._id);
  assert.equal(stored.status, "paid");
  assert.equal(stored.paymentRecovery.state, "none");
  assert.equal(stored.inventoryDeduction.items.length, 1);
});

test("a late capture whose pickup window is gone is refunded exactly once", async () => {
  const order = await createOrder({
    status: "cancelled",
    paymentNote: "payment_expired",
    pickupTime: new Date(Date.now() - 3 * 60 * 60 * 1000),
    ageMs: PENDING_PAYMENT_TTL_MS + 30 * 60 * 1000,
  });
  resetGateway({
    payment: capturedPayment({ razorpayOrderId: order.razorpayOrderId }),
  });

  const first = await webhookRequest(
    captureEvent({ razorpayOrderId: order.razorpayOrderId, paymentId: "pay_late_refund" }),
    { eventId: "evt_late_refund_1" },
  );
  const second = await webhookRequest(
    captureEvent({ razorpayOrderId: order.razorpayOrderId, paymentId: "pay_late_refund" }),
    { eventId: "evt_late_refund_2" },
  );

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(gateway.calls.refund, 1);

  const stored = await freshOrder(order._id);
  assert.equal(stored.status, "cancelled");
  assert.equal(stored.refundStatus, "completed");
  assert.equal(stored.refundId, "rfnd_test_1");
  assert.equal(stored.paymentRecovery.state, "refunded");
});

test("an already-refunded capture is not refunded again", async () => {
  const order = await createOrder({
    status: "cancelled",
    paymentNote: "payment_expired",
    pickupTime: new Date(Date.now() - 3 * 60 * 60 * 1000),
    ageMs: PENDING_PAYMENT_TTL_MS + 30 * 60 * 1000,
  });
  resetGateway({ amountRefunded: 8800 });

  const response = await webhookRequest(
    captureEvent({ razorpayOrderId: order.razorpayOrderId, paymentId: "pay_already_refunded" }),
    { eventId: "evt_already_refunded" },
  );

  assert.equal(response.status, 200);
  assert.equal(response.body.outcome, "already_refunded");
  assert.equal(gateway.calls.refund, 0);
  assert.equal((await freshOrder(order._id)).refundStatus, "completed");
});

test("a late capture on a vendor-cancelled order becomes a manual review case", async () => {
  const order = await createOrder({
    status: "cancelled",
    paymentNote: "out_of_stock",
    pickupTime: futurePickup(30),
  });
  resetGateway({ payment: capturedPayment({ razorpayOrderId: order.razorpayOrderId }) });

  const response = await webhookRequest(
    captureEvent({ razorpayOrderId: order.razorpayOrderId, paymentId: "pay_manual_review" }),
    { eventId: "evt_manual_review" },
  );

  assert.equal(response.status, 200);
  assert.equal(response.body.outcome, "manual_review");

  const stored = await freshOrder(order._id);
  assert.equal(stored.status, "cancelled");
  assert.equal(stored.paymentRecovery.state, "manual_review");
  assert.equal(gateway.calls.refund, 0);
});

// --- reconciliation --------------------------------------------------------

test("reconciliation confirms a captured payment the browser never reported", async () => {
  const order = await createOrder({ ageMs: 5 * 60 * 1000 });
  resetGateway({
    orderPayments: [capturedPayment({ razorpayOrderId: order.razorpayOrderId })],
  });

  const result = await reconcilePendingRazorpayPayment(order, { minAgeMs: 0 });

  assert.equal(result.outcome, "confirmed");
  assert.equal(result.held, false);

  const stored = await freshOrder(order._id);
  assert.equal(stored.status, "paid");
  assert.equal(stored.paymentConfirmedVia, "reconciliation");
  assert.equal(stored.paymentReconciliation.lastResult, "confirmed");
});

test("reconciliation never treats an authorized payment as captured", async () => {
  const order = await createOrder({ ageMs: 5 * 60 * 1000 });
  resetGateway({
    orderPayments: [
      capturedPayment({ razorpayOrderId: order.razorpayOrderId, status: "authorized" }),
    ],
  });

  const result = await reconcilePendingRazorpayPayment(order, { minAgeMs: 0 });

  assert.equal(result.outcome, "awaiting_capture");
  assert.equal(result.held, true);
  assert.equal((await freshOrder(order._id)).status, "pending_payment");
});

test("a gateway outage holds the order instead of cancelling it", async () => {
  const order = await createOrder({ ageMs: PENDING_PAYMENT_TTL_MS + 60 * 1000 });
  resetGateway({ orderPaymentsError: new Error("ECONNRESET") });

  const result = await reconcilePendingRazorpayPayment(order, { minAgeMs: 0 });

  assert.equal(result.outcome, "gateway_error");
  assert.equal(result.held, true);

  const stored = await freshOrder(order._id);
  assert.equal(stored.status, "pending_payment");
  assert.equal(stored.paymentReconciliation.attempts, 1);
  assert.equal(stored.paymentReconciliation.lastResult, "gateway_error");
});

test("the expiry guard protects orders whose payment state is unverified", async () => {
  const order = await createOrder({ ageMs: PENDING_PAYMENT_TTL_MS + 60 * 1000 });
  resetGateway({ orderPaymentsError: new Error("gateway down") });

  const guard = await collectPendingPaymentHoldIds();

  assert.equal(guard.ok, true);
  assert.deepEqual(guard.holdOrderIds, [String(order._id)]);

  const expiry = await expireStalePendingPaymentOrders({
    skipOrderIds: guard.holdOrderIds,
  });
  assert.equal(expiry.expired.length, 0);
  assert.equal((await freshOrder(order._id)).status, "pending_payment");
});

test("the expiry sweep still cancels an order the gateway proves unpaid", async () => {
  const order = await createOrder({ ageMs: PENDING_PAYMENT_TTL_MS + 60 * 1000 });
  resetGateway({ orderPayments: [] });

  const guard = await collectPendingPaymentHoldIds();
  assert.deepEqual(guard.holdOrderIds, []);

  const expiry = await expireStalePendingPaymentOrders({
    skipOrderIds: guard.holdOrderIds,
  });

  assert.equal(expiry.expired.length, 1);
  assert.equal((await freshOrder(order._id)).status, "cancelled");
});

test("the reconciliation sweep recovers pending orders end to end", async () => {
  const order = await createOrder({ ageMs: 5 * 60 * 1000 });
  resetGateway({
    orderPayments: [capturedPayment({ razorpayOrderId: order.razorpayOrderId })],
  });

  const summary = await reconcilePendingRazorpayPayments();

  assert.equal(summary.ok, true);
  assert.equal(summary.confirmed, 1);
  assert.equal((await freshOrder(order._id)).status, "paid");
});

test("a pending refund is retried once and reaches completed", async () => {
  const order = await createOrder({
    status: "cancelled",
    paymentNote: "late_capture_refunded",
    refundStatus: "pending",
    razorpayPaymentId: "pay_refund_retry",
    amountChargedPaise: 8800,
    paymentRecovery: {
      state: "refund_pending",
      reason: "late_capture_refunded",
      refundAttemptedAt: new Date(Date.now() - 10 * 60 * 1000),
      detectedAt: new Date(Date.now() - 10 * 60 * 1000),
    },
  });

  const summary = await reconcilePendingRazorpayPayments();
  assert.equal(summary.refundsRetried, 1);
  assert.equal(gateway.calls.refund, 1);

  const stored = await freshOrder(order._id);
  assert.equal(stored.refundStatus, "completed");
  assert.equal(stored.refundId, "rfnd_test_1");

  // A second sweep must not refund again.
  await reconcilePendingRazorpayPayments();
  assert.equal(gateway.calls.refund, 1);
});

test("the late-capture scan refunds a capture that arrived after expiry", async () => {
  const order = await createOrder({
    status: "cancelled",
    paymentNote: "payment_expired",
    pickupTime: new Date(Date.now() - 4 * 60 * 60 * 1000),
    ageMs: PENDING_PAYMENT_TTL_MS + 60 * 1000,
  });
  resetGateway({
    orderPayments: [
      capturedPayment({ razorpayOrderId: order.razorpayOrderId, paymentId: "pay_scan_refund" }),
    ],
  });

  const summary = await reconcilePendingRazorpayPayments();
  assert.equal(summary.lateCapturesChecked, 1);

  const stored = await freshOrder(order._id);
  assert.equal(stored.status, "cancelled");
  assert.equal(stored.refundStatus, "completed");
  assert.equal(gateway.calls.refund, 1);
});

// --- same-order payment retry ---------------------------------------------
//
// A failed attempt leaves the order payable. The browser may only start another
// attempt against the SAME Razorpay order, and only after the server re-checks
// ownership, payability and the gateway's payment list.

function retryRequest(order, { user = student, razorpayOrderId } = {}) {
  return request("/api/payments/razorpay/retry", {
    method: "POST",
    user,
    json: { razorpayOrderId: razorpayOrderId || order.razorpayOrderId },
  });
}

test("a failed attempt can retry the same Razorpay order without creating anything", async () => {
  const order = await createOrder();
  await reserveSlotFor(order);
  await webhookRequest(failedEvent(order.razorpayOrderId, "pay_fail_1"), { eventId: "evt_f1" });
  resetGateway({ orderPayments: [failedGatewayPayment(order.razorpayOrderId, "pay_fail_1")] });

  const response = await retryRequest(order);

  assert.equal(response.status, 200);
  assert.equal(response.body.id, order.razorpayOrderId);
  assert.equal(response.body.order_id, order.razorpayOrderId);
  assert.equal(response.body.key_id, "rzp_test_key_id");
  assert.equal(response.body.amount, 8800);
  assert.equal(response.body.currency, "INR");

  // Authorising a retry creates no order, no slot and no stock hold.
  assert.equal(await Order.countDocuments({}), 1);
  assert.equal(await PickupSlotBooking.countDocuments({}), 1);
  assert.equal((await freshOrder(order._id)).status, "pending_payment");
  assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 10);
  assert.equal(gateway.calls.fetchPayment, 0);
});

test("a same-order retry that is captured confirms one order and one deduction", async () => {
  const order = await createOrder();
  await reserveSlotFor(order);
  // Two failed attempts first: neither may cancel the order.
  await webhookRequest(failedEvent(order.razorpayOrderId, "pay_fail_1"), { eventId: "evt_f1" });
  await webhookRequest(failedEvent(order.razorpayOrderId, "pay_fail_2"), { eventId: "evt_f2" });
  resetGateway({
    orderPayments: [
      failedGatewayPayment(order.razorpayOrderId, "pay_fail_1"),
      failedGatewayPayment(order.razorpayOrderId, "pay_fail_2"),
    ],
  });

  const retry = await retryRequest(order);
  assert.equal(retry.status, 200);

  // The reopened checkout charges a NEW payment id against the SAME Razorpay order.
  const payment = capturedPayment({
    razorpayOrderId: order.razorpayOrderId,
    paymentId: "pay_retry_1",
  });
  resetGateway({ payment });
  const confirmed = await verifyRequest(order, payment.id);

  assert.equal(confirmed.status, 200);
  assert.equal(String(confirmed.body.orderId), String(order._id));
  const stored = await freshOrder(order._id);
  assert.equal(stored.status, "paid");
  assert.equal(stored.transactionId, "pay_retry_1");
  assert.equal(stored.inventoryDeduction.status, "deducted");
  assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 9);
  assert.equal(await Order.countDocuments({}), 1);
  assert.equal((await vendorPendingOrders(shop._id)).length, 1);

  // Once paid, a retry must not take money again.
  resetGateway({ orderPayments: [payment] });
  const blocked = await retryRequest(order);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, "ALREADY_PAID");
  assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 9);
});

test("a retry returns the original shop's checkout configuration", async () => {
  const order = await createOrder({ shopId: customShop._id });
  resetGateway({ orderPayments: [] });

  const response = await retryRequest(order);

  assert.equal(response.status, 200);
  // Never the platform keys: the retry is charged to the shop that owns the order.
  assert.equal(response.body.key_id, "rzp_test_vendor_key");
  assert.equal(response.body.id, order.razorpayOrderId);
});

test("a retry is refused when the gateway already holds a capture", async () => {
  const order = await createOrder();
  const payment = capturedPayment({
    razorpayOrderId: order.razorpayOrderId,
    paymentId: "pay_already_captured",
  });
  resetGateway({ orderPayments: [payment] });

  const response = await retryRequest(order);

  assert.equal(response.status, 409);
  assert.equal(response.body.code, "ALREADY_PAID");
  const stored = await freshOrder(order._id);
  assert.equal(stored.status, "paid");
  assert.equal(stored.transactionId, "pay_already_captured");
  assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 9);
  assert.equal(await Order.countDocuments({}), 1);
});

test("a retry is refused while a payment is still authorized", async () => {
  const order = await createOrder();
  resetGateway({
    orderPayments: [
      { ...failedGatewayPayment(order.razorpayOrderId, "pay_authorized"), status: "authorized" },
    ],
  });

  const response = await retryRequest(order);

  assert.equal(response.status, 409);
  assert.equal(response.body.code, "PAYMENT_PENDING");
  assert.equal(response.body.paymentState, "confirming");
  assert.equal((await freshOrder(order._id)).status, "pending_payment");
  assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 10);
});

test("a retry is refused for orders that are no longer payable", async () => {
  const paid = await createOrder({ status: "paid" });
  const cancelled = await createOrder({ status: "cancelled", paymentNote: "payment_expired" });
  const expired = await createOrder({ ageMs: PENDING_PAYMENT_TTL_MS + 60 * 1000 });
  const review = await createOrder({
    paymentRecovery: { state: "manual_review", reason: "reconciliation_unresolved" },
  });

  assert.equal((await retryRequest(paid)).body.code, "ALREADY_PAID");
  assert.equal((await retryRequest(cancelled)).body.code, "ORDER_NOT_PAYABLE");
  assert.equal((await retryRequest(expired)).body.code, "ORDER_EXPIRED");
  assert.equal((await retryRequest(review)).body.code, "PAYMENT_UNDER_REVIEW");

  // Refusals create nothing and charge nothing.
  assert.equal(await Order.countDocuments({}), 4);
  assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 10);
  assert.equal(gateway.calls.orderPayments, 0);

  const stranger = await retryRequest(paid, { user: otherStudent });
  assert.equal(stranger.status, 404);

  const invalid = await request("/api/payments/razorpay/retry", {
    method: "POST",
    user: student,
    json: { razorpayOrderId: "!" },
  });
  assert.equal(invalid.status, 400);
});

test("a retry is refused safely when the gateway cannot be reached", async () => {
  const order = await createOrder();
  resetGateway({ orderPaymentsError: new Error("timeout") });

  const response = await retryRequest(order);

  assert.equal(response.status, 502);
  assert.equal(response.body.code, "GATEWAY_UNAVAILABLE");
  assert.equal((await freshOrder(order._id)).status, "pending_payment");
  assert.equal(gateway.calls.refund, 0);
});

test("a reload after a failed attempt recovers the same order by Razorpay id", async () => {
  const order = await createOrder();
  await webhookRequest(failedEvent(order.razorpayOrderId, "pay_fail_reload"), {
    eventId: "evt_reload",
  });
  resetGateway({ orderPayments: [failedGatewayPayment(order.razorpayOrderId, "pay_fail_reload")] });

  // The browser only kept the Razorpay order id.
  const status = await request(`/api/payments/razorpay/status/${order.razorpayOrderId}`, {
    user: student,
  });
  assert.equal(status.status, 200);
  assert.equal(status.body.orderId, String(order._id));
  assert.equal(status.body.paymentState, "awaiting_payment");

  const retry = await retryRequest(order);
  assert.equal(retry.status, 200);
  assert.equal(retry.body.orderId, String(order._id));
  assert.equal(retry.body.id, order.razorpayOrderId);
  assert.equal(await Order.countDocuments({}), 1);
});

test("duplicate submissions of one retried payment confirm once", async () => {
  const order = await createOrder();
  const payment = capturedPayment({
    razorpayOrderId: order.razorpayOrderId,
    paymentId: "pay_duplicate_submit",
  });
  resetGateway({ payment });

  const [first, second] = await Promise.all([
    verifyRequest(order, payment.id),
    verifyRequest(order, payment.id),
  ]);

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const stored = await freshOrder(order._id);
  assert.equal(stored.status, "paid");
  assert.equal(stored.inventoryDeduction.status, "deducted");
  assert.equal((await MenuItem.findById(item._id).lean()).inventoryStock, 9);
  assert.equal(await Order.countDocuments({}), 1);
});

test("legacy failed-payment notes are never labelled captured", async () => {
  const { paymentStatusLabel, paymentReference } = await import("../../utils/admin.js");
  const legacyNote = "pay_legacy_failure";
  const withAttempt = {
    status: "accepted",
    paymentNote: legacyNote,
    paymentAttempts: [{ paymentId: legacyNote, status: "failed" }],
  };

  assert.equal(paymentStatusLabel({ status: "pending_payment", paymentNote: legacyNote }), "Pending");
  assert.equal(paymentStatusLabel({ status: "paid", paymentNote: "pay_captured" }), "Captured");
  assert.equal(paymentStatusLabel(withAttempt), "Paid");
  assert.equal(paymentStatusLabel({ status: "cancelled", paymentNote: legacyNote }), "Cancelled");
  assert.equal(paymentReference(withAttempt), "Not available");
  assert.equal(paymentReference({ transactionId: "pay_captured", paymentNote: legacyNote }), "pay_captured");
});

// --- student status endpoints ---------------------------------------------

test("the order status endpoint reports payment state and enforces ownership", async () => {
  const order = await createOrder({ status: "paid" });

  const owner = await request(`/api/orders/${order._id}/status`, { user: student });
  const stranger = await request(`/api/orders/${order._id}/status`, { user: otherStudent });

  assert.equal(owner.status, 200);
  assert.equal(owner.body.status, "paid");
  assert.equal(owner.body.paymentState, "paid");
  assert.equal(stranger.status, 404);
});

test("a student page refresh triggers recovery of an unresolved payment", async () => {
  const order = await createOrder({ ageMs: 2 * 60 * 1000 });
  resetGateway({
    orderPayments: [capturedPayment({ razorpayOrderId: order.razorpayOrderId })],
  });

  const response = await request(`/api/orders/${order._id}/status`, { user: student });

  assert.equal(response.status, 200);
  assert.equal(response.body.paymentState, "paid");
  assert.equal(response.body.status, "paid");
});

test("the cart recovery endpoint resolves by Razorpay order id with ownership", async () => {
  const order = await createOrder({ ageMs: 2 * 60 * 1000 });
  resetGateway({ orderPaymentsError: new Error("timeout") });

  const owner = await request(`/api/payments/razorpay/status/${order.razorpayOrderId}`, {
    user: student,
  });
  const stranger = await request(`/api/payments/razorpay/status/${order.razorpayOrderId}`, {
    user: otherStudent,
  });
  const unknown = await request("/api/payments/razorpay/status/order_does_not_exist", {
    user: student,
  });

  assert.equal(owner.status, 200);
  assert.equal(owner.body.orderId, String(order._id));
  assert.equal(owner.body.paymentState, "confirming");
  assert.equal(stranger.status, 404);
  assert.equal(unknown.status, 404);
});

test("payment state mapping covers the recovery states", () => {
  assert.equal(describePaymentState({ status: "pending_payment" }), "awaiting_payment");
  assert.equal(
    describePaymentState({ status: "pending_payment", paymentReconciliation: { attempts: 2 } }),
    "confirming",
  );
  assert.equal(describePaymentState({ status: "paid" }), "paid");
  assert.equal(
    describePaymentState({ status: "cancelled", refundStatus: "pending" }),
    "refund_pending",
  );
  assert.equal(
    describePaymentState({ status: "cancelled", refundStatus: "completed" }),
    "refunded",
  );
  assert.equal(
    describePaymentState({ status: "cancelled", paymentNote: "payment_expired" }),
    "payment_expired",
  );
  assert.equal(
    describePaymentState({
      status: "cancelled",
      paymentRecovery: { state: "manual_review" },
    }),
    "manual_review",
  );
});

// --- frontend wiring (structural) -----------------------------------------

test("the cart view wires timeout, retry, dismissal and status recovery", async () => {
  const fs = await import("node:fs/promises");
  const source = await fs.readFile(
    path.join(__dirname, "..", "..", "views", "cart", "index.ejs"),
    "utf8",
  );

  assert.match(source, /AbortController/);
  assert.match(source, /RZP_VERIFY_TIMEOUT_MS/);
  assert.match(source, /RZP_VERIFY_MAX_ATTEMPTS/);
  assert.match(source, /Math\.pow\(2, attempt - 1\)/);
  assert.match(source, /ondismiss/);
  assert.match(source, /rzp\.on\("payment\.failed"/);
  assert.match(source, /\/api\/payments\/razorpay\/status\//);
  assert.match(source, /do not pay again/);
  assert.doesNotMatch(source, /Payment is simulated/);

  // The reference is stored as soon as the Razorpay order exists, and a failed
  // attempt must not discard it: recovery is browser-session independent.
  assert.match(source, /rememberPendingOrder\(data\.id\);\s*\n\s*openRazorpayCheckout/);
  assert.match(source, /\/api\/payments\/razorpay\/retry/);
  assert.match(source, /setPayButton\("Retry payment"/);
  assert.match(source, /rzpOrderId: data\.id/);

  const failedHandler = source.slice(source.indexOf('rzp.on("payment.failed"'));
  const failedHandlerBody = failedHandler.slice(0, failedHandler.indexOf("});"));
  assert.match(failedHandlerBody, /forgetPendingOrder/);
  assert.doesNotMatch(failedHandlerBody, /rememberPendingOrder\(rzpOrderId\)/);
  assert.doesNotMatch(failedHandlerBody, /rzpButton\.dataset\.retryOrderId = rzpOrderId/);

  // Dismissal keeps the reference whether or not an attempt was made.
  const dismissHandler = source.slice(source.indexOf("ondismiss:"));
  assert.doesNotMatch(dismissHandler.slice(0, 900), /rememberPendingOrder\(rzpOrderId\)/);
});

test("the student order view renders payment and refund states", async () => {
  const fs = await import("node:fs/promises");
  const source = await fs.readFile(
    path.join(__dirname, "..", "..", "views", "orders", "show.ejs"),
    "utf8",
  );

  assert.match(source, /paymentState === "refund_pending"/);
  assert.match(source, /paymentState === "refunded"/);
  assert.match(source, /paymentState === "manual_review"/);
  assert.match(source, /do not pay again/);
});
