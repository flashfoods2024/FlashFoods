import { getMenuItemAvailabilityTier } from "./inventory.js";
import { toPaise } from "./money.js";

export const MENU_SORTS = ["price_asc", "price_desc", "bestsellers"];

/**
 * Stable 3-tier availability ordering for the student menu.
 *
 * Tier 0 = orderable now, tier 1 = category-closed ("unavailable today"),
 * tier 2 = permanently unavailable (manual off / out of stock). Relative
 * order inside each tier is preserved (name / menuOrder). When
 * `options.monthlySales` is provided, tiers 0 and 1 are stably sorted by
 * monthly quantity desc (input order tiebreak); tier 2 keeps its order.
 * The input array is never mutated.
 */
export function sortMenuItemsByAvailability(items = [], options = {}) {
  if (!Array.isArray(items)) return [];
  const tiers = [[], [], []];
  for (const item of items) {
    tiers[getMenuItemAvailabilityTier(item)].push(item);
  }
  const monthlySales = options?.monthlySales;
  if (monthlySales) {
    const quantityFor = (item) => {
      const key = String(item?.name || "");
      const value =
        typeof monthlySales.get === "function" ? monthlySales.get(key) : monthlySales[key];
      return Number(value) || 0;
    };
    const sortByMonthly = (list) =>
      list
        .map((item, index) => ({ item, index }))
        .sort((a, b) => quantityFor(b.item) - quantityFor(a.item) || a.index - b.index)
        .map((entry) => entry.item);
    tiers[0] = sortByMonthly(tiers[0]);
    tiers[1] = sortByMonthly(tiers[1]);
  }
  return [...tiers[0], ...tiers[1], ...tiers[2]];
}

/**
 * Lowest price in integer paise (checkout math uses `toPaise`, so sorting
 * compares paise, never float rupees). Mirrors `computeCartState`: a single
 * variant (including the schema-default `[{Regular, 0}]` placeholder) means
 * the item is priced by `item.price`; only multi-variant items price by
 * variant. Null when no usable price.
 */
export function getEffectivePricePaise(item) {
  const variants = Array.isArray(item?.variants) ? item.variants : [];
  if (variants.length > 1) {
    const valid = variants
      .map((v) => toPaise(v?.price))
      .filter((n) => Number.isInteger(n));
    if (valid.length) return Math.min(...valid);
  }
  const base = toPaise(item?.price);
  return Number.isInteger(base) ? base : null;
}

/**
 * Price sort that keeps the 3-tier invariant: sort only the tier-0
 * partition by paise (then name); pin tier-1 (unavailable today) then
 * tier-2 (permanently unavailable) after it in their input order. The
 * input array is never mutated.
 */
export function sortMenuItemsByPrice(items = [], direction = "asc") {
  if (!Array.isArray(items)) return [];
  const desc = direction === "desc";
  const available = [];
  const unavailableToday = [];
  const unavailable = [];
  for (const item of items) {
    const tier = getMenuItemAvailabilityTier(item);
    if (tier === 0) available.push(item);
    else if (tier === 1) unavailableToday.push(item);
    else unavailable.push(item);
  }
  const priced = available.map((item, index) => ({
    item,
    index,
    price: getEffectivePricePaise(item),
  }));
  priced.sort((a, b) => {
    // Items without a price always sink, regardless of direction.
    if (a.price === null && b.price === null) return a.index - b.index;
    if (a.price === null) return 1;
    if (b.price === null) return -1;
    if (a.price !== b.price) return desc ? b.price - a.price : a.price - b.price;
    const an = String(a.item?.name || "");
    const bn = String(b.item?.name || "");
    if (an < bn) return -1;
    if (an > bn) return 1;
    return a.index - b.index;
  });
  return [...priced.map((p) => p.item), ...unavailableToday, ...unavailable];
}

/**
 * Keep only menu items present in the best-seller rank list, ordered by
 * rank (index 0 first). Matching is exact-name, the same key the
 * best-seller aggregation groups by. Items absent from the rank list are
 * dropped; rank names with no live menu item are ignored.
 */
export function filterMenuItemsByBestSellerRank(items = [], rankNames = []) {
  if (!Array.isArray(items)) return [];
  const rank = new Map();
  (Array.isArray(rankNames) ? rankNames : []).forEach((name, index) => {
    const key = String(name || "");
    if (key && !rank.has(key)) rank.set(key, index);
  });
  return items
    .filter((item) => rank.has(String(item?.name || "")))
    .sort((a, b) => rank.get(String(a?.name || "")) - rank.get(String(b?.name || "")));
}
