// Shared Razorpay payment-confirmation service.
//
// The browser route (`POST /verify-payment`), the Razorpay webhook and the
// reconciliation sweep all call `confirmCapturedRazorpayPayment`. Every channel
// therefore applies the same amount/currency checks, the same atomic
// `pending_payment -> paid` transition, the same vendor notification and the
// same late-capture refund/recovery rules. Confirmation is idempotent by
// construction because only `confirmOrderWithInventory` performs the status
// change and it is guarded by the previous status.

import { Order } from "../models/Order.js";
import { Shop } from "../models/Shop.js";
import { createRazorpayFromShop } from "../config/razorpay.js";
import { verifyRazorpayCapturedPayment } from "./payment-verification.js";
import { InventoryError, confirmOrderWithInventory } from "./inventory.js";
import { reservePickupSlot, releaseSlot } from "./pickup-slots.js";
import { effectiveOrderPrepTimeMinutes, globalPrepTimeMinutes } from "./prep-time.js";
import { emitPendingCount, emitNewOrder } from "../socket/index.js";
import { dispatchNewOrderNotification } from "./notification-dispatch.js";
import { razorpayGateway } from "./razorpay-gateway.js";
import { toPaise } from "./money.js";
import { paymentLog } from "./payment-log.js";

// A late capture is only turned back into a live order while the student could
// still realistically collect: the pickup time may be at most this far in the
// past. Beyond it the order stays cancelled and the money is refunded instead of
// being held without an order.
export const LATE_CAPTURE_RECOVERY_WINDOW_MS = 30 * 60 * 1000;

// Cancellation reasons that mean "we cancelled this ourselves because time ran
// out", i.e. the payment simply arrived late. Vendor cancellations and refunds
// are never recovered.
const RECOVERABLE_CANCELLATIONS = new Set([
  "payment_expired",
  "payment_initiation_failed",
  "pending",
]);

// An order is recoverable when the application itself cancelled it because the
// money did not arrive in time. That includes orders cancelled by the previous
// `payment.failed` handler, which cancelled the whole order on the first failed
// attempt and stamped the failed payment id into `paymentNote`; those orders are
// still entitled to recovery now that a failed attempt is no longer terminal.
function isRecoverableCancellation(order) {
  const note = String(order?.paymentNote || "");
  if (RECOVERABLE_CANCELLATIONS.has(note)) return true;
  if (String(order?.cancellationActor || "") !== "system") return false;
  return note === "failed" || /^pay_[A-Za-z0-9_]+$/.test(note);
}

// Refund states from which a refund may still be started or retried.
const REFUNDABLE_STATUSES = ["none", "failed"];

const CONFIRMED_STATUSES = ["paid", "accepted", "ready_for_pickup", "completed"];

function refundableFilter(now = new Date()) {
  return {
    $or: [
      { refundStatus: { $in: REFUNDABLE_STATUSES } },
      { refundStatus: { $exists: false } },
      // A previous attempt that never reached a terminal state is retried only
      // after a cooldown, and only after checking `amount_refunded` at the gateway.
      {
        refundStatus: "pending",
        "paymentRecovery.refundAttemptedAt": { $lte: new Date(now.getTime() - 2 * 60 * 1000) },
      },
    ],
  };
}

function truncate(value, max = 200) {
  return String(value || "").slice(0, max);
}

async function loadShop(shopId) {
  if (!shopId) return null;
  return Shop.findById(shopId)
    .select("name vendor paymentGateway paymentConfigured paymentSettings pickupSlots timezone")
    .lean();
}

// Vendor delivery: the database write is authoritative; a notification failure
// must never reverse a confirmed order, so both calls are isolated.
async function notifyVendor(order) {
  if (!order) return;
  try {
    await emitPendingCount(order.shop);
    emitNewOrder(order.shop, order._id);
  } catch (error) {
    paymentLog("vendor_socket_notify_failed", { orderId: String(order._id), error }, "error");
  }
  try {
    await dispatchNewOrderNotification(order);
  } catch (error) {
    paymentLog("vendor_push_notify_failed", { orderId: String(order._id), error }, "error");
  }
}

/**
 * Persist a captured payment that cannot be fulfilled automatically. This is the
 * durable "tracked recovery case": the money is known to the application, and an
 * administrator can act on it. FlashFoods has no admin alert channel today, so
 * the structured error log plus this record are the notification mechanism.
 */
async function recordManualReview(order, { reason, paymentId = "", amountPaise = null }) {
  await Order.updateOne(
    { _id: order._id },
    {
      $set: {
        "paymentRecovery.state": "manual_review",
        "paymentRecovery.reason": reason,
        "paymentRecovery.detectedAt": order.paymentRecovery?.detectedAt || new Date(),
        "paymentRecovery.amountPaise": amountPaise,
        ...(paymentId ? { razorpayPaymentId: paymentId, transactionId: paymentId } : {}),
      },
    },
  );
  paymentLog(
    "payment_manual_review_required",
    {
      orderId: String(order._id),
      razorpayOrderId: order.razorpayOrderId,
      razorpayPaymentId: paymentId,
      reason,
      amountPaise,
      expectedPaise: toPaise(order.total),
    },
    "error",
  );
}

async function markRefundCompleted(orderId, refundId, amountPaise) {
  await Order.updateOne(
    { _id: orderId, refundStatus: "pending" },
    {
      $set: {
        refundStatus: "completed",
        refundId: truncate(refundId, 120),
        refundProcessedAt: new Date(),
        "paymentRecovery.state": "refunded",
        "paymentRecovery.resolvedAt": new Date(),
        "paymentRecovery.amountPaise": amountPaise,
      },
    },
  );
}

/**
 * Refund a captured payment. The caller must already hold the refund guard
 * (`refundStatus: "pending"`), which makes duplicate webhook deliveries and
 * repeated reconciliation attempts harmless.
 *
 * The gateway is asked for `amount_refunded` first so a refund created outside
 * this process (dashboard, earlier retry that timed out) is never duplicated.
 */
async function performRazorpayRefund({ order, shop, paymentId, amountPaise }) {
  const resolvedShop = shop || (await loadShop(order.shop));
  const { instance } = createRazorpayFromShop(resolvedShop);

  try {
    const payment = await razorpayGateway().fetchPayment(instance, paymentId);
    const alreadyRefunded = Number(payment?.amount_refunded || 0);
    if (Number.isFinite(alreadyRefunded) && alreadyRefunded >= amountPaise) {
      const existingRefundId = payment?.refunds?.items?.[0]?.id || "";
      await markRefundCompleted(order._id, existingRefundId, amountPaise);
      paymentLog("refund_already_present", {
        orderId: String(order._id),
        razorpayPaymentId: paymentId,
        amountPaise,
        refundId: existingRefundId,
      });
      return { outcome: "already_refunded", refundId: existingRefundId };
    }
  } catch (error) {
    // Gateway unreachable. Keep the durable pending state; the reconciler retries
    // once the cooldown expires.
    paymentLog(
      "refund_probe_failed",
      { orderId: String(order._id), razorpayPaymentId: paymentId, error },
      "error",
    );
    return { outcome: "refund_pending", reason: "gateway_unavailable" };
  }

  try {
    const refund = await razorpayGateway().refundPayment(instance, paymentId, {
      amount: amountPaise,
      speed: "normal",
      notes: { reason: truncate(order.paymentRecovery?.reason || "payment_recovery", 120) },
    });
    const refundId = String(refund?.id || "");
    await markRefundCompleted(order._id, refundId, amountPaise);
    paymentLog("refund_completed", {
      orderId: String(order._id),
      razorpayPaymentId: paymentId,
      amountPaise,
      refundId,
    });
    return { outcome: "refunded", refundId };
  } catch (error) {
    await Order.updateOne(
      { _id: order._id, refundStatus: "pending" },
      {
        $set: {
          refundStatus: "failed",
          refundProcessedAt: new Date(),
          "paymentRecovery.state": "manual_review",
          "paymentRecovery.reason": "refund_failed",
          "paymentRecovery.lastError": truncate(error?.message || error),
        },
      },
    );
    paymentLog(
      "refund_failed",
      { orderId: String(order._id), razorpayPaymentId: paymentId, amountPaise, error },
      "error",
    );
    return { outcome: "refund_failed", reason: truncate(error?.message || error) };
  }
}

/**
 * Guard + refund. Refunds at most once per order even when several channels
 * report the same capture concurrently.
 */
async function refundCapturedPayment({ order, shop, paymentId, amountPaise, reason }) {
  const guard = await Order.findOneAndUpdate(
    { _id: order._id, ...refundableFilter() },
    {
      $set: {
        refundStatus: "pending",
        paymentNote: reason,
        razorpayPaymentId: paymentId,
        transactionId: paymentId,
        amountChargedPaise: amountPaise,
        "paymentRecovery.state": "refund_pending",
        "paymentRecovery.reason": reason,
        "paymentRecovery.detectedAt": order.paymentRecovery?.detectedAt || new Date(),
        "paymentRecovery.refundAttemptedAt": new Date(),
      },
    },
    { new: true },
  );

  if (!guard) {
    const current = await Order.findById(order._id)
      .select("status refundStatus refundId paymentRecovery")
      .lean();
    paymentLog("refund_skipped", {
      orderId: String(order._id),
      refundStatus: current?.refundStatus || "unknown",
      reason: "already_refunding_or_refunded",
    });
    return {
      outcome: current?.refundStatus === "completed" ? "already_refunded" : "refund_pending",
      order: current,
    };
  }

  return performRazorpayRefund({
    order: guard,
    shop,
    paymentId,
    amountPaise,
  });
}

/**
 * Retry a refund that was left in `pending` (gateway outage, crash between the
 * guard and the gateway call). Called by the reconciliation sweep.
 */
export async function retryPendingRefund(order) {
  const paymentId = String(order?.razorpayPaymentId || "");
  const amountPaise = Number(order?.amountChargedPaise);
  if (!paymentId || !Number.isFinite(amountPaise) || amountPaise <= 0) {
    return { outcome: "refund_not_retryable" };
  }
  const claimed = await Order.findOneAndUpdate(
    { _id: order._id, refundStatus: "pending" },
    { $set: { "paymentRecovery.refundAttemptedAt": new Date() } },
    { new: true },
  );
  if (!claimed) return { outcome: "refund_not_retryable" };
  return performRazorpayRefund({ order: claimed, paymentId, amountPaise });
}

/**
 * Money captured for a `pending_payment` order that can no longer be fulfilled
 * (stock or pickup unavailable): cancel and refund. Returns null when another
 * channel already changed the order.
 */
async function cancelAndRefundCaptured({ order, shop, paymentId, amountPaise, reason }) {
  const cancelled = await Order.findOneAndUpdate(
    { _id: order._id, status: "pending_payment" },
    {
      $set: {
        status: "cancelled",
        paymentNote: reason,
        transactionId: paymentId,
        razorpayPaymentId: paymentId,
        amountChargedPaise: amountPaise,
        refundStatus: "pending",
        cancellationActor: "system",
        "paymentRecovery.state": "refund_pending",
        "paymentRecovery.reason": reason,
        "paymentRecovery.detectedAt": new Date(),
        "paymentRecovery.refundAttemptedAt": new Date(),
      },
    },
    { new: true },
  );
  if (!cancelled) return null;

  await releaseSlot(cancelled.shop, cancelled.pickupTime);
  paymentLog("confirmation_failed_refunding", {
    orderId: String(order._id),
    razorpayPaymentId: paymentId,
    reason,
    amountPaise,
  });

  const refund = await performRazorpayRefund({
    order: cancelled,
    shop,
    paymentId,
    amountPaise,
  });
  return { cancelled, refund };
}

/**
 * A captured payment arrived for an order that is no longer `pending_payment`.
 * Recover it into a live order when stock and pickup availability still permit,
 * otherwise refund it. Never silently discards a capture.
 */
async function handleLateCapture({ order, shop, paymentId, amountPaise, source }) {
  const logBase = {
    source,
    orderId: String(order._id),
    razorpayOrderId: order.razorpayOrderId,
    razorpayPaymentId: paymentId,
    amountPaise,
    statusBefore: order.status,
  };

  if (order.refundStatus === "completed" || order.paymentRecovery?.state === "refunded") {
    paymentLog("late_capture_already_refunded", logBase);
    return { outcome: "already_refunded", order };
  }
  if (order.refundStatus === "pending") {
    paymentLog("late_capture_refund_in_progress", logBase);
    return { outcome: "refund_pending", order };
  }
  if (CONFIRMED_STATUSES.includes(order.status)) {
    // Already fulfilled through another channel; only backfill identifiers.
    await Order.updateOne(
      { _id: order._id, razorpayPaymentId: { $in: ["", null] } },
      { $set: { razorpayPaymentId: paymentId, transactionId: paymentId } },
    );
    return { outcome: "already_confirmed", order };
  }
  if (!isRecoverableCancellation(order)) {
    await recordManualReview(order, {
      reason: `late_capture_after_${truncate(order.paymentNote || "cancel", 40)}`,
      paymentId,
      amountPaise,
    });
    return { outcome: "manual_review", order };
  }

  const pickupAt = order.pickupTime ? new Date(order.pickupTime).getTime() : null;
  const pickupStillReachable =
    pickupAt === null || pickupAt > Date.now() - LATE_CAPTURE_RECOVERY_WINDOW_MS;

  if (pickupStillReachable) {
    // Re-open the order only if nobody else has started a refund. The atomic
    // filter makes two simultaneous late captures recover it once.
    const reopened = await Order.findOneAndUpdate(
      { _id: order._id, status: "cancelled", ...refundableFilter() },
      {
        $set: {
          status: "pending_payment",
          cancellationActor: null,
          paymentNote: "payment_recovery",
          razorpayPaymentId: paymentId,
          transactionId: paymentId,
          amountChargedPaise: amountPaise,
          "paymentRecovery.state": "recovering",
          "paymentRecovery.reason": "late_capture",
          "paymentRecovery.detectedAt": new Date(),
        },
      },
      { new: true },
    );

    if (reopened) {
      const resolvedShop = shop || (await loadShop(order.shop));
      // The pickup slot was released when the order expired. Re-reserve it only
      // when the slot still accepts this pickup time; capacity/lead-time rules
      // decide whether recovery is allowed at all.
      let pickupReservation = { ok: true, reserved: false, date: reopened.pickupTime || null };
      if (reopened.pickupTime && resolvedShop) {
        pickupReservation = await reservePickupSlot(
          resolvedShop,
          reopened.pickupTime,
          new Date(),
          effectiveOrderPrepTimeMinutes(reopened.items || [], globalPrepTimeMinutes(resolvedShop)),
        );
      }

      if (!pickupReservation.ok) {
        await cancelAndRefundCaptured({
          order: reopened,
          shop: resolvedShop,
          paymentId,
          amountPaise,
          reason: "pickup_unavailable",
        });
        return { outcome: "refunded", reason: "pickup_unavailable" };
      }

      try {
        const confirmation = await confirmOrderWithInventory({
          orderId: reopened._id,
          shopId: reopened.shop,
          orderUpdate: {
            paymentNote: paymentId,
            transactionId: paymentId,
            razorpayPaymentId: paymentId,
            amountChargedPaise: amountPaise,
            paymentConfirmedVia: source === "webhook" ? "webhook" : "reconciliation",
            "paymentRecovery.state": "none",
            "paymentRecovery.resolvedAt": new Date(),
          },
        });
        if (confirmation.changed) {
          paymentLog("late_capture_recovered", { ...logBase, statusAfter: "paid" });
          await notifyVendor(confirmation.order);
          return { outcome: "recovered", order: confirmation.order, changed: true };
        }
        const current = confirmation.order;
        if (current && CONFIRMED_STATUSES.includes(current.status)) {
          return { outcome: "already_confirmed", order: current };
        }
        const refreshed = await Order.findById(reopened._id);
        if (refreshed && refreshed.status === "cancelled") return { outcome: "conflict", order: refreshed };
        return { outcome: "conflict", order: current };
      } catch (error) {
        if (!(error instanceof InventoryError)) throw error;
        await cancelAndRefundCaptured({
          order: reopened,
          shop: resolvedShop,
          paymentId,
          amountPaise,
          reason: "inventory_unavailable",
        });
        return { outcome: "refunded", reason: "inventory_unavailable" };
      }
    }

    // Someone else already reopened/confirmed/refunded it.
    const current = await Order.findById(order._id);
    if (!current) return { outcome: "conflict" };
    if (CONFIRMED_STATUSES.includes(current.status)) {
      return { outcome: "already_confirmed", order: current };
    }
    if (current.refundStatus === "pending" || current.refundStatus === "completed") {
      return { outcome: "refund_pending", order: current };
    }
    return { outcome: "conflict", order: current };
  }

  // Pickup window is gone: track the capture and refund it.
  const refund = await refundCapturedPayment({
    order,
    shop,
    paymentId,
    amountPaise,
    reason: "late_capture_refunded",
  });
  return { outcome: refund.outcome, order: refund.order };
}

/**
 * Confirm a captured Razorpay payment against an existing FlashFoods order.
 *
 * Idempotent for every channel: repeated webhooks, browser retries, concurrent
 * verification and reconciliation can all call this and exactly one `paid`
 * transition happens.
 *
 * @param {object} args
 * @param {object} args.order           Mongoose/lean order document
 * @param {object|null} [args.shop]     preloaded shop (avoids a query)
 * @param {object} args.payment         Razorpay payment entity
 * @param {"browser"|"webhook"|"reconciliation"} args.source
 * @param {string} [args.paymentId]     Razorpay payment id
 * @param {string} [args.eventId]       Razorpay webhook event id
 */
export async function confirmCapturedRazorpayPayment({
  order,
  shop = null,
  payment,
  source,
  paymentId = "",
  eventId = "",
}) {
  const razorpayPaymentId = String(paymentId || payment?.id || "");
  const logBase = {
    source,
    orderId: String(order?._id || ""),
    razorpayOrderId: order?.razorpayOrderId || "",
    razorpayPaymentId,
    webhookEventId: eventId,
  };

  if (!order) return { outcome: "missing_order" };

  const verdict = verifyRazorpayCapturedPayment({
    payment,
    expectedPaise: toPaise(order.total),
    razorpayOrderId: order.razorpayOrderId,
  });

  if (!verdict.ok) {
    if (verdict.reason === "not_captured") {
      paymentLog("captured_confirmation_skipped", {
        ...logBase,
        reason: verdict.reason,
        statusBefore: order.status,
      });
      return { outcome: "not_captured", status: verdict.status };
    }

    // A capture we cannot attribute to this order must not be fulfilled, and
    // must not vanish either: record a tracked case for a human.
    await recordManualReview(order, {
      reason: `verification_${verdict.reason}`,
      paymentId: razorpayPaymentId,
      amountPaise: Number.isFinite(verdict.actualPaise) ? verdict.actualPaise : null,
    });
    return { outcome: "rejected", reason: verdict.reason };
  }

  const amountPaise = verdict.actualPaise;
  const resolvedShop = shop || (await loadShop(order.shop));

  const orderUpdate = {
    paymentNote: razorpayPaymentId,
    transactionId: razorpayPaymentId,
    razorpayPaymentId,
    amountChargedPaise: amountPaise,
    paymentConfirmedVia:
      source === "webhook" ? "webhook" : source === "reconciliation" ? "reconciliation" : "browser_verify",
    "paymentRecovery.state": "none",
    "paymentRecovery.resolvedAt": new Date(),
  };
  if (eventId) orderUpdate.webhookEventId = eventId;

  if (order.status === "pending_payment") {
    let confirmation;
    try {
      confirmation = await confirmOrderWithInventory({
        orderId: order._id,
        shopId: order.shop,
        orderUpdate,
      });
    } catch (error) {
      if (!(error instanceof InventoryError)) throw error;
      const refunded = await cancelAndRefundCaptured({
        order,
        shop: resolvedShop,
        paymentId: razorpayPaymentId,
        amountPaise,
        reason: "inventory_unavailable",
      });
      return {
        outcome: refunded?.refund?.outcome === "refunded" ? "refunded" : "refund_pending",
        reason: "inventory_unavailable",
        order: refunded?.cancelled || null,
      };
    }

    if (confirmation.changed) {
      paymentLog("payment_confirmed", {
        ...logBase,
        statusBefore: "pending_payment",
        statusAfter: confirmation.order.status,
        amountPaise,
        expectedPaise: toPaise(order.total),
      });
      await notifyVendor(confirmation.order);
      return { outcome: "confirmed", order: confirmation.order, changed: true };
    }

    const current = confirmation.order;
    if (current && CONFIRMED_STATUSES.includes(current.status)) {
      paymentLog("payment_already_confirmed", { ...logBase, statusBefore: current.status });
      return { outcome: "already_confirmed", order: current, changed: false };
    }
    if (current && current.status === "cancelled") {
      return handleLateCapture({
        order: current,
        shop: resolvedShop,
        paymentId: razorpayPaymentId,
        amountPaise,
        source,
      });
    }
    const refreshed = await Order.findById(order._id);
    if (refreshed?.status === "cancelled") {
      return handleLateCapture({
        order: refreshed,
        shop: resolvedShop,
        paymentId: razorpayPaymentId,
        amountPaise,
        source,
      });
    }
    return { outcome: "conflict", order: refreshed || current };
  }

  return handleLateCapture({
    order,
    shop: resolvedShop,
    paymentId: razorpayPaymentId,
    amountPaise,
    source,
  });
}

/**
 * Student-facing payment state. Always derived from the database, never from a
 * client callback, so the portal cannot show "paid" before the server committed.
 */
export function describePaymentState(order) {
  if (!order) return "unknown";
  const status = String(order.status || "");
  const refundStatus = String(order.refundStatus || "none");
  const recovery = String(order.paymentRecovery?.state || "none");
  const paymentNote = String(order.paymentNote || "");

  if (status === "cancelled") {
    if (refundStatus === "completed") return "refunded";
    if (refundStatus === "pending") return "refund_pending";
    if (refundStatus === "failed") return "refund_failed";
    if (recovery === "manual_review") return "manual_review";
    if (paymentNote === "payment_expired") return "payment_expired";
    return "cancelled";
  }

  if (CONFIRMED_STATUSES.includes(status)) return "paid";

  if (status === "pending_payment") {
    if (recovery === "recovering") return "confirming";
    if (recovery === "manual_review") return "manual_review";
    const attempts = Number(order.paymentReconciliation?.attempts || 0);
    return attempts > 0 ? "confirming" : "awaiting_payment";
  }

  return status || "unknown";
}
