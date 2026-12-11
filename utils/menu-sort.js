import { isMenuItemOrderable } from "./inventory.js";
import { toPaise } from "./money.js";

export const MENU_SORTS = ["price_asc", "price_desc", "bestsellers"];

/**
 * Stable availability-first ordering for the student menu.
 *
 * Available (orderable) items come first, unavailable items after. The
 * relative order inside each group is preserved, so the menu's existing
 * ordering (name, category, vendor intent) is never reshuffled. The input
 * array is never mutated.
 *
 * Availability is delegated to `isMenuItemOrderable`, the same predicate that
 * produces `MenuItem.available` in `decorateMenuItem`, so ordering and the
 * rendered badge can never disagree.
 */
export function sortMenuItemsByAvailability(items = []) {
  if (!Array.isArray(items)) return [];
  const available = [];
  const unavailable = [];
  for (const item of items) {
    if (isMenuItemOrderable(item)) available.push(item);
    else unavailable.push(item);
  }
  return [...available, ...unavailable];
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
 * Price sort that keeps the availability-first invariant: only the
 * orderable partition is sorted (by paise, then name); unavailable rows
 * stay after it in their input order. The input array is never mutated.
 */
export function sortMenuItemsByPrice(items = [], direction = "asc") {
  if (!Array.isArray(items)) return [];
  const desc = direction === "desc";
  const available = [];
  const unavailable = [];
  for (const item of items) {
    if (isMenuItemOrderable(item)) available.push(item);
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
  return [...priced.map((p) => p.item), ...unavailable];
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
