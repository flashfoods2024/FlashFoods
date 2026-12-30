import express from "express";
import mongoose from "mongoose";
import { Order } from "../models/Order.js";
import { MenuItem } from "../models/MenuItem.js";
import { Shop } from "../models/Shop.js";
import { requireDb } from "../middleware/requireDb.js";
import {
  requireAuth,
  requireVendor,
  requireVendorShop,
} from "../middleware/auth.js";
import { handleMenuImageUpload } from "../middleware/upload.js";
import { createRazorpayForRefund, maskKeyId } from "../config/razorpay.js";
import {
  getPhonepeFromShop,
  getAuthToken,
  refundPayment,
} from "../config/phonepe.js";
import { formatPickupTime, getPickupUrgency } from "../utils/time.js";
import {
  emitPendingCount,
  emitMenuAvailability,
  emitMenuItemDeleted,
  emitShopStatus,
  shopStatusPayload,
} from "../socket/index.js";
import { markOrderReady } from "../utils/order-readiness.js";
import { computeParcelCharge } from "../utils/pricing.js";
import { toPaise, fromPaise } from "../utils/money.js";
import { computeParcelTotals } from "../utils/order-math.js";
import {
  getShopAvailability,
  validateOperatingHours,
} from "../utils/shop-hours.js";
import { recordShopAvailability } from "../utils/shop-availability.js";
import { validatePickupSlotSettings } from "../utils/pickup-slots.js";
import { validateDiscountSettings } from "../utils/discount.js";
import { getCategoryWindow, normalizeCategoryTimings } from "../utils/category-timings.js";
import { validateDeliveryWindow } from "../utils/delivery.js";
import { parseShopLocation } from "../utils/shop-location.js";
import { verifyPickupQr } from "../utils/qr-pickup.js";
import { dailyBusinessDateFor, formatDailyNumber } from "../utils/daily-order-number.js";
import { cancelOrderPaid, describeError } from "../utils/order-cancel.js";
import { adjustOrderPaid } from "../utils/order-adjust.js";
import { menuMutationLock } from "../utils/menu-reset.js";
import { formatContactPhone } from "../utils/vendor-contact.js";
import { buildPagination, parsePage, PAGE_SIZE } from "../utils/pagination.js";
import { getBillingCardState } from "../utils/invoice/template-service.js";
import { parseFoodType } from "../utils/food-type.js";
import { ensureInvoiceForOrder } from "../utils/invoice/invoice-resolver.js";
import {
  completeOrderWithInventory,
  serializeMenuItem,
  updateMenuItemInventory,
  applyEffectiveAvailability,
  InventoryError,
} from "../utils/inventory.js";

export const vendorRouter = express.Router();

/**
 * Issue the custom invoice after a pickup completes, at most once per order.
 * Pickup has already succeeded at this point, so nothing here may change the
 * response, flash message or redirect when issuance is skipped or fails.
 */
async function issueInvoiceBestEffort(orderId) {
  try {
    const result = await ensureInvoiceForOrder(orderId);
    if (!result.ok) {
      console.warn("[billing] invoice not issued:", result.reason);
    }
    return result;
  } catch (err) {
    console.error("[billing] invoice issuance failed:", err.message);
    return { ok: false, reason: "exception" };
  }
}

// Whether the shop's currently selected gateway has the credentials it needs.
export function isGatewayConfigured(shop) {
  if (shop.paymentGateway === "easebuzz") {
    return !!(
      shop.paymentSettings?.easebuzz?.merchantKey &&
      shop.paymentSettings?.easebuzz?.salt
    );
  }
  if (shop.paymentGateway === "phonepe") {
    return !!(
      shop.paymentSettings?.phonepe?.clientId &&
      shop.paymentSettings?.phonepe?.clientSecret
    );
  }
  // Default: Razorpay.
  return !!(
    shop.paymentSettings?.razorpay?.keyId &&
    shop.paymentSettings?.razorpay?.keySecret
  );
}

// ---------------------------------------------------------------------------
// Shop settings partial updates (JSON autosave reuses these validators)
// ---------------------------------------------------------------------------

function hasBodyField(body, key) {
  return Boolean(body) && Object.prototype.hasOwnProperty.call(body, key);
}

function parseBooleanSetting(value) {
  if (typeof value === "boolean") return { ok: true, value };
  if (value === "true" || value === "on" || value === "1" || value === 1) {
    return { ok: true, value: true };
  }
  if (
    value === "false" ||
    value === "off" ||
    value === "0" ||
    value === 0 ||
    value === "" ||
    value === null
  ) {
    return { ok: true, value: false };
  }
  return { ok: false, error: "Value must be true or false." };
}

function partialError(field, error) {
  return { ok: false, error, field };
}

function applyVendorHoursPartial(shop, body) {
  const hasOpen = hasBodyField(body, "openingTime");
  const hasClose = hasBodyField(body, "closingTime");
  if (!hasOpen && !hasClose) return null;
  const result = validateOperatingHours(
    hasOpen ? body.openingTime : shop.openingTime || "",
    hasClose ? body.closingTime : shop.closingTime || "",
  );
  if (!result.ok) {
    return partialError(hasOpen ? "openingTime" : "closingTime", result.error);
  }
  const saved = {};
  if (hasOpen) {
    shop.openingTime = result.openingTime;
    saved.openingTime = result.openingTime;
  }
  if (hasClose) {
    shop.closingTime = result.closingTime;
    saved.closingTime = result.closingTime;
  }
  return { ok: true, saved, availabilityChanged: true };
}

function applyVendorDeliveryPartial(shop, body) {
  const hasEnabled = hasBodyField(body, "deliveryEnabled");
  const hasFee = hasBodyField(body, "deliveryFee");
  const hasStart = hasBodyField(body, "deliveryStartTime");
  const hasEnd = hasBodyField(body, "deliveryEndTime");
  const hasLat = hasBodyField(body, "shopLocationLat");
  const hasLng = hasBodyField(body, "shopLocationLng");
  if (!hasEnabled && !hasFee && !hasStart && !hasEnd && !hasLat && !hasLng) {
    return null;
  }
  const saved = {};

  if (hasEnabled) {
    const enabled = parseBooleanSetting(body.deliveryEnabled);
    if (!enabled.ok) return partialError("deliveryEnabled", enabled.error);
    shop.deliveryEnabled = enabled.value;
    saved.deliveryEnabled = enabled.value;
  }

  if (hasFee) {
    const feePaise = toPaise(body.deliveryFee);
    if (feePaise === null || feePaise < 0) {
      return partialError(
        "deliveryFee",
        "Delivery fee must be a non-negative amount.",
      );
    }
    shop.deliveryFeePaise = feePaise;
    saved.deliveryFee = (feePaise / 100).toFixed(2);
  }

  if (hasStart || hasEnd) {
    const result = validateDeliveryWindow(
      hasStart ? body.deliveryStartTime : shop.deliveryStartTime || "",
      hasEnd ? body.deliveryEndTime : shop.deliveryEndTime || "",
    );
    if (!result.ok) {
      return partialError(
        hasStart ? "deliveryStartTime" : "deliveryEndTime",
        result.error,
      );
    }
    if (hasStart) {
      shop.deliveryStartTime = result.deliveryStartTime;
      saved.deliveryStartTime = result.deliveryStartTime;
    }
    if (hasEnd) {
      shop.deliveryEndTime = result.deliveryEndTime;
      saved.deliveryEndTime = result.deliveryEndTime;
    }
  }

  if (hasLat || hasLng) {
    const existing = shop.shopLocation || {};
    const result = parseShopLocation(
      hasLat ? body.shopLocationLat : existing.lat ?? "",
      hasLng ? body.shopLocationLng : existing.lng ?? "",
    );
    if (!result.ok) {
      return partialError(
        hasLat ? "shopLocationLat" : "shopLocationLng",
        result.error,
      );
    }
    if (!result.location) {
      shop.shopLocation = undefined;
      if (hasLat) saved.shopLocationLat = "";
      if (hasLng) saved.shopLocationLng = "";
    } else {
      shop.shopLocation = {
        lat: hasLat ? result.location.lat : existing.lat,
        lng: hasLng ? result.location.lng : existing.lng,
      };
      if (hasLat) saved.shopLocationLat = result.location.lat;
      if (hasLng) saved.shopLocationLng = result.location.lng;
    }
  }

  return { ok: true, saved };
}

function applyVendorParcelPartial(shop, body) {
  const hasEnabled = hasBodyField(body, "parcelChargeEnabled");
  const hasCharge = hasBodyField(body, "parcelCharge");
  if (!hasEnabled && !hasCharge) return null;
  const saved = {};
  if (hasEnabled) {
    const enabled = parseBooleanSetting(body.parcelChargeEnabled);
    if (!enabled.ok) {
      return partialError("parcelChargeEnabled", enabled.error);
    }
    shop.parcelChargeEnabled = enabled.value;
    saved.parcelChargeEnabled = enabled.value;
  }
  if (hasCharge) {
    const raw = body.parcelCharge;
    const charge = raw === "" || raw === null ? 0 : Number(raw);
    if (!Number.isFinite(charge) || charge < 0) {
      return partialError(
        "parcelCharge",
        "Parcel charge must be a non-negative amount.",
      );
    }
    shop.parcelCharge = charge;
    saved.parcelCharge = charge.toFixed(2);
  }
  return { ok: true, saved };
}

function applyVendorPickupSlotsPartial(shop, body, aliasEnabled = "enabled") {
  const hasEnabled = hasBodyField(body, aliasEnabled);
  const hasStart = hasBodyField(body, "startTime");
  const hasEnd = hasBodyField(body, "endTime");
  const hasDuration = hasBodyField(body, "durationMinutes");
  const hasCapacity = hasBodyField(body, "capacity");
  if (!hasEnabled && !hasStart && !hasEnd && !hasDuration && !hasCapacity) {
    return null;
  }
  const current = shop.pickupSlots || {};
  const raw = {
    enabled: hasEnabled ? body[aliasEnabled] : current.enabled,
    startTime: hasStart ? body.startTime : current.startTime,
    endTime: hasEnd ? body.endTime : current.endTime,
    durationMinutes: hasDuration ? body.durationMinutes : current.durationMinutes,
    capacity: hasCapacity ? body.capacity : current.capacity,
  };
  const result = validatePickupSlotSettings(raw);
  if (!result.ok) {
    const field = hasEnabled
      ? aliasEnabled
      : hasStart
        ? "startTime"
        : hasEnd
          ? "endTime"
          : hasDuration
            ? "durationMinutes"
            : "capacity";
    return partialError(field, result.error);
  }
  shop.pickupSlots = result.settings;
  const saved = {};
  const settings = result.settings || {};
  const map = [
    [aliasEnabled, "enabled", hasEnabled],
    ["startTime", "startTime", hasStart],
    ["endTime", "endTime", hasEnd],
    ["durationMinutes", "durationMinutes", hasDuration],
    ["capacity", "capacity", hasCapacity],
  ];
  for (const [outKey, key, present] of map) {
    if (!present) continue;
    const value =
      settings[key] !== undefined
        ? settings[key]
        : key === "enabled"
          ? raw.enabled
          : raw[key];
    saved[outKey] = value;
  }
  return { ok: true, saved };
}

function applyVendorDiscountPartial(shop, body) {
  const hasEnabled = hasBodyField(body, "enabled");
  const hasPercent = hasBodyField(body, "percent");
  if (!hasEnabled && !hasPercent) return null;
  const current = shop.discount || {};
  const result = validateDiscountSettings({
    enabled: hasEnabled ? body.enabled : current.enabled,
    percent: hasPercent ? body.percent : current.percent,
  });
  if (!result.ok) {
    return partialError(hasPercent ? "percent" : "enabled", result.error);
  }
  shop.discount = result.settings;
  const saved = {};
  if (hasEnabled) saved.enabled = result.settings.enabled;
  if (hasPercent) saved.percent = result.settings.percent;
  return { ok: true, saved };
}

function applyVendorSettingsPartial(shop, body) {
  const saved = {};
  let availabilityChanged = false;
  let matched = false;
  const hasPickupSpecific =
    hasBodyField(body, "startTime") ||
    hasBodyField(body, "endTime") ||
    hasBodyField(body, "durationMinutes") ||
    hasBodyField(body, "capacity") ||
    hasBodyField(body, "pickupSlotsEnabled");
  const hasDiscountSpecific =
    hasBodyField(body, "percent") ||
    hasBodyField(body, "discountPercent") ||
    hasBodyField(body, "discountEnabled");

  const groups = [];
  if (hasBodyField(body, "openingTime") || hasBodyField(body, "closingTime")) {
    groups.push(() => applyVendorHoursPartial(shop, body));
  }
  if (
    hasBodyField(body, "deliveryEnabled") ||
    hasBodyField(body, "deliveryFee") ||
    hasBodyField(body, "deliveryStartTime") ||
    hasBodyField(body, "deliveryEndTime") ||
    hasBodyField(body, "shopLocationLat") ||
    hasBodyField(body, "shopLocationLng")
  ) {
    groups.push(() => applyVendorDeliveryPartial(shop, body));
  }
  if (
    hasBodyField(body, "parcelChargeEnabled") ||
    hasBodyField(body, "parcelCharge")
  ) {
    groups.push(() => applyVendorParcelPartial(shop, body));
  }
  if (hasPickupSpecific || (hasBodyField(body, "enabled") && !hasDiscountSpecific)) {
    const pickupBody =
      hasBodyField(body, "pickupSlotsEnabled")
        ? { ...body, enabled: body.pickupSlotsEnabled }
        : body;
    groups.push(() => applyVendorPickupSlotsPartial(shop, pickupBody));
  } else if (hasDiscountSpecific) {
    const discountBody = { ...body };
    if (hasBodyField(body, "discountEnabled")) {
      discountBody.enabled = body.discountEnabled;
    }
    if (hasBodyField(body, "discountPercent")) {
      discountBody.percent = body.discountPercent;
    }
    const aliasMap = {};
    if (hasBodyField(body, "discountEnabled")) aliasMap.enabled = "discountEnabled";
    if (hasBodyField(body, "discountPercent")) aliasMap.percent = "discountPercent";
    groups.push(() => {
      const result = applyVendorDiscountPartial(shop, discountBody);
      if (!result.ok) return result;
      if (aliasMap.enabled && "enabled" in result.saved) {
        result.saved[aliasMap.enabled] = result.saved.enabled;
        delete result.saved.enabled;
      }
      if (aliasMap.percent && "percent" in result.saved) {
        result.saved[aliasMap.percent] = result.saved.percent;
        delete result.saved.percent;
      }
      return result;
    });
  }

  for (const run of groups) {
    const result = run();
    if (!result) continue;
    matched = true;
    if (!result.ok) return result;
    Object.assign(saved, result.saved || {});
    if (result.availabilityChanged) availabilityChanged = true;
  }
  if (!matched) return null;
  return { ok: true, saved, availabilityChanged };
}

// ---------------------------------------------------------------------------
// Gateway refund helpers (called by the cancel & adjust routes below)
// ---------------------------------------------------------------------------

// The amount actually captured for an order, in integer paise. Prefers the
// authoritative `amountChargedPaise` recorded at payment time and only falls
// back to the rupee `total` for legacy orders that predate the field.
function resolveChargedPaise(order) {
  const stored = Number(order.amountChargedPaise);
  if (Number.isFinite(stored)) return Math.round(stored);
  const paise = toPaise(order.total);
  if (paise === null) throw new Error("Order has no chargeable amount.");
  return paise;
}

async function refundViaRazorpay(order, shop) {
  const { keyId, instance } = createRazorpayForRefund(shop);
  const paymentId = order.razorpayPaymentId;

  const payment = await instance.payments.fetch(paymentId);
  if (payment.status !== "captured") {
    throw new Error("Only captured payments can be refunded.");
  }

  const chargedPaise = resolveChargedPaise(order);
  const alreadyRefunded = Number(payment?.amount_refunded || 0);
  if (Number.isFinite(alreadyRefunded) && alreadyRefunded >= chargedPaise) {
    // A previous attempt (e.g. a refund that timed out but actually succeeded)
    // already returned this money. Never issue a second refund.
    return { id: "" };
  }

  console.log(`[refund] using Razorpay key_id ${maskKeyId(keyId)}`);
  return instance.payments.refund(paymentId, {
    amount: chargedPaise,
    speed: "normal",
    notes: { reason: "Vendor cancelled order" },
  });
}

async function refundViaPhonePe(order, shop) {
  const phonepe = getPhonepeFromShop(shop);
  const auth = await getAuthToken({
    clientId: phonepe.clientId,
    clientSecret: phonepe.clientSecret,
    clientVersion: phonepe.clientVersion,
    env: phonepe.env,
  });

  if (!auth || !auth.access_token) {
    throw new Error("Failed to authenticate with PhonePe.");
  }

  const merchantRefundId = `${order.gatewayTxnId}_refund_${Date.now()}`;

  return refundPayment({
    accessToken: auth.access_token,
    merchantOrderId: order.gatewayTxnId,
    transactionId: order.transactionId,
    amountPaise: resolveChargedPaise(order),
    merchantRefundId,
    env: phonepe.env,
  });
}

// Partial refund helpers — used by the adjust route to refund only the
// removed items (refundAmount), not the entire order.
async function partialRefundViaRazorpay(order, shop, refundPaise) {
  const { keyId, instance } = createRazorpayForRefund(shop);
  const paymentId = order.razorpayPaymentId;

  const payment = await instance.payments.fetch(paymentId);
  if (payment.status !== "captured") {
    throw new Error("Only captured payments can be refunded.");
  }

  console.log(`[refund] using Razorpay key_id ${maskKeyId(keyId)}`);
  return instance.payments.refund(paymentId, {
    amount: Math.round(refundPaise),
    speed: "normal",
    notes: { reason: `Adjustment refund: ${order.adjustmentReason || "Items removed"}` },
  });
}

async function partialRefundViaPhonePe(order, shop, refundPaise) {
  const phonepe = getPhonepeFromShop(shop);
  const auth = await getAuthToken({
    clientId: phonepe.clientId,
    clientSecret: phonepe.clientSecret,
    clientVersion: phonepe.clientVersion,
    env: phonepe.env,
  });

  if (!auth || !auth.access_token) {
    throw new Error("Failed to authenticate with PhonePe.");
  }

  const merchantRefundId = `${order.gatewayTxnId}_adj_${Date.now()}`;

  return refundPayment({
    accessToken: auth.access_token,
    merchantOrderId: order.gatewayTxnId,
    transactionId: order.transactionId,
    amountPaise: Math.round(refundPaise),
    merchantRefundId,
    env: phonepe.env,
  });
}

// Builds the full-refund gateway function shared by the cancel and retry routes.
// `order` is the claimed order; `shop` is the resolved shop document (lean).
function makeGatewayRefundFn(gateway, shop) {
  return async (order) => {
    if (gateway === "razorpay") {
      if (!order.razorpayPaymentId) {
        throw new Error("Invalid payment ID.");
      }
      const refund = await refundViaRazorpay(order, shop);
      console.log("Razorpay refund successful:", refund.id);
      return refund;
    }
    if (gateway === "phonepe") {
      if (!order.transactionId || !order.gatewayTxnId) {
        throw new Error("Invalid payment ID.");
      }
      const result = await refundViaPhonePe(order, shop);
      console.log("PhonePe refund response:", result?.code || result);
      return result;
    }
    throw new Error("Refunds not supported for this payment method.");
  };
}

vendorRouter.get(
  "/vendor/menu",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    const shop = await Shop.findById(req.vendorShopId).lean();
    if (!shop) {
      req.flash("error", "Shop not found.");
      return res.redirect("/");
    }
    if (shop && typeof shop.isOpen !== "boolean") shop.isOpen = true;
    let billingTemplate = { state: "none", issuedCount: 0 };
    try {
      billingTemplate = await getBillingCardState(req.vendorShopId);
    } catch (err) {
      console.error("Billing template state failed:", err.message);
    }

    // Fetch unique categories from this shop's menu items for the Category Timings dropdown
    const categories = await MenuItem.distinct("category", {
      shop: req.vendorShopId,
      category: { $ne: "", $exists: true },
    });
    const shopCategories = categories.filter(Boolean).sort((a, b) => a.localeCompare(b));

    return res.render("vendor/menu", {
      pageTitle: "Vendor Dashboard",
      shop,
      availability: getShopAvailability(shop),
      slotSettings: shop.pickupSlots,
      discountSettings: shop.discount,
      billingTemplate,
      billingTemplateAction: "/vendor/menu/billing-template/upload",
      billingTemplateResetAction: "/vendor/menu/billing-template/reset",
      // One row per stored timing plus two blank rows for a new entry.
      categoryTimings: (shop.categoryTimings || []).map((timing) => ({
        category: timing.category || "",
        startTime: timing.startTime || "",
        endTime: timing.endTime || "",
        window: getCategoryWindow(shop.categoryTimings, timing.category),
      })),
      categoryTimingsAction: "/vendor/menu/category-timings",
      shopCategories,
    });
  },
);

vendorRouter.post(
  "/vendor/shop/toggle",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    // The shared control posts JSON with the desired state; the non-JavaScript
    // form fallback posts no body and keeps its flip + redirect.
    const wantsJson = Boolean(req.is("application/json"));
    try {
      const shop = await Shop.findById(req.vendorShopId);

      if (!shop) {
        if (wantsJson) return res.status(404).json({ error: "Shop not found." });
        req.flash("error", "Shop not found.");
        return res.redirect("/vendor/menu");
      }

      if (shop.isActive === false) {
        if (wantsJson) {
          return res.status(403).json({ error: "This shop is disabled by an admin." });
        }
        req.flash("error", "This shop is disabled by an admin.");
        return res.redirect("/vendor/menu");
      }

      let nextIsOpen;
      if (Object.prototype.hasOwnProperty.call(req.body || {}, "isOpen")) {
        const raw = req.body.isOpen;
        if (raw === true || raw === "true") nextIsOpen = true;
        else if (raw === false || raw === "false") nextIsOpen = false;
        else {
          if (wantsJson) {
            return res.status(400).json({ error: "Invalid shop status." });
          }
          req.flash("error", "Invalid shop status.");
          return res.redirect("/vendor/menu");
        }
      } else {
        nextIsOpen = !shop.isOpen;
      }

      if (shop.isOpen !== nextIsOpen) {
        shop.isOpen = nextIsOpen;
        // Stamp the IST day of this manual override; the availability
        // calculation ignores it once the IST calendar day changes.
        shop.manualOverrideAt = new Date();
        await shop.save();
        if (recordShopAvailability(shop)) emitShopStatus(shop);
      }

      if (wantsJson) {
        return res.json({ success: true, ...shopStatusPayload(shop) });
      }

      req.flash(
        "success",
        shop.isOpen ? "Shop opened successfully." : "Shop closed successfully.",
      );

      return res.redirect("/vendor/menu");
    } catch (error) {
      console.error(error);

      if (wantsJson) {
        return res.status(500).json({ error: "Failed to update shop status." });
      }
      req.flash("error", "Failed to update shop status.");

      return res.redirect("/vendor/menu");
    }
  },
);

// Save the shop's daily operating hours. Times are interpreted in IST and only
// constrain student-facing availability; the manual open/close toggle remains
// the master switch. Both fields blank clears the hours (no time constraint).
vendorRouter.post(
  "/vendor/shop/hours",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    const wantsJson = Boolean(req.is("application/json"));
    try {
      const shop = await Shop.findById(req.vendorShopId);
      if (!shop) {
        if (wantsJson) return res.status(404).json({ error: "Shop not found." });
        req.flash("error", "Shop not found.");
        return res.redirect("/vendor/menu");
      }

      if (wantsJson) {
        const partial = applyVendorHoursPartial(shop, req.body || {});
        if (!partial) {
          return res.status(400).json({ error: "No setting fields provided." });
        }
        if (!partial.ok) {
          return res
            .status(400)
            .json({ error: partial.error, field: partial.field });
        }
        await shop.save();
        if (recordShopAvailability(shop)) emitShopStatus(shop);
        return res.json({ ok: true, saved: partial.saved });
      }

      const result = validateOperatingHours(
        req.body?.openingTime,
        req.body?.closingTime,
      );

      if (!result.ok) {
        req.flash("error", result.error);
        return res.redirect("/vendor/menu");
      }

      shop.openingTime = result.openingTime;
      shop.closingTime = result.closingTime;
      await shop.save();
      if (recordShopAvailability(shop)) emitShopStatus(shop);

      req.flash(
        "success",
        result.openingTime
          ? "Operating hours saved."
          : "Operating hours cleared. The manual open/close toggle now applies.",
      );
      return res.redirect("/vendor/menu");
    } catch (error) {
      console.error(error);
      if (wantsJson) {
        return res.status(400).json({ error: "Failed to save operating hours." });
      }
      req.flash("error", "Failed to save operating hours.");
      return res.redirect("/vendor/menu");
    }
  },
);

// Save the shop's category time windows. Rows are posted as
// timings[i][category] / [startTime] / [endTime]; a fully blank row is deleted
// (an explicit timings[i][remove] checkbox does the same).
vendorRouter.post(
  "/vendor/menu/category-timings",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    try {
      const shop = await Shop.findById(req.vendorShopId);
      if (!shop) {
        req.flash("error", "Shop not found.");
        return res.redirect("/vendor/menu");
      }

      const rows = Array.isArray(req.body?.timings)
        ? req.body.timings
        : req.body?.timings
          ? [req.body.timings]
          : [];
      const kept = rows.filter((row) => {
        const remove = row?.remove;
        return !(remove === true || remove === "true" || remove === "on" || remove === "1");
      });

      const result = normalizeCategoryTimings(kept);
      if (!result.ok) {
        req.flash("error", result.error);
        return res.redirect("/vendor/menu");
      }

      shop.categoryTimings = result.timings;
      await shop.save();

      req.flash(
        "success",
        result.timings.length
          ? "Category timings saved."
          : "Category timings cleared. Every category is always available.",
      );
      return res.redirect("/vendor/menu");
    } catch (error) {
      console.error(error);
      req.flash("error", "Failed to save category timings.");
      return res.redirect("/vendor/menu");
    }
  },
);

// Save the shop's pickup-slot configuration (window, duration, capacity).
vendorRouter.post(
  "/vendor/shop/pickup-slots",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    const wantsJson = Boolean(req.is("application/json"));
    try {
      const shop = await Shop.findById(req.vendorShopId);
      if (!shop) {
        if (wantsJson) return res.status(404).json({ error: "Shop not found." });
        req.flash("error", "Shop not found.");
        return res.redirect("/vendor/menu");
      }

      if (wantsJson) {
        const partial = applyVendorPickupSlotsPartial(shop, req.body || {});
        if (!partial) {
          return res.status(400).json({ error: "No setting fields provided." });
        }
        if (!partial.ok) {
          return res
            .status(400)
            .json({ error: partial.error, field: partial.field });
        }
        await shop.save();
        return res.json({ ok: true, saved: partial.saved });
      }

      const result = validatePickupSlotSettings(req.body || {});
      if (!result.ok) {
        req.flash("error", result.error);
        return res.redirect("/vendor/menu");
      }

      shop.pickupSlots = result.settings;
      await shop.save();

      req.flash(
        "success",
        result.settings.enabled
          ? "Pickup slots saved."
          : "Pickup slots disabled. Students pick any available time.",
      );
      return res.redirect("/vendor/menu");
    } catch (error) {
      console.error(error);
      if (wantsJson) {
        return res.status(400).json({ error: "Failed to save pickup slots." });
      }
      req.flash("error", "Failed to save pickup slots.");
      return res.redirect("/vendor/menu");
    }
  },
);

vendorRouter.post(
  "/vendor/shop/order-automation",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    try {
      const raw = req.body?.autoReadyAtPickupTime;
      if (raw !== undefined && raw !== "true") {
        req.flash("error", "Invalid order automation setting.");
        return res.redirect("/vendor/menu");
      }

      const shop = await Shop.findById(req.vendorShopId);
      if (!shop) {
        req.flash("error", "Shop not found.");
        return res.redirect("/vendor/menu");
      }

      const enabled = raw === "true";
      shop.set("orderAutomation.autoReadyAtPickupTime", enabled);
      await shop.save();
      req.flash("success", enabled ? "Automatic readiness enabled." : "Automatic readiness disabled.");
      return res.redirect("/vendor/menu");
    } catch (error) {
      console.error("Failed to save order automation:", error);
      req.flash("error", "Failed to save order automation.");
      return res.redirect("/vendor/menu");
    }
  },
);

// Save the shop's percentage discount (applies to the food subtotal only).
vendorRouter.post(
  "/vendor/shop/discount",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    const wantsJson = Boolean(req.is("application/json"));
    try {
      const shop = await Shop.findById(req.vendorShopId);
      if (!shop) {
        if (wantsJson) return res.status(404).json({ error: "Shop not found." });
        req.flash("error", "Shop not found.");
        return res.redirect("/vendor/menu");
      }

      if (wantsJson) {
        const partial = applyVendorDiscountPartial(shop, req.body || {});
        if (!partial) {
          return res.status(400).json({ error: "No setting fields provided." });
        }
        if (!partial.ok) {
          return res
            .status(400)
            .json({ error: partial.error, field: partial.field });
        }
        await shop.save();
        return res.json({ ok: true, saved: partial.saved });
      }

      const result = validateDiscountSettings(req.body || {});
      if (!result.ok) {
        req.flash("error", result.error);
        return res.redirect("/vendor/menu");
      }

      shop.discount = result.settings;
      await shop.save();

      req.flash(
        "success",
        result.settings.enabled
          ? `Discount of ${result.settings.percent}% saved.`
          : "Discount disabled.",
      );
      return res.redirect("/vendor/menu");
    } catch (error) {
      console.error(error);
      if (wantsJson) {
        return res.status(400).json({ error: "Failed to save discount." });
      }
      req.flash("error", "Failed to save discount.");
      return res.redirect("/vendor/menu");
    }
  },
);

// Unified per-field autosave endpoint for all vendor shop settings. The
// individual section handlers above also accept JSON partial payloads; this
// route lets clients post a single partial body with any supported fields.
vendorRouter.post(
  "/vendor/shop/autosave",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    try {
      const shop = await Shop.findById(req.vendorShopId);
      if (!shop) return res.status(404).json({ error: "Shop not found." });
      const partial = applyVendorSettingsPartial(shop, req.body || {});
      if (!partial) {
        return res.status(400).json({ error: "No setting fields provided." });
      }
      if (!partial.ok) {
        return res
          .status(400)
          .json({ error: partial.error, field: partial.field });
      }
      await shop.save();
      if (partial.availabilityChanged && recordShopAvailability(shop)) {
        emitShopStatus(shop);
      }
      return res.json({ ok: true, saved: partial.saved });
    } catch (error) {
      console.error("Failed to autosave shop settings:", error);
      return res.status(400).json({ error: "Failed to save shop settings." });
    }
  },
);

vendorRouter.patch(
  "/vendor/menu/:id",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  handleMenuImageUpload,
  menuMutationLock,
  async (req, res) => {
    const activeShop = await Shop.findById(req.vendorShopId).lean();
    if (!activeShop || activeShop.isActive === false) {
      return res
        .status(403)
        .json({ error: "This shop is disabled by an admin." });
    }
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ error: "Invalid menu item id." });
    }

    const item = await MenuItem.findOne({ _id: id, shop: req.vendorShopId });
    if (!item) {
      return res.status(404).json({ error: "Menu item not found." });
    }

    const name = String((req.body && req.body.name) || "").trim();
    const description = String((req.body && req.body.description) || "").trim();
    const category = String((req.body && req.body.category) || "").trim();
    const price = Number((req.body && req.body.price) || 0);

    if (!name) {
      return res.status(400).json({ error: "Name is required." });
    }
    if (!Number.isFinite(price) || price <= 0) {
      return res.status(400).json({ error: "Price must be greater than 0." });
    }

    const foodTypeUpdate = parseFoodType(req.body && req.body.foodType);
    if (!foodTypeUpdate.ok) {
      return res.status(400).json({ error: foodTypeUpdate.error });
    }

    item.name = name;
    item.category = category;
    item.description = description;
    item.price = price;
    if (foodTypeUpdate.provided) {
      item.foodType = foodTypeUpdate.value;
    }
    if (item.variants && item.variants.length > 0) {
      item.variants[0].price = price;
    }
    if (req.file?.path) {
      item.image = req.file.path;
    }
    applyEffectiveAvailability(item);
    await item.save();

    return res.json({
      success: true,
      message: "Menu item updated.",
      item: serializeMenuItem(item),
    });
  },
);

vendorRouter.patch(
  "/vendor/menu/:id/inventory",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    try {
      const activeShop = await Shop.findById(req.vendorShopId).lean();
      if (!activeShop || activeShop.isActive === false) {
        return res.status(403).json({ error: "This shop is disabled by an admin." });
      }
      const item = await updateMenuItemInventory({
        shopId: req.vendorShopId,
        itemId: req.params.id,
        enabled: req.body?.enabled,
        quantity: req.body?.quantity,
      });
      emitMenuAvailability(req.vendorShopId, [item]);
      return res.json({ success: true, item });
    } catch (error) {
      if (error instanceof InventoryError) {
        const status =
          error.code === "MENU_ITEM_NOT_FOUND"
            ? 404
            : error.code === "INVENTORY_CONFLICT"
              ? 409
              : 400;
        // The client reconciles its optimistic input with the stored item.
        const current = error.itemId
          ? await MenuItem.findOne({ _id: error.itemId, shop: req.vendorShopId }).lean()
          : null;
        return res.status(status).json({
          error: error.message,
          item: current ? serializeMenuItem(current) : null,
        });
      }
      console.error("Failed to update menu inventory:", error);
      return res.status(500).json({ error: "Could not update inventory." });
    }
  },
);

vendorRouter.delete(
  "/vendor/menu/:id",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  menuMutationLock,
  async (req, res) => {
    const activeShop = await Shop.findById(req.vendorShopId).lean();
    if (!activeShop || activeShop.isActive === false) {
      return res
        .status(403)
        .json({ error: "This shop is disabled by an admin." });
    }
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ error: "Invalid menu item id." });
    }

    const result = await MenuItem.deleteOne({
      _id: id,
      shop: req.vendorShopId,
    });
    if (!result.deletedCount) {
      return res.status(404).json({ error: "Menu item not found." });
    }

    emitMenuItemDeleted(req.vendorShopId, id);
    return res.json({ success: true, message: "Menu item deleted." });
  },
);

vendorRouter.post(
  "/vendor/menu/parcel-charge",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    const wantsJson = Boolean(req.is("application/json"));
    try {
      const shop = await Shop.findById(req.vendorShopId);
      if (!shop) {
        if (wantsJson) return res.status(404).json({ error: "Shop not found." });
        req.flash("error", "Shop not found.");
        return res.redirect("/vendor/menu");
      }

      if (wantsJson) {
        const partial = applyVendorParcelPartial(shop, req.body || {});
        if (!partial) {
          return res.status(400).json({ error: "No setting fields provided." });
        }
        if (!partial.ok) {
          return res
            .status(400)
            .json({ error: partial.error, field: partial.field });
        }
        await shop.save();
        return res.json({ ok: true, saved: partial.saved });
      }

      shop.parcelChargeEnabled = req.body.parcelChargeEnabled === "true";

      const charge = Number(req.body.parcelCharge);
      if (!isNaN(charge) && charge >= 0) {
        shop.parcelCharge = charge;
      }

      await shop.save();

      req.flash("success", "Parcel settings saved.");
      return res.redirect("/vendor/menu");
    } catch (err) {
      console.error("Error saving parcel settings:", err);
      if (wantsJson) {
        return res.status(400).json({ error: "Failed to save parcel settings." });
      }
      req.flash("error", "Failed to save parcel settings.");
      return res.redirect("/vendor/menu");
    }
  },
);

// Save off-campus delivery settings. The form posts the fee in rupees; it is
// stored in integer paise. Invalid or negative fees never overwrite the
// stored fee, and disabling delivery keeps the saved fee for later reuse.
vendorRouter.post(
  "/vendor/menu/delivery",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    const wantsJson = Boolean(req.is("application/json"));
    try {
      const shop = await Shop.findById(req.vendorShopId);
      if (!shop) {
        if (wantsJson) return res.status(404).json({ error: "Shop not found." });
        req.flash("error", "Shop not found.");
        return res.redirect("/vendor/menu");
      }

      if (wantsJson) {
        const partial = applyVendorDeliveryPartial(shop, req.body || {});
        if (!partial) {
          return res.status(400).json({ error: "No setting fields provided." });
        }
        if (!partial.ok) {
          return res
            .status(400)
            .json({ error: partial.error, field: partial.field });
        }
        await shop.save();
        return res.json({ ok: true, saved: partial.saved });
      }

      const locationResult = parseShopLocation(
        req.body?.shopLocationLat,
        req.body?.shopLocationLng,
      );
      if (!locationResult.ok) {
        req.flash("error", locationResult.error);
        return res.redirect("/vendor/menu");
      }

      // Validate the delivery window first so an invalid or partial window
      // rejects the whole save without changing toggle, fee or saved times.
      const hasStartField =
        req.body && Object.prototype.hasOwnProperty.call(req.body, "deliveryStartTime");
      const hasEndField =
        req.body && Object.prototype.hasOwnProperty.call(req.body, "deliveryEndTime");
      const windowResult =
        !hasStartField && !hasEndField
          ? {
              ok: true,
              deliveryStartTime: shop.deliveryStartTime || "",
              deliveryEndTime: shop.deliveryEndTime || "",
            }
          : validateDeliveryWindow(
              req.body?.deliveryStartTime,
              req.body?.deliveryEndTime,
            );
      if (!windowResult.ok) {
        req.flash("error", windowResult.error);
        return res.redirect("/vendor/menu");
      }

      shop.deliveryEnabled = req.body.deliveryEnabled === "true";

      const feePaise = toPaise(req.body.deliveryFee);
      if (feePaise !== null && feePaise >= 0) {
        shop.deliveryFeePaise = feePaise;
      }
      shop.deliveryStartTime = windowResult.deliveryStartTime;
      shop.deliveryEndTime = windowResult.deliveryEndTime;
      if (locationResult.location) {
        shop.shopLocation = locationResult.location;
      } else {
        shop.shopLocation = undefined;
      }

      await shop.save();

      req.flash("success", "Delivery settings saved.");
      return res.redirect("/vendor/menu");
    } catch (err) {
      console.error("Error saving delivery settings:", err);
      if (wantsJson) {
        return res.status(400).json({ error: "Failed to save delivery settings." });
      }
      req.flash("error", "Failed to save delivery settings.");
      return res.redirect("/vendor/menu");
    }
  },
);

// Shared query for vendor pending orders. Used by both the HTML route and the
// JSON polling endpoint so the match/sort logic stays in one place.
// Matches paid & accepted orders for the shop and orders them by pickup priority
// (pickupTime, falling back to createdAt) then createdAt.
async function getPendingOrders(shopId) {
  return Order.aggregate([
    {
      $match: {
        shop: shopId,
        status: { $in: ["paid", "accepted", "ready_for_pickup", "out_for_delivery"] },
      },
    },
    {
      $lookup: {
        from: "users",
        localField: "customer",
        foreignField: "_id",
        as: "_customer",
      },
    },
    {
      $addFields: {
        priorityTime: { $ifNull: ["$pickupTime", "$createdAt"] },
        customerName: {
          $cond: [
            { $gt: [{ $size: "$_customer" }, 0] },
            { $arrayElemAt: ["$_customer.name", 0] },
            null,
          ],
        },
        customerPhone: {
          $ifNull: [{ $arrayElemAt: ["$_customer.phone", 0] }, ""],
        },
      },
    },
    {
      $sort: {
        priorityTime: 1,
        createdAt: 1,
      },
    },
    {
      $project: {
        priorityTime: 0,
        _customer: 0,
      },
    },
  ]);
}

vendorRouter.get(
  "/vendor/orders/pending",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    const [orders, shop] = await Promise.all([
      getPendingOrders(req.vendorShopId),
      Shop.findById(req.vendorShopId)
        .select("isOpen isActive openingTime closingTime")
        .lean(),
    ]);
    if (!shop) {
      req.flash("error", "Shop not found.");
      return res.redirect("/");
    }
    return res.render("vendor/pending-orders", {
      pageTitle: "Pending Orders",
      orders,
      shop,
      availability: getShopAvailability(shop),
    });
  },
);

// JSON endpoint backing the 5s client-side polling on the pending orders page.
// Returns only the fields needed to render the order cards, with pickup
// urgency + formatted pickup time precomputed so the client does not need the
// server-side EJS view helpers.
vendorRouter.get(
  "/vendor/orders/pending.json",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    try {
      const orders = await getPendingOrders(req.vendorShopId);
      const payload = orders.map((order) => ({
        id: String(order._id),
        shortId: String(order._id).slice(-6).toUpperCase(),
        dailyOrderNumber: order.dailyOrderNumber ?? null,
        dailyOrderDate: order.dailyOrderDate || null,
        // Display label: zero-padded daily number, short id for historical
        // orders created before numbering existed. Never the pickup OTP.
        dailyOrderLabel: order.dailyOrderNumber != null
          ? formatDailyNumber(order.dailyOrderNumber)
          : String(order._id).slice(-6).toUpperCase(),
        customerName: order.customerName || null,
        customerPhone: order.customerPhone || null,
        orderType: order.orderType || "dinein",
        fulfillmentType: order.fulfillmentType || "pickup",
        deliveryFeePaise: Number(order.deliveryFeePaise) || 0,
        deliveryAddress: order.deliveryAddress
          ? {
              lat: order.deliveryAddress.lat ?? null,
              lng: order.deliveryAddress.lng ?? null,
              landmark: order.deliveryAddress.landmark || "",
              addressLabel: order.deliveryAddress.addressLabel || "",
              source: order.deliveryAddress.source || "text",
            }
          : null,
        status: order.status,
        refundStatus: order.refundStatus || "none",
        refundError: order.paymentRecovery?.lastError || "",
        autoReadyAtPickupTime: order.orderAutomation?.autoReadyAtPickupTime === true,
        total: Number(order.total),
        parcelCharge: Number(order.parcelCharge) || 0,
        pickupTime: order.pickupTime ? order.pickupTime.toISOString() : null,
        pickupReminderSent: !!order.pickupReminderSent,
        pickupUrgency: getPickupUrgency(order.pickupTime),
        pickupTimeLabel: formatPickupTime(order.pickupTime),
        items: (order.items || [])
          .filter((item) => item.status !== "removed")
          .map((item) => ({
            name: item.name,
            quantity: item.quantity,
            variantName: item.variantName || null,
          })),
      }));
      return res.json({ orders: payload });
    } catch (err) {
      console.error("Failed to load pending orders JSON:", err);
      return res.status(500).json({ error: "Failed to load pending orders." });
    }
  },
);

// Lightweight endpoint called by the client-side polling loop after it fires
// a pickup reminder (sound + notification). Sets the server-side flag so the
// reminder is never replayed on subsequent polls or after a page refresh.
vendorRouter.post(
  "/vendor/orders/:id/mark-reminder-sent",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    try {
      const { id } = req.params;
      if (!mongoose.isValidObjectId(id)) {
        return res.status(400).json({ error: "Invalid order ID." });
      }
      const order = await Order.findById(id);
      if (!order || String(order.shop) !== req.vendorShopIdStr) {
        return res.status(404).json({ error: "Order not found." });
      }
      order.pickupReminderSent = true;
      await order.save();
      return res.json({ success: true });
    } catch (err) {
      console.error("Failed to mark reminder sent:", err);
      return res.status(500).json({ error: "Server error." });
    }
  },
);

vendorRouter.post(
  "/vendor/orders/:id/ready",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      req.flash("error", "Invalid order.");
      return res.redirect("/vendor/orders/pending");
    }

    const updated = await markOrderReady({ orderId: id, shopId: req.vendorShopId });

    if (!updated) {
      const existing = await Order.findOne({
        _id: id,
        shop: req.vendorShopId,
      })
        .select("status fulfillmentType")
        .lean();
      req.flash(
        "error",
        existing
          ? existing.fulfillmentType === "delivery"
            ? "Delivery orders must be marked out for delivery."
            : "That order is not awaiting confirmation."
          : "Order not found.",
      );
      return res.redirect("/vendor/orders/pending");
    }

    req.flash(
      "success",
      "Order marked ready. Student can pick up with their code.",
    );
    return res.redirect("/vendor/orders/pending");
  },
);

vendorRouter.post(
  "/vendor/orders/:id/accept",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      req.flash("error", "Invalid order.");
      return res.redirect("/vendor/orders/pending");
    }

    const [shop, paidOrder] = await Promise.all([
      Shop.findById(req.vendorShopId).select("orderAutomation").lean(),
      Order.findOne({ _id: id, shop: req.vendorShopId, status: "paid" })
        .select("pickupTime")
        .lean(),
    ]);
    const hasPickupTime =
      paidOrder?.pickupTime instanceof Date &&
      !Number.isNaN(paidOrder.pickupTime.getTime());
    const autoReadyAtPickupTime =
      shop?.orderAutomation?.autoReadyAtPickupTime === true && hasPickupTime;

    // Snapshot with acceptance so later shop-setting changes never rewrite it.
    const updated = await Order.findOneAndUpdate(
      { _id: id, shop: req.vendorShopId, status: "paid" },
      { $set: { status: "accepted", "orderAutomation.autoReadyAtPickupTime": autoReadyAtPickupTime } },
      { new: true },
    );

    if (!updated) {
      const existing = await Order.findOne({
        _id: id,
        shop: req.vendorShopId,
      })
        .select("status")
        .lean();
      req.flash(
        "error",
        existing ? "Only paid orders can be accepted." : "Order not found.",
      );
      return res.redirect("/vendor/orders/pending");
    }

    emitPendingCount(updated.shop);

    req.flash(
      "success",
      autoReadyAtPickupTime && hasPickupTime
        ? "Order accepted. It will be marked ready at the scheduled pickup time."
        : "Order accepted. Mark it ready when prepared.",
    );
    return res.redirect("/vendor/orders/pending");
  },
);

// Atomic delivery dispatch: accepted → out_for_delivery for this vendor's
// delivery order only. Pickup orders never enter this status.
vendorRouter.post(
  "/vendor/orders/:id/out-for-delivery",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    const wantsJson = req.accepts(["json", "html"]) === "json";
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      if (wantsJson) return res.status(400).json({ error: "Invalid order." });
      req.flash("error", "Invalid order.");
      return res.redirect("/vendor/orders/pending");
    }

    try {
      const updated = await Order.findOneAndUpdate(
        {
          _id: id,
          shop: req.vendorShopId,
          status: "accepted",
          fulfillmentType: "delivery",
        },
        { $set: { status: "out_for_delivery" } },
        { new: true },
      );

      if (!updated) {
        const existing = await Order.findOne({ _id: id, shop: req.vendorShopId })
          .select("status fulfillmentType")
          .lean();
        const message = existing
          ? existing.fulfillmentType !== "delivery"
            ? "Only delivery orders can be marked out for delivery."
            : "Only accepted orders can be marked out for delivery."
          : "Order not found.";
        if (wantsJson) {
          return res.status(existing ? 409 : 404).json({ error: message });
        }
        req.flash("error", message);
        return res.redirect("/vendor/orders/pending");
      }

      emitPendingCount(updated.shop);
      const message = "Order is out for delivery.";
      if (wantsJson) return res.json({ success: true, status: updated.status, message });
      req.flash("success", message);
      return res.redirect("/vendor/orders/pending");
    } catch (error) {
      console.error("Failed to mark order out for delivery:", error);
      const message = "Could not mark this order out for delivery. Please try again.";
      if (wantsJson) return res.status(500).json({ error: message });
      req.flash("error", message);
      return res.redirect("/vendor/orders/pending");
    }
  },
);

vendorRouter.post(
  "/vendor/orders/:id/cancel",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    try {
      if (!mongoose.isValidObjectId(req.params.id)) {
        req.flash("error", "Order not found.");
        return res.redirect("/vendor/orders/pending");
      }

      const existing = await Order.findOne({
        _id: req.params.id,
        shop: req.vendorShopId,
      })
        .select("status fulfillmentType")
        .lean();

      if (
        existing &&
        existing.fulfillmentType === "delivery" &&
        existing.status === "out_for_delivery"
      ) {
        req.flash(
          "error",
          "Delivery order is out for delivery and cannot be cancelled.",
        );
        return res.redirect("/vendor/orders/pending");
      }

      const shop = await Shop.findById(req.vendorShopId)
        .select("paymentGateway paymentConfigured paymentSettings")
        .lean();

      const gateway = shop?.paymentGateway || "razorpay";

      // Only the winning claim calls the gateway. No automatic retry on
      // failure — refundStatus:"failed" is reconciled manually or retried
      // explicitly via /retry-refund.
      const refundFn = makeGatewayRefundFn(gateway, shop);

      const result = await cancelOrderPaid({
        orderId: req.params.id,
        shopId: req.vendorShopId,
        refundFn,
        allowAcceptedDelivery: true,
      });

      if (!result.ok) {
        if (result.reason === "not_found") {
          req.flash("error", "Order not found.");
        } else if (result.reason === "out_for_delivery") {
          req.flash(
            "error",
            "Delivery order is out for delivery and cannot be cancelled.",
          );
        } else if (result.reason === "invalid_status") {
          req.flash("error", "Only paid orders can be cancelled.");
        } else if (result.reason === "conflict") {
          req.flash("error", "This order is already being processed.");
        } else if (result.reason === "refund_failed") {
          console.error("REFUND ERROR:", describeError(result.error));
          console.error(JSON.stringify(result.error, null, 2));
          req.flash(
            "error",
            "Refund failed. Please process manually from the payment dashboard.",
          );
        } else if (result.reason === "inventory_restore_failed") {
          console.error("INVENTORY RESTORE ERROR:", result.error?.message || result.error);
          req.flash(
            "error",
            "The order was cancelled, but deducted stock could not be restored. Please try again.",
          );
        } else if (result.reason === "state_changed_after_refund") {
          console.error(
            "[cancel] order state changed after refund; manual reconciliation required",
            { orderId: String(req.params.id), refundId: result.refundId },
          );
          req.flash(
            "error",
            "Refund issued but the order state changed. Please reconcile manually.",
          );
        } else {
          req.flash("error", "Could not cancel this order.");
        }
        return res.redirect("/vendor/orders/pending");
      }

      emitPendingCount(result.order.shop);
      req.flash(
        "success",
        result.refunded
          ? "Order cancelled and refund initiated."
          : "Order cancelled.",
      );
      return res.redirect("/vendor/orders/pending");
    } catch (error) {
      console.error("CANCEL ERROR:", error);
      req.flash("error", "Could not cancel this order. Please try again.");
      return res.redirect("/vendor/orders/pending");
    }
  },
);

vendorRouter.post(
  "/vendor/orders/:id/retry-refund",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    try {
      if (!mongoose.isValidObjectId(req.params.id)) {
        req.flash("error", "Order not found.");
        return res.redirect("/vendor/orders/pending");
      }

      const existing = await Order.findOne({
        _id: req.params.id,
        shop: req.vendorShopId,
      })
        .select("status fulfillmentType")
        .lean();

      if (
        existing &&
        existing.fulfillmentType === "delivery" &&
        existing.status === "out_for_delivery"
      ) {
        req.flash(
          "error",
          "Delivery order is out for delivery and cannot be cancelled.",
        );
        return res.redirect("/vendor/orders/pending");
      }

      const shop = await Shop.findById(req.vendorShopId)
        .select("paymentGateway paymentConfigured paymentSettings")
        .lean();

      const gateway = shop?.paymentGateway || "razorpay";
      const refundFn = makeGatewayRefundFn(gateway, shop);

      const result = await cancelOrderPaid({
        orderId: req.params.id,
        shopId: req.vendorShopId,
        refundFn,
        retry: true,
        allowAcceptedDelivery: true,
      });

      if (!result.ok) {
        if (result.reason === "not_found") {
          req.flash("error", "Order not found.");
        } else if (result.reason === "out_for_delivery") {
          req.flash(
            "error",
            "Delivery order is out for delivery and cannot be cancelled.",
          );
        } else if (result.reason === "invalid_status") {
          req.flash("error", "This order is not in a refundable state.");
        } else if (result.reason === "conflict") {
          req.flash("error", "This order is already being processed.");
        } else if (result.reason === "refund_failed") {
          console.error("REFUND ERROR:", describeError(result.error));
          console.error(JSON.stringify(result.error, null, 2));
          req.flash(
            "error",
            "Refund failed again. Please process manually from the payment dashboard.",
          );
        } else if (result.reason === "inventory_restore_failed") {
          console.error("INVENTORY RESTORE ERROR:", result.error?.message || result.error);
          req.flash(
            "error",
            "The refund succeeded, but deducted stock could not be restored. Please try again.",
          );
        } else if (result.reason === "state_changed_after_refund") {
          console.error(
            "[retry-refund] order state changed after refund; manual reconciliation required",
            { orderId: String(req.params.id), refundId: result.refundId },
          );
          req.flash(
            "error",
            "Refund issued but the order state changed. Please reconcile manually.",
          );
        } else {
          req.flash("error", "Could not retry this refund.");
        }
        return res.redirect("/vendor/orders/pending");
      }

      emitPendingCount(result.order.shop);
      req.flash(
        "success",
        result.refunded
          ? "Refund retried and order cancelled."
          : "Order cancelled.",
      );
      return res.redirect("/vendor/orders/pending");
    } catch (error) {
      console.error("RETRY REFUND ERROR:", error);
      req.flash("error", "Could not retry this refund. Please try again.");
      return res.redirect("/vendor/orders/pending");
    }
  },
);

vendorRouter.post(
  "/vendor/orders/:id/complete",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    const wantsJson = req.accepts(["json", "html"]) === "json";
    const { id } = req.params;
    try {
      if (!mongoose.isValidObjectId(id)) {
        if (wantsJson) return res.status(400).json({ error: "Invalid order ID." });
        req.flash("error", "Invalid order.");
        return res.redirect("/vendor/orders/pending");
      }

      const order = await completeOrderWithInventory({
        orderId: id,
        shopId: req.vendorShopId,
        completion: {
          status: "completed",
          collectedAt: new Date(),
          pickupMethod: "manual",
        },
      });

      if (!order) {
        const existing = await Order.findOne({ _id: id, shop: req.vendorShopId }).select("status").lean();
        const message = existing
          ? "This order was already collected or is not ready for pickup."
          : "Order not found.";
        if (wantsJson) return res.status(existing ? 409 : 404).json({ error: message });
        req.flash("error", message);
        return res.redirect("/vendor/orders/pending");
      }

      await order.populate("customer", "name phone");
      await issueInvoiceBestEffort(order._id);

      const message = `Order completed for ${order.customer?.name || "customer"}.`;
      if (wantsJson) {
        return res.json({
          success: true,
          message,
          order: {
            id: String(order._id),
            status: order.status,
            collectedAt: order.collectedAt,
            pickupMethod: order.pickupMethod,
          },
          handover: {
            orderNumber: order.dailyOrderNumber != null ? formatDailyNumber(order.dailyOrderNumber) : String(order._id).slice(-6).toUpperCase(),
            studentName: order.customer?.name || "Customer",
            phone: order.customer?.phone || "",
            items: (order.items || []).map((item) => ({ name: item.name, quantity: item.quantity })),
            total: order.total,
            pickupTime: order.pickupTime || null,
            collectedAt: order.collectedAt || null,
            method: "manual",
          },
        });
      }

      req.flash("success", message);
      return res.redirect("/vendor/orders/pending");
    } catch (error) {
      console.error("Failed to complete order manually:", error);
      const message = "Could not complete this order. Please try again.";
      if (wantsJson) return res.status(500).json({ error: message });
      req.flash("error", message);
      return res.redirect("/vendor/orders/pending");
    }
  },
);

// Per-flow brute-force cap for pickup verification (not global throttling:
// 3-digit daily numbers are enumerable, so attempts are bounded per vendor
// shop + client IP. In-memory; a restart clears the window. Same precedent
// as the registration OTP's own cooldown and caps.
const VERIFY_RATE_LIMIT_MAX = 30;
const VERIFY_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const verifyAttemptBuckets = new Map();
export function __resetVerifyRateLimitForTests() {
  verifyAttemptBuckets.clear();
}
function verifyRateLimit(req, res, next) {
  const key = `${req.vendorShopIdStr || String(req.vendorShopId || "")}:${req.ip}`;
  const now = Date.now();
  let bucket = verifyAttemptBuckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + VERIFY_RATE_LIMIT_WINDOW_MS };
    verifyAttemptBuckets.set(key, bucket);
    if (verifyAttemptBuckets.size > 1000) {
      for (const [k, v] of verifyAttemptBuckets) {
        if (now >= v.resetAt) verifyAttemptBuckets.delete(k);
      }
    }
  }
  bucket.count += 1;
  if (bucket.count > VERIFY_RATE_LIMIT_MAX) {
    if (req.accepts("json")) {
      return res.status(429).json({ error: "Too many attempts. Please wait a minute and try again." });
    }
    req.flash("error", "Too many attempts. Please wait a minute and try again.");
    return res.redirect("/vendor/orders/pending");
  }
  return next();
}

vendorRouter.post(
  "/vendor/verify",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  verifyRateLimit,
  async (req, res) => {
    const raw = String((req.body && req.body.otp) || "").trim();

    // Daily-number path: strictly 3 to 5 digits, scoped to this vendor's
    // shop and today's Asia/Kolkata business date. Six digits always means
    // OTP; anything else is rejected without normalization. An order still
    // ready after midnight keeps its OTP for collection.
    if (/^\d{3,5}$/.test(raw)) {
      const now = new Date();
      const candidate = await Order.findOne({
        shop: req.vendorShopId,
        dailyOrderDate: dailyBusinessDateFor(now),
        dailyOrderNumber: Number(raw),
        status: "ready_for_pickup",
        fulfillmentType: { $ne: "delivery" },
      }).populate("customer", "name email");

      if (!candidate) {
        if (req.accepts("json")) {
          return res.status(404).json({ error: "No order waiting for pickup matches that code." });
        }
        req.flash("error", "No order waiting for pickup matches that code.");
        return res.redirect("/vendor/orders/pending");
      }

      console.log("Completing order via daily number:", {
        orderId: String(candidate._id),
        dailyOrderNumber: candidate.dailyOrderNumber,
        statusBefore: candidate.status,
      });

      // Same atomic single-close as OTP: only one concurrent request moves
      // the order out of ready_for_pickup.
      const order = await completeOrderWithInventory({
        orderId: candidate._id,
        shopId: req.vendorShopId,
        completion: {
          status: "completed",
          collectedAt: candidate.collectedAt || now,
          pickupMethod: "daily_number",
        },
      });

      if (!order) {
        console.warn(
          "[daily-number] order already completed by a concurrent request:",
          String(candidate._id),
        );
        if (req.accepts("json")) {
          return res.status(409).json({ error: "This order was already marked collected." });
        }
        req.flash("error", "This order was already marked collected.");
        return res.redirect("/vendor/orders/pending");
      }

      await order.populate("customer", "name email phone");
      await issueInvoiceBestEffort(order._id);

      if (req.accepts("json")) {
        return res.json({
          success: true,
          message: `Pickup verified for ${order.customer?.name || "customer"}.`,
          handover: {
            orderNumber: order.dailyOrderNumber != null ? formatDailyNumber(order.dailyOrderNumber) : String(order._id).slice(-6).toUpperCase(),
            studentName: order.customer?.name || "Customer",
            phone: order.customer?.phone || "",
            items: (order.items || []).map((i) => ({ name: i.name, quantity: i.quantity })),
            total: order.total,
            pickupTime: order.pickupTime || null,
            collectedAt: order.collectedAt || null,
            method: "daily_number",
          },
        });
      }

      req.flash(
        "success",
        `Pickup verified for ${order.customer?.name || "customer"}.`,
      );
      return res.redirect("/vendor/orders/pending");
    }

    if (!/^\d{6}$/.test(raw)) {
      if (req.accepts("json")) {
        return res.status(400).json({ error: "Enter the 6-digit pickup code or the 3 to 5-digit daily number." });
      }
      req.flash("error", "Enter the 6-digit pickup code or the 3 to 5-digit daily number.");
      return res.redirect("/vendor/orders/pending");
    }
    const otp = raw;

    const now = new Date();
    const candidate = await Order.findOne({
      shop: req.vendorShopId,
      pickupOtp: otp,
      $or: [
        { status: "ready_for_pickup" },
        { status: "out_for_delivery", fulfillmentType: "delivery" },
      ],
    }).populate("customer", "name email");

    if (!candidate) {
      if (req.accepts("json")) {
        return res.status(404).json({ error: "No order waiting for pickup matches that code." });
      }
      req.flash("error", "No order waiting for pickup matches that code.");
      return res.redirect("/vendor/orders/pending");
    }

    console.log("Completing order via OTP:", {
      orderId: String(candidate._id),
      statusBefore: candidate.status,
      collectedAtBefore: candidate.collectedAt || null,
    });

    // Atomic completion: only one concurrent request can move the order out of
    // ready_for_pickup, so the code can never complete an order twice.
    const order = await completeOrderWithInventory({
      orderId: candidate._id,
      shopId: req.vendorShopId,
      completion: {
        status: "completed",
        collectedAt: candidate.collectedAt || now,
        pickupMethod: "otp",
      },
    });

    if (!order) {
      console.warn(
        "[OTP] order already completed by a concurrent request:",
        String(candidate._id),
      );
      if (req.accepts("json")) {
        return res.status(409).json({ error: "This order was already marked collected." });
      }
      req.flash("error", "This order was already marked collected.");
      return res.redirect("/vendor/orders/pending");
    }

    await order.populate("customer", "name email phone");

    console.log("Order completed via OTP:", {
      orderId: String(order._id),
      statusAfter: order.status,
      collectedAtAfter: order.collectedAt || null,
    });

    await issueInvoiceBestEffort(order._id);

    if (req.accepts("json")) {
      return res.json({
        success: true,
        message: `Pickup verified for ${order.customer?.name || "customer"}.`,
        handover: {
          orderNumber: order.dailyOrderNumber != null ? formatDailyNumber(order.dailyOrderNumber) : String(order._id).slice(-6).toUpperCase(),
          studentName: order.customer?.name || "Customer",
          phone: order.customer?.phone || "",
          items: (order.items || []).map((i) => ({ name: i.name, quantity: i.quantity })),
          total: order.total,
          pickupTime: order.pickupTime || null,
          collectedAt: order.collectedAt || null,
          method: "otp",
        },
      });
    }

    req.flash(
      "success",
      `Pickup verified for ${order.customer?.name || "customer"}.`,
    );
    return res.redirect("/vendor/orders/pending");
  },
);

// QR pickup verification. The QR payload is a signed token bound to a single
// order + shop; replay is blocked by the atomic `ready_for_pickup`
// precondition (the same guarantee the OTP flow uses). OTP remains available.
vendorRouter.post(
  "/vendor/verify-qr",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    const raw = String((req.body && req.body.qr) || "").trim();

    // Best-match negotiation: a truthy req.accepts("json") is true for every
    // browser form POST (Accept includes */*), which stranded vendors on a
    // raw JSON page. Compare the best match instead (existing codebase pattern).
    const wantsJson = req.accepts(["json", "html"]) === "json";

    if (!raw) {
      if (wantsJson) return res.status(400).json({ error: "Scan or enter a pickup QR code." });
      req.flash("error", "Scan or enter a pickup QR code.");
      return res.redirect("/vendor/orders/pending");
    }

    // Server-authoritative validation: signature and shop binding. Pickup
    // credentials never expire by time; a completed order rejects the replay
    // below via the `ready_for_pickup` precondition. The verifier accepts
    // both the canonical 4-part format and legacy 5-part tokens minted
    // before the expiry segment was dropped (migration window).
    const verdict = verifyPickupQr(raw, { shopId: req.vendorShopIdStr });
    console.log("[QR] verify format:", raw.trim().split(".").length === 5 ? "v1-legacy-exp" : "v1", {
      ok: verdict.ok,
      reason: verdict.ok ? undefined : verdict.reason,
    });
    if (!verdict.ok) {
      if (verdict.reason === "wrong_shop") {
        if (wantsJson) {
          return res.status(404).json({ error: "This pickup QR code is not for this canteen." });
        }
        req.flash("error", "This pickup QR code is not for this canteen.");
        return res.redirect("/vendor/orders/pending");
      }
      // malformed / forged
      console.warn("[QR] rejected pickup QR:", {
        reason: verdict.reason,
        shop: req.vendorShopIdStr,
      });
      if (wantsJson) return res.status(400).json({ error: "Invalid pickup QR code." });
      req.flash("error", "Invalid pickup QR code.");
      return res.redirect("/vendor/orders/pending");
    }

    // Atomic completion scoped to this vendor's shop. A replayed or already
    // completed QR loses the claim and can never complete an order twice.
    // ponytail: handover built inline; shared helper if a third verify path appears.
    const order = await completeOrderWithInventory({
      orderId: verdict.orderId,
      shopId: req.vendorShopId,
      completion: { status: "completed", collectedAt: new Date(), pickupMethod: "qr" },
    });

    if (!order) {
      const existing = await Order.findOne({
        _id: verdict.orderId,
        shop: req.vendorShopId,
      })
        .select("status")
        .lean();

      if (wantsJson) {
        return res.status(409).json({
          error: existing
            ? "This order was already collected or is not ready for pickup."
            : "Order not found.",
        });
      }
      req.flash(
        "error",
        existing
          ? "This order was already collected or is not ready for pickup."
          : "Order not found.",
      );
      return res.redirect("/vendor/orders/pending");
    }

    await order.populate("customer", "name phone");

    await issueInvoiceBestEffort(order._id);

    if (wantsJson) {
      return res.json({
        success: true,
        message: `Pickup verified for ${order.customer?.name || "customer"}.`,
        handover: {
          orderNumber: order.dailyOrderNumber != null ? formatDailyNumber(order.dailyOrderNumber) : String(order._id).slice(-6).toUpperCase(),
          studentName: order.customer?.name || "Customer",
          phone: order.customer?.phone || "",
          items: (order.items || []).map((i) => ({ name: i.name, quantity: i.quantity })),
          total: order.total,
          pickupTime: order.pickupTime || null,
          collectedAt: order.collectedAt || null,
          method: "qr",
        },
      });
    }

    req.flash(
      "success",
      `Pickup verified for ${order.customer?.name || "customer"}.`,
    );
    return res.redirect("/vendor/orders/pending");
  }
);

vendorRouter.post(
  "/vendor/orders/:id/toggle-parcel",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ error: "Invalid order." });
    }

    const order = await Order.findOne({ _id: id, shop: req.vendorShopId }).lean();
    if (!order) {
      return res.status(404).json({ error: "Order not found." });
    }

    // Parcel type only affects the amount before payment. Once money is
    // captured the stored total must never diverge from what was charged.
    if (order.status !== "pending_payment") {
      return res
        .status(400)
        .json({ error: "Order type can only be changed before payment." });
    }

    const shop = await Shop.findById(order.shop)
      .select("parcelChargeEnabled parcelCharge")
      .lean();
    const targetType = order.orderType === "parcel" ? "dinein" : "parcel";
    const chargePaise = toPaise(computeParcelCharge(shop, targetType)) || 0;

    const totals = computeParcelTotals({
      items: order.items,
      orderType: targetType,
      parcelChargePaise: chargePaise,
      discountPercent: Number(order.discountPercent) || 0,
    });
    if (!totals.ok) {
      return res.status(400).json({ error: "Order contains an invalid item." });
    }

    // Atomic toggle: the current orderType is part of the precondition, so
    // concurrent toggles cannot both apply.
    const updated = await Order.findOneAndUpdate(
      {
        _id: id,
        shop: req.vendorShopId,
        status: "pending_payment",
        orderType: order.orderType,
      },
      {
        $set: {
          orderType: targetType,
          parcelCharge: fromPaise(totals.parcelChargePaise),
          total: fromPaise(totals.totalPaise),
        },
      },
      { new: true },
    ).lean();

    if (!updated) {
      return res.status(409).json({ error: "Order changed. Please retry." });
    }

    return res.json({
      success: true,
      orderType: updated.orderType,
      parcelCharge: updated.parcelCharge,
      total: updated.total,
    });
  },
);

vendorRouter.get(
  "/vendor/orders/:id/adjust",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      req.flash("error", "Invalid order.");
      return res.redirect("/vendor/orders/pending");
    }

    const order = await Order.findById(id)
      .populate("customer", "name email")
      .lean();

    if (
      !order ||
      String(order.shop?._id || order.shop) !== req.vendorShopIdStr
    ) {
      req.flash("error", "Order not found.");
      return res.redirect("/vendor/orders/pending");
    }

    if (!["paid", "accepted"].includes(order.status)) {
      req.flash("error", "Only paid or accepted orders can be adjusted.");
      return res.redirect("/vendor/orders/pending");
    }

    return res.render("vendor/adjust-order", {
      pageTitle: `Adjust Order #${String(order._id).slice(-6).toUpperCase()}`,
      order,
    });
  },
);

vendorRouter.post(
  "/vendor/orders/:id/adjust",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      req.flash("error", "Invalid order.");
      return res.redirect("/vendor/orders/pending");
    }

    const adjustmentReason = String(req.body.adjustmentReason || "").trim();
    if (!adjustmentReason) {
      req.flash("error", "Please select a reason for the adjustment.");
      return res.redirect(`/vendor/orders/${id}/adjust`);
    }

    try {
      const shop = await Shop.findById(req.vendorShopId)
        .select("paymentGateway paymentConfigured paymentSettings")
        .lean();

      const gateway = shop?.paymentGateway || "razorpay";

      const refundFn = async (order, refundPaise) => {
        if (gateway === "razorpay") {
          if (!order.razorpayPaymentId) {
            throw new Error("Invalid payment ID for partial refund.");
          }
          const refund = await partialRefundViaRazorpay(order, shop, refundPaise);
          console.log("Razorpay partial refund successful:", refund.id);
          return refund;
        }
        if (gateway === "phonepe") {
          if (!order.transactionId || !order.gatewayTxnId) {
            throw new Error("Invalid payment ID for partial refund.");
          }
          const result = await partialRefundViaPhonePe(order, shop, refundPaise);
          console.log("PhonePe partial refund response:", result?.code || result);
          return result;
        }
        throw new Error("Refunds not supported for this payment method.");
      };

      const result = await adjustOrderPaid({
        orderId: id,
        shopId: req.vendorShopId,
        keepRaw: req.body.keep_items,
        adjustmentReason,
        adjustedBy: req.user._id,
        refundFn,
      });

      if (!result.ok) {
        const backToForm = [
          "all_removed",
          "none_removed",
          "invalid_index",
          "out_of_range",
          "invalid_item",
          "would_exceed_charged",
          "invalid_charged_amount",
        ].includes(result.reason);

        if (result.reason === "refund_failed") {
          console.error(
            "Partial refund error:",
            result.error?.message || result.error,
          );
        }

        const messages = {
          not_found: "Order not found.",
          invalid_status: "Only paid or accepted orders can be adjusted.",
          all_removed: "All items would be removed. Use Cancel Order instead.",
          none_removed: "No items were removed. No adjustment needed.",
          invalid_index: "The adjustment selection was invalid.",
          out_of_range: "The adjustment selection was invalid.",
          invalid_item: "The order contains an invalid item.",
          inventory_restore_failed: "The order was updated, but deducted stock could not be restored. Please contact support.",
          would_exceed_charged:
            "This adjustment would increase the amount owed. Please contact support.",
          conflict: "This order was already adjusted.",
          invalid_charged_amount:
            "Order has no chargeable amount. Please reconcile manually.",
          refund_failed:
            "Order adjusted but refund could not be processed automatically. Please process manually from the payment dashboard.",
        };

        req.flash(
          "error",
          messages[result.reason] || "Could not adjust this order.",
        );
        return res.redirect(
          backToForm ? `/vendor/orders/${id}/adjust` : "/vendor/orders/pending",
        );
      }

      const refundRupees = (result.refundPaise / 100).toFixed(2);
      req.flash(
        "success",
        `Order adjusted. Refund of ₹${refundRupees} processed.`,
      );
      return res.redirect("/vendor/orders/pending");
    } catch (err) {
      console.error("ADJUST ERROR:", err);
      req.flash("error", "Could not adjust this order. Please try again.");
      return res.redirect(`/vendor/orders/${id}/adjust`);
    }
  },
);

vendorRouter.get(
  "/vendor/orders/completed",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    const match = {
      shop: req.vendorShopId,
      $or: [
        { status: "completed" },
        { status: "cancelled", cancellationActor: "vendor" },
      ],
    };
    const requestedPage = parsePage(req.query.page);
    const initialSkip = (requestedPage - 1) * PAGE_SIZE;
    const [total, completedTotal, cancelledTotal, initialOrders] = await Promise.all([
      Order.countDocuments(match),
      Order.countDocuments({ shop: req.vendorShopId, status: "completed" }),
      Order.countDocuments({
        shop: req.vendorShopId,
        status: "cancelled",
        cancellationActor: "vendor",
      }),
      Order.find(match)
        .sort({ createdAt: -1, _id: -1 })
        .skip(initialSkip)
        .limit(PAGE_SIZE)
        .populate("customer", "name phone")
        .lean(),
    ]);
    const pagination = buildPagination(
      total,
      requestedPage,
      req.query,
      "/vendor/orders/completed",
    );
    const orders =
      pagination.page === requestedPage
        ? initialOrders
        : await Order.find(match)
            .sort({ createdAt: -1, _id: -1 })
            .skip(pagination.skip)
            .limit(pagination.pageSize)
            .populate("customer", "name phone")
            .lean();

    // Attach render-only student contact data; nothing is written back.
    const cards = orders.map((order) => ({
      ...order,
      studentName: order.customer?.name || "Student",
      studentContact: formatContactPhone(order.customer?.phone),
    }));

    const counts = {
      total,
      completed: completedTotal,
      cancelled: cancelledTotal,
    };

    return res.render("vendor/completed-orders", {
      pageTitle: "Completed & Cancelled Orders",
      orders: cards,
      counts,
      pagination,
    });
  },
);

vendorRouter.get(
  "/vendor/orders/:id",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      req.flash("error", "Order not found.");
      return res.redirect("/vendor/orders/pending");
    }

    const order = await Order.findById(id)
      .populate("customer", "name email phone")
      .populate("shop", "name slug")
      .lean();

    if (
      !order ||
      String(order.shop?._id || order.shop) !== req.vendorShopIdStr
    ) {
      req.flash("error", "Order not found.");
      return res.redirect("/vendor/orders/pending");
    }

    const referrer = req.get("Referrer");
    let backHref = "/vendor/orders/pending";
    if (referrer) {
      try {
        const referrerUrl = new URL(referrer);
        if (referrerUrl.host === req.get("host")) {
          backHref = `${referrerUrl.pathname}${referrerUrl.search}`;
        }
      } catch {
        if (referrer.startsWith("/")) {
          backHref = referrer;
        }
      }
    }

    return res.render("vendor/order-details", {
      pageTitle: `Order #${String(order._id).slice(-6).toUpperCase()}`,
      order,
      studentContact: formatContactPhone(order.customer?.phone),
      backHref,
    });
  },
);

vendorRouter.get(
  "/vendor/payment/settings",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    try {
      const shop = await Shop.findById(req.vendorShopId).lean();
      if (!shop) {
        req.flash("error", "Shop not found.");
        return res.redirect("/vendor/menu");
      }

      return res.render("vendor/payment-settings", {
        pageTitle: "Payment Settings",
        shop,
      });
    } catch (err) {
      console.error("Error fetching payment settings:", err);
      req.flash("error", "Failed to load payment settings.");
      return res.redirect("/vendor/menu");
    }
  },
);

vendorRouter.post(
  "/vendor/payment/settings",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  async (req, res) => {
    try {
      const {
        paymentGateway,
        razorpayKeyId,
        razorpayKeySecret,
        razorpayWebhookSecret,
        easebuzzMerchantKey,
        easebuzzSalt,
        easebuzzEnv,
        phonepeClientId,
        phonepeClientSecret,
        phonepeClientVersion,
        phonepeEnv,
      } = req.body;

      const shop = await Shop.findById(req.vendorShopId);
      if (!shop) {
        req.flash("error", "Shop not found.");
        return res.redirect("/vendor/payment/settings");
      }

      if (paymentGateway !== undefined) {
        if (
          !["razorpay", "easebuzz", "phonepe", "paytm", "bharatpe"].includes(
            paymentGateway,
          )
        ) {
          req.flash("error", "Invalid payment gateway.");
          return res.redirect("/vendor/payment/settings");
        }
        shop.paymentGateway = paymentGateway;
      }

      const keyId = String(razorpayKeyId || "").trim();
      if (keyId) {
        shop.paymentSettings.razorpay.keyId = keyId;
      }

      if (razorpayKeySecret !== undefined && String(razorpayKeySecret).trim()) {
        shop.paymentSettings.razorpay.keySecret =
          String(razorpayKeySecret).trim();
      }

      if (
        razorpayWebhookSecret !== undefined &&
        String(razorpayWebhookSecret).trim()
      ) {
        shop.paymentSettings.razorpay.webhookSecret =
          String(razorpayWebhookSecret).trim();
      }

      const merchantKey = String(easebuzzMerchantKey || "").trim();
      if (merchantKey) {
        shop.paymentSettings.easebuzz.merchantKey = merchantKey;
      }
      if (easebuzzSalt !== undefined && String(easebuzzSalt).trim()) {
        shop.paymentSettings.easebuzz.salt = String(easebuzzSalt).trim();
      }
      if (easebuzzEnv !== undefined && ["test", "prod"].includes(easebuzzEnv)) {
        shop.paymentSettings.easebuzz.env = easebuzzEnv;
      }

      const ppClientId = String(phonepeClientId || "").trim();
      if (ppClientId) {
        shop.paymentSettings.phonepe.clientId = ppClientId;
      }
      if (
        phonepeClientSecret !== undefined &&
        String(phonepeClientSecret).trim()
      ) {
        shop.paymentSettings.phonepe.clientSecret =
          String(phonepeClientSecret).trim();
      }
      if (
        phonepeClientVersion !== undefined &&
        String(phonepeClientVersion).trim()
      ) {
        shop.paymentSettings.phonepe.clientVersion =
          String(phonepeClientVersion).trim();
      }
      if (phonepeEnv !== undefined && ["UAT", "PROD"].includes(phonepeEnv)) {
        shop.paymentSettings.phonepe.env = phonepeEnv;
      }

      shop.paymentConfigured = isGatewayConfigured(shop);

      await shop.save();

      req.flash("success", "Payment settings saved successfully.");
      return res.redirect("/vendor/payment/settings");
    } catch (err) {
      console.error("Error updating payment settings:", err);
      req.flash("error", "Failed to save payment settings.");
      return res.redirect("/vendor/payment/settings");
    }
  },
);
