/**
 * Canonical menu food-type taxonomy.
 *
 * `MenuItem.foodType` persists exactly these values, and every form, route and
 * filter reads them from here instead of repeating the literals. `unknown` is
 * the unclassified value: it is never inferred from an item's name or category
 * and never matches a Veg / Egg / Non-Veg filter.
 */
export const FOOD_TYPE_UNKNOWN = "unknown";
// `both` is its own classification: an item sold in vegetarian and
// non-vegetarian variants. It is never folded into Veg or Non-Veg.
export const CLASSIFIED_FOOD_TYPES = ["veg", "egg", "non-veg", "both"];
export const FOOD_TYPE_VALUES = [...CLASSIFIED_FOOD_TYPES, FOOD_TYPE_UNKNOWN];

export const FOOD_TYPE_LABELS = {
  veg: "Veg",
  egg: "Egg",
  "non-veg": "Non-Veg",
  both: "Both",
  unknown: "Unclassified",
};

// Short explanations surfaced as tooltips, so the compact "Both" label stays
// unambiguous without adding clutter to the form.
export const FOOD_TYPE_HINTS = {
  veg: "Vegetarian only",
  egg: "Contains egg",
  "non-veg": "Non-vegetarian only",
  both: "Available in vegetarian and non-vegetarian variants",
};

// The options a vendor/admin may pick. `unknown` is intentionally absent: it
// only survives for records created before classification existed.
export const FOOD_TYPE_OPTIONS = CLASSIFIED_FOOD_TYPES.map((value) => ({
  value,
  label: FOOD_TYPE_LABELS[value],
  hint: FOOD_TYPE_HINTS[value] || FOOD_TYPE_LABELS[value],
}));

export function normalizeFoodType(value) {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  return FOOD_TYPE_VALUES.includes(raw) ? raw : null;
}

/**
 * Parse a submitted food type.
 *
 * A blank value keeps the pre-existing optional-classification behaviour and
 * stores `unknown`; any value outside the canonical enum is rejected so browser
 * input is never trusted.
 */
export function parseFoodType(value) {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!raw) return { ok: true, value: FOOD_TYPE_UNKNOWN, provided: false };
  const normalized = normalizeFoodType(raw);
  if (!normalized) {
    return { ok: false, error: "Food type must be Veg, Egg or Non-Veg." };
  }
  return { ok: true, value: normalized, provided: true };
}
