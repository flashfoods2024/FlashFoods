import mongoose from "mongoose";
import { MenuItem } from "../models/MenuItem.js";
import { discardSessionsForShop } from "../menu-import/store.js";

const menuMutationQueues = new Map();

async function acquireMenuMutationLock(shopId) {
  const normalizedShopId = String(shopId || "");
  if (!normalizedShopId) return () => {};

  const previous = menuMutationQueues.get(normalizedShopId) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  menuMutationQueues.set(normalizedShopId, current);

  await previous;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (menuMutationQueues.get(normalizedShopId) === current) {
      menuMutationQueues.delete(normalizedShopId);
    }
    release();
  };
}

/** Run a shop-scoped mutation while sharing the menu/reset lock. */
export async function withMenuMutationLock(shopId, work) {
  const release = await acquireMenuMutationLock(shopId);
  try {
    return await work();
  } finally {
    release();
  }
}

/**
 * Serialize menu mutations for one shop inside this application instance.
 *
 * The deployed app uses one Node process, and this prevents a reset from
 * racing with a menu create/edit/import confirmation in that process. MongoDB
 * still remains the authority for the scoped delete; a multi-instance
 * deployment would need a distributed lock before changing that topology.
 */
export async function menuMutationLock(req, res, next) {
  const shopId = String(req.vendorShopId || "");
  if (!shopId) return next();

  const unlock = await acquireMenuMutationLock(shopId);

  res.once("finish", unlock);
  res.once("close", unlock);
  return next();
}

export function supportsMongoTransactions() {
  try {
    const topologyType = mongoose.connection.getClient()?.topology?.description?.type;
    return topologyType === "ReplicaSetWithPrimary" || topologyType === "Sharded";
  } catch {
    return false;
  }
}

async function deleteScopedMenuItems(shopId) {
  const filter = { shop: new mongoose.Types.ObjectId(shopId) };

  if (!supportsMongoTransactions()) {
    // The local/standalone fallback has no second persistent menu collection
    // to leave referentially inconsistent. It is deliberately retryable and
    // idempotent if a transient failure interrupts the server-side delete.
    const result = await MenuItem.deleteMany(filter);
    return Number(result.deletedCount || 0);
  }

  const session = await mongoose.startSession();
  let deletedCount = 0;
  try {
    await session.withTransaction(async () => {
      const result = await MenuItem.deleteMany(filter, { session });
      deletedCount = Number(result.deletedCount || 0);
    });
    return deletedCount;
  } finally {
    await session.endSession();
  }
}

/**
 * Reset the menu contents for exactly one shop.
 *
 * MenuItem is the complete persistent menu boundary in this application:
 * categories and variants are embedded fields, not separate collections.
 * Orders, invoices, shop settings, accounts, and external images therefore
 * remain outside this operation by design.
 */
export async function resetVendorMenu({ shopId } = {}) {
  const normalizedShopId = String(shopId || "");
  if (!mongoose.isValidObjectId(normalizedShopId)) {
    return { ok: false, reason: "invalid_shop" };
  }

  return withMenuMutationLock(normalizedShopId, async () => {
    // This is the only persistent menu collection. Replica-set/sharded
    // deployments use a transaction; standalone deployments use the scoped,
    // retryable single-collection fallback above. No second menu entity exists
    // in the verified schema, so neither path can affect unrelated collections.
    const deletedMenuItems = await deleteScopedMenuItems(normalizedShopId);
    const stagedImports = await discardSessionsForShop(normalizedShopId);

    return {
      ok: true,
      deletedMenuItems,
      discardedImports: stagedImports.discarded,
      importCleanupErrors: stagedImports.errors,
    };
  });
}
