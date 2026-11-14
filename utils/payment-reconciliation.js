// Razorpay payment reconciliation.
//
// Third, independent confirmation channel: a bounded background sweep that asks
// the gateway about unresolved `pending_payment` orders, plus the guard the
// expiry sweep must consult before cancelling one. Both the browser and the
// webhook can fail; this path exists so a captured payment is still found.
//
// Bounded by design: per-order backoff, a small page per sweep, a single-flight
// lock so overlapping timers never double-poll, and a durable attempt record so
// a restart resumes instead of restarting the backoff forever.

import { Order } from "../models/Order.js";
import { Shop } from "../models/Shop.js";
import { createRazorpayFromShop } from "../config/razorpay.js";
import {
  PENDING_PAYMENT_TTL_MS,
} from "./inventory.js";
import {
  confirmCapturedRazorpayPayment,
  retryPendingRefund,
} from "./payment-confirmation.js";
import { razorpayGateway } from "./razorpay-gateway.js";
import { paymentLog } from "./payment-log.js";

// Do not query the gateway for a checkout that was just created — the browser is
// still in its normal verification window.
export const RECONCILIATION_MIN_AGE_MS = 60 * 1000;

const BASE_BACKOFF_MS = 30 * 1000;
const MAX_BACKOFF_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 8;
const MAX_ORDERS_PER_SWEEP = 25;
const MAX_REFUND_RETRIES_PER_SWEEP = 10;
const MAX_LATE_CAPTURE_CHECKS = 10;
const LATE_CAPTURE_SCAN_WINDOW_MS = 24 * 60 * 60 * 1000;
const STUDENT_TRIGGER_COOLDOWN_MS = 15 * 1000;
const REFUND_RETRY_COOLDOWN_MS = 2 * 60 * 1000;
// A gateway that stays unreachable for this long escalates the order to a tracked
// manual-review case instead of blocking its pickup slot forever.
const MAX_HOLD_BEFORE_ESCALATION_MS = 24 * 60 * 60 * 1000;

// Outcomes after which cancellation by the expiry sweep is safe: the gateway
// itself told us there is no captured money for this order.
const EXPIRY_SAFE_RESULTS = new Set(["no_capture", "payment_failed"]);

const ORDER_SELECT =
  "status total paymentNote refundStatus refundId refundProcessedAt razorpayOrderId razorpayPaymentId " +
  "amountChargedPaise cancellationActor customer shop items pickupTime createdAt paymentRecovery " +
  "paymentReconciliation";

let sweepInFlight = false;

function backoffFor(attempts) {
  const exponent = Math.max(0, Number(attempts) - 1);
  return Math.min(BASE_BACKOFF_MS * 2 ** exponent, MAX_BACKOFF_MS);
}

function gatewayItemList(response) {
  if (Array.isArray(response)) return response;
  if (Array.isArray(response?.items)) return response.items;
  return [];
}

async function recordAttempt(orderId, attempt, nextAttemptAt, result, error = "") {
  await Order.updateOne(
    { _id: orderId },
    {
      $set: {
        "paymentReconciliation.attempts": attempt,
        "paymentReconciliation.lastAttemptAt": new Date(),
        "paymentReconciliation.nextAttemptAt": nextAttemptAt,
        "paymentReconciliation.lastResult": result,
        "paymentReconciliation.lastError": String(error || "").slice(0, 200),
      },
    },
  );
}

/**
 * Ask Razorpay about one unresolved pending order and act on the answer.
 *
 * @returns {{ outcome: string, held: boolean }} `held: true` means "do not
 *   cancel this order — the payment state is not proven to be a non-payment".
 */
export async function reconcilePendingRazorpayPayment(
  order,
  { now = new Date(), trigger = "sweep", minAgeMs = RECONCILIATION_MIN_AGE_MS } = {},
) {
  const logBase = {
    source: "reconciliation",
    orderId: String(order?._id || ""),
    razorpayOrderId: order?.razorpayOrderId || "",
  };

  try {
    if (!order || order.status !== "pending_payment") return { outcome: "not_pending", held: false };
    if (!order.razorpayOrderId) return { outcome: "no_gateway_reference", held: false };

    const createdAt = order.createdAt ? new Date(order.createdAt).getTime() : 0;
    if (now.getTime() - createdAt < minAgeMs) return { outcome: "too_new", held: true };

    const attempts = Number(order.paymentReconciliation?.attempts || 0);
    const lastResult = String(order.paymentReconciliation?.lastResult || "");
    const lastAttemptAt = order.paymentReconciliation?.lastAttemptAt
      ? new Date(order.paymentReconciliation.lastAttemptAt).getTime()
      : 0;
    const nextAttemptAt = order.paymentReconciliation?.nextAttemptAt
      ? new Date(order.paymentReconciliation.nextAttemptAt).getTime()
      : 0;

    if (attempts >= MAX_ATTEMPTS) {
      if (now.getTime() - createdAt > MAX_HOLD_BEFORE_ESCALATION_MS) {
        await Order.updateOne(
          { _id: order._id, status: "pending_payment" },
          {
            $set: {
              "paymentRecovery.state": "manual_review",
              "paymentRecovery.reason": "reconciliation_unresolved",
              "paymentRecovery.detectedAt": order.paymentRecovery?.detectedAt || new Date(),
            },
          },
        );
        paymentLog(
          "reconciliation_escalated",
          { ...logBase, attempt: attempts, reason: "unresolved_24h" },
          "error",
        );
        return { outcome: "escalated", held: false };
      }
      paymentLog("reconciliation_attempts_exhausted", { ...logBase, attempt: attempts });
      return { outcome: "attempts_exhausted", held: true };
    }
    if (nextAttemptAt > now.getTime()) {
      return { outcome: "backoff", held: !EXPIRY_SAFE_RESULTS.has(lastResult) };
    }
    if (trigger === "student_status" && now.getTime() - lastAttemptAt < STUDENT_TRIGGER_COOLDOWN_MS) {
      return { outcome: "cooldown", held: true };
    }

    const attempt = attempts + 1;
    const nextAt = new Date(now.getTime() + backoffFor(attempt));
    const claimed = await Order.findOneAndUpdate(
      { _id: order._id, status: "pending_payment" },
      {
        $set: {
          "paymentReconciliation.attempts": attempt,
          "paymentReconciliation.lastAttemptAt": now,
          "paymentReconciliation.nextAttemptAt": nextAt,
          "paymentReconciliation.lastResult": "checking",
        },
      },
      { new: true },
    );
    if (!claimed) return { outcome: "changed", held: false };

    const shop = await Shop.findById(order.shop)
      .select("name vendor paymentGateway paymentConfigured paymentSettings pickupSlots timezone")
      .lean();
    if (!shop) {
      await recordAttempt(order._id, attempt, nextAt, "shop_missing");
      return { outcome: "shop_missing", held: true };
    }

    const { instance } = createRazorpayFromShop(shop);

    let payments;
    try {
      payments = await razorpayGateway().fetchOrderPayments(instance, order.razorpayOrderId);
    } catch (error) {
      // Gateway unreachable: never cancel on this assumption. Back off and retry.
      await recordAttempt(order._id, attempt, nextAt, "gateway_error", error?.message || error);
      paymentLog("reconciliation_gateway_error", { ...logBase, attempt, error }, "error");
      return { outcome: "gateway_error", held: true };
    }

    const items = gatewayItemList(payments);
    const captured = items.find(
      (entry) => String(entry?.status || "") === "captured" || entry?.captured === true,
    );

    if (captured) {
      const result = await confirmCapturedRazorpayPayment({
        order: claimed,
        shop,
        payment: captured,
        source: "reconciliation",
        paymentId: String(captured.id || ""),
      });
      await recordAttempt(order._id, attempt, nextAt, result.outcome);
      paymentLog("reconciliation_captured_payment", { ...logBase, attempt, outcome: result.outcome });
      return { outcome: result.outcome, held: false, result };
    }

    const ambiguous = items.some((entry) =>
      ["authorized", "created", "pending"].includes(String(entry?.status || "")),
    );
    if (ambiguous) {
      // An authorized payment is not a capture. Wait: capture may follow, and a
      // cancellation now would strand the money.
      await recordAttempt(order._id, attempt, nextAt, "awaiting_capture");
      paymentLog("reconciliation_awaiting_capture", { ...logBase, attempt });
      return { outcome: "awaiting_capture", held: true };
    }

    const failed = items.some((entry) => String(entry?.status || "") === "failed");
    const result = failed ? "payment_failed" : "no_capture";
    await recordAttempt(order._id, attempt, nextAt, result);
    paymentLog("reconciliation_no_capture", { ...logBase, attempt, reason: result });
    return { outcome: result, held: false };
  } catch (error) {
    paymentLog("reconciliation_error", { ...logBase, error }, "error");
    return { outcome: "error", held: true };
  }
}

/**
 * Background sweep. Returns a summary; never throws.
 */
export async function reconcilePendingRazorpayPayments({ now = new Date() } = {}) {
  if (sweepInFlight) return { ok: true, skipped: true, examined: 0, held: [] };
  sweepInFlight = true;

  const summary = {
    ok: true,
    examined: 0,
    confirmed: 0,
    refunded: 0,
    held: [],
    gatewayErrors: 0,
    refundsRetried: 0,
    lateCapturesChecked: 0,
    outcomes: {},
  };

  try {
    const eligible = await Order.find({
      status: "pending_payment",
      razorpayOrderId: { $type: "string", $ne: "" },
      createdAt: { $lte: new Date(now.getTime() - RECONCILIATION_MIN_AGE_MS) },
    })
      .select(ORDER_SELECT)
      .sort({ createdAt: 1 })
      .limit(MAX_ORDERS_PER_SWEEP)
      .lean();

    for (const order of eligible) {
      const result = await reconcilePendingRazorpayPayment(order, { now, trigger: "sweep", minAgeMs: 0 });
      summary.examined += 1;
      summary.outcomes[result.outcome] = (summary.outcomes[result.outcome] || 0) + 1;
      if (result.held) summary.held.push(String(order._id));
      if (["confirmed", "recovered"].includes(result.outcome)) summary.confirmed += 1;
      if (["refunded", "already_refunded"].includes(result.outcome)) summary.refunded += 1;
      if (result.outcome === "gateway_error") summary.gatewayErrors += 1;
    }

    // Retry refunds that never reached a terminal state (gateway outage or a
    // crash between the guard and the refund call).
    const pendingRefunds = await Order.find({
      status: "cancelled",
      refundStatus: "pending",
      razorpayPaymentId: { $type: "string", $ne: "" },
      $or: [
        { "paymentRecovery.state": "refund_pending" },
        { "paymentRecovery.state": { $exists: false } },
      ],
      "paymentRecovery.refundAttemptedAt": {
        $lte: new Date(now.getTime() - REFUND_RETRY_COOLDOWN_MS),
      },
    })
      .select(ORDER_SELECT)
      .limit(MAX_REFUND_RETRIES_PER_SWEEP)
      .lean();

    for (const order of pendingRefunds) {
      await retryPendingRefund(order);
      summary.refundsRetried += 1;
    }

    // Late captures on orders that expired while no webhook was registered.
    // One authoritative check per order (marked when it returns no capture), so
    // abandoned checkouts are not polled forever.
    const expiredCandidates = await Order.find({
      status: "cancelled",
      refundStatus: { $in: ["none"] },
      paymentNote: "payment_expired",
      razorpayOrderId: { $type: "string", $ne: "" },
      createdAt: { $gte: new Date(now.getTime() - LATE_CAPTURE_SCAN_WINDOW_MS) },
      "paymentRecovery.state": { $nin: ["refunded", "refund_pending", "manual_review", "recovering"] },
      "paymentReconciliation.lastResult": { $nin: ["cancelled_no_capture"] },
    })
      .select(ORDER_SELECT)
      .sort({ createdAt: -1 })
      .limit(MAX_LATE_CAPTURE_CHECKS)
      .lean();

    for (const order of expiredCandidates) {
      summary.lateCapturesChecked += 1;
      try {
        const shop = await Shop.findById(order.shop)
          .select("name vendor paymentGateway paymentConfigured paymentSettings pickupSlots timezone")
          .lean();
        const { instance } = createRazorpayFromShop(shop);
        const response = await razorpayGateway().fetchOrderPayments(instance, order.razorpayOrderId);
        const captured = gatewayItemList(response).find(
          (entry) => String(entry?.status || "") === "captured" || entry?.captured === true,
        );
        if (captured) {
          await confirmCapturedRazorpayPayment({
            order,
            shop,
            payment: captured,
            source: "reconciliation",
            paymentId: String(captured.id || ""),
          });
        } else {
          await Order.updateOne(
            { _id: order._id },
            { $set: { "paymentReconciliation.lastResult": "cancelled_no_capture" } },
          );
        }
      } catch (error) {
        // Leave the marker untouched so a later sweep retries this order.
        paymentLog(
          "late_capture_scan_failed",
          { orderId: String(order._id), razorpayOrderId: order.razorpayOrderId, error },
          "error",
        );
      }
    }

    return summary;
  } catch (error) {
    paymentLog("reconciliation_sweep_failed", { error }, "error");
    return { ...summary, ok: false };
  } finally {
    sweepInFlight = false;
  }
}

/**
 * Guard for the expiry sweep: reconcile every order that is about to be
 * cancelled and return the ids that must be left alone because the payment state
 * is confirmed or not proven to be a non-payment.
 *
 * `ok: false` means the guard itself could not be computed — the caller must not
 * cancel anything in that case.
 */
export async function collectPendingPaymentHoldIds({
  now = new Date(),
  ttlMs = PENDING_PAYMENT_TTL_MS,
} = {}) {
  try {
    const stale = await Order.find({
      status: "pending_payment",
      createdAt: { $lte: new Date(now.getTime() - ttlMs) },
    })
      .select(ORDER_SELECT)
      .limit(100)
      .lean();

    const holdOrderIds = [];
    for (const order of stale) {
      // Without a Razorpay order id no payment could ever have been created for
      // this order, so it is safe to expire.
      if (!order.razorpayOrderId) continue;
      const result = await reconcilePendingRazorpayPayment(order, {
        now,
        trigger: "expiry_guard",
        minAgeMs: 0,
      });
      if (result.held) holdOrderIds.push(String(order._id));
    }
    return { ok: true, holdOrderIds, examined: stale.length };
  } catch (error) {
    paymentLog("expiry_guard_failed", { error }, "error");
    return { ok: false, holdOrderIds: [], examined: 0 };
  }
}
