import express from "express";
import mongoose from "mongoose";
import { MenuItem } from "../models/MenuItem.js";
import { Shop } from "../models/Shop.js";
import { requireDb } from "../middleware/requireDb.js";
import { requireAuth, requireVendor, requireVendorShop } from "../middleware/auth.js";
import { menuMutationLock } from "../utils/menu-reset.js";
import { applyEffectiveAvailability, getManualAvailability, serializeMenuItem } from "../utils/inventory.js";
import { emitMenuAvailability } from "../socket/index.js";

export const menuRouter = express.Router();

menuRouter.patch(
  "/menu/:id/toggle",
  requireDb,
  requireAuth,
  requireVendor,
  requireVendorShop,
  menuMutationLock,
  async (req, res) => {
    const activeShop = await Shop.findById(req.vendorShopId).lean();
    if (!activeShop || activeShop.isActive === false) {
      return res.status(403).json({ error: "This shop is disabled by an admin." });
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
    return res.json({
      item: serialized,
    });
  }
);
