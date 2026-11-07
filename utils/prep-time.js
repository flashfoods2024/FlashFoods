// Effective preparation-time rules.
//
// A menu item's own `prepTimeMinutes` wins; the shop's Manage Menu
// "Preparation Time (minutes)" (`Shop.pickupSlots.durationMinutes`) is the
// fallback. An order's preparation time is the MAX of its lines' effective
// values — never the sum, and never just the first line.
//
// `null`/`undefined` mean "not configured". Truthiness is never used to test
// a configured value, and malformed stored values fall back rather than
// producing NaN or a negative lead time.

export const DEFAULT_PREP_TIME_MINUTES = 15;
const MIN_PREP_TIME_MINUTES = 1;
const MAX_PREP_TIME_MINUTES = 240;

/** Whole minutes in 1–240, or null when unset/blank/invalid. */
export function normalizePrepTimeMinutes(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const minutes = Number(value);
  if (
    !Number.isSafeInteger(minutes) ||
    minutes < MIN_PREP_TIME_MINUTES ||
    minutes > MAX_PREP_TIME_MINUTES
  ) {
    return null;
  }
  return minutes;
}

/** The shop-wide fallback when an item has no usable prep time of its own. */
export function globalPrepTimeMinutes(shop) {
  return (
    normalizePrepTimeMinutes(shop?.pickupSlots?.durationMinutes) ??
    DEFAULT_PREP_TIME_MINUTES
  );
}

export function effectiveItemPrepTimeMinutes(itemPrepTime, globalPrepTime) {
  const fallback =
    normalizePrepTimeMinutes(globalPrepTime) ?? DEFAULT_PREP_TIME_MINUTES;
  return normalizePrepTimeMinutes(itemPrepTime) ?? fallback;
}

/** MAX across order lines, using each line's snapshotted item prep time. */
export function effectiveOrderPrepTimeMinutes(items, globalPrepTime) {
  const fallback =
    normalizePrepTimeMinutes(globalPrepTime) ?? DEFAULT_PREP_TIME_MINUTES;
  let longest = null;
  for (const item of items || []) {
    const effective = effectiveItemPrepTimeMinutes(
      item?.prepTimeMinutes,
      fallback,
    );
    if (longest === null || effective > longest) longest = effective;
  }
  return longest ?? fallback;
}
