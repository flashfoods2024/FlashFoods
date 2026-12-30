import express from "express";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";

import { Order } from "../models/Order.js";
import { User } from "../models/User.js";
import { Shop } from "../models/Shop.js";
import { MenuItem } from "../models/MenuItem.js";
import { Promotion } from "../models/Promotion.js";
import { PromotionClick } from "../models/PromotionClick.js";
import { requireDb } from "../middleware/requireDb.js";
import { requireAuth, requireAdmin, resolveAdminVendorShop } from "../middleware/auth.js";
import {
  handleShopImageUpload,
  handleAdminMenuImageUpload,
  handlePromotionImageUpload,
} from "../middleware/upload.js";
import { destroyCloudinaryImage } from "../config/cloudinary.js";
import {
  describePromotionWindow,
  formatIstDateTimeInput,
  isPromotionLive,
  normalizePromotionInput,
} from "../utils/promotions.js";
import { uploadImportFile } from "../menu-import/upload.js";
import { stageImport, markProcessing, markError, discardImport } from "../menu-import/importer.js";
import {
  beginImportClaim,
  endImportClaim,
  getSession,
  markImportItemImported,
  updateSession,
} from "../menu-import/store.js";
import { extractMenu } from "../menu-import/vision.js";
import { isGatewayConfigured } from "./vendor.js";
import { computeParcelCharge } from "../utils/pricing.js";
import { toPaise, fromPaise } from "../utils/money.js";
import { FOOD_TYPE_OPTIONS, parseFoodType } from "../utils/food-type.js";
import { computeParcelTotals } from "../utils/order-math.js";
import { validateOperatingHours } from "../utils/shop-hours.js";
import { buildPagination, parsePage, PAGE_SIZE } from "../utils/pagination.js";
import { validatePickupSlotSettings } from "../utils/pickup-slots.js";
import { validateDiscountSettings } from "../utils/discount.js";
import { parseShopLocation } from "../utils/shop-location.js";
import {
  emitMenuAvailability,
  emitMenuItemDeleted,
  emitMenuReset,
  emitShopStatus,
} from "../socket/index.js";
import { recordShopAvailability } from "../utils/shop-availability.js";
import { menuMutationLock, resetVendorMenu, withMenuMutationLock } from "../utils/menu-reset.js";
import {
  applyEffectiveAvailability,
  decorateMenuItem,
  getManualAvailability,
  InventoryError,
  serializeMenuItem,
  updateMenuItemInventory,
} from "../utils/inventory.js";
import {
  formatOrderStatus,
  normalizeQuery,
  paymentReference,
  paymentStatusLabel,
  startOfIstDay,
  startOfIstMonth,
  startOfIstWeek,
} from "../utils/admin.js";

export const adminRouter = express.Router();

adminRouter.use(requireDb, requireAuth, requireAdmin);

function toHexId(value) {
  return value ? String(value) : "";
}

function orderNumber(order) {
  return toHexId(order?._id).slice(-6).toUpperCase();
}

function safeSlug(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function escapeRegExp(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function wantsJson(req) {
  return req.accepts(["json", "html"]) === "json";
}

function menuResetPath(req) {
  return `/admin/vendors/${req.params.vendorId}/menu`;
}

function sendMenuResetResult(req, res, { status = 200, ok, message, details } = {}) {
  if (wantsJson(req)) {
    return res.status(status).json({
      ok: Boolean(ok),
      ...(message ? { message } : {}),
      ...(!ok && message ? { error: message } : {}),
      ...(details ? { details } : {}),
    });
  }

  req.flash(ok ? "success" : "error", message);
  return res.redirect(menuResetPath(req));
}

function validateMenuResetVendorId(req, res, next) {
  if (mongoose.isValidObjectId(req.params.vendorId)) return next();
  return sendMenuResetResult(req, res, {
    status: 400,
    ok: false,
    message: "Invalid vendor id.",
  });
}

function formatMoney(value) {
  return `₹${Number(value || 0).toFixed(2)}`;
}

async function syncVendorShopLink({ vendorId = null, shopId = null }) {
  const vendor =
    vendorId && mongoose.isValidObjectId(vendorId)
      ? await User.findById(vendorId)
      : null;
  const shop =
    shopId && mongoose.isValidObjectId(shopId)
      ? await Shop.findById(shopId)
      : null;

  if (vendor && vendor.role !== "vendor") {
    throw new Error("Selected user is not a vendor.");
  }

  const currentVendorShopId = vendor?.shop ? toHexId(vendor.shop) : null;
  const currentShopVendorId = shop?.vendor ? toHexId(shop.vendor) : null;

  if (
    vendor &&
    currentVendorShopId &&
    currentVendorShopId !== toHexId(shop?._id)
  ) {
    const previousShop = await Shop.findById(currentVendorShopId);
    if (previousShop && toHexId(previousShop.vendor) === toHexId(vendor._id)) {
      previousShop.vendor = null;
      await previousShop.save();
    }
  }

  if (
    shop &&
    currentShopVendorId &&
    currentShopVendorId !== toHexId(vendor?._id)
  ) {
    const previousVendor = await User.findById(currentShopVendorId);
    if (previousVendor && toHexId(previousVendor.shop) === toHexId(shop._id)) {
      previousVendor.shop = null;
      await previousVendor.save();
    }
  }

  if (vendor) {
    vendor.shop = shop ? shop._id : null;
    await vendor.save();
  }

  if (shop) {
    shop.vendor = vendor ? vendor._id : null;
    await shop.save();
  }
}

// ---------------------------------------------------------------------------
// Admin shop settings partial updates (JSON autosave)
// ---------------------------------------------------------------------------

function adminHasField(body, key) {
  return Boolean(body) && Object.prototype.hasOwnProperty.call(body, key);
}

function adminParseBoolean(value) {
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

async function prepareAdminShopPartial(shop, body) {
  const saved = {};
  let availabilityChanged = false;
  let matched = false;

  if (adminHasField(body, "name")) {
    matched = true;
    const name = normalizeQuery(body.name);
    if (!name) {
      return { ok: false, error: "Shop name is required.", field: "name" };
    }
    shop.name = name;
    saved.name = name;
  }

  if (adminHasField(body, "slug")) {
    matched = true;
    const slug = safeSlug(body.slug);
    if (!slug) {
      return { ok: false, error: "Shop slug is required.", field: "slug" };
    }
    const conflict = await Shop.findOne({ slug, _id: { $ne: shop._id } });
    if (conflict) {
      return { ok: false, error: "That slug already exists.", field: "slug" };
    }
    shop.slug = slug;
    saved.slug = slug;
  }

  if (adminHasField(body, "description")) {
    matched = true;
    const description = normalizeQuery(body.description);
    shop.description = description;
    saved.description = description;
  }

  if (adminHasField(body, "isOpen")) {
    matched = true;
    const raw = body.isOpen;
    let value;
    if (raw === true || raw === "true" || raw === "open") value = true;
    else if (raw === false || raw === "false" || raw === "closed") value = false;
    else {
      return { ok: false, error: "Invalid shop status.", field: "isOpen" };
    }
    shop.isOpen = value;
    saved.isOpen = value ? "open" : "closed";
    availabilityChanged = true;
  }

  if (adminHasField(body, "openingTime") || adminHasField(body, "closingTime")) {
    matched = true;
    const hasOpen = adminHasField(body, "openingTime");
    const hasClose = adminHasField(body, "closingTime");
    const result = validateOperatingHours(
      hasOpen ? body.openingTime : shop.openingTime || "",
      hasClose ? body.closingTime : shop.closingTime || "",
    );
    if (!result.ok) {
      return {
        ok: false,
        error: result.error,
        field: hasOpen ? "openingTime" : "closingTime",
      };
    }
    if (hasOpen) {
      shop.openingTime = result.openingTime;
      saved.openingTime = result.openingTime;
    }
    if (hasClose) {
      shop.closingTime = result.closingTime;
      saved.closingTime = result.closingTime;
    }
    availabilityChanged = true;
  }

  if (
    adminHasField(body, "shopLocationLat") ||
    adminHasField(body, "shopLocationLng")
  ) {
    matched = true;
    const hasLat = adminHasField(body, "shopLocationLat");
    const hasLng = adminHasField(body, "shopLocationLng");
    const existing = shop.shopLocation || {};
    const result = parseShopLocation(
      hasLat ? body.shopLocationLat : existing.lat ?? "",
      hasLng ? body.shopLocationLng : existing.lng ?? "",
    );
    if (!result.ok) {
      return {
        ok: false,
        error: result.error,
        field: hasLat ? "shopLocationLat" : "shopLocationLng",
      };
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

  if (
    adminHasField(body, "slotsEnabled") ||
    adminHasField(body, "slotStartTime") ||
    adminHasField(body, "slotEndTime") ||
    adminHasField(body, "slotDuration") ||
    adminHasField(body, "slotCapacity")
  ) {
    matched = true;
    const hasEnabled = adminHasField(body, "slotsEnabled");
    const hasStart = adminHasField(body, "slotStartTime");
    const hasEnd = adminHasField(body, "slotEndTime");
    const hasDuration = adminHasField(body, "slotDuration");
    const hasCapacity = adminHasField(body, "slotCapacity");
    const current = shop.pickupSlots || {};
    const result = validatePickupSlotSettings({
      enabled: hasEnabled ? body.slotsEnabled : current.enabled,
      startTime: hasStart ? body.slotStartTime : current.startTime,
      endTime: hasEnd ? body.slotEndTime : current.endTime,
      durationMinutes: hasDuration ? body.slotDuration : current.durationMinutes,
      capacity: hasCapacity ? body.slotCapacity : current.capacity,
    });
    if (!result.ok) {
      return {
        ok: false,
        error: result.error,
        field: hasEnabled
          ? "slotsEnabled"
          : hasStart
            ? "slotStartTime"
            : hasEnd
              ? "slotEndTime"
              : hasDuration
                ? "slotDuration"
                : "slotCapacity",
      };
    }
    shop.pickupSlots = result.settings;
    const settings = result.settings || {};
    if (hasEnabled) saved.slotsEnabled = settings.enabled;
    if (hasStart) saved.slotStartTime = settings.startTime;
    if (hasEnd) saved.slotEndTime = settings.endTime;
    if (hasDuration) saved.slotDuration = settings.durationMinutes;
    if (hasCapacity) saved.slotCapacity = settings.capacity;
  }

  if (
    adminHasField(body, "discountEnabled") ||
    adminHasField(body, "discountPercent")
  ) {
    matched = true;
    const hasEnabled = adminHasField(body, "discountEnabled");
    const hasPercent = adminHasField(body, "discountPercent");
    const current = shop.discount || {};
    const result = validateDiscountSettings({
      enabled: hasEnabled ? body.discountEnabled : current.enabled,
      percent: hasPercent ? body.discountPercent : current.percent,
    });
    if (!result.ok) {
      return {
        ok: false,
        error: result.error,
        field: hasPercent ? "discountPercent" : "discountEnabled",
      };
    }
    shop.discount = result.settings;
    if (hasEnabled) saved.discountEnabled = result.settings.enabled;
    if (hasPercent) saved.discountPercent = result.settings.percent;
  }

  let vendorProvided = false;
  let assignedVendorId = "";
  if (adminHasField(body, "vendor")) {
    matched = true;
    vendorProvided = true;
    assignedVendorId = normalizeQuery(body.vendor);
    if (assignedVendorId) {
      if (!mongoose.isValidObjectId(assignedVendorId)) {
        return { ok: false, error: "Selected user is not a vendor.", field: "vendor" };
      }
      const vendor = await User.findById(assignedVendorId);
      if (!vendor || vendor.role !== "vendor") {
        return { ok: false, error: "Selected user is not a vendor.", field: "vendor" };
      }
    }
    saved.vendor = assignedVendorId || null;
  }

  if (!matched) return { ok: false, error: "No setting fields provided." };
  return {
    ok: true,
    saved,
    availabilityChanged,
    vendorProvided,
    assignedVendorId,
  };
}

async function applyAdminVendorChange(shop, vendorProvided, assignedVendorId) {
  if (!vendorProvided) return;
  if (assignedVendorId) {
    await syncVendorShopLink({ vendorId: assignedVendorId, shopId: shop._id });
    return;
  }
  if (shop.vendor) {
    const previousVendor = await User.findById(shop.vendor);
    if (previousVendor && toHexId(previousVendor.shop) === toHexId(shop._id)) {
      previousVendor.shop = null;
      await previousVendor.save();
    }
    shop.vendor = null;
    await shop.save();
  }
}

async function saveAdminShopPartial(shop, body) {
  const partial = await prepareAdminShopPartial(shop, body);
  if (!partial.ok) return partial;
  await shop.save();
  if (partial.vendorProvided) {
    await applyAdminVendorChange(
      shop,
      partial.vendorProvided,
      partial.assignedVendorId,
    );
  }
  if (partial.availabilityChanged && recordShopAvailability(shop)) {
    emitShopStatus(shop);
  }
  return { ok: true, saved: partial.saved };
}

function handleShopImageUploadUnlessJson(redirectPath) {
  return function (req, res, next) {
    if (req.is("application/json")) return next();
    return handleShopImageUpload(redirectPath)(req, res, next);
  };
}

async function loadShopOrderCounts() {
  const rows = await Order.aggregate([
    {
      $match: {
        status: "completed",
      },
    },
    {
      $group: {
        _id: "$shop",
        totalOrders: { $sum: 1 },
        completedOrders: {
          $sum: {
            $cond: [{ $eq: ["$status", "completed"] }, 1, 0],
          },
        },
      },
    },
  ]);

  const map = new Map();
  rows.forEach((row) => {
    map.set(toHexId(row._id), {
      totalOrders: row.totalOrders || 0,
      completedOrders: row.completedOrders || 0,
    });
  });
  return map;
}

async function loadVendorCompletedCounts() {
  const rows = await Order.aggregate([
    {
      $match: {
        status: "completed",
      },
    },
    {
      $group: {
        _id: "$shop",
        completedOrders: { $sum: 1 },
      },
    },
  ]);

  const map = new Map();
  rows.forEach((row) => {
    map.set(toHexId(row._id), row.completedOrders || 0);
  });
  return map;
}

async function loadStudentOrderStats() {
  const rows = await Order.aggregate([
    {
      $match: {
        status: "completed",
      },
    },
    {
      $group: {
        _id: "$customer",
        totalOrders: { $sum: 1 },
        lastOrderDate: { $max: "$createdAt" },
      },
    },
  ]);

  const map = new Map();
  rows.forEach((row) => {
    map.set(toHexId(row._id), {
      totalOrders: row.totalOrders || 0,
      lastOrderDate: row.lastOrderDate || null,
    });
  });
  return map;
}

function humanizeTimeHour(hour) {
  if (hour === null || typeof hour === "undefined") return "Unknown";
  const normalized = Number(hour);
  if (!Number.isFinite(normalized)) return "Unknown";
  const suffix = normalized >= 12 ? "PM" : "AM";
  const value = normalized % 12 || 12;
  return `${value} ${suffix}`;
}

async function loadAdminOrderList(orderMatch = {}, pagination = { skip: 0, limit: 20 }) {
  return Order.find(orderMatch)
    .sort({ createdAt: -1, _id: -1 })
    .skip(pagination.skip)
    .limit(pagination.limit)
    .populate({
      path: "customer",
      select: "name email role isActive",
    })
    .populate({
      path: "shop",
      select: "name slug vendor isActive isOpen",
      populate: {
        path: "vendor",
        select: "name email role isActive",
      },
    })
    .lean();
}

export function buildOrderFilterQuery(filterValue) {
  if (filterValue === "today") {
    return { createdAt: { $gte: startOfIstDay() } };
  }
  if (filterValue === "week") {
    return { createdAt: { $gte: startOfIstWeek() } };
  }
  if (filterValue === "paid") {
    return { status: "paid" };
  }
  if (filterValue === "preparing") {
    return { status: { $in: ["paid", "accepted", "out_for_delivery"] } };
  }
  if (filterValue === "ready") {
    return { status: "ready_for_pickup" };
  }
  if (filterValue === "completed") {
    return { status: "completed" };
  }
  if (filterValue === "cancelled") {
    return { status: "cancelled" };
  }
  return {};
}

// Resolve the search term to matching order _ids. Search spans order fields
// plus populated customer/shop/vendor fields, so the joins run in Mongo
// instead of loading every order and filtering in JS.
async function findOrdersBySearch(searchValue) {
  const regex = new RegExp(escapeRegExp(searchValue), "i");
  const rows = await Order.aggregate([
    {
      $match: {
        $or: [
          { _id: { $regex: regex } },
          { paymentNote: { $regex: regex } },
          { transactionId: { $regex: regex } },
          { adjustmentReason: { $regex: regex } },
          { refundStatus: { $regex: regex } },
        ],
      },
    },
    {
      $lookup: {
        from: "users",
        localField: "customer",
        foreignField: "_id",
        as: "customer",
      },
    },
    {
      $lookup: {
        from: "shops",
        localField: "shop",
        foreignField: "_id",
        as: "shop",
      },
    },
    {
      $lookup: {
        from: "users",
        localField: "shop.vendor",
        foreignField: "_id",
        as: "vendor",
      },
    },
    {
      $match: {
        $or: [
          { "customer.name": { $regex: regex } },
          { "customer.email": { $regex: regex } },
          { "shop.name": { $regex: regex } },
          { "vendor.name": { $regex: regex } },
          { "vendor.email": { $regex: regex } },
        ],
      },
    },
    { $project: { _id: 1 } },
  ]);
  return rows.map((row) => row._id);
}

adminRouter.get("/", async (req, res) => {
  const [
    totalShops,
    totalVendors,
    totalStudents,
    totalOrders,
    ordersToday,
    completedOrders,
    pendingOrders,
    recentOrders,
  ] = await Promise.all([
    Shop.countDocuments(),
    User.countDocuments({ role: "vendor" }),
    User.countDocuments({ role: "student" }),
    Order.countDocuments({ status: "completed" }),
    Order.countDocuments({ status: "completed", createdAt: { $gte: startOfIstDay() } }),
    Order.countDocuments({ status: "completed" }),
    Order.countDocuments({ status: { $in: ["paid", "accepted", "out_for_delivery"] } }),
    Order.find()
      .sort({ createdAt: -1 })
      .limit(8)
      .populate({ path: "customer", select: "name email" })
      .populate({
        path: "shop",
        select: "name slug",
        populate: {
          path: "vendor",
          select: "name email",
        },
      })
      .lean(),
  ]);

  return res.render("admin/dashboard", {
    pageTitle: "Admin Dashboard",
    activeSection: "dashboard",
    stats: {
      totalShops,
      totalVendors,
      totalStudents,
      totalOrders,
      ordersToday,
      completedOrders,
      pendingOrders,
    },
    recentOrders,
    orderNumber,
    formatOrderStatus,
    formatMoney,
  });
});

adminRouter.get("/shops", async (req, res) => {
  const [shops, orderCounts] = await Promise.all([
    Shop.find()
      .sort({ name: 1 })
      .populate("vendor", "name email role isActive")
      .lean(),
    loadShopOrderCounts(),
  ]);

  const rows = shops.map((shop) => {
    const counts = orderCounts.get(toHexId(shop._id)) || {
      totalOrders: 0,
      completedOrders: 0,
    };

    return {
      ...shop,
      totalOrders: counts.totalOrders,
      completedOrders: counts.completedOrders,
      assignedVendorName: shop.vendor?.name || "Unassigned",
      statusLabel:
        shop.isActive === false
          ? "Disabled"
          : shop.isOpen === false
            ? "Closed"
            : "Open",
    };
  });

  return res.render("admin/shops/index", {
    pageTitle: "Manage Shops",
    activeSection: "shops",
    shops: rows,
    orderNumber,
  });
});

adminRouter.get("/shops/new", async (req, res) => {
  const vendors = await User.find({ role: "vendor" }).sort({ name: 1 }).lean();
  return res.render("admin/shops/form", {
    pageTitle: "Create Shop",
    activeSection: "shops",
    mode: "create",
    shop: null,
    vendors,
  });
});

adminRouter.post(
  "/shops",
  handleShopImageUpload("/admin/shops/new"),
  async (req, res) => {
    try {
      const name = normalizeQuery(req.body?.name);
      const slug = safeSlug(req.body?.slug || name);
      const description = normalizeQuery(req.body?.description);
      const isOpen = String(req.body?.isOpen || "open") !== "closed";
      const assignedVendorId = normalizeQuery(req.body?.vendor);
      const hours = validateOperatingHours(
        req.body?.openingTime,
        req.body?.closingTime,
      );
      const slots = validatePickupSlotSettings({
        enabled: req.body?.slotsEnabled,
        startTime: req.body?.slotStartTime,
        endTime: req.body?.slotEndTime,
        durationMinutes: req.body?.slotDuration,
        capacity: req.body?.slotCapacity,
      });
      const discount = validateDiscountSettings({
        enabled: req.body?.discountEnabled,
        percent: req.body?.discountPercent,
      });
      const locationResult = parseShopLocation(
        req.body?.shopLocationLat,
        req.body?.shopLocationLng,
      );

      if (!name) {
        req.flash("error", "Shop name is required.");
        return res.redirect("/admin/shops/new");
      }

      if (!slug) {
        req.flash("error", "Shop slug is required.");
        return res.redirect("/admin/shops/new");
      }

      if (!hours.ok) {
        req.flash("error", hours.error);
        return res.redirect("/admin/shops/new");
      }
      if (!slots.ok) {
        req.flash("error", slots.error);
        return res.redirect("/admin/shops/new");
      }
      if (!discount.ok) {
        req.flash("error", discount.error);
        return res.redirect("/admin/shops/new");
      }
      if (!locationResult.ok) {
        req.flash("error", locationResult.error);
        return res.redirect("/admin/shops/new");
      }

      const existing = await Shop.findOne({ slug });
      if (existing) {
        req.flash("error", "That slug already exists.");
        return res.redirect("/admin/shops/new");
      }

      const shop = await Shop.create({
        name,
        slug,
        description,
        image: req.file?.path || "",
        isOpen,
        openingTime: hours.openingTime,
        closingTime: hours.closingTime,
        pickupSlots: slots.settings,
        discount: discount.settings,
        ...(locationResult.location ? { shopLocation: locationResult.location } : {}),
        isActive: true,
      });
      if (recordShopAvailability(shop)) emitShopStatus(shop);

      if (assignedVendorId) {
        await syncVendorShopLink({
          vendorId: assignedVendorId,
          shopId: shop._id,
        });
      }

      req.flash("success", "Shop created.");
      return res.redirect("/admin/shops");
    } catch (error) {
      console.error(error);
      req.flash("error", error.message || "Could not create shop.");
      return res.redirect("/admin/shops/new");
    }
  },
);

adminRouter.get("/shops/:id", async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Shop not found.");
    return res.redirect("/admin/shops");
  }

  const [shop, menuItems, orderStats] = await Promise.all([
    Shop.findById(id).populate("vendor", "name email role isActive").lean(),
    MenuItem.find({ shop: id }).sort({ name: 1 }).lean(),
    Order.aggregate([
      { $match: { shop: new mongoose.Types.ObjectId(id), status: "completed" } },
      {
        $group: {
          _id: "$shop",
          totalOrders: { $sum: 1 },
          completedOrders: {
            $sum: {
              $cond: [{ $eq: ["$status", "completed"] }, 1, 0],
            },
          },
          revenue: {
            $sum: {
              $cond: [
                { $in: ["$status", ["paid", "accepted", "ready_for_pickup", "completed"]] },
                "$total",
                0,
              ],
            },
          },
        },
      },
    ]),
  ]);

  if (!shop) {
    req.flash("error", "Shop not found.");
    return res.redirect("/admin/shops");
  }

  return res.render("admin/shops/show", {
    pageTitle: shop.name,
    activeSection: "shops",
    shop,
    menuItems: menuItems.map(decorateMenuItem),
    stats: {
      totalOrders: orderStats[0]?.totalOrders || 0,
      completedOrders: orderStats[0]?.completedOrders || 0,
      revenue: orderStats[0]?.revenue || 0,
    },
    formatMoney,
  });
});

adminRouter.get("/shops/:id/edit", async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Shop not found.");
    return res.redirect("/admin/shops");
  }

  const [shop, vendors] = await Promise.all([
    Shop.findById(id).populate("vendor", "name email").lean(),
    User.find({ role: "vendor" }).sort({ name: 1 }).lean(),
  ]);

  if (!shop) {
    req.flash("error", "Shop not found.");
    return res.redirect("/admin/shops");
  }

  return res.render("admin/shops/form", {
    pageTitle: `Edit ${shop.name}`,
    activeSection: "shops",
    mode: "edit",
    shop,
    vendors,
  });
});

adminRouter.post(
  "/shops/:id/edit",
  handleShopImageUploadUnlessJson((req) => `/admin/shops/${req.params.id}/edit`),
  async (req, res) => {
    const wantsJson = Boolean(req.is("application/json"));
    try {
      const { id } = req.params;
      if (!mongoose.isValidObjectId(id)) {
        if (wantsJson) return res.status(404).json({ error: "Shop not found." });
        req.flash("error", "Shop not found.");
        return res.redirect("/admin/shops");
      }

      const shop = await Shop.findById(id);
      if (!shop) {
        if (wantsJson) return res.status(404).json({ error: "Shop not found." });
        req.flash("error", "Shop not found.");
        return res.redirect("/admin/shops");
      }

      if (wantsJson) {
        const result = await saveAdminShopPartial(shop, req.body || {});
        if (!result.ok) {
          return res
            .status(400)
            .json({ error: result.error, field: result.field });
        }
        return res.json({ ok: true, saved: result.saved });
      }

      const name = normalizeQuery(req.body?.name);
      const slug = safeSlug(req.body?.slug || name);
      const description = normalizeQuery(req.body?.description);
      const isOpen = String(req.body?.isOpen || "open") !== "closed";
      const assignedVendorId = normalizeQuery(req.body?.vendor);
      const hours = validateOperatingHours(
        req.body?.openingTime,
        req.body?.closingTime,
      );
      const slots = validatePickupSlotSettings({
        enabled: req.body?.slotsEnabled,
        startTime: req.body?.slotStartTime,
        endTime: req.body?.slotEndTime,
        durationMinutes: req.body?.slotDuration,
        capacity: req.body?.slotCapacity,
      });
      const discount = validateDiscountSettings({
        enabled: req.body?.discountEnabled,
        percent: req.body?.discountPercent,
      });
      const locationResult = parseShopLocation(
        req.body?.shopLocationLat,
        req.body?.shopLocationLng,
      );

      if (!name) {
        req.flash("error", "Shop name is required.");
        return res.redirect(`/admin/shops/${id}/edit`);
      }
      if (!slug) {
        req.flash("error", "Shop slug is required.");
        return res.redirect(`/admin/shops/${id}/edit`);
      }
      if (!hours.ok) {
        req.flash("error", hours.error);
        return res.redirect(`/admin/shops/${id}/edit`);
      }
      if (!slots.ok) {
        req.flash("error", slots.error);
        return res.redirect(`/admin/shops/${id}/edit`);
      }
      if (!discount.ok) {
        req.flash("error", discount.error);
        return res.redirect(`/admin/shops/${id}/edit`);
      }
      if (!locationResult.ok) {
        req.flash("error", locationResult.error);
        return res.redirect(`/admin/shops/${id}/edit`);
      }

      const slugConflict = await Shop.findOne({ slug, _id: { $ne: shop._id } });
      if (slugConflict) {
        req.flash("error", "That slug already exists.");
        return res.redirect(`/admin/shops/${id}/edit`);
      }

      shop.name = name;
      shop.slug = slug;
      shop.description = description;
      shop.isOpen = isOpen;
      shop.openingTime = hours.openingTime;
      shop.closingTime = hours.closingTime;
      shop.pickupSlots = slots.settings;
      shop.discount = discount.settings;
      if (locationResult.location) {
        shop.shopLocation = locationResult.location;
      } else {
        shop.shopLocation = undefined;
      }
      if (req.file?.path) {
        shop.image = req.file.path;
      }
      await shop.save();

      if (assignedVendorId) {
        await syncVendorShopLink({
          vendorId: assignedVendorId,
          shopId: shop._id,
        });
      } else if (shop.vendor) {
        const previousVendor = await User.findById(shop.vendor);
        if (
          previousVendor &&
          toHexId(previousVendor.shop) === toHexId(shop._id)
        ) {
          previousVendor.shop = null;
          await previousVendor.save();
        }
        shop.vendor = null;
        await shop.save();
      }
      if (recordShopAvailability(shop)) emitShopStatus(shop);

      req.flash("success", "Shop updated.");
      return res.redirect("/admin/shops");
    } catch (error) {
      console.error(error);
      if (wantsJson) {
        return res
          .status(400)
          .json({ error: error.message || "Could not update shop." });
      }
      req.flash("error", error.message || "Could not update shop.");
      return res.redirect(`/admin/shops/${req.params.id}/edit`);
    }
  },
);

adminRouter.post("/shops/:id/autosave", async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(404).json({ error: "Shop not found." });
    }
    const shop = await Shop.findById(id);
    if (!shop) return res.status(404).json({ error: "Shop not found." });
    const result = await saveAdminShopPartial(shop, req.body || {});
    if (!result.ok) {
      return res
        .status(400)
        .json({ error: result.error, field: result.field });
    }
    return res.json({ ok: true, saved: result.saved });
  } catch (error) {
    console.error("Failed to autosave shop settings:", error);
    return res.status(400).json({ error: "Could not update shop." });
  }
});

adminRouter.post("/shops/:id/toggle", async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Shop not found.");
    return res.redirect("/admin/shops");
  }

  const shop = await Shop.findById(id);
  if (!shop) {
    req.flash("error", "Shop not found.");
    return res.redirect("/admin/shops");
  }

  shop.isActive = !shop.isActive;
  shop.disabledAt = shop.isActive ? null : new Date();
  if (!shop.isActive) {
    shop.isOpen = false;
  }
  await shop.save();
  if (recordShopAvailability(shop)) emitShopStatus(shop);

  req.flash("success", shop.isActive ? "Shop enabled." : "Shop disabled.");
  return res.redirect("/admin/shops");
});

adminRouter.post("/shops/:id/delete", async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Shop not found.");
    return res.redirect("/admin/shops");
  }

  const shop = await Shop.findById(id);
  if (!shop) {
    req.flash("error", "Shop not found.");
    return res.redirect("/admin/shops");
  }

  const deleted = await withMenuMutationLock(shop._id, async () => {
    if (shop.vendor) {
      const vendor = await User.findById(shop.vendor);
      if (vendor && toHexId(vendor.shop) === toHexId(shop._id)) {
        vendor.shop = null;
        await vendor.save();
      }
    }

    await MenuItem.deleteMany({ shop: shop._id });
    await Shop.deleteOne({ _id: shop._id });
    emitMenuReset(shop._id);
    emitShopStatus({
      _id: shop._id,
      isOpen: false,
      isActive: false,
      updatedAt: new Date(),
      deleted: true,
    });
    return true;
  });

  if (!deleted) {
    req.flash("error", "The shop could not be deleted.");
    return res.redirect("/admin/shops");
  }

  req.flash("success", "Shop deleted.");
  return res.redirect("/admin/shops");
});

adminRouter.get("/shops/:id/payment-settings", async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Shop not found.");
    return res.redirect("/admin/shops");
  }

  const shop = await Shop.findById(id).lean();
  if (!shop) {
    req.flash("error", "Shop not found.");
    return res.redirect("/admin/shops");
  }

  return res.render("admin/shops/payment-settings", {
    pageTitle: `Payment Settings - ${shop.name}`,
    activeSection: "shops",
    shop,
  });
});

adminRouter.post("/shops/:id/payment-settings", async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Shop not found.");
    return res.redirect("/admin/shops");
  }

  try {
    const {
      paymentGateway,
      razorpayKeyId,
      razorpayKeySecret,
      easebuzzMerchantKey,
      easebuzzSalt,
      easebuzzEnv,
      phonepeClientId,
      phonepeClientSecret,
      phonepeClientVersion,
      phonepeEnv,
    } = req.body;

    const shop = await Shop.findById(id);
    if (!shop) {
      req.flash("error", "Shop not found.");
      return res.redirect("/admin/shops");
    }

    if (paymentGateway !== undefined) {
      if (
        !["razorpay", "easebuzz", "phonepe", "paytm", "bharatpe"].includes(
          paymentGateway,
        )
      ) {
        req.flash("error", "Invalid payment gateway.");
        return res.redirect(`/admin/shops/${id}/payment-settings`);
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
    return res.redirect(`/admin/shops/${id}`);
  } catch (err) {
    console.error("Error updating payment settings:", err);
    req.flash("error", "Failed to save payment settings.");
    return res.redirect(`/admin/shops/${id}/payment-settings`);
  }
});

adminRouter.get("/vendors", async (req, res) => {
  const [vendors, completedCounts] = await Promise.all([
    User.find({ role: "vendor" })
      .sort({ name: 1 })
      .populate("shop", "name slug isActive isOpen vendor")
      .lean(),
    loadVendorCompletedCounts(),
  ]);

  const rows = vendors.map((vendor) => ({
    ...vendor,
    completedOrders:
      completedCounts.get(toHexId(vendor.shop?._id || vendor.shop)) || 0,
    assignedShopName: vendor.shop?.name || "Unassigned",
    statusLabel: vendor.isActive === false ? "Disabled" : "Active",
  }));

  return res.render("admin/vendors/index", {
    pageTitle: "Manage Vendors",
    activeSection: "vendors",
    vendors: rows,
    orderNumber,
  });
});

adminRouter.get("/vendors/new", async (req, res) => {
  const shops = await Shop.find().sort({ name: 1 }).lean();
  return res.render("admin/vendors/form", {
    pageTitle: "Create Vendor",
    activeSection: "vendors",
    mode: "create",
    vendor: null,
    shops,
  });
});

adminRouter.post("/vendors", async (req, res) => {
  try {
    const name = normalizeQuery(req.body?.name);
    const email = normalizeQuery(req.body?.email).toLowerCase();
    const password = String(req.body?.password || "");
    const assignedShopId = normalizeQuery(req.body?.shop);

    if (!name || !email || !password) {
      req.flash("error", "Name, email, and password are required.");
      return res.redirect("/admin/vendors/new");
    }

    const existing = await User.findOne({ email });
    if (existing) {
      req.flash("error", "That email already exists.");
      return res.redirect("/admin/vendors/new");
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const vendor = await User.create({
      name,
      email,
      passwordHash,
      role: "vendor",
      isActive: true,
    });

    if (assignedShopId) {
      await syncVendorShopLink({
        vendorId: vendor._id,
        shopId: assignedShopId,
      });
    }

    req.flash("success", "Vendor created.");
    return res.redirect("/admin/vendors");
  } catch (error) {
    console.error(error);
    req.flash("error", error.message || "Could not create vendor.");
    return res.redirect("/admin/vendors/new");
  }
});

adminRouter.get("/vendors/:id", async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Vendor not found.");
    return res.redirect("/admin/vendors");
  }

  const vendor = await User.findOne({ _id: id, role: "vendor" })
    .populate({
      path: "shop",
      populate: {
        path: "vendor",
        select: "name email",
      },
    })
    .lean();

  if (!vendor) {
    req.flash("error", "Vendor not found.");
    return res.redirect("/admin/vendors");
  }

  const recentOrders = await Order.find({
    shop: vendor.shop?._id || vendor.shop,
  })
    .sort({ createdAt: -1 })
    .limit(8)
    .populate("customer", "name email")
    .lean();

  const completedOrders = vendor.shop
    ? await Order.countDocuments({ shop: vendor.shop._id, status: "completed" })
    : 0;

  return res.render("admin/vendors/show", {
    pageTitle: vendor.name,
    activeSection: "vendors",
    vendor,
    completedOrders,
    recentOrders,
    formatMoney,
    orderNumber,
    formatOrderStatus,
  });
});

adminRouter.get("/vendors/:id/edit", async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Vendor not found.");
    return res.redirect("/admin/vendors");
  }

  const [vendor, shops] = await Promise.all([
    User.findOne({ _id: id, role: "vendor" })
      .populate("shop", "name slug")
      .lean(),
    Shop.find().sort({ name: 1 }).lean(),
  ]);

  if (!vendor) {
    req.flash("error", "Vendor not found.");
    return res.redirect("/admin/vendors");
  }

  return res.render("admin/vendors/form", {
    pageTitle: `Edit ${vendor.name}`,
    activeSection: "vendors",
    mode: "edit",
    vendor,
    shops,
  });
});

adminRouter.post("/vendors/:id/edit", async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      req.flash("error", "Vendor not found.");
      return res.redirect("/admin/vendors");
    }

    const vendor = await User.findOne({ _id: id, role: "vendor" });
    if (!vendor) {
      req.flash("error", "Vendor not found.");
      return res.redirect("/admin/vendors");
    }

    const name = normalizeQuery(req.body?.name);
    const email = normalizeQuery(req.body?.email).toLowerCase();
    const password = String(req.body?.password || "");
    const assignedShopId = normalizeQuery(req.body?.shop);
    const activeState = String(req.body?.isActive || "1");

    if (!name || !email) {
      req.flash("error", "Name and email are required.");
      return res.redirect(`/admin/vendors/${id}/edit`);
    }

    const conflict = await User.findOne({ email, _id: { $ne: vendor._id } });
    if (conflict) {
      req.flash("error", "That email already exists.");
      return res.redirect(`/admin/vendors/${id}/edit`);
    }

    vendor.name = name;
    vendor.email = email;
    if (password) {
      vendor.passwordHash = await bcrypt.hash(password, 10);
    }

    if (activeState === "0") {
      vendor.isActive = false;
      vendor.disabledAt = new Date();
    } else {
      vendor.isActive = true;
      vendor.disabledAt = null;
    }

    await vendor.save();

    if (assignedShopId) {
      await syncVendorShopLink({
        vendorId: vendor._id,
        shopId: assignedShopId,
      });
    } else if (vendor.shop) {
      await syncVendorShopLink({ vendorId: vendor._id, shopId: null });
    }

    req.flash("success", "Vendor updated.");
    return res.redirect("/admin/vendors");
  } catch (error) {
    console.error(error);
    req.flash("error", error.message || "Could not update vendor.");
    return res.redirect(`/admin/vendors/${req.params.id}/edit`);
  }
});

adminRouter.post("/vendors/:id/toggle", async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Vendor not found.");
    return res.redirect("/admin/vendors");
  }

  const vendor = await User.findOne({ _id: id, role: "vendor" });
  if (!vendor) {
    req.flash("error", "Vendor not found.");
    return res.redirect("/admin/vendors");
  }

  vendor.isActive = !vendor.isActive;
  vendor.disabledAt = vendor.isActive ? null : new Date();
  await vendor.save();

  req.flash(
    "success",
    vendor.isActive ? "Vendor enabled." : "Vendor disabled.",
  );
  return res.redirect("/admin/vendors");
});

adminRouter.post("/vendors/:id/delete", async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Vendor not found.");
    return res.redirect("/admin/vendors");
  }

  const vendor = await User.findOne({ _id: id, role: "vendor" });
  if (!vendor) {
    req.flash("error", "Vendor not found.");
    return res.redirect("/admin/vendors");
  }

  if (vendor.shop) {
    await syncVendorShopLink({ vendorId: vendor._id, shopId: null });
  }

  await User.deleteOne({ _id: vendor._id });

  req.flash("success", "Vendor deleted.");
  return res.redirect("/admin/vendors");
});

adminRouter.get("/students", async (req, res) => {
  const [students, orderStats] = await Promise.all([
    User.find({ role: "student" }).sort({ name: 1 }).lean(),
    loadStudentOrderStats(),
  ]);

  const rows = students.map((student) => {
    const stats = orderStats.get(toHexId(student._id)) || {
      totalOrders: 0,
      lastOrderDate: null,
    };

    return {
      ...student,
      totalOrders: stats.totalOrders,
      lastOrderDate: stats.lastOrderDate,
      statusLabel: student.isActive === false ? "Disabled" : "Active",
    };
  });

  return res.render("admin/students/index", {
    pageTitle: "Manage Students",
    activeSection: "students",
    students: rows,
  });
});

adminRouter.get("/students/:id", async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Student not found.");
    return res.redirect("/admin/students");
  }

  const student = await User.findOne({ _id: id, role: "student" }).lean();
  if (!student) {
    req.flash("error", "Student not found.");
    return res.redirect("/admin/students");
  }

  const recentOrders = await Order.find({ customer: student._id })
    .sort({ createdAt: -1 })
    .limit(10)
    .populate({
      path: "shop",
      select: "name slug",
      populate: {
        path: "vendor",
        select: "name email",
      },
    })
    .lean();

  const [stats] = await Order.aggregate([
    { $match: { customer: student._id, status: "completed" } },
    {
      $group: {
        _id: "$customer",
        totalOrders: { $sum: 1 },
        lastOrderDate: { $max: "$createdAt" },
      },
    },
  ]);

  return res.render("admin/students/show", {
    pageTitle: student.name,
    activeSection: "students",
    student,
    stats: {
      totalOrders: stats?.totalOrders || 0,
      lastOrderDate: stats?.lastOrderDate || null,
    },
    recentOrders,
    formatMoney,
    orderNumber,
    formatOrderStatus,
  });
});

adminRouter.post("/students/:id/toggle", async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Student not found.");
    return res.redirect("/admin/students");
  }

  const student = await User.findOne({ _id: id, role: "student" });
  if (!student) {
    req.flash("error", "Student not found.");
    return res.redirect("/admin/students");
  }

  student.isActive = !student.isActive;
  student.disabledAt = student.isActive ? null : new Date();
  await student.save();

  req.flash(
    "success",
    student.isActive ? "Student enabled." : "Student disabled.",
  );
  return res.redirect("/admin/students");
});

adminRouter.get("/orders", async (req, res) => {
  const filter = normalizeQuery(req.query.filter).toLowerCase();
  const search = normalizeQuery(req.query.q).toLowerCase();

  const orderMatch = buildOrderFilterQuery(filter);
  if (search) {
    orderMatch._id = { $in: await findOrdersBySearch(search) };
  }

  const requestedPage = parsePage(req.query.page);
  const initialSkip = (requestedPage - 1) * PAGE_SIZE;
  const [total, initialOrders] = await Promise.all([
    Order.countDocuments(orderMatch),
    loadAdminOrderList(orderMatch, { skip: initialSkip, limit: PAGE_SIZE }),
  ]);
  const pagination = buildPagination(total, requestedPage, req.query, "/admin/orders");
  const orders =
    pagination.page === requestedPage
      ? initialOrders
      : await loadAdminOrderList(orderMatch, {
          skip: pagination.skip,
          limit: pagination.pageSize,
        });

  const rows = orders.map((order) => ({
      ...order,
      orderNumber: orderNumber(order),
      paymentStatus: paymentStatusLabel(order),
      statusLabel: formatOrderStatus(order.status),
      customerName: order.customer?.name || "Customer",
      shopName: order.shop?.name || "Deleted shop",
      vendorName: order.shop?.vendor?.name || "Unassigned",
    }));

  return res.render("admin/orders/index", {
    pageTitle: "Manage Orders",
    activeSection: "orders",
    orders: rows,
    filter,
    search,
    pagination,
  });
});

adminRouter.get("/orders/:id", async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Order not found.");
    return res.redirect("/admin/orders");
  }

  const order = await Order.findById(id)
    .populate({ path: "customer", select: "name email role isActive" })
    .populate({
      path: "shop",
      select: "name slug vendor isOpen isActive description image",
      populate: {
        path: "vendor",
        select: "name email role isActive",
      },
    })
    .lean();

  if (!order) {
    req.flash("error", "Order not found.");
    return res.redirect("/admin/orders");
  }

  return res.render("admin/orders/show", {
    pageTitle: `Order ${orderNumber(order)}`,
    activeSection: "orders",
    order,
    orderNumber,
    formatOrderStatus,
    paymentStatus: paymentStatusLabel(order),
    transactionRef: paymentReference(order),
    formatMoney,
  });
});

adminRouter.post("/orders/:id/toggle-parcel", async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Invalid order.");
    return res.redirect("/admin/orders");
  }

  const order = await Order.findById(id).lean();
  if (!order) {
    req.flash("error", "Order not found.");
    return res.redirect("/admin/orders");
  }

  // Parcel type only affects the amount before payment. Once money is captured
  // the stored total must never diverge from what was charged.
  if (order.status !== "pending_payment") {
    req.flash("error", "Order type can only be changed before payment.");
    return res.redirect(`/admin/orders/${id}`);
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
    req.flash("error", "Order contains an invalid item.");
    return res.redirect(`/admin/orders/${id}`);
  }

  const updated = await Order.findOneAndUpdate(
    { _id: id, status: "pending_payment", orderType: order.orderType },
    {
      $set: {
        orderType: targetType,
        parcelCharge: fromPaise(totals.parcelChargePaise),
        total: fromPaise(totals.totalPaise),
      },
    },
    { new: true },
  );

  if (!updated) {
    req.flash("error", "Order changed. Please retry.");
    return res.redirect(`/admin/orders/${id}`);
  }

  req.flash(
    "success",
    `Order type changed to ${updated.orderType === "parcel" ? "Parcel" : "Dine In"}.`,
  );
  return res.redirect(`/admin/orders/${id}`);
});

// ---------------------------------------------------------------------------
// Promotional carousel – admin-only slides for the student home page
// ---------------------------------------------------------------------------

function promotionFormPath(promotion) {
  return promotion ? `/admin/promotions/${promotion._id}/edit` : "/admin/promotions/new";
}

function promotionFormLocals({ mode, promotion = null }) {
  return {
    pageTitle: mode === "edit" ? "Edit promotion" : "New promotion",
    activeSection: "promotions",
    mode,
    promotion,
    startsAtInput: formatIstDateTimeInput(promotion?.startsAt),
    endsAtInput: formatIstDateTimeInput(promotion?.endsAt),
  };
}

adminRouter.get("/promotions", async (req, res) => {
  const promotions = await Promotion.find()
    .sort({ sortOrder: 1, createdAt: -1 })
    .lean();
  const now = new Date();
  const rows = promotions.map((promotion) => ({
    ...promotion,
    isLive: isPromotionLive(promotion, now),
    windowLabel: describePromotionWindow(promotion),
  }));

  return res.render("admin/promotions/index", {
    pageTitle: "Promotions",
    activeSection: "promotions",
    promotions: rows,
  });
});

adminRouter.get("/promotions/new", (req, res) => {
  return res.render("admin/promotions/form", promotionFormLocals({ mode: "create" }));
});

adminRouter.post(
  "/promotions",
  handlePromotionImageUpload("/admin/promotions/new"),
  async (req, res) => {
    const parsed = normalizePromotionInput(req.body);
    const reject = async (message) => {
      if (req.file?.filename) await destroyCloudinaryImage(req.file.filename);
      req.flash("error", message);
      return res.redirect("/admin/promotions/new");
    };

    if (!parsed.ok) return reject(parsed.error);
    if (!req.file?.path) return reject("A promotion image is required.");

    await Promotion.create({
      ...parsed.value,
      imageUrl: req.file.path,
      imagePublicId: req.file.filename || "",
      createdBy: req.user?._id || null,
    });

    req.flash("success", "Promotion created.");
    return res.redirect("/admin/promotions");
  },
);

adminRouter.get("/promotions/:id/clicks", async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Promotion not found.");
    return res.redirect("/admin/promotions");
  }

  const promotion = await Promotion.findById(id).lean();
  if (!promotion) {
    req.flash("error", "Promotion not found.");
    return res.redirect("/admin/promotions");
  }

  const [clicks, recordedEvents, uniqueUserIds] = await Promise.all([
    PromotionClick.find({ promotion: promotion._id })
      .sort({ clickedAt: -1 })
      .limit(500)
      .lean(),
    PromotionClick.countDocuments({ promotion: promotion._id }),
    PromotionClick.distinct("user", {
      promotion: promotion._id,
      user: { $ne: null },
    }),
  ]);
  const totalClicks = promotion.clicks || 0;

  return res.render("admin/promotions/clicks", {
    pageTitle: `Clicks - ${promotion.title}`,
    activeSection: "promotions",
    promotion,
    clicks,
    totalClicks,
    recordedEvents,
    uniqueUsers: uniqueUserIds.length,
    earlierClicks: Math.max(0, totalClicks - recordedEvents),
  });
});

adminRouter.get("/promotions/:id/edit", async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Promotion not found.");
    return res.redirect("/admin/promotions");
  }

  const promotion = await Promotion.findById(id).lean();
  if (!promotion) {
    req.flash("error", "Promotion not found.");
    return res.redirect("/admin/promotions");
  }

  return res.render(
    "admin/promotions/form",
    promotionFormLocals({ mode: "edit", promotion }),
  );
});

adminRouter.post(
  "/promotions/:id/edit",
  handlePromotionImageUpload((req) => `/admin/promotions/${req.params.id}/edit`),
  async (req, res) => {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      req.flash("error", "Promotion not found.");
      return res.redirect("/admin/promotions");
    }

    const promotion = await Promotion.findById(id);
    if (!promotion) {
      if (req.file?.filename) await destroyCloudinaryImage(req.file.filename);
      req.flash("error", "Promotion not found.");
      return res.redirect("/admin/promotions");
    }

    const parsed = normalizePromotionInput(req.body);
    if (!parsed.ok) {
      if (req.file?.filename) await destroyCloudinaryImage(req.file.filename);
      req.flash("error", parsed.error);
      return res.redirect(`/admin/promotions/${id}/edit`);
    }

    const previousPublicId = promotion.imagePublicId;
    Object.assign(promotion, parsed.value);
    if (req.file?.path) {
      promotion.imageUrl = req.file.path;
      promotion.imagePublicId = req.file.filename || "";
    }

    await promotion.save();

    if (req.file?.path && previousPublicId) {
      await destroyCloudinaryImage(previousPublicId);
    }

    req.flash("success", "Promotion updated.");
    return res.redirect("/admin/promotions");
  },
);

adminRouter.post("/promotions/:id/toggle", async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Promotion not found.");
    return res.redirect("/admin/promotions");
  }

  const promotion = await Promotion.findById(id);
  if (!promotion) {
    req.flash("error", "Promotion not found.");
    return res.redirect("/admin/promotions");
  }

  promotion.isActive = !promotion.isActive;
  await promotion.save();

  req.flash(
    "success",
    promotion.isActive ? "Promotion enabled." : "Promotion disabled.",
  );
  return res.redirect("/admin/promotions");
});

adminRouter.post("/promotions/:id/delete", async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Promotion not found.");
    return res.redirect("/admin/promotions");
  }

  const promotion = await Promotion.findById(id).lean();
  if (!promotion) {
    req.flash("error", "Promotion not found.");
    return res.redirect("/admin/promotions");
  }

  await Promotion.deleteOne({ _id: promotion._id });
  if (promotion.imagePublicId) {
    await destroyCloudinaryImage(promotion.imagePublicId);
  }

  req.flash("success", "Promotion deleted.");
  return res.redirect("/admin/promotions");
});

// ---------------------------------------------------------------------------
// Manage Menus – Admin can manage every vendor's menu
// ---------------------------------------------------------------------------

adminRouter.get("/menus", async (req, res) => {
  const [vendors, menuCounts] = await Promise.all([
    User.find({ role: "vendor" })
      .sort({ name: 1 })
      .populate("shop", "name slug isActive isOpen")
      .lean(),
    MenuItem.aggregate([
      { $group: { _id: "$shop", count: { $sum: 1 } } },
    ]),
  ]);

  const countsMap = new Map();
  menuCounts.forEach((row) => {
    countsMap.set(toHexId(row._id), row.count);
  });

  const rows = vendors.map((vendor) => ({
    ...vendor,
    menuCount: countsMap.get(toHexId(vendor.shop?._id || vendor.shop)) || 0,
    assignedShopName: vendor.shop?.name || "Unassigned",
    statusLabel: vendor.isActive === false ? "Disabled" : "Active",
    shopStatusLabel:
      vendor.shop?.isActive === false
        ? "Disabled"
        : vendor.shop?.isOpen === false
          ? "Closed"
          : "Open",
  }));

  return res.render("admin/menus/index", {
    pageTitle: "Manage Menus",
    activeSection: "menus",
    vendors: rows,
  });
});

adminRouter.get(
  "/vendors/:vendorId/menu",
  resolveAdminVendorShop,
  async (req, res) => {
    const menuItems = (await MenuItem.find({ shop: req.vendorShopId })
      .sort({ name: 1 })
      .lean()).map(decorateMenuItem);
    return res.render("admin/vendors/menu", {
      pageTitle: `Menu – ${req.targetVendor.name}`,
      activeSection: "menus",
      vendor: req.targetVendor,
      shop: req.targetShop,
      menuItems,
      foodTypeOptions: FOOD_TYPE_OPTIONS,
    });
  },
);

adminRouter.post(
  "/vendors/:vendorId/menu/reset",
  validateMenuResetVendorId,
  resolveAdminVendorShop,
  async (req, res) => {
    const confirmation =
      typeof req.body?.confirmation === "string"
        ? req.body.confirmation.trim()
        : "";
    if (confirmation !== "RESET") {
      return sendMenuResetResult(req, res, {
        status: 400,
        ok: false,
        message: "Type RESET to confirm the menu reset.",
      });
    }

    try {
      const result = await resetVendorMenu({ shopId: req.vendorShopId });
      if (!result.ok) {
        return sendMenuResetResult(req, res, {
          status: 400,
          ok: false,
          message: "The selected vendor menu could not be reset.",
        });
      }

      if (result.deletedMenuItems) emitMenuReset(req.vendorShopId);
      if (result.importCleanupErrors.length) {
        console.warn(
          `[admin] menu reset temporary-file cleanup incomplete shop=${req.vendorShopIdStr} codes=${result.importCleanupErrors.join(",")}`,
        );
      }
      console.info(
        `[admin] menu reset admin=${req.user?._id || "unknown"} vendor=${req.targetVendor?._id || "unknown"} shop=${req.vendorShopIdStr} removed=${result.deletedMenuItems} stagedImports=${result.discardedImports}`,
      );

      return sendMenuResetResult(req, res, {
        ok: true,
        message: `Menu reset successfully. ${result.deletedMenuItems} menu item(s) removed.`,
        details: {
          deletedMenuItems: result.deletedMenuItems,
          discardedImports: result.discardedImports,
        },
      });
    } catch (error) {
      console.error(`[admin] menu reset failed shop=${req.vendorShopIdStr}:`, error?.message || error);
      return sendMenuResetResult(req, res, {
        status: 500,
        ok: false,
        message: "The menu could not be reset. Please try again.",
      });
    }
  },
);

adminRouter.post(
  "/vendors/:vendorId/menu",
  resolveAdminVendorShop,
  handleAdminMenuImageUpload(
    (req) => `/admin/vendors/${req.params.vendorId}/menu`,
  ),
  menuMutationLock,
  async (req, res) => {
    const shop = await Shop.findById(req.vendorShopId).lean();
    if (!shop || shop.isActive === false) {
      req.flash("error", "This shop is disabled by an admin.");
      return res.redirect(`/admin/vendors/${req.params.vendorId}/menu`);
    }
    const name = String((req.body && req.body.name) || "").trim();
    const description = String((req.body && req.body.description) || "").trim();
    const category = String((req.body && req.body.category) || "").trim();
    const price = Number((req.body && req.body.price) || 0);
    const image = req.file?.path || "";
    const foodType = parseFoodType(req.body && req.body.foodType);

    if (!foodType.ok) {
      req.flash("error", foodType.error);
      return res.redirect(`/admin/vendors/${req.params.vendorId}/menu`);
    }

    if (!name) {
      req.flash("error", "Name is required.");
      return res.redirect(`/admin/vendors/${req.params.vendorId}/menu`);
    }
    if (!Number.isFinite(price) || price <= 0) {
      req.flash("error", "Price must be greater than 0.");
      return res.redirect(`/admin/vendors/${req.params.vendorId}/menu`);
    }

    await MenuItem.create({
      shop: req.vendorShopId,
      name,
      category,
      description,
      price,
      image,
      variants: [{ label: "Regular", price }],
      foodType: foodType.value,
    });

    req.flash("success", "Menu item created.");
    return res.redirect(`/admin/vendors/${req.params.vendorId}/menu`);
  },
);

adminRouter.patch(
  "/vendors/:vendorId/menu/:id",
  resolveAdminVendorShop,
  handleAdminMenuImageUpload(
    (req) => `/admin/vendors/${req.params.vendorId}/menu`,
  ),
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

adminRouter.patch(
  "/vendors/:vendorId/menu/:id/inventory",
  resolveAdminVendorShop,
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
        return res.status(status).json({ error: error.message });
      }
      console.error("Failed to update admin menu inventory:", error);
      return res.status(500).json({ error: "Could not update inventory." });
    }
  },
);

adminRouter.delete(
  "/vendors/:vendorId/menu/:id",
  resolveAdminVendorShop,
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

adminRouter.patch(
  "/vendors/:vendorId/menu/:id/toggle",
  resolveAdminVendorShop,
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

    item.manualAvailable = !getManualAvailability(item);
    applyEffectiveAvailability(item);
    await item.save();

    const serialized = serializeMenuItem(item);
    emitMenuAvailability(req.vendorShopId, [serialized]);
    return res.json({ item: serialized });
  },
);

adminRouter.post(
  "/vendors/:vendorId/shop/toggle",
  resolveAdminVendorShop,
  async (req, res) => {
    try {
      const shop = await Shop.findById(req.vendorShopId);
      if (!shop) {
        req.flash("error", "Shop not found.");
        return res.redirect(`/admin/vendors/${req.params.vendorId}/menu`);
      }
      shop.isOpen = !shop.isOpen;
      shop.manualOverrideAt = new Date();
      await shop.save();
      if (recordShopAvailability(shop)) emitShopStatus(shop);
      req.flash(
        "success",
        shop.isOpen ? "Shop opened successfully." : "Shop closed successfully.",
      );
      return res.redirect(`/admin/vendors/${req.params.vendorId}/menu`);
    } catch (error) {
      console.error(error);
      req.flash("error", "Failed to update shop status.");
      return res.redirect(`/admin/vendors/${req.params.vendorId}/menu`);
    }
  },
);

adminRouter.post(
  "/vendors/:vendorId/parcel-charge",
  resolveAdminVendorShop,
  async (req, res) => {
    try {
      const shop = await Shop.findById(req.vendorShopId);
      if (!shop) {
        req.flash("error", "Shop not found.");
        return res.redirect(`/admin/vendors/${req.params.vendorId}/menu`);
      }

      shop.parcelChargeEnabled = req.body.parcelChargeEnabled === "true";

      const charge = Number(req.body.parcelCharge);
      if (!isNaN(charge) && charge >= 0) {
        shop.parcelCharge = charge;
      }

      await shop.save();

      req.flash("success", "Parcel settings saved.");
      return res.redirect(`/admin/vendors/${req.params.vendorId}/menu`);
    } catch (err) {
      console.error("Error saving parcel settings:", err);
      req.flash("error", "Failed to save parcel settings.");
      return res.redirect(`/admin/vendors/${req.params.vendorId}/menu`);
    }
  },
);

// ---------------------------------------------------------------------------
// Smart Menu Import – Gemini Vision AI → structured items → editable preview
// ---------------------------------------------------------------------------

adminRouter.get(
  "/vendors/:vendorId/menu/import",
  resolveAdminVendorShop,
  async (req, res) => {
    return res.render("admin/vendors/menu-import", {
      pageTitle: `Import Menu – ${req.targetVendor.name}`,
      activeSection: "menus",
      vendor: req.targetVendor,
      shop: req.targetShop,
    });
  },
);

adminRouter.post(
  "/vendors/:vendorId/menu/import",
  resolveAdminVendorShop,
  (req, res, next) => {
    uploadImportFile.single("importFile")(req, res, (err) => {
      if (err) {
        req.flash("error", err.message || "Upload failed.");
        return res.redirect(`/admin/vendors/${req.params.vendorId}/menu/import`);
      }
      next();
    });
  },
  async (req, res) => {
      // ---- Guard: file present ----
      if (!req.file) {
        console.log("[MARK] no file uploaded — redirecting");
        req.flash("error", "No file was uploaded.");
        return res.redirect(`/admin/vendors/${req.params.vendorId}/menu/import`);
      }
      console.log("[MARK] file received:", req.file.originalname, req.file.path);

      // ---- Step 1: stageImport ----
      let importId;
      try {
        console.log("[MARK] stageImport start");
        const staged = await stageImport(
          req.file,
          req.params.vendorId,
          req.vendorShopIdStr,
        );
        importId = staged.importId;
        console.log("[MARK] stageImport done — importId:", importId);
      } catch (err) {
        console.error("=== [IMPORT] stageImport failed ===");
        console.error("Error message:", err.message || err);
        console.error("Full stack:", err instanceof Error ? err.stack : "(no stack)");
        req.flash("error", err.message || "Failed to process import.");
        return res.redirect(`/admin/vendors/${req.params.vendorId}/menu/import`);
      }

      // ---- Step 2: markProcessing ----
      try {
        console.log("[MARK] markProcessing start");
        markProcessing(importId);
        console.log("[MARK] markProcessing done");
      } catch (err) {
        console.error("=== [IMPORT] markProcessing failed ===");
        console.error("Error message:", err.message || err);
        console.error("Full stack:", err instanceof Error ? err.stack : "(no stack)");
        req.flash("error", err.message || "Failed to process import.");
        return res.redirect(`/admin/vendors/${req.params.vendorId}/menu/import`);
      }

      // ---- Step 3: extractMenu (Gemini fetch) ----
      let result;
      try {
        console.log("[MARK] extractMenu start");
        result = await extractMenu(req.file.path);
        console.log("[MARK] extractMenu done — items:", result.items.length, "error:", result.metadata?.error);
      } catch (err) {
        console.error("=== [IMPORT] extractMenu (Gemini) failed ===");
        console.error("Error message:", err.message || err);
        console.error("Full stack:", err instanceof Error ? err.stack : "(no stack)");
        // Mark the session as errored so it can be cleaned up later
        try { markError(importId, err.message || "Gemini extraction failed."); } catch {}
        req.flash("error", err.message || "Failed to process import.");
        return res.redirect(`/admin/vendors/${req.params.vendorId}/menu/import`);
      }

      const hasItems = result.items.length > 0;
      const errorMsg = result.metadata?.error || null;

      // ---- Step 4: updateSession ----
      try {
        console.log("[MARK] updateSession start");
        if (hasItems) {
          updateSession(importId, {
            status: "ready",
            visionResult: {
              items: result.items,
              rawText: result.rawText,
              metadata: result.metadata,
            },
          });
        } else {
          updateSession(importId, {
            status: hasItems ? "ready" : "error",
            visionResult: {
              items: [],
              rawText: result.rawText,
              metadata: result.metadata,
            },
            errors: errorMsg ? [errorMsg] : [],
          });
        }
        console.log("[MARK] updateSession done");
      } catch (err) {
        console.error("=== [IMPORT] updateSession failed ===");
        console.error("Error message:", err.message || err);
        console.error("Full stack:", err instanceof Error ? err.stack : "(no stack)");
        req.flash("error", err.message || "Failed to process import.");
        return res.redirect(`/admin/vendors/${req.params.vendorId}/menu/import`);
      }

      // ---- Step 5: render ----
      try {
        console.log("[MARK] res.render start");
        return res.render("admin/vendors/menu-import-preview", {
          pageTitle: hasItems ? "Review Extracted Items" : "Extraction Failed",
          activeSection: "menus",
          vendor: req.targetVendor,
          shop: req.targetShop,
          importId,
          fileName: req.file.originalname,
          items: result.items,
          rawText: result.rawText,
          avgConfidence: result.metadata.averageConfidence || 0,
          itemCount: result.metadata.itemCount || 0,
          visionError: errorMsg,
          provider: result.metadata.provider || "gemini-vision",
        });
        console.log("[MARK] res.render done — response sent");
      } catch (err) {
        console.error("=== [IMPORT] render preview failed ===");
        console.error("Error message:", err.message || err);
        console.error("Full stack:", err instanceof Error ? err.stack : "(no stack)");
        req.flash("error", err.message || "Failed to display preview.");
        return res.redirect(`/admin/vendors/${req.params.vendorId}/menu/import`);
      }
  },
);

adminRouter.post(
  "/vendors/:vendorId/menu/import/confirm",
  resolveAdminVendorShop,
  menuMutationLock,
  async (req, res) => {
    const menuUrl = `/admin/vendors/${req.params.vendorId}/menu`;
    const importUrl = `/admin/vendors/${req.params.vendorId}/menu/import`;
    try {
      // Only the explicit Import All button sends the mode; every existing
      // submit path keeps the historical Import Ready behaviour.
      const importMode = req.body?.importMode === "all" ? "all" : "ready";
      const { importId } = req.body;
      if (!importId) {
        req.flash("error", "Import session not found.");
        return res.redirect(menuUrl);
      }

      const session = getSession(importId);
      if (!session) {
        req.flash("error", "Import session has expired.");
        return res.redirect(menuUrl);
      }

      // Session isolation: a staged preview may only be confirmed for the shop
      // it was extracted for, whichever vendorId the request URL carries.
      if (String(session.shopId || "") !== req.vendorShopIdStr) {
        req.flash("error", "This import does not belong to this shop.");
        return res.redirect(menuUrl);
      }

      const shop = await Shop.findById(req.vendorShopId).lean();
      if (!shop || shop.isActive === false) {
        req.flash("error", "This shop is disabled by an admin.");
        return res.redirect(menuUrl);
      }

      const rawItems = req.body.items;
      if (!rawItems || (Array.isArray(rawItems) && rawItems.length === 0)) {
        req.flash("error", "No items to import.");
        return res.redirect(importUrl);
      }

      const items = Array.isArray(rawItems) ? rawItems : [rawItems];

      // Single-flight claim: a double click or repeated request for the same
      // import session cannot insert a second time. A retry after a partial
      // failure skips the rows recorded as already written.
      const claim = beginImportClaim(importId);
      if (!claim.ok) {
        req.flash(
          "error",
          claim.reason === "in_progress"
            ? "This import is already being processed."
            : "Import session has expired.",
        );
        return res.redirect(menuUrl);
      }
      const alreadyImported = new Set(
        Array.isArray(claim.session.importedIndexes) ? claim.session.importedIndexes : [],
      );

      // Duplicate detection is advisory (same identity rule as the preview):
      // both copies are imported, existing menu items are never merged.
      const nameCounts = {};
      for (const item of items) {
        const key = String(item?.name || "").trim().toLowerCase();
        if (key) nameCounts[key] = (nameCounts[key] || 0) + 1;
      }

      const created = [];
      const failed = [];
      const summary = {
        imported: 0,
        unavailable: 0,
        missingFoodType: 0,
        duplicateWarnings: 0,
        alreadyImported: 0,
      };

      try {
        for (let index = 0; index < items.length; index += 1) {
          if (alreadyImported.has(index)) {
            summary.alreadyImported += 1;
            continue;
          }

          const item = items[index] || {};
          const name = String(item.name || "").trim();
          // The name is the only field that cannot be represented safely: an
          // unnamed record is reported, never silently dropped.
          if (!name) {
            failed.push({ name: `Row ${index + 1}`, reason: "Missing item name" });
            continue;
          }

          const category = String(item.category || "").trim();
          const description = String(item.description || "").trim();
          // Canonical taxonomy: absent/unknown stays unclassified. Food type
          // is never inferred from the name or category.
          const parsedFoodType = parseFoodType(item.foodType);
          const foodType = parsedFoodType.ok ? parsedFoodType.value : "unknown";

          const variants = [];
          if (Array.isArray(item.variants)) {
            for (const variant of item.variants) {
              const label = String(variant?.label || "Regular").trim() || "Regular";
              const variantPrice = Number(variant?.price);
              if (Number.isFinite(variantPrice) && variantPrice > 0) {
                variants.push({ label, price: variantPrice });
              }
            }
          }
          const hasPrice = variants.length > 0;

          // Import Ready keeps its existing rule exactly: write only rows with
          // a name and at least one positive price.
          if (importMode === "ready" && !hasPrice) continue;

          const doc = {
            shop: req.vendorShopId,
            name,
            category,
            description,
            price: hasPrice ? variants[0].price : 0,
            foodType,
            variants: hasPrice ? variants : [{ label: "Regular", price: 0 }],
            available: true,
          };
          if (!hasPrice) {
            // Never a free purchasable product: the extracted row is preserved
            // as an explicitly unavailable item until a real price is supplied.
            doc.available = false;
            doc.manualAvailable = false;
          }

          try {
            const saved = await MenuItem.create(doc);
            created.push(saved);
            markImportItemImported(importId, index);
            summary.imported += 1;
            if (!hasPrice) summary.unavailable += 1;
            if (foodType === "unknown") summary.missingFoodType += 1;
            if ((nameCounts[name.toLowerCase()] || 0) > 1) summary.duplicateWarnings += 1;
          } catch (error) {
            failed.push({ name, reason: error?.message || "Could not save this item" });
          }
        }
      } finally {
        endImportClaim(importId);
      }

      if (importMode === "ready") {
        if (created.length === 0) {
          req.flash("error", "No valid items to import.");
          return res.redirect(importUrl);
        }
        discardImport(importId);
        req.flash("success", `${created.length} menu item(s) imported successfully.`);
        return res.redirect(menuUrl);
      }

      // Import All always returns an explicit, server-computed summary; the
      // client-supplied counts and readiness flags are never trusted.
      const extractedTotal = Array.isArray(session.visionResult?.items)
        ? session.visionResult.items.length
        : items.length;
      // Keep the session only while a retry could still help; successful rows
      // are recorded so a retry only attempts the failures.
      if (failed.length === 0) discardImport(importId);

      return res.render("admin/vendors/menu-import-result", {
        pageTitle: "Import Summary",
        activeSection: "menus",
        vendor: req.targetVendor,
        shop: req.targetShop,
        mode: importMode,
        totalExtracted: extractedTotal,
        submitted: items.length,
        summary: {
          ...summary,
          failed,
          notAttempted: Math.max(0, extractedTotal - items.length),
        },
        canRetry: failed.length > 0,
        menuUrl,
        importUrl,
      });
    } catch (err) {
      console.error("Import confirm error:", err);
      req.flash("error", err.message || "Failed to import menu items.");
      return res.redirect(`/admin/vendors/${req.params.vendorId}/menu/import`);
    }
  },
);

adminRouter.get("/analytics", async (req, res) => {
  const shops = await Shop.find().sort({ name: 1 }).lean();
  return res.render("admin/analytics", {
    pageTitle: "Analytics",
    activeSection: "analytics",
    shops,
  });
});

// ponytail: in-memory TTL cache, fine for a single instance; swap for redis
// only when this app ever runs multiple instances behind a load balancer.
const analyticsCache = new Map();
const ANALYTICS_CACHE_TTL_MS = 60_000;

function analyticsCacheGet(key) {
  const entry = analyticsCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    analyticsCache.delete(key);
    return null;
  }
  return entry.value;
}

function analyticsCacheSet(key, value) {
  if (analyticsCache.size > 100) {
    const now = Date.now();
    for (const [k, entry] of analyticsCache) {
      if (now > entry.expiresAt) analyticsCache.delete(k);
    }
  }
  analyticsCache.set(key, {
    value,
    expiresAt: Date.now() + ANALYTICS_CACHE_TTL_MS,
  });
}

adminRouter.get("/analytics/data", async (req, res) => {
  try {
    const shopId = normalizeQuery(req.query.shop) || null;
    const dateRange = normalizeQuery(req.query.dateRange) || "month";
    const startDate = normalizeQuery(req.query.startDate) || null;
    const endDate = normalizeQuery(req.query.endDate) || null;

    const cacheKey = [shopId, dateRange, startDate, endDate].join("|");
    const cached = analyticsCacheGet(cacheKey);
    if (cached) {
      return res.json(cached);
    }

    const shopMatch = {};
    if (shopId && mongoose.isValidObjectId(shopId)) {
      shopMatch.shop = new mongoose.Types.ObjectId(shopId);
    }

    let dateMatch = {};
    if (dateRange === "today") {
      dateMatch.createdAt = { $gte: startOfIstDay() };
    } else if (dateRange === "week") {
      dateMatch.createdAt = { $gte: startOfIstWeek() };
    } else if (dateRange === "month") {
      dateMatch.createdAt = { $gte: startOfIstMonth() };
    } else if (dateRange === "custom" && startDate && endDate) {
      dateMatch.createdAt = {
        $gte: new Date(startDate + "T00:00:00.000+05:30"),
        $lte: new Date(endDate + "T23:59:59.999+05:30"),
      };
    }

    const baseMatch = { ...shopMatch, ...dateMatch };
    const isAllShops = !shopId;

    const [
      kpiResult,
      peakHourResult,
      shopPerformance,
      revenueTrendDaily,
      ordersTrendRaw,
      statusDist,
      popularItems,
    ] = await Promise.all([
      Order.aggregate([
        { $match: { ...baseMatch, status: "completed" } },
        {
          $group: {
            _id: null,
            totalOrders: { $sum: 1 },
            successfulOrders: { $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] } },
            confirmedRevenue: { $sum: { $cond: [{ $eq: ["$status", "completed"] }, "$total", 0] } },
            pendingOrders: { $sum: { $cond: [{ $in: ["$status", ["paid", "accepted", "ready_for_pickup", "out_for_delivery"]] }, 1, 0] } },
            cancelledOrders: { $sum: { $cond: [{ $eq: ["$status", "cancelled"] }, 1, 0] } },
            paymentFailedOrders: { $sum: { $cond: [{ $eq: ["$status", "pending_payment"] }, 1, 0] } },
          },
        },
      ]),
      Order.aggregate([
        { $match: { ...baseMatch, status: "completed" } },
        {
          $group: {
            _id: { $hour: { date: "$createdAt", timezone: "Asia/Kolkata" } },
            orders: { $sum: 1 },
          },
        },
        { $sort: { orders: -1, _id: 1 } },
        { $limit: 1 },
      ]),
      Order.aggregate([
        { $match: { ...baseMatch, status: "completed" } },
        {
          $group: {
            _id: "$shop",
            totalOrders: { $sum: 1 },
            successfulOrders: { $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] } },
            confirmedRevenue: { $sum: { $cond: [{ $eq: ["$status", "completed"] }, "$total", 0] } },
          },
        },
        { $sort: { totalOrders: -1 } },
        { $lookup: { from: "shops", localField: "_id", foreignField: "_id", as: "shop" } },
        { $unwind: { path: "$shop", preserveNullAndEmptyArrays: true } },
        {
          $project: {
            _id: 0,
            shopName: "$shop.name",
            totalOrders: 1,
            successfulOrders: 1,
            confirmedRevenue: 1,
          },
        },
      ]),
      Order.aggregate([
        { $match: { ...baseMatch, status: "completed" } },
        {
          $group: {
            _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
            revenue: { $sum: "$total" },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      Order.aggregate([
        { $match: { ...baseMatch, status: "completed" } },
        {
          $group: {
            _id: {
              date: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
              status: "$status",
            },
            count: { $sum: 1 },
          },
        },
        { $sort: { "_id.date": 1 } },
      ]),
      Order.aggregate([
        { $match: { ...baseMatch, status: "completed" } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      Order.aggregate([
        { $match: { ...baseMatch, status: "completed" } },
        { $unwind: "$items" },
        { $match: { "items.status": { $ne: "removed" } } },
        {
          $group: {
            _id: "$items.name",
            orders: { $sum: "$items.quantity" },
            revenue: { $sum: { $multiply: ["$items.price", "$items.quantity"] } },
          },
        },
        { $sort: { orders: -1 } },
        { $limit: 20 },
      ]),
    ]);

    let popularShop = null;
    let popularItemOverall = null;
    let topVendor = null;
    let revenueByShopData = [];

    if (isAllShops) {
      [popularShop, popularItemOverall, topVendor, revenueByShopData] = await Promise.all([
        Order.aggregate([
          { $match: { ...baseMatch, status: "completed" } },
          { $group: { _id: "$shop", orders: { $sum: 1 }, revenue: { $sum: "$total" } } },
          { $sort: { orders: -1, revenue: -1 } },
          { $limit: 1 },
          { $lookup: { from: "shops", localField: "_id", foreignField: "_id", as: "shop" } },
          { $unwind: { path: "$shop", preserveNullAndEmptyArrays: true } },
          { $project: { orders: 1, revenue: 1, name: "$shop.name", slug: "$shop.slug" } },
        ]),
        Order.aggregate([
          { $match: { ...baseMatch, status: "completed" } },
          { $unwind: "$items" },
          { $match: { "items.status": { $ne: "removed" } } },
          {
            $group: {
              _id: "$items.name",
              quantity: { $sum: "$items.quantity" },
              revenue: { $sum: { $multiply: ["$items.price", "$items.quantity"] } },
            },
          },
          { $sort: { quantity: -1, revenue: -1 } },
          { $limit: 1 },
        ]),
        Order.aggregate([
          { $match: { ...baseMatch, status: "completed" } },
          { $lookup: { from: "shops", localField: "shop", foreignField: "_id", as: "shop" } },
          { $unwind: { path: "$shop", preserveNullAndEmptyArrays: true } },
          { $lookup: { from: "users", localField: "shop.vendor", foreignField: "_id", as: "vendor" } },
          { $unwind: { path: "$vendor", preserveNullAndEmptyArrays: true } },
          {
            $group: {
              _id: "$shop.vendor",
              vendorName: { $first: "$vendor.name" },
              shopName: { $first: "$shop.name" },
              orders: { $sum: 1 },
              revenue: { $sum: "$total" },
            },
          },
          { $sort: { orders: -1, revenue: -1 } },
          { $limit: 1 },
        ]),
        Order.aggregate([
          { $match: { ...baseMatch, status: "completed" } },
          { $group: { _id: "$shop", revenue: { $sum: "$total" } } },
          { $sort: { revenue: -1 } },
          { $lookup: { from: "shops", localField: "_id", foreignField: "_id", as: "shop" } },
          { $unwind: { path: "$shop", preserveNullAndEmptyArrays: true } },
          { $project: { shopName: "$shop.name", revenue: 1 } },
        ]),
      ]);
    }

    const kpi = kpiResult[0] || {};
    const totalOrders = kpi.totalOrders || 0;
    const successfulOrders = kpi.successfulOrders || 0;
    const successRate = totalOrders > 0 ? Math.round((successfulOrders / totalOrders) * 100) : 0;
    const confirmedRevenue = kpi.confirmedRevenue || 0;
    const avgOrderValue = successfulOrders > 0 ? Math.round(confirmedRevenue / successfulOrders) : 0;

    const trendMap = {};
    ordersTrendRaw.forEach((row) => {
      const date = row._id.date;
      if (!trendMap[date]) trendMap[date] = { date, placed: 0, completed: 0, cancelled: 0 };
      trendMap[date].placed += row.count;
      if (row._id.status === "completed") trendMap[date].completed += row.count;
      if (row._id.status === "cancelled") trendMap[date].cancelled += row.count;
    });
    const trendDates = Object.keys(trendMap).sort();
    const ordersTrend = {
      labels: trendDates,
      placed: trendDates.map((d) => trendMap[d].placed),
      completed: trendDates.map((d) => trendMap[d].completed),
      cancelled: trendDates.map((d) => trendMap[d].cancelled),
    };

    const statusLabels = {
      pending_payment: "Payment Failed",
      paid: "Paid",
      accepted: "Accepted",
      ready_for_pickup: "Ready",
      out_for_delivery: "Out for delivery",
      completed: "Completed",
      cancelled: "Cancelled",
    };
    const statusDistribution = {
      labels: statusDist.map((s) => statusLabels[s._id] || s._id),
      values: statusDist.map((s) => s.count),
    };

    const revenueTrend = {
      labels: revenueTrendDaily.map((r) => r._id),
      values: revenueTrendDaily.map((r) => r.revenue),
    };

    const shopPerformanceData = shopPerformance.map((s) => ({
      shopName: s.shopName || "Deleted Shop",
      totalOrders: s.totalOrders,
      successfulOrders: s.successfulOrders,
      confirmedRevenue: s.confirmedRevenue,
      successRate: s.totalOrders > 0 ? Math.round((s.successfulOrders / s.totalOrders) * 100) : 0,
      averageOrderValue: s.successfulOrders > 0 ? Math.round(s.confirmedRevenue / s.successfulOrders) : 0,
    }));

    return res.json({
      kpis: {
        totalOrders,
        successfulOrders,
        confirmedRevenue,
        successRate,
        pendingOrders: kpi.pendingOrders || 0,
        cancelledOrders: kpi.cancelledOrders || 0,
        paymentFailedOrders: kpi.paymentFailedOrders || 0,
        averageOrderValue: avgOrderValue,
        peakHour: peakHourResult[0] ? humanizeTimeHour(peakHourResult[0]._id) : "N/A",
      },
      shopInsights: isAllShops
        ? {
            mostPopularShop: popularShop[0]
              ? { name: popularShop[0].name, orders: popularShop[0].orders, revenue: popularShop[0].revenue }
              : null,
            mostPopularItemOverall: popularItemOverall[0]
              ? { name: popularItemOverall[0]._id, quantity: popularItemOverall[0].quantity, revenue: popularItemOverall[0].revenue }
              : null,
            topPerformingVendor: topVendor[0]
              ? { name: topVendor[0].vendorName, shopName: topVendor[0].shopName, orders: topVendor[0].orders, revenue: topVendor[0].revenue }
              : null,
          }
        : null,
      shopPerformance: shopPerformanceData,
      revenueTrend,
      ordersTrend,
      revenueByShop: isAllShops
        ? { labels: revenueByShopData.map((r) => r.shopName || "Deleted"), values: revenueByShopData.map((r) => r.revenue) }
        : null,
      statusDistribution,
      popularItems: popularItems.map((item) => ({ name: item._id, orders: item.orders, revenue: item.revenue })),
      isAllShops,
    });

    analyticsCacheSet(cacheKey, payload);
    return res.json(payload);
  } catch (error) {
    console.error("Analytics data error:", error);
    return res.status(500).json({ error: "Failed to load analytics data" });
  }
});
