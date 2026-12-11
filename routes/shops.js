import express from "express";
import { Shop } from "../models/Shop.js";
import { MenuItem } from "../models/MenuItem.js";
import { requireDb } from "../middleware/requireDb.js";
import { getShopAvailability } from "../utils/shop-hours.js";
import { decorateMenuItem } from "../utils/inventory.js";
import {
  MENU_SORTS,
  filterMenuItemsByBestSellerRank,
  sortMenuItemsByAvailability,
  sortMenuItemsByPrice,
} from "../utils/menu-sort.js";
import { getShopBestSellerNames } from "../utils/vendor-analytics.js";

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
  // ?sort= reorders the available partition only (price) or filters to the
  // ranked best sellers; anything unrecognised falls back to the default.
  const sort = MENU_SORTS.includes(String(req.query.sort || "").trim())
    ? String(req.query.sort).trim()
    : "";
  // Category time windows (Shop.categoryTimings) are applied while decorating,
  // before any sort runs, so an out-of-window item is classified unavailable
  // and keeps the price/best-seller partitions intact.
  const now = new Date();
  const categoryTimings = shop.categoryTimings || [];
  const nameOrderedItems = (await MenuItem.find({ shop: shop._id }).sort({ name: 1 }).lean())
    .map((item) => decorateMenuItem(item, { categoryTimings, now }));
  nameOrderedItems.forEach((item, index) => {
    item.menuOrder = index;
  });
  let menuItems;
  if (sort === "price_asc" || sort === "price_desc") {
    menuItems = sortMenuItemsByPrice(
      nameOrderedItems,
      sort === "price_desc" ? "desc" : "asc",
    );
  } else if (sort === "bestsellers") {
    const rankNames = await getShopBestSellerNames(shop._id, 5);
    menuItems = filterMenuItemsByBestSellerRank(nameOrderedItems, rankNames);
  } else {
    menuItems = sortMenuItemsByAvailability(nameOrderedItems);
  }
  return res.render("shops/menu", { pageTitle: shop.name, shop, availability, menuItems, sort });
});
