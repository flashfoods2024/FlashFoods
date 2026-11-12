import express from "express";
import { Shop } from "../models/Shop.js";
import { MenuItem } from "../models/MenuItem.js";
import { requireDb } from "../middleware/requireDb.js";
import { getShopAvailability } from "../utils/shop-hours.js";
import { decorateMenuItem } from "../utils/inventory.js";
import { sortMenuItemsByAvailability } from "../utils/menu-sort.js";

export const shopsRouter = express.Router();

shopsRouter.get("/shops", requireDb, async (req, res) => {
  const now = new Date();
  const shops = await Shop.find({ isActive: { $ne: false } }).sort({ name: 1 }).lean();
  const rows = shops.map((shop) => ({
    ...shop,
    availability: getShopAvailability(shop, now),
  }));
  return res.render("shops/index", { pageTitle: "Canteens", shops: rows });
});

shopsRouter.get("/shops/:slug", requireDb, async (req, res) => {
  const shop = await Shop.findOne({ slug: String(req.params.slug).toLowerCase().trim() }).lean();
  if (!shop || shop.isActive === false) {
    req.flash("error", "Canteen not found.");
    return res.redirect("/shops");
  }
  if (typeof shop.isOpen !== "boolean") shop.isOpen = true;
  const availability = getShopAvailability(shop);
  // Availability first, then the existing name order inside each group.
  // Keep the pre-partition position for live updates; the rendered index is
  // post-partition and therefore cannot restore a restocked item's place.
  const nameOrderedItems = (await MenuItem.find({ shop: shop._id }).sort({ name: 1 }).lean())
    .map(decorateMenuItem);
  nameOrderedItems.forEach((item, index) => {
    item.menuOrder = index;
  });
  const menuItems = sortMenuItemsByAvailability(nameOrderedItems);
  return res.render("shops/menu", { pageTitle: shop.name, shop, availability, menuItems });
});
