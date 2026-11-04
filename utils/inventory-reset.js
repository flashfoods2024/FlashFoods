import mongoose from "mongoose";
import { MenuItem } from "../models/MenuItem.js";
import { Shop } from "../models/Shop.js";
import { InventoryReset } from "../models/InventoryReset.js";
import { withMenuMutationLock } from "./menu-reset.js";
import { normalizeTime, parseTimeToMinutes } from "./shop-hours.js";
import {
  getManualAvailability,
  getPhysicalQuantity,
  serializeMenuItem,
} from "./inventory.js";

/**
 * Daily inventory reset.
 *
 * Current stock is restored to each item's configured default stock at the
 * shop's local reset time. The rules that make this safe:
 *
 *  - Each shop has one IANA timezone (`Shop.timezone`, default Asia/Kolkata)
 *    and one reset time (`Shop.inventoryResetTime`, default 00:00). The
 *    business date and due check are always evaluated in that timezone, never
 *    in the server's local timezone.
 *  - A scheduled run claims a unique `InventoryReset` record for
 *    (shop, business date). A second runner — another instance, a restart, a
 *    manual retry — hits the unique index and does nothing.
 *  - The reset runs under the shop mutation lock and each item update is
 *    conditional on `inventoryStock` still matching the value that was read and
 *    on `inventoryUpdatedAt` not being newer than the run's start. A purchase or
 *    vendor edit that lands during the reset therefore wins: the item is counted
 *    as skipped instead of being overwritten.
 *  - A stale `running` claim (process died mid-run) is taken over after
 *    RESET_STALE_CLAIM_MS so a restart completes the reset.
 *  - Only tracked items are touched; untracked (unlimited) items and items with
 *    no default stock are left alone. Orders, invoices and menu items without
 *    tracking are never modified.
 */

export const DEFAULT_TIME_ZONE = "Asia/Kolkata";
export const RESET_STALE_CLAIM_MS = 5 * 60 * 1000;
export const DEFAULT_RESET_TIME = "00:00";
export const RESET_SWEEP_INTERVAL_MS = 60 * 1000;

let sweepInProgress = false;

function validTimeZone(value) {
  const candidate = String(value || "").trim();
  if (!candidate) return DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

/** The shop's effective timezone, always a value Intl accepts. */
export function timeZoneForShop(shop) {
  return validTimeZone(shop?.timezone);
}

/** YYYY-MM-DD calendar date in a timezone. */
export function businessDateFor(date = new Date(), timeZone = DEFAULT_TIME_ZONE) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: validTimeZone(timeZone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const value = (type) => parts.find((part) => part.type === type)?.value || "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

/** Minutes since local midnight in a timezone. */
export function minutesOfDayFor(date = new Date(), timeZone = DEFAULT_TIME_ZONE) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: validTimeZone(timeZone),
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const value = (type) => Number(parts.find((part) => part.type === type)?.value || 0);
  return value("hour") * 60 + value("minute");
}

/** Validate and canonicalise a shop's daily reset time (HH:MM). */
export function validateResetTime(value) {
  const normalized = normalizeTime(String(value ?? ""));
  if (normalized === null) {
    return { ok: false, error: "Daily reset time must be a valid time (HH:MM)." };
  }
  return { ok: true, value: normalized };
}

/** Store value with a safe fallback for legacy/invalid data. */
export function resetTimeForShop(shop) {
  return normalizeTime(String(shop?.inventoryResetTime ?? "")) || DEFAULT_RESET_TIME;
}

export async function getLatestReset(shopId) {
  if (!mongoose.isValidObjectId(shopId)) return null;
  return InventoryReset.findOne({ shop: shopId }).sort({ startedAt: -1 }).lean();
}

async function claimScheduledReset({ shopId, businessDate, timezone, resetTime, now }) {
  const existing = await InventoryReset.findOne({
    shop: shopId,
    businessDate,
    trigger: "scheduled",
  });

  if (existing?.status === "completed") return { claim: null, reason: "already_reset" };
  if (
    existing?.status === "running" &&
    existing.startedAt &&
    now.getTime() - new Date(existing.startedAt).getTime() < RESET_STALE_CLAIM_MS
  ) {
    return { claim: null, reason: "in_progress" };
  }

  if (!existing) {
    try {
      const claim = await InventoryReset.create({
        shop: shopId,
        businessDate,
        trigger: "scheduled",
        timezone,
        resetTime,
        status: "running",
        startedAt: now,
      });
      return { claim, reason: "claimed" };
    } catch (error) {
      // Unique (shop, businessDate) for scheduled runs: another instance won.
      if (error?.code === 11000) return { claim: null, reason: "already_reset" };
      throw error;
    }
  }

  // Take over a stale claim left behind by a crashed process.
  const claim = await InventoryReset.findOneAndUpdate(
    { _id: existing._id, status: "running", startedAt: existing.startedAt },
    { $set: { startedAt: now } },
    { new: true },
  );
  return claim ? { claim, reason: "resumed" } : { claim: null, reason: "in_progress" };
}

async function restoreDefaultStock({ shopId, startedAt }) {
  const items = await MenuItem.find({ shop: shopId, inventoryEnabled: true })
    .select("_id name inventoryStock defaultStock manualAvailable")
    .lean();

  let itemsReset = 0;
  let itemsSkipped = 0;
  let itemsUnchanged = 0;
  const changed = [];

  for (const item of items) {
    // An unset default must never become 0 via Number(null): that would reset
    // a stocked item to out of stock. Only a real, configured default is used.
    if (item.defaultStock === null || item.defaultStock === undefined) {
      itemsSkipped += 1;
      continue;
    }
    const target = Number(item.defaultStock);
    if (!Number.isSafeInteger(target) || target < 0) {
      itemsSkipped += 1;
      continue;
    }

    const current = getPhysicalQuantity(item);
    if (current === target) {
      itemsUnchanged += 1;
      continue;
    }

    const manualAvailable = getManualAvailability(item);
    const updated = await MenuItem.findOneAndUpdate(
      {
        _id: item._id,
        shop: shopId,
        inventoryEnabled: true,
        // Concurrency guard: only restore if stock is still what was read and
        // no purchase/edit has touched the item since this run started.
        inventoryStock: current,
        $or: [
          { inventoryUpdatedAt: null },
          { inventoryUpdatedAt: { $lte: startedAt } },
        ],
      },
      {
        $set: {
          inventoryStock: target,
          available: manualAvailable && target > 0,
          manualAvailable,
          inventoryUpdatedAt: new Date(),
        },
      },
      { new: true },
    );

    if (updated) {
      itemsReset += 1;
      changed.push(updated);
    } else {
      // A newer purchase or vendor adjustment won the race; keep it.
      itemsSkipped += 1;
    }
  }

  return { itemsReset, itemsSkipped, itemsUnchanged, changed };
}

async function broadcastReset(items) {
  if (!items.length) return;
  try {
    // Dynamic import avoids the socket -> inventory -> reset module cycle.
    const { emitMenuAvailability } = await import("../socket/index.js");
    emitMenuAvailability(items[0].shop, items.map(serializeMenuItem));
  } catch (error) {
    console.error("[Inventory] reset broadcast failed:", error?.message || error);
  }
}

/**
 * Run one reset for one shop.
 *
 * `trigger: "scheduled"` is idempotent per business date; `"manual"` always
 * runs and is recorded for audit.
 */
export async function runInventoryReset({
  shopId,
  trigger = "manual",
  now = new Date(),
} = {}) {
  const normalizedShopId = String(shopId || "");
  if (!mongoose.isValidObjectId(normalizedShopId)) {
    return { ran: false, reason: "invalid_shop" };
  }
  if (!["scheduled", "manual"].includes(trigger)) {
    return { ran: false, reason: "invalid_trigger" };
  }

  const shop = await Shop.findById(normalizedShopId)
    .select("_id timezone inventoryResetTime isActive")
    .lean();
  if (!shop) return { ran: false, reason: "shop_not_found" };

  const timezone = timeZoneForShop(shop);
  const businessDate = businessDateFor(now, timezone);
  const resetTime = resetTimeForShop(shop);

  let claim;
  if (trigger === "scheduled") {
    const claimed = await claimScheduledReset({
      shopId: normalizedShopId,
      businessDate,
      timezone,
      resetTime,
      now,
    });
    claim = claimed.claim;
    if (!claim) return { ran: false, reason: claimed.reason, businessDate };
  } else {
    claim = await InventoryReset.create({
      shop: normalizedShopId,
      businessDate,
      trigger: "manual",
      timezone,
      resetTime,
      status: "running",
      startedAt: now,
    });
  }

  try {
    const result = await withMenuMutationLock(normalizedShopId, () =>
      restoreDefaultStock({ shopId: normalizedShopId, startedAt: now }),
    );

    await InventoryReset.updateOne(
      { _id: claim._id },
      {
        $set: {
          status: "completed",
          completedAt: new Date(),
          itemsReset: result.itemsReset,
          itemsSkipped: result.itemsSkipped,
          itemsUnchanged: result.itemsUnchanged,
        },
      },
    );
    await broadcastReset(result.changed);

    return {
      ran: true,
      reason: "reset",
      businessDate,
      timezone,
      resetTime,
      itemsReset: result.itemsReset,
      itemsSkipped: result.itemsSkipped,
      itemsUnchanged: result.itemsUnchanged,
      resetId: String(claim._id),
    };
  } catch (error) {
    await InventoryReset.updateOne(
      { _id: claim._id },
      {
        $set: {
          status: "failed",
          completedAt: new Date(),
          error: String(error?.message || error).slice(0, 500),
        },
      },
    ).catch(() => {});
    throw error;
  }
}

/**
 * Run every reset that is due right now.
 *
 * A shop is due when its local time has passed its configured reset time and no
 * completed scheduled reset exists for the current business date. Checking the
 * record (instead of counting ticks) is what makes catch-up after downtime and
 * restarts work: a missed midnight reset simply runs on the next sweep.
 */
export async function runDueInventoryResets({ now = new Date() } = {}) {
  const shopIds = await MenuItem.distinct("shop", { inventoryEnabled: true });
  if (!shopIds.length) {
    return { shopsChecked: 0, resetsRun: 0, skipped: 0, failed: [] };
  }

  const shops = await Shop.find({ _id: { $in: shopIds } })
    .select("_id timezone inventoryResetTime isActive")
    .lean();

  let resetsRun = 0;
  let skipped = 0;
  const failed = [];

  for (const shop of shops) {
    if (shop.isActive === false) continue;

    const timezone = timeZoneForShop(shop);
    const resetTime = resetTimeForShop(shop);
    if (minutesOfDayFor(now, timezone) < parseTimeToMinutes(resetTime)) {
      continue; // not due yet today
    }

    const businessDate = businessDateFor(now, timezone);
    const existing = await InventoryReset.findOne({
      shop: shop._id,
      businessDate,
      trigger: "scheduled",
    })
      .select("status")
      .lean();
    if (existing?.status === "completed") {
      skipped += 1;
      continue;
    }

    try {
      const result = await runInventoryReset({
        shopId: shop._id,
        trigger: "scheduled",
        now,
      });
      if (result.ran) resetsRun += 1;
      else skipped += 1;
    } catch (error) {
      console.error(
        "[Inventory] reset failed for shop",
        String(shop._id),
        error?.message || error,
      );
      failed.push({ shopId: String(shop._id), error: String(error?.message || error) });
    }
  }

  return { shopsChecked: shops.length, resetsRun, skipped, failed };
}

/** Sweeper guard so overlapping intervals cannot double-run in one process. */
export async function sweepDueInventoryResets({ now = new Date() } = {}) {
  if (sweepInProgress) {
    return { shopsChecked: 0, resetsRun: 0, skipped: 0, failed: [], overlapping: true };
  }
  sweepInProgress = true;
  try {
    return await runDueInventoryResets({ now });
  } finally {
    sweepInProgress = false;
  }
}
