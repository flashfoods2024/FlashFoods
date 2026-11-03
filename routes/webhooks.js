import express from "express";
import { Order } from "../models/Order.js";
import { Shop } from "../models/Shop.js";
import { requireDb } from "../middleware/requireDb.js";
import { resolveWebhookSecret } from "../config/razorpay.js";
import { createRazorpayFromShop } from "../config/razorpay.js";
import { emitPendingCount } from "../socket/index.js";
import { dispatchNewOrderNotification } from "../utils/notification-dispatch.js";
import { verifyRazorpayWebhook } from "../utils/webhook-signature.js";
import { toPaise } from "../utils/money.js";
import { releaseSlot } from "../utils/pickup-slots.js";
import { InventoryError, confirmOrderWithInventory } from "../utils/inventory.js";

export const webhooksRouter = express.Router();

// Razorpay webhook receiver.
//
// IMPORTANT: this route must be mounted with express.raw() (see server.js) so
// that req.body is the exact raw bytes Razorpay signed. Parsing as JSON first
// would change the bytes and break signature verification.
//
// We respond 200 after successful processing so Razorpay stops retrying;
// transient processing failures return 500 and remain safe to retry because
// processing is idempotent via the x-razorpay-event-id header.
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
        console.warn(
          "[razorpay-webhook] rejected: missing x-razorpay-signature header",
          { eventId },
        );
        return res.status(400).json({ error: "Missing signature" });
      }

      // Parse only after we have the raw bytes captured for verification.
      let event;
      try {
        event = JSON.parse(rawBody.toString("utf8"));
      } catch {
        return res.status(400).json({ error: "Invalid JSON" });
      }

      const paymentEntity = event?.payload?.payment?.entity || {};
      const razorpayOrderId = paymentEntity.order_id;
      const razorpayPaymentId = paymentEntity.id;

      // Resolve the order first so we can use the shop-specific webhook secret.
      // If the order is unknown we cannot attribute the event; ack with 200 to
      // avoid endless retries for events that don't belong to us.
      const order = razorpayOrderId
        ? await Order.findOne({ razorpayOrderId })
        : null;

      if (!order) {
        return res.status(200).json({ received: true, ignored: true });
      }

      const shop = await Shop.findById(order.shop)
        .select("paymentConfigured paymentSettings")
        .lean();

      // Fail closed on missing configuration: never verify with an empty key.
      const { secret, source, reason } = resolveWebhookSecret(shop);
      if (!secret) {
        console.error(
          "[razorpay-webhook] REJECTED: webhook secret not configured — failing closed",
          {
            orderId: String(order._id),
            shopId: order.shop ? String(order.shop) : null,
            secretSource: source,
            reason,
            eventId,
          },
        );
        return res.status(503).json({ error: "Webhook not configured" });
      }

      const verdict = verifyRazorpayWebhook({ secret, rawBody, signature });
      if (!verdict.ok) {
        console.error(
          "[razorpay-webhook] signature verification failed — rejecting event",
          {
            orderId: String(order._id),
            shopId: order.shop ? String(order.shop) : null,
            secretSource: source,
            reason: verdict.reason,
            eventId,
          },
        );
        return res.status(400).json({ error: "Invalid signature" });
      }

      // Idempotency: if this exact event was already processed, ack and stop.
      if (eventId && order.webhookEventId === eventId) {
        console.log("[razorpay-webhook] duplicate event ignored", {
          orderId: String(order._id),
          eventId,
        });
        return res.status(200).json({ received: true, duplicate: true });
      }

      const eventType = event?.event;

      if (eventType === "payment.captured") {
        let confirmation;
        try {
          confirmation = await confirmOrderWithInventory({
            orderId: order._id,
            shopId: order.shop,
            orderUpdate: {
              paymentNote: razorpayPaymentId,
              transactionId: razorpayPaymentId,
              razorpayPaymentId,
              webhookEventId: eventId,
              amountChargedPaise: toPaise(order.total),
            },
          });
        } catch (error) {
          if (!(error instanceof InventoryError)) throw error;
          const failedOrder = await Order.findOneAndUpdate(
            { _id: order._id, status: "pending_payment" },
            {
              $set: {
                status: "cancelled",
                paymentNote: "inventory_unavailable",
                razorpayPaymentId,
                transactionId: razorpayPaymentId,
                webhookEventId: eventId,
                amountChargedPaise: toPaise(order.total),
                refundStatus: "pending",
              },
            },
            { new: true },
          );
          if (failedOrder) {
            try {
              const { instance } = createRazorpayFromShop(shop);
              const refund = await instance.payments.refund(razorpayPaymentId, {
                amount: toPaise(order.total),
                speed: "normal",
                notes: { reason: "Inventory unavailable at webhook confirmation" },
              });
              await Order.updateOne(
                { _id: failedOrder._id, refundStatus: "pending" },
                {
                  $set: {
                    refundStatus: "completed",
                    refundId: String(refund?.id || ""),
                    refundProcessedAt: new Date(),
                  },
                },
              );
            } catch (refundError) {
              console.error("[razorpay-webhook] inventory-failure refund failed:", refundError);
              await Order.updateOne(
                { _id: failedOrder._id, refundStatus: "pending" },
                { $set: { refundStatus: "failed", refundProcessedAt: new Date() } },
              );
            }
            await releaseSlot(failedOrder.shop, failedOrder.pickupTime);
          }
        }

        if (confirmation?.changed) {
          emitPendingCount(confirmation.order.shop);
          dispatchNewOrderNotification(confirmation.order);
        } else if (eventId) {
          // Record the event on a duplicate/racing order so later retries are
          // acknowledged without repeating payment side effects.
          await Order.updateOne({ razorpayOrderId }, { $set: { webhookEventId: eventId } });
        }
      } else if (eventType === "payment.failed") {
        const cancelled = await Order.findOneAndUpdate(
          { razorpayOrderId, status: "pending_payment", webhookEventId: { $ne: eventId } },
          {
            $set: {
              status: "cancelled",
              paymentNote: razorpayPaymentId || "failed",
              razorpayPaymentId: razorpayPaymentId || "",
              webhookEventId: eventId,
            },
          },
          { new: true }
        );

        // Payment failed — free only the pickup slot. Pending payments never
        // hold stock in the direct inventory model.
        const failedOrder = cancelled || await Order.findOne({
          razorpayOrderId,
          status: "cancelled",
        });
        if (failedOrder) {
          await releaseSlot(failedOrder.shop, failedOrder.pickupTime);
        }

        if (eventId) {
          await Order.updateOne(
            { razorpayOrderId, webhookEventId: { $ne: eventId } },
            { $set: { webhookEventId: eventId } }
          );
        }
      }
      // Any other event type is acknowledged but not acted upon.

      return res.status(200).json({ received: true });
    } catch (err) {
      console.error("Razorpay webhook error:", err);
      return res.status(500).json({ error: "Webhook processing failed" });
    }
  }
);
