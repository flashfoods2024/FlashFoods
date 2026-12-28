import express from "express";
import { Shop } from "../models/Shop.js";
import { MenuItem } from "../models/MenuItem.js";
import { Order } from "../models/Order.js";
import { requireDb } from "../middleware/requireDb.js";
import { getShopAvailability } from "../utils/shop-hours.js";
import { decorateMenuItem } from "../utils/inventory.js";
import { getOrLoad } from "../utils/cache.js";
import { startOfIstMonth } from "../utils/admin.js";
import {
  MENU_SORTS,
  filterMenuItemsByBestSellerRank,
  sortMenuItemsByAvailability,
  sortMenuItemsByPrice,
} from "../utils/menu-sort.js";
import {
  buildBestSellersPipeline,
  buildMonthlyBestSellerMapPipeline,
} from "../utils/vendor-analytics.js";

export const shopsRouter = express.Router();

// TTL is a failsafe; Mongoose post-hooks clear the cache on every write.
const SHOPS_CACHE_TTL_MS = 60_000; // 60s for shop list/menu
const BEST_SELLERS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 min for best-seller aggregates

function monthlySalesMap(rows) {
  const map = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const name = row?.name == null ? "" : String(row.name);
    if (!name) continue;
    map.set(name, (map.get(name) || 0) + (Number(row.quantity) || 0));
  }
  return map;
}

shopsRouter.get("/shops", requireDb, async (req, res) => {
  const now = new Date();
  const shops = await getOrLoad("shops_list", SHOPS_CACHE_TTL_MS, () =>
    Shop.find({ isActive: { $ne: false } }).sort({ name: 1 }).lean(),
  );
  const rows = shops.map((shop) => ({
    ...shop,
    availability: getShopAvailability(shop, now),
  }));
  return res.render("shops/index", {
    pageTitle: "Canteens",
    shops: rows,
    availabilityNow: now.toISOString(),
  });
});

shopsRouter.get("/shops/:slug", requireDb, async (req, res) => {
  const slug = String(req.params.slug).toLowerCase().trim();
  const shopRef = await getOrLoad(`shop_slug:${slug}`, SHOPS_CACHE_TTL_MS, () =>
    Shop.findOne({ slug }).select("_id").lean(),
  );
  if (!shopRef) {
    req.flash("error", "Canteen not found.");
    return res.redirect("/shops");
  }
  const menuData = await getOrLoad(`shop_menu:${shopRef._id}`, SHOPS_CACHE_TTL_MS, async () => {
    const shopDoc = await Shop.findOne({ _id: shopRef._id }).lean();
    if (!shopDoc) return { shop: null, items: [] };
    const items = await MenuItem.find({ shop: shopDoc._id }).sort({ name: 1 }).lean();
    return { shop: shopDoc, items };
  });
  if (!menuData.shop || menuData.shop.isActive === false) {
    req.flash("error", "Canteen not found.");
    return res.redirect("/shops");
  }
  const shop = { ...menuData.shop };
  if (typeof shop.isOpen !== "boolean") shop.isOpen = true;
  const now = new Date();
  const availability = getShopAvailability(shop, now);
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
  const categoryTimings = shop.categoryTimings || [];
  const nameOrderedItems = menuData.items.map((item) =>
    decorateMenuItem(item, { categoryTimings, now }),
  );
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
    let rankedRows = [];
    try {
      rankedRows = await getOrLoad(`best_sellers_all_time:${shop._id}`, BEST_SELLERS_CACHE_TTL_MS, async () => {
        const rows = await Order.aggregate(
          buildBestSellersPipeline(shop._id, new Date(0), new Date(), 5),
        );
        return Array.isArray(rows) ? rows : [];
      });
    } catch {
      rankedRows = [];
    }
    const rankNames = rankedRows.map((row) => String(row?.name || "")).filter(Boolean);
    menuItems = filterMenuItemsByBestSellerRank(nameOrderedItems, rankNames);
  } else {
    let monthlyRows = [];
    try {
      monthlyRows = await getOrLoad(`best_sellers:${shop._id}`, BEST_SELLERS_CACHE_TTL_MS, async () => {
        const rows = await Order.aggregate(
          buildMonthlyBestSellerMapPipeline(shop._id, startOfIstMonth(now), now),
        );
        return Array.isArray(rows) ? rows : [];
      });
    } catch {
      monthlyRows = [];
    }
    const monthlySales = monthlySalesMap(monthlyRows);
    const monthlyRanked = nameOrderedItems
      .slice()
      .sort((a, b) => {
        const aq = monthlySales.get(String(a?.name || "")) || 0;
        const bq = monthlySales.get(String(b?.name || "")) || 0;
        if (aq !== bq) return bq - aq;
        return a.menuOrder - b.menuOrder;
      });
    monthlyRanked.forEach((item, index) => {
      item.monthlyRank = index;
    });
    menuItems = sortMenuItemsByAvailability(nameOrderedItems, { monthlySales });
  }
  return res.render("shops/menu", {
    pageTitle: shop.name,
    shop,
    availability,
    availabilityNow: now.toISOString(),
    menuItems,
    sort,
  });
});
