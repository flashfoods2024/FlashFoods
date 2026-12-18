import { Order } from "../models/Order.js";
import { releaseSlot } from "./pickup-slots.js";
import { restoreInventoryForOrder } from "./inventory.js";

// Statuses from which a paid order can still be cancelled (first attempt).
// Pickup stays paid-only; delivery may pass allowAcceptedDelivery so an
// accepted delivery order remains cancellable until it leaves the shop.
function cancellableFilter(status) {
  return {
    status,
    ...(status === "accepted" ? { fulfillmentType: "delivery" } : {}),
    refundStatus: { $in: ["none", null] },
  };
}

// A paid order whose previous refund attempt failed is retryable. Retrying is a
// separate, explicit action (`retry: true`) — it never happens automatically,
// because a timed-out refund may actually have succeeded at the gateway.
function retryableFilter(status) {
  return {
    status,
    ...(status === "accepted" ? { fulfillmentType: "delivery" } : {}),
    refundStatus: "failed",
  };
}

function truncate(value, max = 200) {
  return String(value || "").slice(0, max);
}

// Razorpay's SDK throws a plain object `{ statusCode, error: { code, description,
// reason? } }` with no `.message`; our own guards throw `new Error(message)`.
// Reduce either to a readable string so the dashboard and the logs never show
// "[object Object]".
export function describeError(err) {
  if (!err) return "Unknown gateway error";
  if (typeof err === "string") return err;
  const inner = err.error;
  const text =
    err.message ||
    (inner && inner.description) ||
    (inner && inner.reason) ||
    (inner && inner.code);
  if (text) return String(text);
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

/**
 * Cancel a paid order exactly once.
 *
 * The single-flight guard is the atomic `refundStatus: none → pending` claim (or
 * `failed → pending` for a retry), so concurrent (or double-clicked) requests can
 * never both reach the gateway. Side effects are performed only by the request
 * that wins the claim.
 *
 * No automatic retry: a gateway failure leaves `refundStatus: "failed"` for
 * manual reconciliation. This is deliberate — a timed-out refund may actually
 * have succeeded, so auto-retrying risks a double refund. The vendor can retry
 * explicitly with `retry: true`.
 *
 * @param {{ orderId: string, shopId: string, refundFn: (order: object) => Promise<any>, retry?: boolean }} args
 * @returns {Promise<object>}
 */
export async function cancelOrderPaid({
  orderId,
  shopId,
  refundFn,
  retry = false,
  allowAcceptedDelivery = false,
}) {
  const existing = await Order.findOne({ _id: orderId, shop: shopId }).lean();
  if (!existing) return { ok: false, reason: "not_found" };

  // Delivery orders lock once they leave the shop. Paid and accepted delivery
  // orders remain cancellable; pickup keeps its paid-only rule.
  if (existing.fulfillmentType === "delivery" && existing.status === "out_for_delivery") {
    return { ok: false, reason: "out_for_delivery" };
  }

  const deliveryAccepted =
    allowAcceptedDelivery &&
    existing.fulfillmentType === "delivery" &&
    existing.status === "accepted";
  let cancelStatus = "paid";

  if (retry) {
    const retryableStatus =
      existing.status === "paid" || (deliveryAccepted && existing.status === "accepted");
    if (!retryableStatus || existing.refundStatus !== "failed") {
      return { ok: false, reason: "invalid_status" };
    }
    cancelStatus = existing.status;
  } else if (existing.status !== "paid" && !deliveryAccepted) {
    if (existing.status === "cancelled" && existing.inventoryDeduction?.status === "deducted") {
      try {
        const restored = await restoreInventoryForOrder({ orderId, shopId });
        if (restored.ok && restored.changed) {
          return { ok: true, order: restored.order || existing, refunded: false, alreadyCancelled: true };
        }
      } catch (error) {
        return { ok: false, reason: "inventory_restore_failed", error, order: existing };
      }
    }
    return {
      ok: false,
      reason: existing.status === "cancelled" ? "conflict" : "invalid_status",
    };
  } else if (deliveryAccepted) {
    cancelStatus = existing.status;
  }

  // Mock/offline orders have no real payment — cancel atomically, no refund.
  if (!retry && existing.paymentNote === "mock") {
    const cancelled = await Order.findOneAndUpdate(
      { _id: orderId, shop: shopId, ...cancellableFilter(cancelStatus) },
      {
        $set: {
          status: "cancelled",
          refundStatus: "completed",
          refundProcessedAt: new Date(),
        },
      },
      { new: true },
    );
    if (!cancelled) return { ok: false, reason: "conflict" };
    // Free the pickup-slot place the order held (no-op without slot booking).
    await releaseSlot(cancelled.shop, cancelled.pickupTime);
    try {
      await restoreInventoryForOrder({ orderId: cancelled._id, shopId: cancelled.shop });
    } catch (error) {
      return { ok: false, reason: "inventory_restore_failed", error, order: cancelled };
    }
    return { ok: true, order: cancelled, refunded: false, mock: true };
  }

  // Atomic single-flight claim.
  const claimed = await Order.findOneAndUpdate(
    { _id: orderId, shop: shopId, ...(retry ? retryableFilter(cancelStatus) : cancellableFilter(cancelStatus)) },
    { $set: { refundStatus: "pending" } },
    { new: true },
  );
  if (!claimed) return { ok: false, reason: "conflict" };

  let refund;
  try {
    refund = await refundFn(claimed);
  } catch (err) {
    await Order.updateOne(
      { _id: claimed._id, refundStatus: "pending" },
      {
        $set: {
          refundStatus: "failed",
          refundProcessedAt: new Date(),
          "paymentRecovery.state": "manual_review",
          "paymentRecovery.reason": "refund_failed",
          "paymentRecovery.lastError": truncate(describeError(err)),
        },
      },
    );
    return { ok: false, reason: "refund_failed", error: err };
  }

  const refundId = String(
    refund?.id || refund?.refundId || refund?.data?.refundId || "",
  );

  const finalized = await Order.findOneAndUpdate(
    {
      _id: claimed._id,
      ...(cancelStatus === "accepted"
        ? { status: "accepted", fulfillmentType: "delivery" }
        : { status: "paid" }),
      refundStatus: "pending",
    },
    {
      $set: {
        status: "cancelled",
        refundStatus: "completed",
        refundId,
        refundProcessedAt: new Date(),
        "paymentRecovery.state": "refunded",
        "paymentRecovery.resolvedAt": new Date(),
      },
    },
    { new: true },
  );

  if (!finalized) {
    // Money has already been refunded; do not retry. Surface for reconciliation.
    return { ok: false, reason: "state_changed_after_refund", refundId };
  }

  // Free the pickup-slot place the order held (no-op without slot booking).
  await releaseSlot(finalized.shop, finalized.pickupTime);
  try {
    await restoreInventoryForOrder({ orderId: finalized._id, shopId: finalized.shop });
  } catch (error) {
    return { ok: false, reason: "inventory_restore_failed", error, order: finalized, refunded: true, refundId };
  }
  return { ok: true, order: finalized, refunded: true };
}
