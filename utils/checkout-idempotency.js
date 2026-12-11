import mongoose from "mongoose";
import { randomUUID } from "crypto";
import { Order } from "../models/Order.js";
import { toPaise } from "./money.js";

// Client-supplied key for one logical checkout attempt (UUID v4 fits).
// Optional: checkouts without a key behave exactly as before.
export const CHECKOUT_ATTEMPT_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

export function normalizeCheckoutAttemptId(value) {
  const raw = String(value ?? "").trim();
  return CHECKOUT_ATTEMPT_ID_PATTERN.test(raw) ? raw : null;
}

/**
 * Find the pending order a retry belongs to. Scoped to customer + shop +
 * pending_payment so a key can never resurrect a cancelled/paid order, leak
 * across customers, or jump shops (ownership mismatch ⇒ no reuse).
 */
export async function findReusableCheckout({ checkoutAttemptId, customerId, shopId } = {}) {
  if (!checkoutAttemptId) return null;
  if (!mongoose.isValidObjectId(customerId) || !mongoose.isValidObjectId(shopId)) return null;
  return Order.findOne({
    checkoutAttemptId,
    customer: customerId,
    shop: shopId,
    status: "pending_payment",
  });
}

/** True only for a duplicate-key error on the checkoutAttemptId index. */
export function isDuplicateCheckoutAttempt(error) {
  if (String(error?.code) !== "11000") return false;
  const pattern = error?.keyPattern || {};
  if (Object.hasOwn(pattern, "checkoutAttemptId")) return true;
  return Object.hasOwn(error?.keyValue || {}, "checkoutAttemptId");
}

/**
 * Resolve a client attempt key for this initiate. Returns `{ reusable }`
 * when the same attempt already has a pending order, otherwise a key that
 * is safe to persist: the client's own, or a server-minted fresh one when
 * the client's key belongs to a finished attempt (stale keys must never be
 * re-stored, or the next genuine attempt would collide with history).
 */
export async function resolveCheckoutAttemptId({ checkoutAttemptId, customerId, shopId } = {}) {
  if (!checkoutAttemptId) return { checkoutAttemptId: null };
  const reusable = await findReusableCheckout({ checkoutAttemptId, customerId, shopId });
  if (reusable) return { reusable };
  const stale = await Order.exists({ checkoutAttemptId, customer: customerId, shop: shopId });
  if (stale) return { checkoutAttemptId: randomUUID() };
  return { checkoutAttemptId };
}

/**
 * Rebuild a Razorpay initiate response from the reused order without
 * touching the gateway. Amount is re-derived server-side from the stored
 * order total, never from the request.
 */
export function razorpayReuseResponse(order, keyId) {
  return {
    id: order.razorpayOrderId,
    amount: toPaise(order.total),
    currency: "INR",
    key_id: keyId,
  };
}

/** Easebuzz/PhonePe redirects cannot be rebuilt — point at the live order. */
export function checkoutInProgressBody(order) {
  return {
    error: "A payment for this checkout is already in progress. Continue with the existing order instead of paying again.",
    code: "CHECKOUT_IN_PROGRESS",
    orderId: String(order._id),
  };
}
