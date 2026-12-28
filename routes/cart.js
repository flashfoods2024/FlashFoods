import express from "express";
import mongoose from "mongoose";
import { MenuItem } from "../models/MenuItem.js";
import { Shop } from "../models/Shop.js";
import { requireDb } from "../middleware/requireDb.js";
import { requireAuth, requireStudent } from "../middleware/auth.js";
import { computeParcelCharge } from "../utils/pricing.js";
import { isShopAvailable } from "../utils/shop-hours.js";
import { getDeliveryWindowSummary } from "../utils/delivery.js";
import { getSlotAvailability, filterPickupSlotsByCategoryWindows } from "../utils/pickup-slots.js";
import {
  effectiveOrderPrepTimeMinutes,
  globalPrepTimeMinutes,
} from "../utils/prep-time.js";
import { getShopDiscount, computeDiscountPaise } from "../utils/discount.js";
import { toPaise, fromPaise } from "../utils/money.js";
import { decorateMenuItem, isMenuItemOrderable } from "../utils/inventory.js";

export const cartRouter = express.Router();

function parseCartQuantity(value) {
  const raw = value === undefined || value === null ? "" : String(value).trim();
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function getCart(req) {
  if (!req.session.cart || typeof req.session.cart !== "object") {
    req.session.cart = { shopId: null, items: [] };
  }
  if (!Array.isArray(req.session.cart.items)) req.session.cart.items = [];
  return req.session.cart;
}

// Only allow same-origin, path-only redirect destinations. A fully
// attacker-controlled value ("https://evil.com" or the protocol-relative
// "//evil.com") would otherwise ship an authenticated student — and their
// session cookie in the request — to an off-domain page.
function safeRedirect(value, fallback) {
  if (!value || typeof value !== "string") return fallback;
  if (!value.startsWith("/") || value.startsWith("//")) return fallback;
  return value;
}

// Authoritative cart state in integer paise. Both the rendered cart and the
// quantity-stepper JSON response use this, so the browser can never drift from
// the server's notion of price, stock or totals.
async function computeCartState(cart) {
  const shop = cart.shopId ? await Shop.findById(cart.shopId).lean() : null;
  const ids = cart.items.map((l) => l.menuItemId).filter(Boolean);
  const items = ids.length
    ? await MenuItem.find({ _id: { $in: ids }, shop: cart.shopId }).lean()
    : [];
  const byId = new Map(items.map((m) => [String(m._id), m]));
  const categoryTimings = shop?.categoryTimings || [];
  const now = new Date();

  const lines = cart.items
    .map((line) => {
      const m = byId.get(String(line.menuItemId));
      if (!m) return null;
      const decorated = decorateMenuItem(m, { categoryTimings, now });
      const variantId = line.variantId != null ? line.variantId : null;
      const variants = decorated.variants || [];
      const variantMissing = variants.length > 1 && variantId == null;
      const variantPrice =
        variantId != null && variants[variantId] ? variants[variantId].price : null;
      const unitPrice =
        variantId != null && variants[variantId] ? variants[variantId].price : decorated.price;
      const unitPaise = variantMissing ? null : toPaise(unitPrice);
      const quantity = Number(line.quantity) || 0;
      return {
        menuItemId: String(decorated._id),
        name: decorated.name,
        category: decorated.category,
        price: decorated.price,
        quantity,
        available: decorated.available,
        categoryClosed: decorated.categoryClosed === true,
        categoryPickupWindow: decorated.categoryPickupWindow || null,
        outOfStock: decorated.outOfStock,
        prepTimeMinutes: decorated.prepTimeMinutes,
        inventoryEnabled: decorated.inventory.enabled,
        sellableQuantity: decorated.inventory.quantity,
        variants,
        variantId,
        variantName: line.variantName || null,
        variantPrice,
        variantMissing,
        unitPaise,
        lineSubtotalPaise: unitPaise == null ? null : unitPaise * quantity,
        maxQuantity: decorated.inventory.enabled
          ? Math.min(99, Math.max(0, Number(decorated.inventory.quantity) || 0))
          : 99,
      };
    })
    .filter(Boolean);

  let subtotalPaise = 0;
  let allVariantsSelected = true;
  for (const l of lines) {
    if (l.variantMissing) allVariantsSelected = false;
    if (l.lineSubtotalPaise != null) subtotalPaise += l.lineSubtotalPaise;
  }
  const discount = getShopDiscount(shop);
  const discountPaise = computeDiscountPaise(subtotalPaise, discount.percent);
  const parcelCharge = computeParcelCharge(shop, "parcel");
  const parcelChargePaise = toPaise(parcelCharge) || 0;
  const cartOrderable = lines.every(
    (line) =>
      line.available &&
      (!line.inventoryEnabled || Number(line.quantity) <= Number(line.sellableQuantity)),
  );

  return {
    shop,
    lines,
    subtotalPaise,
    discount,
    discountPaise,
    parcelCharge,
    parcelChargePaise,
    totalPaise: subtotalPaise - discountPaise + parcelChargePaise,
    allVariantsSelected,
    cartOrderable,
  };
}

// Slots are filtered by every timed category present in the cart. A conflict
// (non-overlapping windows) or an empty in-window slot list blocks checkout.
async function computeCartPickupState(shop, lines, prepMinutes, now = new Date()) {
  if (!shop) {
    return {
      slotAvailability: { enabled: false, slots: [] },
      pickupBlocked: false,
      pickupNotice: "",
    };
  }
  const raw = await getSlotAvailability(shop, now, prepMinutes);
  if (!raw.enabled) {
    return { slotAvailability: raw, pickupBlocked: false, pickupNotice: "" };
  }
  const categories = lines.map((line) => line.category).filter(Boolean);
  const filtered = filterPickupSlotsByCategoryWindows(
    raw.slots,
    shop.categoryTimings || [],
    categories,
  );
  return {
    slotAvailability: { ...raw, slots: filtered.slots },
    pickupBlocked: filtered.conflict || Boolean(filtered.message),
    pickupNotice: filtered.message || "",
  };
}

cartRouter.get(
  "/cart",
  requireDb,
  requireAuth,
  requireStudent,
  async (req, res) => {
    const cart = getCart(req);
    let shop = null;
    let state = await computeCartState(cart);

    if (cart.shopId && cart.items.length) {
      shop = state.shop;
      if (!shop || shop.isActive === false) {
        req.session.cart = { shopId: null, items: [] };
        req.flash("error", "That canteen is no longer available.");
        return res.redirect("/shops");
      }
    }

    const {
      lines,
      subtotalPaise,
      discount,
      discountPaise,
      parcelCharge,
      parcelChargePaise,
      allVariantsSelected,
      cartOrderable,
    } = state;
    const subtotal = fromPaise(subtotalPaise);

    let razorpayKeyId = "";
    if (shop?.paymentGateway === "razorpay") {
      razorpayKeyId =
        shop.paymentSettings?.razorpay?.keyId ||
        process.env.RAZORPAY_KEY_ID ||
        "";
    }

    // The slot lattice starts at this order's effective preparation time: the
    // MAX of (item prep ?? shop global prep), computed from DB-backed lines.
    const effectivePrepMinutes = effectiveOrderPrepTimeMinutes(
      lines,
      globalPrepTimeMinutes(shop),
    );
    const now = new Date();
    const { slotAvailability, pickupBlocked, pickupNotice } = await computeCartPickupState(
      shop,
      lines,
      effectivePrepMinutes,
      now,
    );
    const deliveryEnabled = shop?.deliveryEnabled === true;
    const deliveryWindow = getDeliveryWindowSummary(shop, now);
    const deliveryAvailable = deliveryEnabled && deliveryWindow.active;
    const shopAvailable = shop ? isShopAvailable(shop, now) : true;

    return res.render("cart/index", {
      pageTitle: "Cart",
      shop,
      shopAvailable,
      lines,
      subtotal,
      parcelCharge,
      subtotalPaise,
      discountPaise,
      parcelChargePaise,
      totalParcel: fromPaise(subtotalPaise - discountPaise + parcelChargePaise),
      discountPercent: discount.enabled ? discount.percent : 0,
      discountAmount: fromPaise(discountPaise),
      allVariantsSelected,
      cartOrderable,
      razorpayKeyId,
      slotAvailability,
      pickupBlocked,
      pickupNotice,
      effectivePrepMinutes,
      deliveryEnabled,
      deliveryAvailable,
      deliveryWindow,
      deliveryFeePaise: Math.max(0, Math.round(Number(shop?.deliveryFeePaise) || 0)),
    });
  },
);

cartRouter.post(
  "/cart/add",
  requireDb,
  requireAuth,
  requireStudent,
  async (req, res) => {
    const { menuItemId, quantity, redirect } = req.body || {};
    const parsedQuantity = parseCartQuantity(quantity);
    if (parsedQuantity === null || parsedQuantity < 1 || parsedQuantity > 99) {
      req.flash("error", "Quantity must be a whole number from 1 to 99.");
      return res.redirect(safeRedirect(redirect, "/shops"));
    }
    const qty = parsedQuantity;

    if (!menuItemId || !mongoose.isValidObjectId(String(menuItemId))) {
      req.flash("error", "Invalid item.");
      return res.redirect(safeRedirect(redirect, "/shops"));
    }

    const storedItem = await MenuItem.findById(menuItemId).lean();
    // The shop is loaded first so the category time windows can be applied
    // before the orderability check below.
    const shop = storedItem ? await Shop.findById(storedItem.shop).lean() : null;
    const item = decorateMenuItem(storedItem, {
      categoryTimings: shop?.categoryTimings || [],
      now: new Date(),
    });
    const wantsJson = String(req.get("accept") || "").includes("application/json");
    if (!item) {
      req.flash("error", "That item is not available.");
      return res.redirect(safeRedirect(redirect, "/shops"));
    }
    if (!isShopAvailable(shop)) {
      const error = "This shop is currently closed.";
      if (wantsJson) return res.status(403).json({ error });
      req.flash("error", error);
      return res.status(403).type("text/plain").send(error);
    }
    if (item.categoryClosed) {
      const error = `${item.name} is available again tomorrow. Pickup only ${item.categoryWindow.label}.`;
      if (wantsJson) return res.status(403).json({ error });
      req.flash("error", error);
      return res.redirect(safeRedirect(redirect, "/shops"));
    }
    if (!isMenuItemOrderable(item)) {
      req.flash("error", "That item is not available.");
      return res.redirect(safeRedirect(redirect, "/shops"));
    }

    const shopIdStr = String(item.shop);

    const cart = getCart(req);

    if (cart.shopId && String(cart.shopId) !== shopIdStr && cart.items.length) {
      req.flash(
        "error",
        "Your cart has items from another canteen. Clear the cart first.",
      );
      return res.redirect(shop ? `/shops/${shop.slug}` : "/shops");
    }

    cart.shopId = shopIdStr;

    // Determine variant info
    const variants = item.variants || [];
    var variantId = null;
    var variantName = null;

    if (variants.length === 0) {
      // No variants — treat as single default variant
      variantId = 0;
      variantName = "Regular";
    } else if (variants.length === 1) {
      // Single variant — auto-select it
      variantId = 0;
      variantName = variants[0].label;
    }
    // Multiple variants — stay null, user selects in cart

    const existing = cart.items.find(
      (l) => String(l.menuItemId) === String(menuItemId),
    );
    const currentQuantity = existing ? (parseCartQuantity(existing.quantity) ?? 0) : 0;
    if (currentQuantity + qty > 99) {
      req.flash("error", "A cart line cannot contain more than 99 items.");
      return res.redirect(shop ? `/shops/${shop.slug}` : "/shops");
    }
    if (
      item.inventory.enabled &&
      currentQuantity + qty > Number(item.inventory.quantity)
    ) {
      req.flash(
        "error",
        `Only ${Number(item.inventory.quantity)} ${item.name} item(s) remain available.`,
      );
      return res.redirect(shop ? `/shops/${shop.slug}` : "/shops");
    }
    if (existing) {
      existing.quantity = Math.min(99, currentQuantity + qty);
      if (existing.variantId == null) {
        // preserve null; if a variant was selected later, keep it
      }
    } else {
      cart.items.push({
        menuItemId: String(menuItemId),
        quantity: qty,
        variantId: variantId,
        variantName: variantName,
      });
    }

    req.flash("success", "Added to cart.");
    const dest = safeRedirect(redirect, shop ? `/shops/${shop.slug}` : "/shops");
    return res.redirect(dest);
  },
);

cartRouter.post(
  "/cart/variant",
  requireDb,
  requireAuth,
  requireStudent,
  async (req, res) => {
    const { menuItemId, variantId } = req.body || {};
    const cart = getCart(req);

    if (!menuItemId) {
      return res.status(400).json({ error: "Missing menuItemId" });
    }

    const line = cart.items.find(
      (l) => String(l.menuItemId) === String(menuItemId),
    );
    if (!line) {
      return res.status(404).json({ error: "Item not found in cart" });
    }

    // Look up current variant names
    const item = await MenuItem.findOne({ _id: menuItemId, shop: cart.shopId }).lean();
    if (!item) {
      return res.status(404).json({ error: "Menu item not found" });
    }

    const variants = item.variants || [];
    var vi = variantId != null ? Number(variantId) : null;

    if (vi != null && variants[vi]) {
      line.variantId = vi;
      line.variantName = variants[vi].label;
    } else {
      line.variantId = null;
      line.variantName = null;
    }

    // Recalculate total
    const ids = cart.items.map((l) => l.menuItemId);
    const menuItems = await MenuItem.find({ _id: { $in: ids }, shop: cart.shopId }).lean();
    const byId = new Map(menuItems.map((m) => [String(m._id), m]));

    var allVariantsSelected = true;
    var subtotalPaise = 0;
    cart.items.forEach(function(li) {
      var m = byId.get(String(li.menuItemId));
      if (!m) return;
      var lvi = li.variantId != null ? li.variantId : null;
      if (lvi == null && (m.variants || []).length > 1) {
        allVariantsSelected = false;
        return;
      }
      var price = m.price;
      if (lvi != null && m.variants && m.variants[lvi]) {
        price = m.variants[lvi].price;
      }
      const unitPaise = toPaise(price);
      if (unitPaise !== null) subtotalPaise += unitPaise * (li.quantity || 1);
    });
    const subtotal = fromPaise(subtotalPaise);

    const shop = cart.shopId
      ? await Shop.findById(cart.shopId)
          .select("parcelChargeEnabled parcelCharge discount")
          .lean()
      : null;
    const parcelCharge = computeParcelCharge(shop, "parcel");
    const parcelChargePaise = toPaise(parcelCharge) || 0;
    const discount = getShopDiscount(shop);
    const discountPaise = computeDiscountPaise(subtotalPaise, discount.percent);

    return res.json({
      success: true,
      variantName: line.variantName,
      variantPrice: vi != null && variants[vi] ? variants[vi].price : null,
      subtotal: subtotal,
      parcelCharge: parcelCharge,
      discountPercent: discount.enabled ? discount.percent : 0,
      discountAmount: fromPaise(discountPaise),
      totalParcel: fromPaise(subtotalPaise - discountPaise + parcelChargePaise),
      allVariantsSelected: allVariantsSelected,
    });
  },
);

cartRouter.post(
  "/cart/line",
  requireDb,
  requireAuth,
  requireStudent,
  async (req, res) => {
    const { menuItemId, quantity } = req.body || {};
    const cart = getCart(req);
    const wantsJson =
      String(req.get("Accept") || "").includes("application/json") ||
      req.get("X-Requested-With") === "XMLHttpRequest";

    const reply = async (status, error) => {
      if (!wantsJson) {
        if (error) req.flash("error", error);
        else req.flash("success", "Cart updated.");
        return res.redirect("/cart");
      }
      const state = cart.shopId
        ? await computeCartState(cart)
        : {
            lines: [],
            subtotalPaise: 0,
            discount: { enabled: false, percent: 0 },
            discountPaise: 0,
            parcelCharge: 0,
            parcelChargePaise: 0,
            totalPaise: 0,
            allVariantsSelected: true,
            cartOrderable: true,
          };
      const id = String(menuItemId || "");
      let pickupBlocked = false;
      let pickupNotice = "";
      if (cart.shopId && state.shop) {
        const prepMinutes = effectiveOrderPrepTimeMinutes(
          state.lines,
          globalPrepTimeMinutes(state.shop),
        );
        const pickup = await computeCartPickupState(
          state.shop,
          state.lines,
          prepMinutes,
        );
        pickupBlocked = pickup.pickupBlocked;
        pickupNotice = pickup.pickupNotice;
      }
      return res.status(status).json({
        success: !error,
        ...(error ? { error } : {}),
        menuItemId: id,
        removed: !state.lines.some((l) => l.menuItemId === id),
        empty: cart.items.length === 0,
        line: state.lines.find((l) => l.menuItemId === id) || null,
        lines: state.lines,
        subtotalPaise: state.subtotalPaise,
        discountPercent: state.discount.enabled ? state.discount.percent : 0,
        discountPaise: state.discountPaise,
        parcelChargePaise: state.parcelChargePaise,
        totalPaise: state.totalPaise,
        allVariantsSelected: state.allVariantsSelected,
        cartOrderable: state.cartOrderable,
        pickupBlocked,
        pickupNotice,
      });
    };

    const qty = parseCartQuantity(quantity);
    if (qty === null || qty > 99) {
      return reply(400, "Quantity must be a whole number from 0 to 99.");
    }

    const line = cart.items.find(
      (l) => String(l.menuItemId) === String(menuItemId),
    );
    if (line) {
      if (qty <= 0) {
        cart.items = cart.items.filter(
          (l) => String(l.menuItemId) !== String(menuItemId),
        );
      } else {
        const shop = cart.shopId ? await Shop.findById(cart.shopId).lean() : null;
        const item = decorateMenuItem(
          mongoose.isValidObjectId(String(menuItemId))
            ? await MenuItem.findOne({ _id: menuItemId, shop: cart.shopId }).lean()
            : null,
          { categoryTimings: shop?.categoryTimings || [], now: new Date() },
        );
        if (!item || !isMenuItemOrderable(item)) {
          return reply(409, "That item is no longer available.");
        }
        if (item.inventory.enabled && qty > Number(item.inventory.quantity)) {
          return reply(409, `Only ${Number(item.inventory.quantity)} item(s) remain available.`);
        }
        line.quantity = qty;
      }
    }
    if (!cart.items.length) cart.shopId = null;
    return reply(200);
  },
);

cartRouter.post(
  "/cart/clear",
  requireDb,
  requireAuth,
  requireStudent,
  (req, res) => {
    req.session.cart = { shopId: null, items: [] };
    req.flash("success", "Cart cleared.");
    return res.redirect("/cart");
  },
);
