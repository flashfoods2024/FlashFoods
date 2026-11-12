import express from "express";
import mongoose from "mongoose";
import { Shop } from "../models/Shop.js";
import { MenuItem } from "../models/MenuItem.js";
import { requireDb } from "../middleware/requireDb.js";
import { requireAuth, requireVendor, requireVendorShop } from "../middleware/auth.js";
import { handleAdminMenuImageUpload } from "../middleware/upload.js";
import { emitMenuAvailability } from "../socket/index.js";
import {
  InventoryError,
  decorateMenuItem,
  serializeMenuItem,
  summarizeInventory,
  updateMenuItemInventory,
} from "../utils/inventory.js";
import {
  getLatestReset,
  resetTimeForShop,
  runInventoryReset,
  timeZoneForShop,
  validateResetTime,
} from "../utils/inventory-reset.js";
import { createMenuItemFromForm } from "../utils/menu-item-create.js";
import { FOOD_TYPE_OPTIONS } from "../utils/food-type.js";

export const vendorInventoryRouter = express.Router();

const inventoryGuards = [requireDb, requireAuth, requireVendor, requireVendorShop];
const INVENTORY_PAGE = "/vendor/inventory";

function wantsJson(req) {
  return String(req.get("accept") || "").includes("application/json");
}

async function loadActiveShop(shopId) {
  const shop = await Shop.findById(shopId).lean();
  if (!shop || shop.isActive === false) return null;
  return shop;
}

function statusForInventoryError(error) {
  if (error.code === "MENU_ITEM_NOT_FOUND") return 404;
  if (error.code === "INVENTORY_CONFLICT") return 409;
  return 400;
}

/** Current stored item, sent with validation/conflict errors so the client reconciles. */
async function currentItem(shopId, itemId) {
  if (!mongoose.isValidObjectId(itemId)) return null;
  try {
    const doc = await MenuItem.findOne({ _id: itemId, shop: shopId }).lean();
    return doc ? serializeMenuItem(doc) : null;
  } catch {
    return null;
  }
}

/**
 * Dedicated vendor Inventory page: every menu item with its current stock,
 * default daily stock, preparation time, availability and product actions.
 * The page is server-authoritative; the browser only renders what is returned
 * by the update endpoints below and reloads after a reset.
 */
vendorInventoryRouter.get("/vendor/inventory", ...inventoryGuards, async (req, res) => {
  const shop = await loadActiveShop(req.vendorShopId);
  if (!shop) {
    req.flash("error", "Shop not found or disabled.");
    return res.redirect("/");
  }

  const menuItems = (
    await MenuItem.find({ shop: req.vendorShopId }).sort({ category: 1, name: 1 }).lean()
  ).map(decorateMenuItem);

  const categories = [...new Set(menuItems.map((item) => item.category).filter(Boolean))].sort();

  let lastReset = null;
  try {
    lastReset = await getLatestReset(req.vendorShopId);
  } catch (error) {
    console.error("Inventory reset history failed:", error.message);
  }

  return res.render("vendor/inventory", {
    pageTitle: "Inventory",
    shop,
    menuItems,
    inventorySummary: summarizeInventory(menuItems),
    categories,
    lastReset,
    resetTime: resetTimeForShop(shop),
    timezone: timeZoneForShop(shop),
    inventoryResetAction: `${INVENTORY_PAGE}/reset`,
    inventoryResetTimeAction: `${INVENTORY_PAGE}/reset-time`,
    inventoryCreateAction: `${INVENTORY_PAGE}/items`,
    inventoryApiUrl: INVENTORY_PAGE,
    menuApiUrl: "/vendor/menu",
    toggleApiUrl: "/menu",
    foodTypeOptions: FOOD_TYPE_OPTIONS,
  });
});

/** Create an item with stock, default stock and preparation time in one step. */
vendorInventoryRouter.post(
  "/vendor/inventory/items",
  ...inventoryGuards,
  handleAdminMenuImageUpload(INVENTORY_PAGE),
  async (req, res) => {
    const shop = await loadActiveShop(req.vendorShopId);
    if (!shop) {
      req.flash("error", "This shop is disabled by an admin.");
      return res.redirect("/");
    }

    const result = await createMenuItemFromForm({
      shopId: req.vendorShopId,
      body: req.body || {},
      imagePath: req.file?.path || "",
    });
    if (!result.ok) {
      req.flash("error", result.error);
      return res.redirect(INVENTORY_PAGE);
    }

    req.flash("success", `"${result.item.name}" added to the menu.`);
    return res.redirect(INVENTORY_PAGE);
  },
);

/**
 * Field-level update: current stock, default stock, preparation time and the
 * inventory tracking toggle are independent. Omitted fields are never
 * overwritten, which is what keeps a default-stock edit from changing the
 * current quantity (and vice versa).
 */
vendorInventoryRouter.patch(
  "/vendor/inventory/:id",
  ...inventoryGuards,
  async (req, res) => {
    const shop = await loadActiveShop(req.vendorShopId);
    if (!shop) {
      return res.status(403).json({ error: "This shop is disabled by an admin." });
    }

    try {
      const item = await updateMenuItemInventory({
        shopId: req.vendorShopId,
        itemId: req.params.id,
        enabled: req.body?.enabled,
        quantity: req.body?.quantity,
        defaultStock: req.body?.defaultStock,
        prepTimeMinutes: req.body?.prepTimeMinutes,
      });
      emitMenuAvailability(req.vendorShopId, [item]);
      return res.json({ success: true, item });
    } catch (error) {
      if (error instanceof InventoryError) {
        return res.status(statusForInventoryError(error)).json({
          error: error.message,
          item: await currentItem(req.vendorShopId, error.itemId || req.params.id),
        });
      }
      console.error("Failed to update inventory:", error);
      return res.status(500).json({ error: "Could not update inventory." });
    }
  },
);

/** Manual reset: same idempotent stock restore as the scheduled run. */
vendorInventoryRouter.post(
  "/vendor/inventory/reset",
  ...inventoryGuards,
  async (req, res) => {
    const shop = await loadActiveShop(req.vendorShopId);
    if (!shop) {
      if (wantsJson(req)) {
        return res.status(403).json({ error: "This shop is disabled by an admin." });
      }
      req.flash("error", "This shop is disabled by an admin.");
      return res.redirect("/");
    }

    try {
      const result = await runInventoryReset({
        shopId: req.vendorShopId,
        trigger: "manual",
      });

      if (wantsJson(req)) {
        return res.json({ ok: true, ...result });
      }
      req.flash(
        "success",
        `Stock reset: ${result.itemsReset} item(s) restored to their default quantity.`,
      );
      return res.redirect(INVENTORY_PAGE);
    } catch (error) {
      console.error("Manual inventory reset failed:", error);
      if (wantsJson(req)) {
        return res.status(500).json({ error: "Could not reset inventory. Please try again." });
      }
      req.flash("error", "Could not reset inventory. Please try again.");
      return res.redirect(INVENTORY_PAGE);
    }
  },
);

/** Save the shop's local daily reset time (HH:MM in Shop.timezone). */
vendorInventoryRouter.post(
  "/vendor/inventory/reset-time",
  ...inventoryGuards,
  async (req, res) => {
    const verdict = validateResetTime(req.body?.resetTime);
    if (!verdict.ok) {
      if (wantsJson(req)) return res.status(400).json({ error: verdict.error });
      req.flash("error", verdict.error);
      return res.redirect(INVENTORY_PAGE);
    }

    const updated = await Shop.updateOne(
      { _id: req.vendorShopId },
      { $set: { inventoryResetTime: verdict.value } },
    );
    if (!updated.matchedCount) {
      if (wantsJson(req)) return res.status(404).json({ error: "Shop not found." });
      req.flash("error", "Shop not found.");
      return res.redirect(INVENTORY_PAGE);
    }

    if (wantsJson(req)) return res.json({ ok: true, resetTime: verdict.value });
    req.flash("success", `Daily stock reset time set to ${verdict.value} IST.`);
    return res.redirect(INVENTORY_PAGE);
  },
);
