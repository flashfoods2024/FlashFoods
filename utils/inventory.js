import mongoose from "mongoose";
import { getCategoryWindow } from "./category-timings.js";
import { FOOD_TYPE_LABELS, FOOD_TYPE_UNKNOWN } from "./food-type.js";
import { MenuItem } from "../models/MenuItem.js";
import { Order } from "../models/Order.js";
import { allocateDailyNumber, dailyBusinessDateFor } from "./daily-order-number.js";
import {
  supportsMongoTransactions,
  withMenuMutationLock,
} from "./menu-reset.js";
import { releaseSlot } from "./pickup-slots.js";

export const MAX_INVENTORY_QUANTITY = 1_000_000_000;
export const MAX_PREP_TIME_MINUTES = 240;
// Single documented low-stock rule, used by the inventory page and its server
// summary. A tracked item is low stock when 0 < current stock <= threshold.
// "In stock" therefore includes low-stock items; "low" is a subset of it.
export const LOW_STOCK_THRESHOLD = 5;
export const PENDING_PAYMENT_TTL_MS = 60 * 60 * 1000;
// Compatibility name for callers and reports written during the reservation
// implementation. Pending payments no longer hold inventory.
export const PENDING_PAYMENT_RESERVATION_TTL_MS = PENDING_PAYMENT_TTL_MS;

export class InventoryError extends Error {
  constructor(code, message, { itemName = null, itemId = null } = {}) {
    super(message);
    this.name = "InventoryError";
    this.code = code;
    this.itemName = itemName;
    this.itemId = itemId ? String(itemId) : null;
  }
}

function isPlainInteger(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_INVENTORY_QUANTITY;
}

/** Parse an inventory quantity without accepting decimals, NaN, infinity or exponents. */
export function parseInventoryQuantity(value, { required = false } = {}) {
  if (value === undefined || value === null || String(value).trim() === "") {
    return required ? { ok: false, error: "Enter a whole-number stock quantity." } : { ok: true, value: undefined };
  }

  const raw = typeof value === "number" ? value : String(value).trim();
  if (typeof raw === "string" && !/^\d+$/.test(raw)) {
    return { ok: false, error: "Stock quantity must be a non-negative whole number." };
  }

  const parsed = Number(raw);
  if (!isPlainInteger(parsed)) {
    return { ok: false, error: "Stock quantity must be between 0 and 1,000,000,000." };
  }
  return { ok: true, value: parsed };
}

/**
 * Parse a per-item preparation time. Blank/absent clears it; accepted values
 * are whole minutes from 1 to MAX_PREP_TIME_MINUTES.
 */
export function parsePrepTimeMinutes(value) {
  if (value === undefined || value === null || String(value).trim() === "") {
    return { ok: true, value: null };
  }

  const raw = typeof value === "number" ? value : String(value).trim();
  if (typeof raw === "string" && !/^\d+$/.test(raw)) {
    return { ok: false, error: "Preparation time must be a whole number of minutes." };
  }

  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_PREP_TIME_MINUTES) {
    return {
      ok: false,
      error: `Preparation time must be between 1 and ${MAX_PREP_TIME_MINUTES} minutes.`,
    };
  }
  return { ok: true, value: parsed };
}

function optionalQuantity(value) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function optionalPrepTime(value) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= MAX_PREP_TIME_MINUTES
    ? parsed
    : null;
}

/** Parse the explicit boolean values accepted by the JSON and HTML clients. */
export function parseInventoryEnabled(value) {
  if (value === true || value === "true" || value === "1" || value === "on") return true;
  if (value === false || value === "false" || value === "0" || value === "off") return false;
  return null;
}

export function getPhysicalQuantity(item) {
  const value = Number(item?.inventoryStock);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/**
 * Historical reservation counters are intentionally read-only audit data. They
 * are never subtracted from current stock or used as an orderability guard.
 */
export function getReservedQuantity(item) {
  const value = Number(item?.inventoryReserved);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function getManualAvailability(item) {
  if (typeof item?.manualAvailable === "boolean") return item.manualAvailable;

  // Items created by the earlier reservation implementation could have
  // `available:false` solely because stale reservations exhausted the derived
  // sellable count. Treat that legacy exhaustion as manual availability when
  // on-hand stock is positive. New writes always persist manualAvailable.
  if (
    item?.inventoryEnabled === true &&
    item?.available === false &&
    getPhysicalQuantity(item) > 0 &&
    getReservedQuantity(item) >= getPhysicalQuantity(item)
  ) {
    return true;
  }
  return item?.available !== false;
}

/** Current tracked quantity. Legacy inventoryReserved is deliberately ignored. */
export function getSellableQuantity(item) {
  if (item?.inventoryEnabled !== true) return null;
  return getPhysicalQuantity(item);
}

/**
 * Can this item be ordered now?
 *
 * `options.categoryTimings` (Shop.categoryTimings) and `options.now` apply the
 * shop's category time windows. A decorated item also carries
 * `categoryClosed`, so later checks (menu sorting, templates) keep the same
 * answer without repeating the shop context. Only a closed category window
 * blocks ordering; before/open windows are pickup-window guidance.
 */
export function isMenuItemOrderable(item, options = {}) {
  if (!item || !getManualAvailability(item)) return false;
  if (item.categoryClosed === true) return false;
  if (
    options.categoryTimings &&
    getCategoryWindow(options.categoryTimings, item.category, options.now)?.state === "closed"
  ) {
    return false;
  }
  if (item.inventoryEnabled === true) return getPhysicalQuantity(item) > 0;
  return true;
}

/**
 * 3-tier availability order for menus:
 *   0 = orderable now
 *   1 = unavailable today only because the category window is closed
 *   2 = permanently unavailable (manual off, out of stock, other reasons)
 * Manual/stock checks win over category-closed so an item switched off stays
 * in tier 2 even when its category window is also closed.
 */
export function getMenuItemAvailabilityTier(item) {
  if (!item) return 2;
  if (
    item.categoryClosed === true &&
    isMenuItemOrderable({ ...item, categoryClosed: false })
  ) {
    return 1;
  }
  return isMenuItemOrderable(item) ? 0 : 2;
}

export function isOutOfStock(item) {
  return item?.inventoryEnabled === true &&
    getManualAvailability(item) &&
    getPhysicalQuantity(item) <= 0;
}

/**
 * Stock classification used by the inventory page.
 *   untracked – inventory tracking disabled (unlimited)
 *   out       – tracked, zero or negative sellable stock
 *   low       – tracked, above zero but at/below LOW_STOCK_THRESHOLD
 *   in        – tracked and comfortably in stock
 */
export function getStockState(item) {
  if (item?.inventoryEnabled !== true) return "untracked";
  const quantity = getPhysicalQuantity(item);
  if (quantity <= 0) return "out";
  if (quantity <= LOW_STOCK_THRESHOLD) return "low";
  return "in";
}

/** Page-level counters for the inventory overview. */
export function summarizeInventory(items = []) {
  const summary = {
    total: items.length,
    tracked: 0,
    unlimited: 0,
    inStock: 0,
    lowStock: 0,
    outOfStock: 0,
  };
  for (const item of items) {
    const state = getStockState(item);
    if (state === "untracked") {
      summary.unlimited += 1;
      continue;
    }
    summary.tracked += 1;
    if (state === "out") {
      summary.outOfStock += 1;
    } else {
      summary.inStock += 1;
      if (state === "low") summary.lowStock += 1;
    }
  }
  return summary;
}

/** Apply effective availability while preserving the vendor's manual choice. */
export function applyEffectiveAvailability(item) {
  if (!item) return item;
  const manual = getManualAvailability(item);
  if (item.manualAvailable === null || item.manualAvailable === undefined) {
    item.manualAvailable = manual;
  }
  item.available = manual && (
    item.inventoryEnabled !== true || getPhysicalQuantity(item) > 0
  );
  return item;
}

export function inventorySummary(item) {
  const enabled = item?.inventoryEnabled === true;
  const quantity = getSellableQuantity(item);
  const manualAvailable = getManualAvailability(item);
  return {
    enabled,
    quantity,
    physicalQuantity: item?.inventoryStock == null ? null : getPhysicalQuantity(item),
    // Kept for audit displays and old API consumers; it is not part of quantity.
    reservedQuantity: getReservedQuantity(item),
    manualAvailable,
    outOfStock: isOutOfStock(item),
    available: isMenuItemOrderable(item),
    defaultStock: optionalQuantity(item?.defaultStock),
    prepTimeMinutes: optionalPrepTime(item?.prepTimeMinutes),
    stockState: getStockState(item),
    lowStock: getStockState(item) === "low",
    updatedAt: item?.inventoryUpdatedAt || null,
  };
}

/**
 * Add effective inventory fields to a lean menu item for templates and APIs.
 * `options.categoryTimings` applies the shop's category windows to the copy.
 */
export function decorateMenuItem(item, options = {}) {
  if (!item) return item;
  const copy = { ...item };
  const manualAvailable = getManualAvailability(copy);
  copy.manualAvailable = manualAvailable;
  copy.categoryWindow = options.categoryTimings
    ? getCategoryWindow(options.categoryTimings, copy.category, options.now)
    : null;
  copy.categoryClosed = Boolean(copy.categoryWindow && copy.categoryWindow.state === "closed");
  copy.categoryPickupWindow =
    copy.categoryWindow &&
    (copy.categoryWindow.state === "before" || copy.categoryWindow.state === "open")
      ? copy.categoryWindow.label
      : null;
  copy.available = isMenuItemOrderable(copy);
  copy.outOfStock = isOutOfStock(copy);
  copy.availabilityTier = getMenuItemAvailabilityTier(copy);
  copy.defaultStock = optionalQuantity(copy.defaultStock);
  copy.prepTimeMinutes = optionalPrepTime(copy.prepTimeMinutes);
  copy.stockState = getStockState(copy);
  copy.inventory = inventorySummary(copy);
  return copy;
}

export function serializeMenuItem(item) {
  const decorated = decorateMenuItem(
    typeof item?.toObject === "function" ? item.toObject() : item,
  );
  if (!decorated) return null;
  return {
    _id: String(decorated._id),
    name: decorated.name,
    description: decorated.description,
    category: decorated.category,
    foodType: decorated.foodType || FOOD_TYPE_UNKNOWN,
    foodTypeLabel: FOOD_TYPE_LABELS[decorated.foodType] || FOOD_TYPE_LABELS.unknown,
    price: decorated.price,
    image: decorated.image,
    available: decorated.available,
    manualAvailable: decorated.manualAvailable,
    outOfStock: decorated.outOfStock,
    defaultStock: decorated.defaultStock,
    prepTimeMinutes: decorated.prepTimeMinutes,
    stockState: decorated.stockState,
    variants: decorated.variants,
    inventory: decorated.inventory,
  };
}

// Reservation records remain on old orders for auditability, but are never an
// active business input after the direct-stock migration.
export function activeInventoryReservation() {
  return null;
}

function orderItemsFor(orderItems = []) {
  const quantities = new Map();
  for (const line of orderItems) {
    if (line?.status === "removed") continue;
    const id = line?.menuItem ? String(line.menuItem) : "";
    const quantity = Number(line?.quantity);
    if (!mongoose.isValidObjectId(id) || !Number.isSafeInteger(quantity) || quantity < 1) continue;
    quantities.set(id, (quantities.get(id) || 0) + quantity);
  }
  return [...quantities.entries()].map(([menuItem, quantity]) => ({ menuItem, quantity }));
}

function sessionOptions(session) {
  return session ? { session } : {};
}

function menuItemName(doc, id) {
  return doc?.name || `Menu item ${String(id).slice(-6)}`;
}

async function emitInventoryChange(item) {
  try {
    // Dynamic import avoids a module cycle: socket/index.js decorates menu
    // items through this module.
    const { emitMenuAvailability } = await import("../socket/index.js");
    emitMenuAvailability(item?.shop, [serializeMenuItem(item)]);
  } catch (error) {
    console.error("[Inventory] availability broadcast failed:", error?.message || error);
  }
}

async function refreshAvailability(id, shopId, item, session) {
  applyEffectiveAvailability(item);
  await MenuItem.updateOne(
    { _id: id, shop: shopId },
    { $set: { available: item.available, inventoryUpdatedAt: new Date() } },
    sessionOptions(session),
  );
  await emitInventoryChange(item);
  return item;
}

async function restoreStockItemsUnsafe({ shopId, items, session }) {
  const requested = orderItemsFor(items);
  const restored = [];
  try {
    for (const entry of requested) {
      const current = await MenuItem.findOne(
        { _id: entry.menuItem, shop: shopId },
        null,
        sessionOptions(session),
      ).lean();
      if (!current) {
        throw new InventoryError(
          "INVENTORY_ITEM_MISSING",
          "A menu item from the confirmed order no longer exists.",
          { itemId: entry.menuItem },
        );
      }
      if (current.inventoryEnabled !== true) continue;

      const updated = await MenuItem.findOneAndUpdate(
        { _id: entry.menuItem, shop: shopId },
        {
          $inc: { inventoryStock: entry.quantity },
          $set: { inventoryUpdatedAt: new Date() },
        },
        { ...sessionOptions(session), new: true },
      );
      if (!updated) {
        throw new InventoryError(
          "INVENTORY_RESTORE_FAILED",
          `Could not restore stock for ${menuItemName(current, entry.menuItem)}.`,
          { itemName: menuItemName(current, entry.menuItem), itemId: entry.menuItem },
        );
      }
      restored.push(entry);
      await refreshAvailability(entry.menuItem, shopId, updated, session);
    }
    return restored;
  } catch (error) {
    if (!session && restored.length) {
      for (const entry of restored) {
        const rolledBack = await MenuItem.findOneAndUpdate(
          { _id: entry.menuItem, shop: shopId, inventoryStock: { $gte: entry.quantity } },
          { $inc: { inventoryStock: -entry.quantity } },
          { new: true },
        );
        if (rolledBack) await refreshAvailability(entry.menuItem, shopId, rolledBack);
      }
    }
    throw error;
  }
}

/** Deduct direct stock for a confirmed order. Never touches inventoryReserved. */
async function deductStockItemsUnsafe({ shopId, orderItems, session }) {
  const requested = orderItemsFor(orderItems);
  const ids = requested.map((entry) => entry.menuItem);
  if (!ids.length) return [];

  const docs = await MenuItem.find(
    { shop: shopId, _id: { $in: ids } },
    null,
    sessionOptions(session),
  ).lean();
  const byId = new Map(docs.map((doc) => [String(doc._id), doc]));
  const deducted = [];

  try {
    for (const entry of requested) {
      const current = byId.get(entry.menuItem);
      if (!current || !isMenuItemOrderable(current)) {
        throw new InventoryError(
          "INVENTORY_UNAVAILABLE",
          `${menuItemName(current, entry.menuItem)} is no longer available in the requested quantity.`,
          { itemName: menuItemName(current, entry.menuItem), itemId: entry.menuItem },
        );
      }
      if (current.inventoryEnabled !== true) continue;

      // The conditional stock guard is the cross-process oversell protection.
      // A legacy `available:false` caused by reservation exhaustion is ignored;
      // manualAvailable is the authoritative vendor choice.
      const updated = await MenuItem.findOneAndUpdate(
        {
          _id: entry.menuItem,
          shop: shopId,
          inventoryEnabled: true,
          manualAvailable: { $ne: false },
          inventoryStock: { $gte: entry.quantity },
        },
        {
          $inc: { inventoryStock: -entry.quantity },
          $set: { inventoryUpdatedAt: new Date() },
        },
        { ...sessionOptions(session), new: true },
      );
      if (!updated) {
        throw new InventoryError(
          "INVENTORY_UNAVAILABLE",
          `${menuItemName(current, entry.menuItem)} is no longer available in the requested quantity.`,
          { itemName: menuItemName(current, entry.menuItem), itemId: entry.menuItem },
        );
      }
      deducted.push(entry);
      await refreshAvailability(entry.menuItem, shopId, updated, session);
    }
    return deducted;
  } catch (error) {
    if (!session && deducted.length) {
      await restoreStockItemsUnsafe({ shopId, items: deducted });
    }
    throw error;
  }
}

export function validateInventoryUpdate(item, { enabled: enabledRaw, quantity: quantityRaw } = {}) {
  const enabled = parseInventoryEnabled(enabledRaw);
  if (enabled === null) {
    return { ok: false, code: "INVALID_INVENTORY_ENABLED", error: "Inventory tracking must be enabled or disabled." };
  }

  const parsedQuantity = parseInventoryQuantity(quantityRaw, { required: enabled });
  if (!parsedQuantity.ok) {
    return { ok: false, code: "INVALID_INVENTORY_QUANTITY", error: parsedQuantity.error };
  }

  return {
    ok: true,
    enabled,
    quantity: parsedQuantity.value,
    // Exposed for audit/debug compatibility only. It never constrains stock.
    reserved: getReservedQuantity(item),
  };
}

/**
 * Update one menu item's vendor-controlled inventory state.
 *
 * Every field is optional and independent:
 *   enabled          – turn tracking on/off (existing value when omitted)
 *   quantity         – current sellable stock (existing value when omitted)
 *   defaultStock     – daily baseline; never touches current stock unless the
 *                      caller explicitly sends quantity too
 *   prepTimeMinutes  – per-item preparation time; null/"" clears it
 *
 * Field-level omissions are what let the inventory page save current stock,
 * default stock and preparation time without overwriting each other.
 */
export async function updateMenuItemInventory({
  shopId,
  itemId,
  enabled,
  quantity,
  defaultStock,
  prepTimeMinutes,
} = {}) {
  const normalizedShopId = String(shopId || "");
  const normalizedItemId = String(itemId || "");
  if (!mongoose.isValidObjectId(normalizedShopId) || !mongoose.isValidObjectId(normalizedItemId)) {
    throw new InventoryError("INVALID_MENU_ITEM", "Invalid menu item id.");
  }

  return withMenuMutationLock(normalizedShopId, async () => {
    const item = await MenuItem.findOne({ _id: normalizedItemId, shop: normalizedShopId });
    if (!item) throw new InventoryError("MENU_ITEM_NOT_FOUND", "Menu item not found.");

    const context = { itemName: item.name, itemId: item._id };

    const nextEnabled = enabled === undefined
      ? item.inventoryEnabled === true
      : parseInventoryEnabled(enabled);
    if (nextEnabled === null) {
      throw new InventoryError(
        "INVALID_INVENTORY_ENABLED",
        "Inventory tracking must be enabled or disabled.",
        context,
      );
    }

    let nextQuantity = quantity === undefined ? undefined : getPhysicalQuantity(item);
    if (quantity !== undefined) {
      const parsed = parseInventoryQuantity(quantity, { required: nextEnabled });
      if (!parsed.ok) {
        throw new InventoryError("INVALID_INVENTORY_QUANTITY", parsed.error, context);
      }
      nextQuantity = parsed.value;
    }
    // Enabling tracking for the first time needs an explicit quantity; an
    // already-tracked item keeps its current stock when only other fields change.
    if (nextEnabled && nextQuantity === undefined && item.inventoryStock == null) {
      throw new InventoryError(
        "INVALID_INVENTORY_QUANTITY",
        "Enter a whole-number stock quantity.",
        context,
      );
    }

    let nextDefaultStock;
    if (defaultStock !== undefined) {
      if (defaultStock === null || String(defaultStock).trim() === "") {
        nextDefaultStock = null;
      } else {
        const parsed = parseInventoryQuantity(defaultStock);
        if (!parsed.ok) {
          throw new InventoryError("INVALID_DEFAULT_STOCK", parsed.error, context);
        }
        nextDefaultStock = parsed.value;
      }
    }

    let nextPrepTime;
    if (prepTimeMinutes !== undefined) {
      const parsed = parsePrepTimeMinutes(prepTimeMinutes);
      if (!parsed.ok) {
        throw new InventoryError("INVALID_PREP_TIME", parsed.error, context);
      }
      nextPrepTime = parsed.value;
    }

    const manualAvailable = getManualAvailability(item);
    const stockForAvailability =
      nextQuantity !== undefined ? nextQuantity : getPhysicalQuantity(item);
    const update = {
      $set: {
        manualAvailable,
        inventoryEnabled: nextEnabled,
        available: manualAvailable && (!nextEnabled || stockForAvailability > 0),
        inventoryUpdatedAt: new Date(),
      },
    };
    if (nextQuantity !== undefined) update.$set.inventoryStock = nextQuantity;
    if (nextDefaultStock !== undefined) update.$set.defaultStock = nextDefaultStock;
    if (nextPrepTime !== undefined) update.$set.prepTimeMinutes = nextPrepTime;

    const updated = await MenuItem.findOneAndUpdate(
      { _id: normalizedItemId, shop: normalizedShopId },
      update,
      { new: true, runValidators: true },
    );
    if (!updated) {
      throw new InventoryError(
        "INVENTORY_CONFLICT",
        "Stock changed while this update was being saved. Refresh and try again.",
        context,
      );
    }
    return serializeMenuItem(updated);
  });
}

function deductionSnapshot(items) {
  return {
    status: items.length ? "deducted" : "none",
    items,
    deductedAt: items.length ? new Date() : null,
    restoredAt: null,
  };
}

/**
 * Create an order without reserving or changing stock. Confirmation is a
 * separate operation so pending and failed payments never consume inventory.
 */
export async function createOrderWithInventory({ shopId, orderData } = {}) {
  const normalizedShopId = String(shopId || "");
  if (!mongoose.isValidObjectId(normalizedShopId)) {
    throw new InventoryError("INVALID_SHOP", "Invalid shop id.");
  }

  // One timestamp per creation: the counter key and the persisted
  // dailyOrderDate derive from the same instant, so an order created on an
  // IST midnight boundary can never disagree with itself. A gap left when
  // Order.create fails afterwards is skipped, never reassigned.
  const dailyOrderDate = dailyBusinessDateFor(new Date());
  const dailyOrderNumber = await allocateDailyNumber({
    shopId: normalizedShopId,
    businessDate: dailyOrderDate,
  });

  return Order.create({
    ...orderData,
    shop: normalizedShopId,
    dailyOrderNumber,
    dailyOrderDate,
    checkoutAttemptId: orderData?.checkoutAttemptId || undefined,
    inventoryDeduction: orderData?.inventoryDeduction || { status: "none", items: [] },
  });
}

/**
 * Atomically confirm a pending order and deduct its direct stock once.
 * Transactions make the order ledger and stock change one commit. The
 * standalone fallback claims the order first, uses conditional stock updates,
 * and compensates if a later step fails.
 */
export async function confirmOrderWithInventory({
  orderId,
  shopId,
  orderUpdate = {},
} = {}) {
  const normalizedOrderId = String(orderId || "");
  const normalizedShopId = String(shopId || "");
  if (!mongoose.isValidObjectId(normalizedOrderId) || !mongoose.isValidObjectId(normalizedShopId)) {
    return { order: null, changed: false, reason: "invalid_id" };
  }

  return withMenuMutationLock(normalizedShopId, async () => {
    const confirmInSession = async (session) => {
      const pending = await Order.findOne(
        { _id: normalizedOrderId, shop: normalizedShopId, status: "pending_payment" },
        null,
        sessionOptions(session),
      );
      if (!pending) {
        const existing = await Order.findOne(
          { _id: normalizedOrderId, shop: normalizedShopId },
          null,
          sessionOptions(session),
        );
        return {
          order: existing,
          changed: false,
          reason: existing?.status === "paid" ? "already_confirmed" : "conflict",
        };
      }

      const items = orderItemsFor(pending.items);
      const deducted = await deductStockItemsUnsafe({
        shopId: normalizedShopId,
        orderItems: items,
        session,
      });
      pending.set({
        ...orderUpdate,
        status: "paid",
        inventoryDeduction: deductionSnapshot(deducted),
      });
      if (session) await pending.save({ session });
      else await pending.save();
      return { order: pending, changed: true };
    };

    if (supportsMongoTransactions()) {
      const session = await mongoose.startSession();
      let result;
      try {
        await session.withTransaction(async () => {
          result = await confirmInSession(session);
        });
        return result;
      } finally {
        await session.endSession();
      }
    }

    const claimed = await Order.findOneAndUpdate(
      {
        _id: normalizedOrderId,
        shop: normalizedShopId,
        status: "pending_payment",
        $or: [
          { "inventoryDeduction.status": "none" },
          { "inventoryDeduction.status": { $exists: false } },
        ],
      },
      { $set: { "inventoryDeduction.status": "deducting", "inventoryDeduction.deductedAt": null } },
      { new: true },
    );
    if (!claimed) {
      const existing = await Order.findOne({ _id: normalizedOrderId, shop: normalizedShopId });
      return {
        order: existing,
        changed: false,
        reason: existing?.status === "paid" ? "already_confirmed" : "conflict",
      };
    }

    let deducted = [];
    try {
      deducted = await deductStockItemsUnsafe({
        shopId: normalizedShopId,
        orderItems: orderItemsFor(claimed.items),
      });
      const confirmed = await Order.findOneAndUpdate(
        {
          _id: normalizedOrderId,
          shop: normalizedShopId,
          status: "pending_payment",
          "inventoryDeduction.status": "deducting",
        },
        {
          $set: {
            ...orderUpdate,
            status: "paid",
            inventoryDeduction: deductionSnapshot(deducted),
          },
        },
        { new: true },
      );
      if (!confirmed) throw new InventoryError("INVENTORY_CONFIRMATION_CONFLICT", "The order changed while stock was being confirmed.");
      return { order: confirmed, changed: true };
    } catch (error) {
      if (deducted.length) await restoreStockItemsUnsafe({ shopId: normalizedShopId, items: deducted });
      await Order.updateOne(
        { _id: normalizedOrderId, shop: normalizedShopId, status: "pending_payment", "inventoryDeduction.status": "deducting" },
        { $set: { "inventoryDeduction.status": "none", "inventoryDeduction.items": [], "inventoryDeduction.deductedAt": null } },
      );
      throw error;
    }
  });
}

// Deprecated compatibility entry point. There is no reservation to release.
export async function releaseInventoryItems() {
  return { ok: true, changed: false, reason: "reservations_deprecated" };
}

// Deprecated compatibility entry point. Historical reservation fields are not
// mutated by normal payment failure or cancellation cleanup.
export async function releaseInventoryForOrder() {
  return { ok: true, changed: false, reason: "reservations_deprecated" };
}

function deductionItems(order) {
  return (order?.inventoryDeduction?.items || []).map((entry) => ({
    menuItem: entry.menuItem,
    quantity: Number(entry.quantity),
  }));
}

/** Restore direct stock for a cancelled confirmed order exactly once. */
export async function restoreInventoryForOrder({ orderId, shopId } = {}) {
  const normalizedOrderId = String(orderId || "");
  const normalizedShopId = String(shopId || "");
  if (!mongoose.isValidObjectId(normalizedOrderId) || !mongoose.isValidObjectId(normalizedShopId)) {
    return { ok: false, reason: "invalid_id" };
  }

  return withMenuMutationLock(normalizedShopId, async () => {
    const restoreInSession = async (session) => {
      const order = await Order.findOne(
        { _id: normalizedOrderId, shop: normalizedShopId, status: "cancelled" },
        null,
        sessionOptions(session),
      );
      if (!order) return { ok: false, reason: "not_found" };
      const state = order.inventoryDeduction?.status || "none";
      if (state === "none" || state === "restored") return { ok: true, changed: false, order };
      if (state !== "deducted") return { ok: true, changed: false, reason: "busy", order };

      order.inventoryDeduction.status = "restoring";
      if (session) await order.save({ session });
      else await order.save();
      try {
        await restoreStockItemsUnsafe({ shopId: normalizedShopId, items: deductionItems(order), session });
        order.inventoryDeduction.status = "restored";
        order.inventoryDeduction.restoredAt = new Date();
        if (session) await order.save({ session });
        else await order.save();
        return { ok: true, changed: true, order };
      } catch (error) {
        order.inventoryDeduction.status = "deducted";
        if (session) await order.save({ session });
        else await order.save();
        throw error;
      }
    };

    if (supportsMongoTransactions()) {
      const session = await mongoose.startSession();
      let result;
      try {
        await session.withTransaction(async () => { result = await restoreInSession(session); });
        return result;
      } finally {
        await session.endSession();
      }
    }
    return restoreInSession(null);
  });
}

function activeQuantities(order) {
  const quantities = new Map();
  for (const line of order?.items || []) {
    if (line?.status === "removed") continue;
    const id = line?.menuItem ? String(line.menuItem) : "";
    const quantity = Number(line?.quantity);
    if (!mongoose.isValidObjectId(id) || !Number.isSafeInteger(quantity) || quantity < 1) continue;
    quantities.set(id, (quantities.get(id) || 0) + quantity);
  }
  return quantities;
}

/** Restore only lines removed by the vendor adjustment flow. */
export async function releaseRemovedInventoryForOrder({ orderId, shopId } = {}) {
  const normalizedOrderId = String(orderId || "");
  const normalizedShopId = String(shopId || "");
  if (!mongoose.isValidObjectId(normalizedOrderId) || !mongoose.isValidObjectId(normalizedShopId)) {
    return { ok: false, reason: "invalid_id" };
  }

  return withMenuMutationLock(normalizedShopId, async () => {
    const order = await Order.findOne({ _id: normalizedOrderId, shop: normalizedShopId });
    if (!order) return { ok: false, reason: "not_found" };
    const ledger = order.inventoryDeduction;
    if (!ledger || !["deducted", "restoring"].includes(ledger.status)) {
      return { ok: true, changed: false };
    }

    const active = activeQuantities(order);
    const restore = [];
    const remaining = [];
    for (const entry of ledger.items || []) {
      const id = String(entry.menuItem);
      const original = Number(entry.quantity) || 0;
      const keep = Math.min(original, active.get(id) || 0);
      if (original > keep) restore.push({ menuItem: id, quantity: original - keep });
      if (keep > 0) remaining.push({ menuItem: id, quantity: keep });
    }
    if (!restore.length) return { ok: true, changed: false };

    ledger.status = "restoring";
    await order.save();
    try {
      await restoreStockItemsUnsafe({ shopId: normalizedShopId, items: restore });
      ledger.items = remaining;
      ledger.status = remaining.length ? "deducted" : "restored";
      ledger.restoredAt = remaining.length ? null : new Date();
      await order.save();
      return { ok: true, changed: true };
    } catch (error) {
      ledger.status = "deducted";
      await order.save();
      throw error;
    }
  });
}

/** Complete pickup only; stock was already deducted at payment confirmation. */
export async function completeOrderWithInventory({ orderId, shopId, completion = {} } = {}) {
  const normalizedOrderId = String(orderId || "");
  const normalizedShopId = String(shopId || "");
  if (!mongoose.isValidObjectId(normalizedOrderId) || !mongoose.isValidObjectId(normalizedShopId)) return null;
  return withMenuMutationLock(normalizedShopId, async () => Order.findOneAndUpdate(
    {
      _id: normalizedOrderId,
      shop: normalizedShopId,
      $or: [
        { status: "ready_for_pickup" },
        { status: "out_for_delivery", fulfillmentType: "delivery" },
      ],
    },
    { $set: completion },
    { new: true },
  ));
}

/** Cancel a pending payment without touching stock or legacy reservations. */
export async function cancelPendingPaymentOrder({ orderId, shopId } = {}) {
  const normalizedOrderId = String(orderId || "");
  const normalizedShopId = String(shopId || "");
  if (!mongoose.isValidObjectId(normalizedOrderId) || !mongoose.isValidObjectId(normalizedShopId)) {
    return { ok: false, reason: "invalid_id" };
  }

  const cancelled = await Order.findOneAndUpdate(
    { _id: normalizedOrderId, shop: normalizedShopId, status: "pending_payment" },
    { $set: { status: "cancelled", paymentNote: "payment_initiation_failed", cancellationActor: "system" } },
    { new: true },
  );
  if (!cancelled) return { ok: false, reason: "conflict" };
  return { ok: true, order: cancelled };
}

/** Legacy name retained for menu deletion callers; reservations are inactive. */
export async function hasActiveInventoryReservations() {
  return false;
}

/**
 * Cancel abandoned pending-payment orders. Since pending payments never hold
 * stock in the direct model, this only cancels the order and releases its slot.
 */
export async function expireStalePendingPaymentOrders({
  now = new Date(),
  ttlMs = PENDING_PAYMENT_TTL_MS,
  shopId = null,
  // Orders the payment reconciler could not prove unpaid. They must not be
  // cancelled on age alone: the gateway may have captured the money.
  skipOrderIds = [],
} = {}) {
  const cutoff = new Date(now.getTime() - ttlMs);
  const query = { status: "pending_payment", createdAt: { $lte: cutoff } };
  if (shopId) query.shop = shopId;
  const skip = (Array.isArray(skipOrderIds) ? skipOrderIds : []).filter((id) =>
    mongoose.isValidObjectId(String(id)),
  );
  if (skip.length) query._id = { $nin: skip };

  const stale = await Order.find(query).select("_id shop pickupTime").lean();
  const expired = [];
  const failed = [];
  const expiredShops = new Set();
  for (const order of stale) {
    const cancelled = await Order.findOneAndUpdate(
      { _id: order._id, shop: order.shop, status: "pending_payment" },
      { $set: { status: "cancelled", paymentNote: "payment_expired", cancellationActor: "system" } },
      { new: true },
    );
    if (!cancelled) continue;
    try {
      await releaseSlot(cancelled.shop, cancelled.pickupTime);
      expired.push(String(cancelled._id));
      expiredShops.add(String(cancelled.shop));
    } catch (error) {
      console.error("[Inventory] expired slot release failed:", String(cancelled._id), error?.message || error);
      failed.push(String(cancelled._id));
    }
  }
  return { examined: stale.length, expired, failed, expiredShops: [...expiredShops] };
}
