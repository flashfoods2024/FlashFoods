import { Shop } from "../models/Shop.js";
import { getShopAvailability, effectiveManualOpen } from "./shop-hours.js";

const lastPayloadByShop = new Map();
const SHOP_PROJECTION = {
  _id: 1,
  isOpen: 1,
  manualOverrideAt: 1,
  isActive: 1,
  openingTime: 1,
  closingTime: 1,
  updatedAt: 1,
};

function getShopId(shop) {
  const id = shop?._id ?? shop?.id;
  return id == null ? null : String(id);
}

function timestamp(value) {
  if (value == null) return null;
  const result = new Date(value).getTime();
  return Number.isFinite(result) ? result : null;
}

function isOlderObservation(incoming, current) {
  if (current.updatedAt !== null || incoming.updatedAt !== null) {
    if (incoming.updatedAt === null) return current.updatedAt !== null;
    if (current.updatedAt === null) return false;
    if (incoming.updatedAt !== current.updatedAt) {
      return incoming.updatedAt < current.updatedAt;
    }
  }

  if (incoming.evaluatedAt === null) return current.evaluatedAt !== null;
  if (current.evaluatedAt === null) return false;
  return incoming.evaluatedAt < current.evaluatedAt;
}

export function shopAvailabilityPayload(shop, now = new Date()) {
  const availability = getShopAvailability(shop, now);
  const isOpen = Boolean(shop) && shop.isOpen !== false;
  const isActive = Boolean(shop) && shop.isActive !== false;
  const manualClosed = Boolean(shop) && !effectiveManualOpen(shop, now);

  let reason = "open";
  if (!shop || !isActive) reason = "inactive";
  else if (manualClosed) reason = "manual";
  else if (!availability.withinHours) reason = "hours";

  return {
    isOpen,
    isActive,
    available: availability.available,
    label: availability.label,
    reason,
    configured: availability.configured,
    openingTime: availability.openingTime,
    closingTime: availability.closingTime,
    hoursLabel: availability.hoursLabel,
  };
}

function rememberShopAvailability(shop, now) {
  const payload = shopAvailabilityPayload(shop, now);
  const signature = JSON.stringify(payload);
  const shopId = getShopId(shop);
  const previous = shopId === null ? undefined : lastPayloadByShop.get(shopId);
  const incoming = {
    signature,
    updatedAt: timestamp(shop?.updatedAt),
    evaluatedAt: timestamp(now),
  };

  if (shopId !== null && previous && isOlderObservation(incoming, previous)) {
    return { changed: false, payload, entry: null, previous, shopId };
  }

  const changed = shopId === null || previous?.signature !== signature;
  const entry = { ...incoming };
  if (shopId !== null) lastPayloadByShop.set(shopId, entry);
  return { changed, payload, entry, previous, shopId };
}

export function recordShopAvailability(shop, now = new Date()) {
  return rememberShopAvailability(shop, now).changed;
}

export async function synchronizeShopAvailability({
  now = new Date(),
  onChange,
} = {}) {
  if (typeof onChange !== "function") {
    throw new TypeError("synchronizeShopAvailability requires an onChange callback");
  }

  const shops = await Shop.find({}, SHOP_PROJECTION).lean();
  let emitted = 0;
  let failed = 0;

  for (const shop of shops) {
    const { changed, payload, entry, previous, shopId } =
      rememberShopAvailability(shop, now);
    if (!changed) continue;

    try {
      await onChange(shop, payload, now);
      emitted += 1;
    } catch {
      failed += 1;
      if (shopId !== null && lastPayloadByShop.get(shopId) === entry) {
        if (previous === undefined) lastPayloadByShop.delete(shopId);
        else lastPayloadByShop.set(shopId, previous);
      }
    }
  }

  return { scanned: shops.length, emitted, failed };
}
