import { MenuItem } from "../models/MenuItem.js";
import {
  applyEffectiveAvailability,
  parseInventoryEnabled,
  parseInventoryQuantity,
  parsePrepTimeMinutes,
} from "./inventory.js";
import { parseFoodType } from "./food-type.js";

/**
 * Validate and create one menu item from submitted form fields.
 *
 * Shared by the Inventory page so stock, default stock and preparation time are
 * validated with exactly the same rules as later edits, and so no menu item is
 * ever created with a negative/oversized quantity. Name and price rules match
 * the existing vendor/admin menu creation forms.
 *
 * Returns { ok: true, item } or { ok: false, error } (a user-facing message).
 */
export async function createMenuItemFromForm({ shopId, body = {}, imagePath = "" } = {}) {
  const name = String(body.name || "").trim();
  const description = String(body.description || "").trim();
  const category = String(body.category || "").trim();
  const price = Number(body.price || 0);

  if (!name) return { ok: false, error: "Name is required." };
  if (!Number.isFinite(price) || price <= 0) {
    return { ok: false, error: "Price must be greater than 0." };
  }

  const stock = parseInventoryQuantity(body.initialStock);
  if (!stock.ok) return { ok: false, error: stock.error };

  const defaultStock = parseInventoryQuantity(body.defaultStock);
  if (!defaultStock.ok) return { ok: false, error: defaultStock.error };

  const prep = parsePrepTimeMinutes(body.prepTimeMinutes);
  if (!prep.ok) return { ok: false, error: prep.error };

  const foodType = parseFoodType(body.foodType);
  if (!foodType.ok) return { ok: false, error: foodType.error };

  const tracked = stock.value !== undefined;
  const availableValue =
    body.available === undefined || String(body.available).trim() === ""
      ? true
      : parseInventoryEnabled(body.available) !== false;

  const item = await MenuItem.create({
    shop: shopId,
    name,
    description,
    category,
    price,
    image: imagePath,
    variants: [{ label: "Regular", price }],
    inventoryEnabled: tracked,
    inventoryStock: tracked ? stock.value : null,
    // Creating a tracked item with an initial quantity but no explicit default
    // treats that first quantity as the daily baseline; the vendor can change
    // either value independently afterwards.
    defaultStock: defaultStock.value !== undefined
      ? defaultStock.value
      : tracked
        ? stock.value
        : null,
    prepTimeMinutes: prep.value,
    // A blank selection keeps the legacy `unknown` value; the vendor can
    // classify the item later on the same page.
    foodType: foodType.value,
    manualAvailable: availableValue,
  });

  applyEffectiveAvailability(item);
  await item.save();
  return { ok: true, item };
}
