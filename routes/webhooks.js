import express from "express";
import { Order } from "../models/Order.js";
import { Shop } from "../models/Shop.js";
import { requireDb } from "../middleware/requireDb.js";
import { resolveWebhookSecret } from "../config/razorpay.js";
import { verifyRazorpayWebhook } from "../utils/webhook-signature.js";
import { confirmCapturedRazorpayPayment } from "../utils/payment-confirmation.js";
import { paymentLog } from "../utils/payment-log.js";

export const webhooksRouter = express.Router();

const ORDER_SELECT =
  "status total shop razorpayOrderId razorpayPaymentId webhookEventId paymentNote refundStatus " +
  "cancellationActor paymentRecovery paymentReconciliation items pickupTime createdAt";

function paymentEntityOf(event) {
  return event?.payload?.payment?.entity || {};
}

function isCapturedEntity(entity) {
  return Boolean(entity) && (String(entity.status || "") === "captured" || entity.captured === true);
}

function truncate(value, max = 200) {
  return String(value || "").slice(0, max);
}

// The event's own timestamp (Razorpay sends unix seconds). Used for the payment
// attempt history so an attempt is stamped with when it happened, not when the
// delivery arrived.
function eventTimestamp(event) {
  const seconds = Number(event?.created_at);
  if (Number.isFinite(seconds) && seconds > 0) return new Date(seconds * 1000);
  return new Date();
}

// Razorpay webhook receiver.
//
// IMPORTANT: this route must be mounted with express.raw() (see server.js) so
// that req.body is the exact raw bytes Razorpay signed. Parsing as JSON first
// would change the bytes and break signature verification.
//
// We respond 200 after successful processing so Razorpay stops retrying;
// transient processing failures return 500 and remain safe to retry because
// confirmation is idempotent (x-razorpay-event-id + atomic status transition).
webhooksRouter.post(
  "/webhooks/razorpay",
  express.raw({ type: "application/json" }),
  requireDb,
  async (req, res) => {
    try {
      const signature = req.get("x-razorpay-signature");
      const eventId = req.get("x-razorpay-event-id") || "";
      const rawBody = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.from(req.body || "");

      if (!signature) {
        paymentLog("webhook_rejected", { reason: "missing_signature", webhookEventId: eventId }, "error");
        return res.status(400).json({ error: "Missing signature" });
      }

      // Parse only after the raw bytes are captured for verification.
      let event;
      try {
        event = JSON.parse(rawBody.toString("utf8"));
      } catch {
        return res.status(400).json({ error: "Invalid JSON" });
      }

      const paymentEntity = paymentEntityOf(event);
      const orderEntity = event?.payload?.order?.entity || {};
      const razorpayOrderId = String(paymentEntity.order_id || orderEntity.id || "");
      const razorpayPaymentId = String(paymentEntity.id || "");
      const eventType = String(event?.event || "");

      // Resolve the order first so the shop-specific webhook secret can be used.
      // An event for an order we do not know is acknowledged (200) to stop
      // Razorpay retries; it is never trusted.
      const order = razorpayOrderId
        ? await Order.findOne({ razorpayOrderId }).select(ORDER_SELECT)
        : null;

      if (!order) {
        paymentLog("webhook_ignored", {
          reason: "unknown_order",
          razorpayOrderId,
          razorpayPaymentId,
          webhookEventId: eventId,
          statusBefore: eventType,
        });
        return res.status(200).json({ received: true, ignored: true });
      }

      const shop = await Shop.findById(order.shop)
        .select("name vendor paymentGateway paymentConfigured paymentSettings pickupSlots timezone")
        .lean();

      // Fail closed on missing configuration: never verify with an empty key.
      const { secret, source, reason } = resolveWebhookSecret(shop);
      if (!secret) {
        paymentLog(
          "webhook_rejected",
          {
            reason: reason || "webhook_secret_missing",
            secretSource: source,
            orderId: String(order._id),
            webhookEventId: eventId,
          },
          "error",
        );
        return res.status(503).json({ error: "Webhook not configured" });
      }

      const verdict = verifyRazorpayWebhook({ secret, rawBody, signature });
      if (!verdict.ok) {
        paymentLog(
          "webhook_rejected",
          {
            reason: verdict.reason,
            secretSource: source,
            orderId: String(order._id),
            webhookEventId: eventId,
          },
          "error",
        );
        return res.status(400).json({ error: "Invalid signature" });
      }

      // Idempotency: this exact event was already processed.
      if (eventId && order.webhookEventId === eventId) {
        paymentLog("webhook_duplicate", {
          orderId: String(order._id),
          webhookEventId: eventId,
        });
        return res.status(200).json({ received: true, duplicate: true });
      }

      const logBase = {
        source: "webhook",
        orderId: String(order._id),
        razorpayOrderId,
        razorpayPaymentId,
        webhookEventId: eventId,
        statusBefore: order.status,
      };

      if (eventType === "payment.captured" || eventType === "order.paid") {
        // `order.paid` carries the payment entity too, but it can fire for an
        // authorized (not yet captured) payment. Only a captured payment may
        // confirm an order; anything else is acknowledged and left alone.
        if (!isCapturedEntity(paymentEntity)) {
          paymentLog("webhook_payment_not_captured", {
            ...logBase,
            reason: eventType === "order.paid" ? "order_paid_without_capture" : "payment_not_captured",
            outcome: String(paymentEntity.status || "unknown"),
          });
          if (eventId) await Order.updateOne({ _id: order._id }, { $set: { webhookEventId: eventId } });
          return res.status(200).json({ received: true, captured: false });
        }

        const result = await confirmCapturedRazorpayPayment({
          order,
          shop,
          payment: paymentEntity,
          source: "webhook",
          paymentId: razorpayPaymentId,
          eventId,
        });

        paymentLog("webhook_processed", {
          ...logBase,
          outcome: result.outcome,
          statusAfter: result.order?.status || order.status,
          refundStatus: result.order?.refundStatus,
        });

        if (eventId && result.outcome !== "confirmed" && result.outcome !== "recovered") {
          // Record the event on the order so a retry of this exact delivery is
          // acknowledged without repeating gateway or refund work.
          await Order.updateOne({ _id: order._id }, { $set: { webhookEventId: eventId } });
        }

        return res.status(200).json({ received: true, outcome: result.outcome });
      }

      if (eventType === "payment.failed") {
        // One failed payment attempt is NOT a failed order. Razorpay allows
        // another attempt against the same Razorpay order id, and UPI retries
        // routinely emit `payment.failed` followed by `payment.captured` for
        // that same order. So the order keeps its canonical payment state
        // (`pending_payment`), keeps its pickup slot, and stays payable; the
        // attempt itself is appended to its history for support/audit.
        // A `paid` order is never downgraded by a delayed failure event.
        const attempt = {
          paymentId: truncate(razorpayPaymentId, 120),
          status: "failed",
          at: eventTimestamp(event),
          errorCode: truncate(paymentEntity?.error_code, 80),
          errorDescription: truncate(
            paymentEntity?.error_description || paymentEntity?.error_reason,
            300,
          ),
          source: "webhook",
          eventId: truncate(eventId, 120),
        };

        // Idempotency: the same delivery never records the attempt twice, and a
        // different failed attempt on the same order is still recorded.
        const attemptFilter = { razorpayOrderId };
        if (eventId) {
          attemptFilter.webhookEventId = { $ne: eventId };
          attemptFilter["paymentAttempts.eventId"] = { $ne: eventId };
        }

        const attemptRecorded = await Order.findOneAndUpdate(
          attemptFilter,
          {
            $push: { paymentAttempts: { $each: [attempt], $slice: -10 } },
            ...(eventId ? { $set: { webhookEventId: eventId } } : {}),
          },
          { new: true },
        );

        const statusAfter = attemptRecorded?.status || order.status;
        paymentLog("webhook_payment_failed", {
          ...logBase,
          outcome: attemptRecorded ? "attempt_recorded" : "duplicate_attempt",
          errorCode: attempt.errorCode,
          statusAfter,
          orderStillPayable: statusAfter === "pending_payment",
        });

        return res.status(200).json({
          received: true,
          outcome: attemptRecorded ? "attempt_recorded" : "duplicate_attempt",
          orderStatus: statusAfter,
          orderStillPayable: statusAfter === "pending_payment",
        });
      }

      // `payment.authorized` and every other event type are acknowledged but not
      // acted upon: an authorized payment is not a capture.
      paymentLog("webhook_unhandled", { ...logBase, outcome: eventType || "unknown_event" });
      return res.status(200).json({ received: true, handled: false });
    } catch (err) {
      paymentLog("webhook_error", { error: err }, "error");
      return res.status(500).json({ error: "Webhook processing failed" });
    }
  },
);
