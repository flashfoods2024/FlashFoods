import { isMenuItemOrderable } from "./inventory.js";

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
