import mongoose from "mongoose";
import { Order } from "../models/Order.js";
import { emitPendingCount } from "../socket/index.js";
import { dispatchOrderReadyNotification } from "./notification-dispatch.js";

export const AUTO_READY_BATCH_SIZE = 50;

let sweepRunning = false;

export function automaticReadySweepLogRecord(summary, startedAt, completedAt = new Date()) {
  return {
    at: completedAt.toISOString(),
    pid: process.pid,
    durationMs: Math.max(0, completedAt.getTime() - startedAt.getTime()),
    ...summary,
  };
}

export function shouldLogAutomaticReadySweep(summary = {}) {
  return Boolean(
    summary.ok === false ||
    summary.ready > 0 ||
    summary.conflicts > 0 ||
    summary.failed > 0 ||
    summary.skipped === true,
  );
}

function notifyStudent(notify, order) {
  try {
    const result = notify(order);
    if (result && typeof result.catch === "function") {
      result.catch((err) => console.error("[orders] ready notification failed:", err.message));
    }
  } catch (err) {
    console.error("[orders] ready notification failed:", err.message);
  }
}

/** The accepted status is the persistent, cross-instance transition claim. */
export async function markOrderReady({
  orderId,
  shopId,
  now = new Date(),
  automatic = false,
  notify = dispatchOrderReadyNotification,
} = {}) {
  if (!mongoose.isValidObjectId(String(orderId)) || !mongoose.isValidObjectId(String(shopId))) {
    return null;
  }

  // Delivery orders have their own accepted → out_for_delivery transition and
  // must never enter the pickup ready state. Pickup orders (including legacy
  // documents without the field) match through $ne.
  const filter = {
    _id: orderId,
    shop: shopId,
    status: "accepted",
    fulfillmentType: { $ne: "delivery" },
  };
  if (automatic) {
    filter["orderAutomation.autoReadyAtPickupTime"] = true;
    filter.pickupTime = { $type: "date", $lte: now };
  }

  const updated = await Order.findOneAndUpdate(
    filter,
    { $set: { status: "ready_for_pickup", readyAt: now } },
    { new: true },
  );
  if (!updated) return null;

  emitPendingCount(updated.shop);
  notifyStudent(notify, updated);
  return updated;
}

/** Unguarded core kept separate so tests can prove multi-worker atomicity. */
export async function runDueAutomaticReadyOrders({
  now = new Date(),
  limit = AUTO_READY_BATCH_SIZE,
  notify = dispatchOrderReadyNotification,
} = {}) {
  const batchSize = Math.max(1, Math.min(100, Math.trunc(Number(limit)) || AUTO_READY_BATCH_SIZE));
  const candidates = await Order.find({
    status: "accepted",
    "orderAutomation.autoReadyAtPickupTime": true,
    pickupTime: { $type: "date", $lte: now },
  })
    .select("_id shop")
    .sort({ pickupTime: 1, _id: 1 })
    .limit(batchSize)
    .lean();

  let ready = 0;
  let conflicts = 0;
  let failed = 0;
  for (const candidate of candidates) {
    try {
      const updated = await markOrderReady({
        orderId: candidate._id,
        shopId: candidate.shop,
        now,
        automatic: true,
        notify,
      });
      if (updated) ready += 1;
      else conflicts += 1;
    } catch (err) {
      failed += 1;
      console.error("[orders] automatic ready failed:", String(candidate._id), err.message);
    }
  }

  return { ok: failed === 0, scanned: candidates.length, ready, conflicts, failed };
}

export async function sweepDueAutomaticReadyOrders(options = {}) {
  if (sweepRunning) {
    return { ok: true, skipped: true, scanned: 0, ready: 0, conflicts: 0, failed: 0 };
  }
  sweepRunning = true;
  try {
    return await runDueAutomaticReadyOrders(options);
  } catch (err) {
    console.error("[orders] automatic ready sweep failed:", err.message);
    return { ok: false, skipped: false, scanned: 0, ready: 0, conflicts: 0, failed: 0, error: err.message };
  } finally {
    sweepRunning = false;
  }
}
