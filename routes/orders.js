import express from "express";
import crypto from "crypto";
import mongoose from "mongoose";
import { MenuItem } from "../models/MenuItem.js";
import { Shop } from "../models/Shop.js";
import { Order } from "../models/Order.js";
import { Invoice } from "../models/Invoice.js";
import { requireDb } from "../middleware/requireDb.js";
import { requireAuth, requireStudent } from "../middleware/auth.js";
import { generateOtp } from "../utils/otp.js";
import { reservePickupSlot, releaseSlot } from "../utils/pickup-slots.js";
import {
  effectiveOrderPrepTimeMinutes,
  globalPrepTimeMinutes,
} from "../utils/prep-time.js";
import { createRazorpayFromShop } from "../config/razorpay.js";
import {
  getEasebuzzFromShop,
  buildPaymentHash,
  verifyResponseHash,
  initiatePayment as easebuzzInitiatePayment,
  easebuzzPayUrl,
} from "../config/easebuzz.js";
import {
  getPhonepeFromShop,
  getAuthToken,
  createPayment,
  getOrderStatus,
  refundPayment,
} from "../config/phonepe.js";
import { emitPendingCount, emitNewOrder } from "../socket/index.js";
import { dispatchNewOrderNotification } from "../utils/notification-dispatch.js";
import { computeParcelCharge } from "../utils/pricing.js";
import {
  computeDeliveryFeePaise,
  validateDeliveryRequest,
} from "../utils/delivery.js";
import { signaturesMatch } from "../utils/signature.js";
import { toPaise, fromPaise } from "../utils/money.js";
import { isShopAvailable } from "../utils/shop-hours.js";
import { getShopDiscount, computeDiscountPaise } from "../utils/discount.js";
import { buildPagination, parsePage, PAGE_SIZE } from "../utils/pagination.js";
import { getOrLoad } from "../utils/cache.js";
import { createPickupQr } from "../utils/qr-pickup.js";
import QRCode from "qrcode";
import { verifyPhonePeCompletedPayment } from "../utils/payment-verification.js";
import {
  confirmCapturedRazorpayPayment,
  describePaymentState,
} from "../utils/payment-confirmation.js";
import { reconcilePendingRazorpayPayment } from "../utils/payment-reconciliation.js";
import { razorpayGateway } from "../utils/razorpay-gateway.js";
import { paymentLog } from "../utils/payment-log.js";
import { ensureInvoiceForOrder } from "../utils/invoice/invoice-resolver.js";
import {
  checkoutInProgressBody,
  findReusableCheckout,
  isDuplicateCheckoutAttempt,
  normalizeCheckoutAttemptId,
  razorpayReuseResponse,
  resolveCheckoutAttemptId,
} from "../utils/checkout-idempotency.js";
import { getFile } from "../utils/invoice/storage.js";
import { formatContactPhone } from "../utils/vendor-contact.js";
import {
  InventoryError,
  PENDING_PAYMENT_TTL_MS,
  createOrderWithInventory,
  confirmOrderWithInventory,
  isMenuItemOrderable,
  decorateMenuItem,
  cancelPendingPaymentOrder,
} from "../utils/inventory.js";
export const ordersRouter = express.Router();

// 60s in-process cache for the pickup QR data URL. Key is order id + status +
// token hash so the raw QR token is never part of a cache/debug log line.
export async function getOrderPickupQrDataUrl(order, token, generate = (value) => QRCode.toDataURL(value, { width: 240, margin: 1 })) {
  const tokenHash = crypto.createHash("sha256").update(String(token)).digest("hex");
  const cacheKey = `qr:${order._id}:${order.status}:${tokenHash}`;
  return getOrLoad(cacheKey, 60_000, () => generate(token));
}

// Resolve the contact number from the order's own shop/vendor. Attached to the
// lean order object for rendering; never stored on the order or accepted from
// client input.
function withVendorContact(order) {
  if (!order) return order;
  order.vendorContact = formatContactPhone(order.shop?.vendor?.phone);
  return order;
}

// Reserve the pickup slot using the server-authoritative preparation time:
// the MAX effective prep across the DB-built order lines. Client-submitted
// values never influence this calculation.
function reserveOrderPickupSlot(
  shop,
  orderItems,
  pickupTime,
  categoryTimings = [],
  pickupCategories = [],
) {
  return reservePickupSlot(
    shop,
    pickupTime,
    new Date(),
    effectiveOrderPrepTimeMinutes(orderItems, globalPrepTimeMinutes(shop)),
    { categoryTimings, categories: pickupCategories },
  );
}

// Snapshot of an item's preparation time at order-creation time. Menu edits
// later must never rewrite the value on an existing order.
function prepTimeSnapshot(value) {
  const minutes = Number(value);
  return Number.isSafeInteger(minutes) && minutes >= 1 && minutes <= 240 ? minutes : null;
}

// Build a single order item from a cart line, looking up current MenuItem data.
// Returns null when the menu item is no longer available.
async function buildOrderItemFromLine(line) {
  const m = await MenuItem.findById(line.menuItemId).lean();
  if (!m || !isMenuItemOrderable(m)) return null;
  const q = parseOrderQuantity(line.quantity);
  if (q === null) return null;
  var variantId = line.variantId != null ? Number(line.variantId) : null;
  var variantName = null;
  var variantPrice = null;
  var price = m.price;
  var variants = m.variants || [];
  if (variantId != null && variants[variantId]) {
    variantName = variants[variantId].label;
    variantPrice = variants[variantId].price;
    price = variantPrice;
  }
  return {
    menuItem: m._id,
    name: m.name,
    price: price,
    quantity: q,
    variantId: variantId,
    variantName: variantName,
    variantPrice: variantPrice,
    prepTimeMinutes: prepTimeSnapshot(m.prepTimeMinutes),
  };
}

// Build order line items + total from the session cart, validating each item
// against the shop. Shared by all payment gateway flows. Returns null when
// nothing orderable remains.
export async function buildOrderItemsFromCart(cart, shop, orderType, fulfillmentType = "pickup") {
  const ids = cart.items.map((l) => l.menuItemId);
  const menuItems = await MenuItem.find({
    _id: { $in: ids },
    shop: cart.shopId,
  }).lean();
  const byId = new Map(menuItems.map((m) => [String(m._id), m]));

  // Category time windows are applied here too, so a cart built while the
  // window was open cannot be checked out after it closes.
  const categoryTimings = shop?.categoryTimings || [];
  const now = new Date();
  const orderItems = [];
  const unavailableItems = [];
  const invalidQuantityItems = [];
  const pickupCategories = new Set();
  let foodTotalPaise = 0;
  for (const line of cart.items) {
    const storedItem = byId.get(String(line.menuItemId));
    const m = storedItem ? decorateMenuItem(storedItem, { categoryTimings, now }) : null;
    if (!m || !isMenuItemOrderable(m)) {
      unavailableItems.push(storedItem?.name || "An item in your cart");
      continue;
    }
    const q = parseOrderQuantity(line.quantity);
    if (q === null) {
      invalidQuantityItems.push(m.name);
      continue;
    }
    var variantId = line.variantId != null ? Number(line.variantId) : null;
    var variantName = null;
    var variantPrice = null;
    var price = m.price;
    var variants = m.variants || [];
    if (variantId != null && variants[variantId]) {
      variantName = variants[variantId].label;
      variantPrice = variants[variantId].price;
      price = variantPrice;
    }
    const unitPaise = toPaise(price);
    if (unitPaise === null) continue;
    orderItems.push({
      menuItem: m._id,
      name: m.name,
      price: price,
      quantity: q,
      variantId: variantId,
      variantName: variantName,
      variantPrice: variantPrice,
      prepTimeMinutes: prepTimeSnapshot(m.prepTimeMinutes),
    });
    if (String(m.category || "").trim()) pickupCategories.add(String(m.category).trim());
    foodTotalPaise += unitPaise * q;
  }
  if (unavailableItems.length) return { unavailableItems };
  if (invalidQuantityItems.length) return { invalidQuantityItems };
  if (!orderItems.length) return null;
  const chargePaise = toPaise(computeParcelCharge(shop, orderType)) || 0;
  // Delivery fee comes only from the shop setting, never from client input.
  const deliveryFeePaise = computeDeliveryFeePaise(shop, fulfillmentType);
  // The vendor discount applies to the food subtotal only, never the parcel
  // charge or the delivery fee. Server-authoritative: the client amount is
  // ignored entirely.
  const discount = getShopDiscount(shop);
  const discountPaise = computeDiscountPaise(foodTotalPaise, discount.percent);
  const totalPaise = foodTotalPaise - discountPaise + chargePaise + deliveryFeePaise;
  // Authoritative totals are computed in integer paise and only converted to
  // rupees for storage/display. This is the single source of order amounts.
  return {
    orderItems,
    pickupCategories: [...pickupCategories],
    foodTotal: fromPaise(foodTotalPaise),
    foodTotalPaise,
    total: fromPaise(totalPaise),
    totalPaise,
    parcelCharge: fromPaise(chargePaise),
    parcelChargePaise: chargePaise,
    deliveryFee: fromPaise(deliveryFeePaise),
    deliveryFeePaise,
    discountPercent: discount.enabled ? discount.percent : 0,
    discountPaise,
  };
}

function inventoryBuildError(built) {
  if (built?.invalidQuantityItems?.length) {
    return `Invalid quantity for: ${built.invalidQuantityItems.join(", ")}.`;
  }
  if (!built?.unavailableItems?.length) return null;
  return `Unavailable item(s): ${built.unavailableItems.join(", ")}. Please refresh your cart.`;
}

function inventoryCreateError(error) {
  if (!(error instanceof InventoryError)) return null;
  if (error.code === "INVENTORY_UNAVAILABLE") {
    return error.message || "One or more items are no longer available in the requested quantity.";
  }
  return error.message || "Inventory could not be confirmed.";
}

// Validate that every cart item requiring variant selection has one.
// Returns an array of item names missing variant selection.
async function validateCartVariants(cart) {
  const ids = cart.items.map((l) => l.menuItemId);
  const menuItems = await MenuItem.find({ _id: { $in: ids }, shop: cart.shopId }).lean();
  const byId = new Map(menuItems.map((m) => [String(m._id), m]));
  var missing = [];
  for (const line of cart.items) {
    var m = byId.get(String(line.menuItemId));
    if (!m) continue;
    var variants = m.variants || [];
    if (variants.length > 1) {
      var vi = line.variantId != null ? Number(line.variantId) : null;
      if (vi == null || !variants[vi]) {
        missing.push(m.name);
      }
    }
  }
  return missing;
}

function getCart(req) {
  if (!req.session.cart || typeof req.session.cart !== "object") {
    req.session.cart = { shopId: null, items: [] };
  }
  if (!Array.isArray(req.session.cart.items)) req.session.cart.items = [];
  return req.session.cart;
}

function clearCart(req) {
  req.session.cart = { shopId: null, items: [] };
}

function parseOrderQuantity(value) {
  const raw = value === undefined || value === null ? "" : String(value).trim();
  if (!/^\d+$/.test(raw)) return null;
  const quantity = Number(raw);
  return Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= 99 ? quantity : null;
}

ordersRouter.post(
  "/create-razorpay-order",
  requireDb,
  requireAuth,
  requireStudent,
  async (req, res) => {
    try {
      const {
        pickupTime,
        orderType,
        fulfillmentType: rawFulfillmentType,
        deliveryAddress: rawDeliveryAddress,
      } = req.body;
      const cart = getCart(req);

      if (!cart.shopId || !cart.items.length) {
        return res.status(400).json({ error: "Cart is empty" });
      }

      const shop = await Shop.findById(cart.shopId).lean();
      if (!isShopAvailable(shop)) {
        return res
          .status(400)
          .json({ error: "This shop is currently closed." });
      }
      if (shop.paymentGateway !== "razorpay") {
        return res
          .status(400)
          .json({ error: "This shop is not using Razorpay." });
      }

      const delivery = validateDeliveryRequest({
        shop,
        fulfillmentType: rawFulfillmentType,
        deliveryAddress: rawDeliveryAddress,
      });
      if (!delivery.ok) {
        return res.status(400).json({ error: delivery.error });
      }

      // Same logical checkout attempt retried (network retry, back-button
      // resubmit): reuse the existing pending order, its slot and its daily
      // number, instead of creating a duplicate.
      const attemptResolution = await resolveCheckoutAttemptId({
        checkoutAttemptId: normalizeCheckoutAttemptId(req.body?.checkoutAttemptId),
        customerId: req.session.userId,
        shopId: cart.shopId,
      });
      if (attemptResolution.reusable) {
        const { keyId: reuseKeyId } = createRazorpayFromShop(shop);
        return res.json(razorpayReuseResponse(attemptResolution.reusable, reuseKeyId));
      }
      const checkoutAttemptId = attemptResolution.checkoutAttemptId;

      // Validate variants before proceeding
      var missingVariants = await validateCartVariants(cart);
      if (missingVariants.length > 0) {
        return res.status(400).json({
          error: "Variant selection required",
          missingItems: missingVariants,
        });
      }

      // Build the order line items from the cart and compute the total
      // server-side so the charged amount cannot be tampered with client-side.
      const built = await buildOrderItemsFromCart(
        cart,
        shop,
        orderType,
        delivery.fulfillmentType,
      );
      if (!built) {
        return res
          .status(400)
          .json({ error: "Nothing in your cart is available to order." });
      }
      const buildError = inventoryBuildError(built);
      if (buildError) return res.status(409).json({ error: buildError });
      const { orderItems, total, parcelCharge, totalPaise, pickupCategories } = built;

      // Delivery orders do not use a pickup slot or pickup time.
      let pickupReservation = { ok: true, date: null, reserved: false };
      if (delivery.fulfillmentType === "pickup") {
        pickupReservation = await reserveOrderPickupSlot(
          shop,
          orderItems,
          pickupTime,
          shop.categoryTimings || [],
          pickupCategories,
        );
        if (!pickupReservation.ok) {
          return res.status(400).json({ error: pickupReservation.error });
        }
      }

      const { keyId, instance } = createRazorpayFromShop(shop);
      let rzpOrder;
      try {
        rzpOrder = await instance.orders.create({
          amount: totalPaise,
          currency: "INR",
          receipt: `receipt_${Date.now()}`,
        });
      } catch (gatewayError) {
        if (pickupReservation.reserved) {
          await releaseSlot(cart.shopId, pickupReservation.slotStart);
        }
        throw gatewayError;
      }

      try {
        await createOrderWithInventory({
          shopId: cart.shopId,
          orderItems,
          orderData: {
            customer: req.session.userId,
            shop: cart.shopId,
            items: orderItems,
            total,
            orderType: orderType || "dinein",
            parcelCharge,
            fulfillmentType: delivery.fulfillmentType,
            deliveryFeePaise: built.deliveryFeePaise || 0,
            ...(delivery.fulfillmentType === "delivery"
              ? { deliveryAddress: delivery.deliveryAddress }
              : {}),
            discountPercent: built.discountPercent || 0,
            discountAmountPaise: built.discountPaise || 0,
            pickupTime:
              delivery.fulfillmentType === "delivery"
                ? null
                : pickupReservation.date || null,
           status: "pending_payment",
            pickupOtp: generateOtp(),
            paymentNote: "pending",
            transactionId: "",
            razorpayOrderId: rzpOrder.id,
            checkoutAttemptId: checkoutAttemptId || undefined,
          },
        });
      } catch (createErr) {
        // Do not leak the reserved slot if the order could not be persisted.
        if (pickupReservation.reserved) {
          await releaseSlot(cart.shopId, pickupReservation.slotStart);
        }
        // Concurrent duplicate of the same checkout attempt: this attempt's
        // slot is released above; the winner keeps its slot and its number.
        if (checkoutAttemptId && isDuplicateCheckoutAttempt(createErr)) {
          const winner = await findReusableCheckout({
            checkoutAttemptId,
            customerId: req.session.userId,
            shopId: cart.shopId,
          });
          if (winner) {
            const { keyId: winnerKeyId } = createRazorpayFromShop(shop);
            return res.json(razorpayReuseResponse(winner, winnerKeyId));
          }
        }
        const inventoryError = inventoryCreateError(createErr);
        if (inventoryError) return res.status(409).json({ error: inventoryError });
        throw createErr;
      }

      return res.json({ ...rzpOrder, key_id: keyId });
    } catch (err) {
      console.error(err);
      return res.status(500).json({ error: "Failed to create Razorpay order" });
    }
  },
);

ordersRouter.post(
  "/verify-payment",
  requireDb,
  requireAuth,
  requireStudent,
  async (req, res) => {
    try {
      const {
        razorpay_order_id,
        razorpay_payment_id,
        razorpay_signature,
      } = req.body || {};

      if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
        return res.status(400).json({
          success: false,
          code: "INVALID_REQUEST",
          message: "Missing payment details.",
        });
      }

      const order = await Order.findOne({ razorpayOrderId: razorpay_order_id });
      if (!order || String(order.customer) !== String(req.session.userId)) {
        return res.status(404).json({
          success: false,
          message: "Order not found",
        });
      }

      // Idempotent replay: an order already advanced by the webhook, the
      // reconciler or an earlier submit is acknowledged without re-hitting the
      // gateway. A cancelled order is reported honestly instead of as success.
      if (order.status !== "pending_payment") {
        clearCart(req);
        const paymentState = describePaymentState(order);
        if (["paid", "accepted", "ready_for_pickup", "completed"].includes(order.status)) {
          return res.json({
            success: true,
            orderId: order._id,
            status: order.status,
            paymentState,
          });
        }
        return res.status(409).json({
          success: false,
          code: "ORDER_NOT_CONFIRMABLE",
          orderId: order._id,
          status: order.status,
          paymentState,
          message: "This order can no longer be confirmed.",
        });
      }

      // Credentials are resolved from the ORDER's shop, never from the session
      // cart: an expired or lost cart must not make a captured payment
      // unverifiable.
      const orderShop = await Shop.findById(order.shop)
        .select("name vendor paymentGateway paymentConfigured paymentSettings")
        .lean();
      if (orderShop && orderShop.paymentGateway !== "razorpay") {
        return res.status(400).json({
          success: false,
          message: "This shop is not using Razorpay.",
        });
      }

      const { keySecret, instance } = createRazorpayFromShop(orderShop);

      const expectedSign = crypto
        .createHmac("sha256", keySecret)
        .update(`${razorpay_order_id}|${razorpay_payment_id}`)
        .digest("hex");

      // Constant-time comparison - a plain `===` leaks the HMAC byte-by-byte
      // to a timing attacker who can drive this endpoint.
      if (!signaturesMatch(expectedSign, razorpay_signature)) {
        return res.status(400).json({
          success: false,
          code: "INVALID_SIGNATURE",
          message: "Invalid payment signature",
        });
      }

      // The signature only proves Razorpay issued a payment for this order id.
      // Fetch the payment and let the shared service require a capture for
      // exactly the persisted order total (integer paise).
      let payment;
      try {
        payment = await razorpayGateway().fetchPayment(instance, razorpay_payment_id);
      } catch (err) {
        paymentLog(
          "browser_verification_gateway_error",
          {
            orderId: String(order._id),
            razorpayOrderId: razorpay_order_id,
            razorpayPaymentId: razorpay_payment_id,
            error: err,
          },
          "error",
        );
        return res.status(502).json({
          success: false,
          code: "GATEWAY_UNAVAILABLE",
          message: "Could not verify the payment with the gateway. Please retry.",
        });
      }

      const result = await confirmCapturedRazorpayPayment({
        order,
        shop: orderShop,
        payment,
        source: "browser",
        paymentId: razorpay_payment_id,
      });

      if (result.outcome === "confirmed" || result.outcome === "already_confirmed") {
        clearCart(req);
        return res.json({
          success: true,
          orderId: order._id,
          status: result.order?.status || "paid",
          paymentState: "paid",
        });
      }

      if (
        result.outcome === "refunded" ||
        result.outcome === "already_refunded" ||
        result.outcome === "refund_pending"
      ) {
        clearCart(req);
        return res.status(409).json({
          success: false,
          code: "PAYMENT_REFUNDED",
          orderId: order._id,
          refundStatus: result.order?.refundStatus || "pending",
          paymentState: "refund_pending",
          message:
            "The item sold out before payment confirmation. Your payment is being refunded.",
        });
      }

      if (result.outcome === "not_captured") {
        // A valid signature with an uncaptured payment is not a failure: the
        // capture may still be in progress, so the client retries.
        return res.status(409).json({
          success: false,
          pending: true,
          code: "PAYMENT_PENDING",
          orderId: order._id,
          paymentState: "confirming",
          message: "Your payment is still being processed.",
        });
      }

      if (result.outcome === "rejected" || result.outcome === "manual_review") {
        return res.status(409).json({
          success: false,
          code: "PAYMENT_NOT_VERIFIED",
          orderId: order._id,
          paymentState: "manual_review",
          message: "We could not match this payment to your order. Our team has been alerted.",
        });
      }

      return res.status(409).json({
        success: false,
        code: "CONFIRMATION_PENDING",
        orderId: order._id,
        paymentState: describePaymentState(result.order),
        message: "We are still confirming your order.",
      });
    } catch (err) {
      paymentLog("browser_verification_failed", { error: err }, "error");
      return res.status(500).json({
        success: false,
        code: "SERVER_ERROR",
        message: "Payment verification failed",
      });
    }
  },
);

// --- Easebuzz hosted checkout -------------------------------------------
ordersRouter.post(
  "/easebuzz/initiate",
  requireDb,
  requireAuth,
  requireStudent,
  async (req, res) => {
    try {
      const {
        pickupTime,
        orderType,
        fulfillmentType: rawFulfillmentType,
        deliveryAddress: rawDeliveryAddress,
      } = req.body;
      const cart = getCart(req);

      if (!cart.shopId || !cart.items.length) {
        return res.status(400).json({ error: "Cart is empty" });
      }

      const shop = await Shop.findById(cart.shopId).lean();
      if (!isShopAvailable(shop)) {
        return res
          .status(400)
          .json({ error: "This shop is currently closed." });
      }
      if (shop.paymentGateway !== "easebuzz") {
        return res
          .status(400)
          .json({ error: "This shop is not using Easebuzz." });
      }

      const delivery = validateDeliveryRequest({
        shop,
        fulfillmentType: rawFulfillmentType,
        deliveryAddress: rawDeliveryAddress,
      });
      if (!delivery.ok) {
        return res.status(400).json({ error: delivery.error });
      }

      // Same logical checkout attempt retried: reuse the existing pending
      // order instead of creating (and charging) a duplicate. A stale key
      // from a finished attempt is replaced server-side, never re-stored.
      const attemptResolution = await resolveCheckoutAttemptId({
        checkoutAttemptId: normalizeCheckoutAttemptId(req.body?.checkoutAttemptId),
        customerId: req.session.userId,
        shopId: cart.shopId,
      });
      if (attemptResolution.reusable) {
        return res.status(409).json(checkoutInProgressBody(attemptResolution.reusable));
      }
      const checkoutAttemptId = attemptResolution.checkoutAttemptId;

      // Validate variants before proceeding
      var missingVariants = await validateCartVariants(cart);
      if (missingVariants.length > 0) {
        return res.status(400).json({
          error: "Variant selection required",
          missingItems: missingVariants,
        });
      }

      const built = await buildOrderItemsFromCart(
        cart,
        shop,
        orderType,
        delivery.fulfillmentType,
      );
      if (!built) {
        return res
          .status(400)
          .json({ error: "Nothing in your cart is available to order." });
      }
      const buildError = inventoryBuildError(built);
      if (buildError) return res.status(409).json({ error: buildError });
      const { orderItems, total, parcelCharge, pickupCategories } = built;

      const { merchantKey, salt, baseUrl } = getEasebuzzFromShop(shop);
      if (!merchantKey || !salt) {
        return res
          .status(500)
          .json({ error: "Easebuzz is not configured for this shop." });
      }

      // Delivery orders do not use a pickup slot or pickup time.
      let pickupReservation = { ok: true, date: null, reserved: false };
      if (delivery.fulfillmentType === "pickup") {
        pickupReservation = await reserveOrderPickupSlot(
          shop,
          orderItems,
          pickupTime,
          shop.categoryTimings || [],
          pickupCategories,
        );
        if (!pickupReservation.ok) {
          return res.status(400).json({ error: pickupReservation.error });
        }
      }

      const user = req.user || {};
      const amount = total.toFixed(2);
      const txnid = new mongoose.Types.ObjectId().toString();
      const productinfo = `FlashFoods order - ${shop.name}`;
      const firstname = String(user.name || "Customer").slice(0, 60);
      const email = String(user.email || "customer@flashfoods.local");

      let pendingOrder;
      try {
        pendingOrder = await createOrderWithInventory({
          shopId: cart.shopId,
          orderItems,
          orderData: {
            customer: req.session.userId,
            shop: cart.shopId,
            items: orderItems,
            total,
            orderType: orderType || "dinein",
            parcelCharge,
            fulfillmentType: delivery.fulfillmentType,
            deliveryFeePaise: built.deliveryFeePaise || 0,
            ...(delivery.fulfillmentType === "delivery"
              ? { deliveryAddress: delivery.deliveryAddress }
              : {}),
            discountPercent: built.discountPercent || 0,
            discountAmountPaise: built.discountPaise || 0,
            pickupTime:
              delivery.fulfillmentType === "delivery"
                ? null
                : pickupReservation.date || null,
            status: "pending_payment",
            pickupOtp: generateOtp(),
            paymentNote: "pending",
            transactionId: "",
            gatewayTxnId: txnid,
            checkoutAttemptId: checkoutAttemptId || undefined,
          },
        });
      } catch (createErr) {
        // Do not leak the reserved slot if the order could not be persisted.
        if (pickupReservation.reserved) {
          await releaseSlot(cart.shopId, pickupReservation.slotStart);
        }
        // Concurrent duplicate of the same checkout attempt: point the loser
        // at the winner's live order instead of failing the retry.
        if (checkoutAttemptId && isDuplicateCheckoutAttempt(createErr)) {
          const winner = await findReusableCheckout({
            checkoutAttemptId,
            customerId: req.session.userId,
            shopId: cart.shopId,
          });
          if (winner) {
            return res.status(409).json(checkoutInProgressBody(winner));
          }
        }
        const inventoryError = inventoryCreateError(createErr);
        if (inventoryError) return res.status(409).json({ error: inventoryError });
        throw createErr;
      }

      const hash = buildPaymentHash({
        merchantKey,
        salt,
        txnid,
        amount,
        productinfo,
        firstname,
        email,
      });

      const origin = `${req.protocol}://${req.get("host")}`;
      const params = {
        key: merchantKey,
        txnid,
        amount,
        productinfo,
        firstname,
        email,
        phone: "9999999999",
        surl: `${origin}/easebuzz/callback`,
        furl: `${origin}/easebuzz/callback`,
        hash,
      };

      let result;
      try {
        result = await easebuzzInitiatePayment(params, baseUrl);
      } catch (gatewayError) {
        await cancelPendingPaymentOrder({ orderId: pendingOrder._id, shopId: cart.shopId }).catch((error) => {
          console.error("Failed to cancel pending Easebuzz order:", error.message);
        });
        if (pickupReservation.reserved) {
          await releaseSlot(cart.shopId, pickupReservation.slotStart);
        }
        throw gatewayError;
      }

      if (!result || Number(result.status) !== 1 || !result.data) {
        console.error(
          "Easebuzz initiateLink rejected:",
          result?.data || result,
        );
        await cancelPendingPaymentOrder({ orderId: pendingOrder._id, shopId: cart.shopId }).catch((error) => {
          console.error("Failed to cancel pending Easebuzz order:", error.message);
        });
        if (pickupReservation.reserved) {
          await releaseSlot(cart.shopId, pickupReservation.slotStart);
        }
        return res.status(502).json({
          error:
            typeof result?.data === "string"
              ? result.data
              : "Easebuzz declined the payment request.",
        });
      }

      return res.json({ redirectUrl: easebuzzPayUrl(baseUrl, result.data) });
    } catch (err) {
      console.error("Easebuzz initiate failed:", err);
      return res
        .status(500)
        .json({ error: "Failed to initiate Easebuzz payment" });
    }
  },
);

ordersRouter.post("/easebuzz/callback", requireDb, async (req, res) => {
  try {
    const payload = req.body || {};
    const txnid = payload.txnid;

    const order = txnid ? await Order.findOne({ gatewayTxnId: txnid }) : null;
    if (!order) {
      req.flash("error", "Payment could not be matched to an order.");
      return res.redirect("/orders");
    }

    const shop = await Shop.findById(order.shop)
      .select("paymentSettings paymentGateway")
      .lean();
    const { merchantKey, salt } = getEasebuzzFromShop(shop);

    const valid = verifyResponseHash({ merchantKey, salt, payload });
    if (!valid) {
      return res.redirect(`/orders/${order._id}`);
    }

    if (order.status === "pending_payment") {
      const success = String(payload.status).toLowerCase() === "success";
      if (success) {
        try {
          const confirmation = await confirmOrderWithInventory({
            orderId: order._id,
            shopId: order.shop,
            orderUpdate: {
              paymentNote: payload.easepayid || payload.status || "easebuzz",
              transactionId: payload.easepayid || "",
              amountChargedPaise: toPaise(order.total),
            },
          });
          if (confirmation.changed) {
            emitPendingCount(confirmation.order.shop);
            emitNewOrder(confirmation.order.shop, confirmation.order._id);
            dispatchNewOrderNotification(confirmation.order);
          }
        } catch (error) {
          if (!(error instanceof InventoryError)) throw error;
          // Easebuzz has no supported refund API in this application. Keep the
          // order cancelled and explicitly marked for manual payment
          // reconciliation instead of creating an oversold paid order.
          const failedOrder = await Order.findOneAndUpdate(
            { _id: order._id, status: "pending_payment" },
            {
              $set: {
                status: "cancelled",
                paymentNote: "inventory_unavailable_manual_refund",
                amountChargedPaise: toPaise(order.total),
                refundStatus: "failed",
                refundProcessedAt: new Date(),
              },
            },
            { new: true },
          );
          if (failedOrder) await releaseSlot(failedOrder.shop, failedOrder.pickupTime);
        }
      } else {
        const failedOrder = await Order.findOneAndUpdate(
          { _id: order._id, status: "pending_payment" },
          {
            $set: {
              status: "cancelled",
              paymentNote: payload.easepayid || payload.status || "easebuzz",
              transactionId: payload.easepayid || "",
              cancellationActor: "vendor",
            },
          },
          { new: true },
        );
        if (failedOrder) await releaseSlot(failedOrder.shop, failedOrder.pickupTime);
      }
    }

    return res.redirect(`/orders/${order._id}`);
  } catch (err) {
    console.error("Easebuzz callback failed:", err);
    return res.redirect("/orders");
  }
});

// --- PhonePe hosted checkout ---------------------------------------------
ordersRouter.post(
  "/phonepe/initiate",
  requireDb,
  requireAuth,
  requireStudent,
  async (req, res) => {
    try {
      const {
        pickupTime,
        orderType,
        fulfillmentType: rawFulfillmentType,
        deliveryAddress: rawDeliveryAddress,
      } = req.body;
      const cart = getCart(req);

      if (!cart.shopId || !cart.items.length) {
        return res.status(400).json({ error: "Cart is empty" });
      }

      const shop = await Shop.findById(cart.shopId).lean();
      if (!isShopAvailable(shop)) {
        return res
          .status(400)
          .json({ error: "This shop is currently closed." });
      }
      if (shop.paymentGateway !== "phonepe") {
        return res
          .status(400)
          .json({ error: "This shop is not using PhonePe." });
      }

      const delivery = validateDeliveryRequest({
        shop,
        fulfillmentType: rawFulfillmentType,
        deliveryAddress: rawDeliveryAddress,
      });
      if (!delivery.ok) {
        return res.status(400).json({ error: delivery.error });
      }

      // Same logical checkout attempt retried: reuse the existing pending
      // order instead of creating (and charging) a duplicate. A stale key
      // from a finished attempt is replaced server-side, never re-stored.
      const attemptResolution = await resolveCheckoutAttemptId({
        checkoutAttemptId: normalizeCheckoutAttemptId(req.body?.checkoutAttemptId),
        customerId: req.session.userId,
        shopId: cart.shopId,
      });
      if (attemptResolution.reusable) {
        return res.status(409).json(checkoutInProgressBody(attemptResolution.reusable));
      }
      const checkoutAttemptId = attemptResolution.checkoutAttemptId;

      // Validate variants before proceeding
      var missingVariants = await validateCartVariants(cart);
      if (missingVariants.length > 0) {
        return res.status(400).json({
          error: "Variant selection required",
          missingItems: missingVariants,
        });
      }

      const built = await buildOrderItemsFromCart(
        cart,
        shop,
        orderType,
        delivery.fulfillmentType,
      );
      if (!built) {
        return res
          .status(400)
          .json({ error: "Nothing in your cart is available to order." });
      }
      const buildError = inventoryBuildError(built);
      if (buildError) return res.status(409).json({ error: buildError });
      const { orderItems, total, parcelCharge, totalPaise, pickupCategories } = built;

      const phonepe = getPhonepeFromShop(shop);
      if (!phonepe.clientId || !phonepe.clientSecret) {
        return res
          .status(500)
          .json({ error: "PhonePe is not configured for this shop." });
      }

      // Delivery orders do not use a pickup slot or pickup time.
      let pickupReservation = { ok: true, date: null, reserved: false };
      if (delivery.fulfillmentType === "pickup") {
        pickupReservation = await reserveOrderPickupSlot(
          shop,
          orderItems,
          pickupTime,
          shop.categoryTimings || [],
          pickupCategories,
        );
        if (!pickupReservation.ok) {
          return res.status(400).json({ error: pickupReservation.error });
        }
      }

      const user = req.user || {};
      const txnid = new mongoose.Types.ObjectId().toString();
      const origin = `${req.protocol}://${req.get("host")}`;

      let auth;
      try {
        auth = await getAuthToken({
          clientId: phonepe.clientId,
          clientSecret: phonepe.clientSecret,
          clientVersion: phonepe.clientVersion,
          env: phonepe.env,
        });
      } catch (authError) {
        if (pickupReservation.reserved) {
          await releaseSlot(cart.shopId, pickupReservation.slotStart);
        }
        throw authError;
      }

      if (!auth || !auth.access_token) {
        console.error("PhonePe auth rejected:", auth);
        if (pickupReservation.reserved) {
          await releaseSlot(cart.shopId, pickupReservation.slotStart);
        }
        return res.status(502).json({
          error: auth?.message || "Failed to authenticate with PhonePe.",
        });
      }

      let pendingOrder;
      try {
        pendingOrder = await createOrderWithInventory({
          shopId: cart.shopId,
          orderItems,
          orderData: {
            customer: req.session.userId,
            shop: cart.shopId,
            items: orderItems,
            total,
            orderType: orderType || "dinein",
            parcelCharge,
            fulfillmentType: delivery.fulfillmentType,
            deliveryFeePaise: built.deliveryFeePaise || 0,
            ...(delivery.fulfillmentType === "delivery"
              ? { deliveryAddress: delivery.deliveryAddress }
              : {}),
            discountPercent: built.discountPercent || 0,
            discountAmountPaise: built.discountPaise || 0,
            pickupTime:
              delivery.fulfillmentType === "delivery"
                ? null
                : pickupReservation.date || null,
            status: "pending_payment",
            pickupOtp: generateOtp(),
            paymentNote: "pending",
            transactionId: "",
            gatewayTxnId: txnid,
            checkoutAttemptId: checkoutAttemptId || undefined,
          },
        });
      } catch (createErr) {
        // Do not leak the reserved slot if the order could not be persisted.
        if (pickupReservation.reserved) {
          await releaseSlot(cart.shopId, pickupReservation.slotStart);
        }
        // Concurrent duplicate of the same checkout attempt: point the loser
        // at the winner's live order instead of failing the retry.
        if (checkoutAttemptId && isDuplicateCheckoutAttempt(createErr)) {
          const winner = await findReusableCheckout({
            checkoutAttemptId,
            customerId: req.session.userId,
            shopId: cart.shopId,
          });
          if (winner) {
            return res.status(409).json(checkoutInProgressBody(winner));
          }
        }
        const inventoryError = inventoryCreateError(createErr);
        if (inventoryError) return res.status(409).json({ error: inventoryError });
        throw createErr;
      }

      let result;
      try {
        result = await createPayment({
          accessToken: auth.access_token,
          merchantTransactionId: txnid,
          amountPaise: totalPaise,
          redirectUrl: `${origin}/phonepe/callback?merchantOrderId=${txnid}`,
          env: phonepe.env,
        });
      } catch (paymentError) {
        await cancelPendingPaymentOrder({ orderId: pendingOrder._id, shopId: cart.shopId }).catch((error) => {
          console.error("Failed to cancel pending PhonePe order:", error.message);
        });
        if (pickupReservation.reserved) {
          await releaseSlot(cart.shopId, pickupReservation.slotStart);
        }
        throw paymentError;
      }

      const redirectUrl = result?.redirectUrl;

      if (!redirectUrl) {
        console.error("PhonePe pay rejected:", result?.message || result);
        await cancelPendingPaymentOrder({ orderId: pendingOrder._id, shopId: cart.shopId }).catch((error) => {
          console.error("Failed to cancel pending PhonePe order:", error.message);
        });
        if (pickupReservation.reserved) {
          await releaseSlot(cart.shopId, pickupReservation.slotStart);
        }
        return res.status(502).json({
          error: result?.message || "PhonePe declined the payment request.",
        });
      }

      return res.json({ redirectUrl });
    } catch (err) {
      console.error("PhonePe initiate failed:", err);
      return res
        .status(500)
        .json({ error: "Failed to initiate PhonePe payment" });
    }
  },
);

ordersRouter.all("/phonepe/callback", requireDb, async (req, res) => {
  try {
    const merchantOrderId = req.query.merchantOrderId || "";

    if (!merchantOrderId) {
      console.error("PhonePe callback missing merchantOrderId in query");
      req.flash("error", "PhonePe callback missing order reference.");
      return res.redirect("/orders");
    }

    const order = await Order.findOne({ gatewayTxnId: merchantOrderId });
    if (!order) {
      console.error("PhonePe callback: no order for", merchantOrderId);
      req.flash("error", "Order not found for this payment.");
      return res.redirect("/orders");
    }

    if (order.status !== "pending_payment") {
      return res.redirect(`/orders/${order._id}`);
    }
    const shop = await Shop.findById(order.shop)
      .select("paymentSettings paymentGateway")
      .lean();

    const phonepe = getPhonepeFromShop(shop);
    const auth = await getAuthToken({
      clientId: phonepe.clientId,
      clientSecret: phonepe.clientSecret,
      clientVersion: phonepe.clientVersion,
      env: phonepe.env,
    });

    if (!auth || !auth.access_token) {
      console.error("PhonePe callback auth failed:", auth);
      req.flash("error", "Payment verification failed.");
      return res.redirect(`/orders/${order._id}`);
    }
    const statusResult = await getOrderStatus({
      merchantOrderId,
      accessToken: auth.access_token,
      env: phonepe.env,
    });
    const state = statusResult?.state || "";

    if (state === "COMPLETED") {
      // Fail closed: COMPLETED is not enough - the captured amount must exist
      // and equal the order total (integer paise).
      const amountVerdict = verifyPhonePeCompletedPayment({
        statusResult,
        expectedPaise: toPaise(order.total),
        merchantOrderId,
      });

      if (!amountVerdict.ok) {
        console.error("[phonepe] rejected COMPLETED payment:", {
          orderId: String(order._id),
          reason: amountVerdict.reason,
          actualPaise: amountVerdict.actualPaise,
          expectedPaise: amountVerdict.expectedPaise,
        });
        req.flash(
          "error",
          "We could not verify the payment amount. Please contact support.",
        );
        return res.redirect(`/orders/${order._id}`);
      }

      const transactionId =
        statusResult?.paymentDetails?.[0]?.transactionId || "";

      let confirmation;
      try {
        confirmation = await confirmOrderWithInventory({
          orderId: order._id,
          shopId: order.shop,
          orderUpdate: {
            paymentNote: "paid",
            transactionId,
            amountChargedPaise: amountVerdict.actualPaise,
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
              transactionId,
              amountChargedPaise: amountVerdict.actualPaise,
              refundStatus: "pending",
            },
          },
          { new: true },
        );
        if (failedOrder) {
          try {
            const refund = await refundPayment({
              accessToken: auth.access_token,
              merchantOrderId,
              transactionId,
              amountPaise: amountVerdict.actualPaise,
              merchantRefundId: `${merchantOrderId}_inventory_${Date.now()}`,
              env: phonepe.env,
            });
            await Order.updateOne(
              { _id: failedOrder._id, refundStatus: "pending" },
              {
                $set: {
                  refundStatus: "completed",
                  refundId: String(refund?.refundId || refund?.data?.refundId || ""),
                  refundProcessedAt: new Date(),
                },
              },
            );
          } catch (refundError) {
            console.error("[phonepe] inventory-failure refund failed:", refundError);
            await Order.updateOne(
              { _id: failedOrder._id, refundStatus: "pending" },
              { $set: { refundStatus: "failed", refundProcessedAt: new Date() } },
            );
          }
          await releaseSlot(failedOrder.shop, failedOrder.pickupTime);
        }
        req.flash("error", "The item sold out before confirmation; your payment is being refunded.");
        return res.redirect(`/orders/${order._id}`);
      }

      if (confirmation.changed) {
        emitPendingCount(confirmation.order.shop);
        emitNewOrder(confirmation.order.shop, confirmation.order._id);
        dispatchNewOrderNotification(confirmation.order);
      }

      if (req.session) {
        req.session.cart = { shopId: null, items: [] };
      }

      req.flash("success", "Payment successful! Your order has been placed.");
      return res.redirect(`/orders/${order._id}`);
    }

    if (["FAILED", "EXPIRED", "CANCELLED", "REVERSED"].includes(state)) {
      const cancelled = await Order.findOneAndUpdate(
        { _id: order._id, status: "pending_payment" },
        {
          $set: {
            status: "cancelled",
            paymentNote: `phonepe_${state.toLowerCase()}`,
            cancellationActor: "vendor",
          },
        },
        { new: true },
      );
      const failedOrder = cancelled || await Order.findOne({ _id: order._id, status: "cancelled" });
      if (failedOrder) {
        // Payment did not complete - free the slot and inventory reservation.
        await releaseSlot(failedOrder.shop, failedOrder.pickupTime);
      }

      req.flash(
        "error",
        `Payment was ${state.toLowerCase()}. Please try again.`,
      );
      return res.redirect(`/orders/${order._id}`);
    }

    console.error("PhonePe unexpected state:", state, statusResult);
    req.flash(
      "error",
      `Payment is in an unexpected state: ${state}. Please contact support.`,
    );
    return res.redirect(`/orders/${order._id}`);
  } catch (err) {
    console.error("PhonePe callback error:", err);
    req.flash("error", "Failed to process payment callback.");
    return res.redirect("/orders");
  }
});

ordersRouter.post(
  "/orders/checkout",
  requireDb,
  requireAuth,
  requireStudent,
  async (req, res) => {
    const cart = getCart(req);
    if (!cart.shopId || !cart.items.length) {
      req.flash("error", "Your cart is empty.");
      return res.redirect("/cart");
    }

    const shop = await Shop.findById(cart.shopId).lean();
    if (!shop) {
      req.session.cart = { shopId: null, items: [] };
      req.flash("error", "That canteen no longer exists.");
      return res.redirect("/shops");
    }
    // ponytail: mock checkout is a QA-only shortcut - hard block for any
    // real vendor so a misconfigured test can never mint a fake paid order.
    if (shop.slug !== "testing") {
      return res
        .status(403)
        .send("Mock checkout only allowed for testing shop");
    }
    if (!isShopAvailable(shop)) {
      req.flash("error", "This shop is currently closed.");
      return res.redirect("/cart");
    }

    const wantsJson =
      String(req.get("Accept") || "").includes("application/json") ||
      req.get("X-Requested-With") === "XMLHttpRequest";
    const delivery = validateDeliveryRequest({
      shop,
      fulfillmentType: req.body.fulfillmentType,
      deliveryAddress: req.body.deliveryAddress,
    });
    if (!delivery.ok) {
      if (wantsJson) return res.status(400).json({ error: delivery.error });
      req.flash("error", delivery.error);
      return res.redirect("/cart");
    }

    // Validate variants before proceeding
    var missingVariants = await validateCartVariants(cart);
    if (missingVariants.length > 0) {
      req.flash(
        "error",
        "Please select a variant for all items before checking out."
      );
      return res.redirect("/cart");
    }

    const orderType = req.body.orderType || "dinein";
    const built = await buildOrderItemsFromCart(
      cart,
      shop,
      orderType,
      delivery.fulfillmentType,
    );
    if (!built) {
      req.flash("error", "Nothing in your cart is available to order.");
      return res.redirect("/cart");
    }
    const buildError = inventoryBuildError(built);
    if (buildError) {
      req.flash("error", buildError);
      return res.redirect("/cart");
    }
    const { orderItems, total, parcelCharge, totalPaise, pickupCategories } = built;

    // Delivery orders do not use a pickup slot or pickup time.
    let pickupReservation = { ok: true, date: null, reserved: false };
    if (delivery.fulfillmentType === "pickup") {
      pickupReservation = await reserveOrderPickupSlot(
        shop,
        orderItems,
        req.body.pickupTime,
        shop.categoryTimings || [],
        pickupCategories,
      );
      if (!pickupReservation.ok) {
        if (pickupReservation.code === "CATEGORY_WINDOW" && wantsJson) {
          return res.status(400).json({ error: pickupReservation.error });
        }
        req.flash("error", pickupReservation.error);
        return res.redirect("/cart");
      }
    }

    const pickupOtp = generateOtp();

    // Test-only checkout accepts the same attempt key: a retried mock
    // checkout reuses its order (pending or already paid) instead of
    // duplicating it.
    const checkoutAttemptId = normalizeCheckoutAttemptId(req.body?.checkoutAttemptId);
    if (checkoutAttemptId) {
      const existing = await Order.findOne({
        checkoutAttemptId,
        customer: req.session.userId,
        shop: cart.shopId,
        status: { $in: ["pending_payment", "paid", "accepted", "ready_for_pickup"] },
      });
      if (existing) {
        return res.redirect(`/orders/${existing._id}`);
      }
    }

    let order;
    try {
      order = await createOrderWithInventory({
        shopId: cart.shopId,
        orderItems,
        orderData: {
          customer: req.session.userId,
          shop: cart.shopId,
          items: orderItems,
          total,
          orderType,
          parcelCharge,
          fulfillmentType: delivery.fulfillmentType,
          deliveryFeePaise: built.deliveryFeePaise || 0,
          ...(delivery.fulfillmentType === "delivery"
            ? { deliveryAddress: delivery.deliveryAddress }
            : {}),
          discountPercent: built.discountPercent || 0,
          discountAmountPaise: built.discountPaise || 0,
           pickupTime:
             delivery.fulfillmentType === "delivery"
               ? null
               : pickupReservation.date || null,
           status: "pending_payment",
           pickupOtp,
          paymentNote: "mock",
          transactionId: "mock",
          amountChargedPaise: totalPaise,
          checkoutAttemptId: checkoutAttemptId || undefined,
        },
      });
    } catch (error) {
      if (pickupReservation.reserved) {
        await releaseSlot(cart.shopId, pickupReservation.slotStart);
      }
      if (checkoutAttemptId && isDuplicateCheckoutAttempt(error)) {
        const winner = await Order.findOne({
          checkoutAttemptId,
          customer: req.session.userId,
          shop: cart.shopId,
        });
        if (winner) {
          return res.redirect(`/orders/${winner._id}`);
        }
      }
      const inventoryError = inventoryCreateError(error);
      req.flash("error", inventoryError || "Could not place the order. Please try again.");
      return res.redirect("/cart");
    }

    let confirmation;
    try {
      confirmation = await confirmOrderWithInventory({
        orderId: order._id,
        shopId: cart.shopId,
        orderUpdate: {
          paymentNote: "mock",
          transactionId: "mock",
          amountChargedPaise: totalPaise,
        },
      });
    } catch (error) {
      if (pickupReservation.reserved) {
        await releaseSlot(cart.shopId, pickupReservation.slotStart);
      }
      const inventoryError = inventoryCreateError(error);
      req.flash("error", inventoryError || "Could not confirm the order. Please try again.");
      return res.redirect("/cart");
    }
    order = confirmation.order;
    emitPendingCount(cart.shopId);
    emitNewOrder(cart.shopId, order._id);
    dispatchNewOrderNotification(order);

    req.session.cart = { shopId: null, items: [] };
    req.flash(
      "success",
      "Order placed (paid). You'll get a pickup code after the canteen marks it ready.",
    );
    return res.redirect(`/orders/${order._id}`);
  },
);

ordersRouter.get(
  "/orders",
  requireDb,
  requireAuth,
  requireStudent,
  async (req, res) => {
    const match = {
      customer: req.session.userId,
      status: { $ne: "pending_payment" },
    };
    const requestedPage = parsePage(req.query.page);
    const initialSkip = (requestedPage - 1) * PAGE_SIZE;
    const [total, initialOrders] = await Promise.all([
      Order.countDocuments(match),
      Order.find(match)
        .sort({ createdAt: -1, _id: -1 })
        .skip(initialSkip)
        .limit(PAGE_SIZE)
        .populate({
          path: "shop",
          select: "name slug vendor",
          populate: { path: "vendor", select: "phone" },
        })
        .lean(),
    ]);
    const pagination = buildPagination(total, requestedPage, req.query, "/orders");
    const orders =
      pagination.page === requestedPage
        ? initialOrders
        : await Order.find(match)
            .sort({ createdAt: -1, _id: -1 })
            .skip(pagination.skip)
            .limit(pagination.pageSize)
            .populate({
              path: "shop",
              select: "name slug vendor",
              populate: { path: "vendor", select: "phone" },
            })
            .lean();
    return res.render("orders/index", {
      pageTitle: "Orders",
      orders: orders.map(withVendorContact),
      pagination,
    });
  },
);

// `shop`/`items`/`pickupTime` are required by the reconciliation path so a
// status refresh can run the same shared confirmation service as a webhook.
const STUDENT_PAYMENT_STATUS_SELECT =
  "customer shop status adjustedAt refundAmount refundStatus refundId paymentNote " +
  "paymentRecovery paymentReconciliation paymentConfirmedVia razorpayOrderId " +
  "razorpayPaymentId amountChargedPaise items pickupTime createdAt total";

ordersRouter.get(
  "/api/orders/:id/status",
  requireDb,
  requireAuth,
  requireStudent,
  async (req, res) => {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(404).json({ error: "Order not found." });
    }

    let order = await Order.findById(id).select(STUDENT_PAYMENT_STATUS_SELECT).lean();
    if (!order || String(order.customer) !== String(req.session.userId)) {
      return res.status(404).json({ error: "Order not found." });
    }

    // Bounded recovery: while the payment is unresolved, ask the gateway (the
    // persisted backoff applies) so a page refresh can heal a payment whose
    // browser callback was lost.
    if (order.status === "pending_payment" && order.razorpayOrderId) {
      await reconcilePendingRazorpayPayment(order, { trigger: "student_status" });
      order = (await Order.findById(id).select(STUDENT_PAYMENT_STATUS_SELECT).lean()) || order;
    }

    const adjusted = !!(order.adjustedAt);
    return res.json({
      status: order.status,
      adjusted,
      refundAmount: adjusted ? (order.refundAmount || 0) : undefined,
      refundStatus: order.refundStatus || "none",
      paymentState: describePaymentState(order),
    });
  },
);

function gatewayPaymentList(result) {
  if (Array.isArray(result)) return result;
  const items = result?.items;
  return Array.isArray(items) ? items : [];
}

// Same-order payment retry.
//
// A failed attempt does not end the FlashFoods order: Razorpay keeps the order
// open and another attempt may be captured against the same Razorpay order id.
// This endpoint is the only way the browser may start that attempt. It re-checks
// ownership, payability and the gateway's own payment list first, so a retry can
// never charge twice, and it creates no order, no slot and no inventory hold.
ordersRouter.post(
  "/api/payments/razorpay/retry",
  requireDb,
  requireAuth,
  requireStudent,
  async (req, res) => {
    try {
      const razorpayOrderId = String(req.body?.razorpayOrderId || "").trim();
      if (!/^[A-Za-z0-9_]{4,64}$/.test(razorpayOrderId)) {
        return res.status(400).json({
          success: false,
          code: "INVALID_REQUEST",
          message: "Missing payment reference.",
        });
      }

      const order = await Order.findOne({ razorpayOrderId });
      if (!order || String(order.customer) !== String(req.session.userId)) {
        return res.status(404).json({
          success: false,
          code: "ORDER_NOT_FOUND",
          message: "Order not found.",
        });
      }

      const orderId = String(order._id);
      const confirmedStatuses = ["paid", "accepted", "ready_for_pickup", "completed"];
      if (order.status !== "pending_payment") {
        const alreadyPaid = confirmedStatuses.includes(order.status);
        return res.status(409).json({
          success: false,
          code: alreadyPaid ? "ALREADY_PAID" : "ORDER_NOT_PAYABLE",
          orderId,
          status: order.status,
          paymentState: describePaymentState(order),
          message: alreadyPaid
            ? "This order is already paid."
            : "This order can no longer be paid.",
        });
      }

      // The order stops being payable when the pending-payment window closes:
      // the expiry sweep may cancel it at any moment, so no new money may enter.
      const createdAt = order.createdAt ? new Date(order.createdAt).getTime() : 0;
      if (createdAt && Date.now() - createdAt >= PENDING_PAYMENT_TTL_MS) {
        return res.status(409).json({
          success: false,
          code: "ORDER_EXPIRED",
          orderId,
          status: order.status,
          paymentState: describePaymentState(order),
          message: "This payment window has closed. Please place a new order.",
        });
      }

      if (String(order.paymentRecovery?.state || "") === "manual_review") {
        return res.status(409).json({
          success: false,
          code: "PAYMENT_UNDER_REVIEW",
          orderId,
          status: order.status,
          paymentState: "manual_review",
          message: "A payment for this order is under review. Do not pay again.",
        });
      }

      // Checkout configuration comes from the ORDER's shop, so a retry works
      // even when the session cart was lost, cleared or switched shops.
      const orderShop = await Shop.findById(order.shop)
        .select("name vendor paymentGateway paymentConfigured paymentSettings")
        .lean();
      if (!orderShop || orderShop.paymentGateway !== "razorpay") {
        return res.status(400).json({
          success: false,
          code: "GATEWAY_NOT_CONFIGURED",
          orderId,
          message: "This shop is not using Razorpay.",
        });
      }

      const { keyId, instance } = createRazorpayFromShop(orderShop);

      let payments;
      try {
        payments = await razorpayGateway().fetchOrderPayments(instance, razorpayOrderId);
      } catch (error) {
        paymentLog(
          "retry_gateway_error",
          { orderId, razorpayOrderId, error },
          "error",
        );
        return res.status(502).json({
          success: false,
          code: "GATEWAY_UNAVAILABLE",
          orderId,
          status: order.status,
          paymentState: "confirming",
          message: "We could not check this payment with the bank. Please try again in a moment.",
        });
      }

      const items = gatewayPaymentList(payments);
      const captured = items.find(
        (entry) => String(entry?.status || "") === "captured" || entry?.captured === true,
      );
      if (captured) {
        // The money is already in: confirm it through the shared service instead
        // of letting the student pay a second time.
        const result = await confirmCapturedRazorpayPayment({
          order,
          shop: orderShop,
          payment: captured,
          source: "browser",
          paymentId: String(captured.id || ""),
        });
        const confirmed = result.outcome === "confirmed" || result.outcome === "already_confirmed";
        paymentLog("retry_blocked_already_captured", {
          orderId,
          razorpayOrderId,
          outcome: result.outcome,
        });
        return res.status(409).json({
          success: false,
          code: confirmed ? "ALREADY_PAID" : "PAYMENT_ALREADY_CAPTURED",
          orderId,
          status: result.order?.status || order.status,
          paymentState: describePaymentState(result.order || order),
          message: confirmed
            ? "This payment was already received. Your order is confirmed."
            : "A payment was already captured for this order. Do not pay again.",
        });
      }

      const inFlight = items.some((entry) =>
        ["authorized", "created", "pending"].includes(String(entry?.status || "")),
      );
      if (inFlight) {
        return res.status(409).json({
          success: false,
          code: "PAYMENT_PENDING",
          orderId,
          status: order.status,
          paymentState: "confirming",
          message: "A payment is still being processed. Check the payment status instead of paying again.",
        });
      }

      paymentLog("retry_payment_allowed", {
        orderId,
        razorpayOrderId,
        failedAttempts: items.filter((entry) => String(entry?.status || "") === "failed").length,
      });

      return res.json({
        success: true,
        key_id: keyId,
        id: razorpayOrderId,
        order_id: razorpayOrderId,
        amount: toPaise(order.total),
        currency: "INR",
        orderId,
        paymentState: describePaymentState(order),
      });
    } catch (err) {
      paymentLog("retry_payment_failed", { error: err }, "error");
      return res.status(500).json({
        success: false,
        code: "SERVER_ERROR",
        message: "Could not start the payment retry.",
      });
    }
  },
);

// Cart-page recovery: after an interrupted callback the browser knows only the
// Razorpay order id. Ownership is enforced against the internal order.
ordersRouter.get(
  "/api/payments/razorpay/status/:razorpayOrderId",
  requireDb,
  requireAuth,
  requireStudent,
  async (req, res) => {
    const razorpayOrderId = String(req.params.razorpayOrderId || "");
    if (!/^[A-Za-z0-9_]{4,64}$/.test(razorpayOrderId)) {
      return res.status(404).json({ error: "Order not found." });
    }

    let order = await Order.findOne({ razorpayOrderId })
      .select(STUDENT_PAYMENT_STATUS_SELECT)
      .lean();
    if (!order || String(order.customer) !== String(req.session.userId)) {
      return res.status(404).json({ error: "Order not found." });
    }

    if (order.status === "pending_payment") {
      await reconcilePendingRazorpayPayment(order, { trigger: "student_status" });
      order =
        (await Order.findOne({ razorpayOrderId }).select(STUDENT_PAYMENT_STATUS_SELECT).lean()) ||
        order;
    }

    return res.json({
      orderId: String(order._id),
      status: order.status,
      refundStatus: order.refundStatus || "none",
      paymentState: describePaymentState(order),
    });
  },
);

ordersRouter.get(
  "/orders/:id",
  requireDb,
  requireAuth,
  requireStudent,
  async (req, res) => {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      req.flash("error", "Order not found.");
      return res.redirect("/orders");
    }
    const order = await Order.findById(id)
      .populate({
        path: "shop",
        select: "name slug vendor",
        populate: { path: "vendor", select: "phone" },
      })
      .lean();
    if (!order || String(order.customer) !== String(req.session.userId)) {
      req.flash("error", "Order not found.");
      return res.redirect("/orders");
    }

    // QR pickup is offered while the order awaits collection. Delivery orders
    // show it once they are out for delivery so the vendor can scan it too.
    // The token is signed and shop-bound server-side; the QR only carries it to
    // the vendor.
    let pickupQr = null;
    const deliveryOutForDelivery =
      order.status === "out_for_delivery" && order.fulfillmentType === "delivery";
    if (order.status === "ready_for_pickup" || deliveryOutForDelivery) {
      const token = createPickupQr(order);
      if (token) {
        try {
          const dataUrl = await getOrderPickupQrDataUrl(order, token);
          pickupQr = { token, dataUrl };
        } catch (err) {
          console.error("[QR] generation failed:", err.message);
        }
      }
    }

    // A custom invoice link appears only when the canteen issued one for this
    // order. The existing default bill above remains the billing view for shops
    // without an active billing template.
    const customInvoice = await Invoice.findOne({ order: order._id })
      .select("_id number")
      .lean();

    return res.render("orders/show", {
      pageTitle: `Order ${String(order._id).slice(-6)}`,
      order: withVendorContact(order),
      pickupQr,
      customInvoice,
      // Derived from the database; drives the payment/refund messaging only.
      paymentState: describePaymentState(order),
    });
  },
);

// ---------------------------------------------------------------------------
// Custom invoice download (billing template feature)
//
// Only an issued custom PDF invoice is served here; this route never creates
// one. Shops without an active billing template keep the existing default order
// bill on /orders/:id; this route then explains that no custom invoice exists
// instead of inventing one.
// ---------------------------------------------------------------------------
const INVOICE_FAILURE_MESSAGES = {
  not_found: "Order not found.",
  invoice_not_issued:
    "Your invoice is not available yet. Please contact the canteen.",
  not_completed: "Your invoice will be available after pickup.",
  not_collected: "Your invoice will be available after pickup.",
  payment_not_verified: "No invoice is available for this order.",
  invalid_payable: "No invoice is available for this order.",
  no_active_template:
    "This canteen has not enabled custom invoices. Your order bill is shown on the order page.",
  missing_mapping: "This canteen's invoice template is incomplete.",
  template_file_missing:
    "The invoice could not be generated. Please contact the canteen.",
  totals_mismatch: "The invoice could not be issued. Please contact the canteen.",
  no_billable_items: "No invoice is available for this order.",
  invalid_order_item: "The invoice could not be issued. Please contact the canteen.",
  invalid_data: "The invoice could not be issued. Please contact the canteen.",
  render_failed: "The invoice could not be generated. Please try again.",
  layout_overflow: "The invoice could not be generated. Please contact the canteen.",
  text_overflow: "The invoice could not be generated. Please contact the canteen.",
  tax_reconciliation_failed:
    "The invoice could not be issued. Please contact the canteen.",
  storage_failed: "The invoice could not be generated. Please try again.",
  font_asset_missing: "The invoice could not be generated. Please contact support.",
  duplicate_invoice: "The invoice could not be issued. Please try again.",
  persist_failed: "The invoice could not be issued. Please try again.",
  invoice_file_missing:
    "The invoice file could not be read. Please contact the canteen.",
  current_version_missing:
    "This canteen's invoice template is incomplete. Your order bill is shown on the order page.",
  version_not_active:
    "This canteen has not enabled custom invoices. Your order bill is shown on the order page.",
  invalid_mapping:
    "This canteen's invoice template is incomplete. Your order bill is shown on the order page.",
};

/**
 * Structured, PII-free diagnostics for invoice delivery. The student still gets
 * only the safe message above; this record is for the server log.
 */
function logInvoiceFailure({ correlationId, orderId, stage, result, error }) {
  const details = result?.details || {};
  console.error(
    "[billing] invoice delivery failed",
    JSON.stringify({
      correlationId,
      orderId: String(orderId),
      stage,
      reason: result?.reason || error?.code || "unknown",
      invoiceId:
        details.invoiceId ||
        (result?.invoice ? String(result.invoice._id) : null),
      storageBackend: details.storageBackend || "filesystem",
      storageErrorCode: details.errorCode || error?.code || null,
      fileMissing: details.code === "file_missing",
      actualSize: details.actualSize ?? null,
      expectedSize: details.expectedSize ?? null,
      signatureValid: details.code === "invalid_signature" ? false : null,
      checksumMatches: details.code === "checksum_mismatch" ? false : null,
    }),
  );
}

ordersRouter.get(
  "/orders/:id/invoice",
  requireDb,
  requireAuth,
  requireStudent,
  async (req, res) => {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      req.flash("error", "Order not found.");
      return res.redirect("/orders");
    }

    // Same ownership check as GET /orders/:id (owner-only, no client ids).
    const order = await Order.findById(id).select("customer").lean();
    if (!order || String(order.customer) !== String(req.session.userId)) {
      req.flash("error", "Order not found.");
      return res.redirect("/orders");
    }

    const correlationId = crypto.randomUUID();
    // ?download=1 serves the identical bytes as an attachment; the default is
    // inline for the "View Invoice" action.
    const download =
      req.query.download === "1" || req.query.download === "true";

    const result = await ensureInvoiceForOrder(order._id, { allowCreate: false });
    if (!result.ok) {
      // Before vendor issuance this is the expected state, not a delivery error.
      if (result.reason !== "invoice_not_issued") {
        logInvoiceFailure({
          correlationId,
          orderId: order._id,
          stage: "resolve",
          result,
        });
      }
      req.flash(
        "error",
        INVOICE_FAILURE_MESSAGES[result.reason] ||
          "The invoice is not available yet.",
      );
      return res.redirect(`/orders/${order._id}`);
    }

    const invoice = result.invoice;
    // The resolver already verified and returned the exact stored bytes, so a
    // successful integrity check is served without a second read.
    let bytes = result.bytes;
    if (!bytes) {
      try {
        bytes = await getFile(invoice.storageKey);
      } catch (err) {
        logInvoiceFailure({
          correlationId,
          orderId: order._id,
          stage: "read",
          result: {
            reason: "invoice_file_missing",
            invoice,
            details: { errorCode: err?.code || "UNKNOWN" },
          },
          error: err,
        });
        req.flash(
          "error",
          "The invoice file could not be read. Please contact the canteen.",
        );
        return res.redirect(`/orders/${order._id}`);
      }
    }

    const filename = `invoice-${String(order._id).slice(-6)}.pdf`;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Length", bytes.length);
    res.setHeader(
      "Content-Disposition",
      `${download ? "attachment" : "inline"}; filename="${filename}"`,
    );
    res.setHeader("X-Correlation-Id", correlationId);
    res.setHeader("Cache-Control", "private, no-store, max-age=0");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.send(bytes);
  },
);
