import { Server } from "socket.io";
import mongoose from "mongoose";
import { Order } from "../models/Order.js";
import { MenuItem } from "../models/MenuItem.js";
import { Shop } from "../models/Shop.js";
import { decorateMenuItem } from "../utils/inventory.js";
import { shopAvailabilityPayload } from "../utils/shop-availability.js";

let _io;

// Pending = paid orders awaiting vendor action. Shared by the real-time
// `vendor:join` snapshot, the broadcast helper, and the unit tests so the
// definition of "pending" lives in exactly one place.
export function countPendingOrders(shopId) {
  return Order.countDocuments({ shop: shopId, status: "paid" });
}

function isoDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function shopStatusPayload(shop, shopId = shop?._id, now = new Date()) {
  return {
    shopId: shopId ? String(shopId) : null,
    updatedAt: isoDate(shop?.updatedAt),
    evaluatedAt: new Date(now).toISOString(),
    deleted: !shop,
    ...shopAvailabilityPayload(shop),
  };
}

// One item's live menu state. Accepts a MenuItem document/lean object or an
// already-serialized item (which carries `inventory`).
export function menuAvailabilityPayload(item) {
  const decorated = item?.inventory ? item : decorateMenuItem(item);
  return {
    id: String(decorated._id),
    available: decorated.available !== false,
    outOfStock: !!decorated.outOfStock,
    quantity: decorated.inventory ? decorated.inventory.quantity : null,
  };
}

async function menuSnapshot(shopId) {
  const items = await MenuItem.find({ shop: shopId })
    .select("name inventoryEnabled inventoryStock manualAvailable available")
    .lean();
  return items.map(menuAvailabilityPayload);
}

export function initSocket(server) {
  _io = new Server(server);

  _io.on("connection", (socket) => {
    socket.on("vendor:join", async (shopId) => {
      if (!mongoose.isValidObjectId(shopId)) return;
      socket.join(`shop:${shopId}`);
      try {
        const shop = await Shop.findById(shopId)
          .select("isOpen isActive openingTime closingTime manualOverrideAt updatedAt")
          .lean();
        socket.emit("pending-count", await countPendingOrders(shopId));
        socket.emit("shop-status", shopStatusPayload(shop, shopId));
      } catch (err) {
        console.error("vendor:join snapshot error:", err);
      }
    });

    // Public availability has its own room; students must never join the
    // vendor room that also carries pending-order counts.
    socket.on("shop-availability:join", async (shopId) => {
      if (!mongoose.isValidObjectId(shopId)) return;
      socket.join(`shop-availability:${shopId}`);
      try {
        const shop = await Shop.findById(shopId)
          .select("isOpen isActive openingTime closingTime manualOverrideAt updatedAt")
          .lean();
        socket.emit("shop-availability", shopStatusPayload(shop, shopId));
      } catch (err) {
        console.error("shop-availability:join snapshot error:", err);
      }
    });

    // Students watching a menu join that shop's menu room. The snapshot is
    // sent on every join so a reconnect resynchronises stale client state.
    socket.on("menu:join", async (shopId) => {
      if (!mongoose.isValidObjectId(shopId)) return;
      socket.join(`menu:${shopId}`);
      try {
        const snapshot = await menuSnapshot(shopId);
        socket.emit("menu:availability", snapshot);
        socket.emit("menu:snapshot", snapshot);
      } catch (err) {
        console.error("menu:join snapshot error:", err);
      }
    });
  });
}

export function getIO() {
  return _io;
}

export async function emitPendingCount(shopId) {
  if (!_io) return;
  try {
    _io.to(`shop:${shopId}`).emit("pending-count", await countPendingOrders(shopId));
  } catch (err) {
    console.error("emitPendingCount error:", err);
  }
}

// A newly captured order. Distinct from `pending-count` (which also moves when a
// vendor accepts/rejects) so clients can react to *new* orders only.
export function emitNewOrder(shopId, orderId = null) {
  if (!_io || !shopId) return;
  _io.to(`shop:${shopId}`).emit("new_order", {
    shopId: String(shopId),
    orderId: orderId ? String(orderId) : null,
  });
}

export function emitShopStatus(shop, payload = shopStatusPayload(shop), evaluatedAt = new Date()) {
  if (!_io || !shop?._id) return;
  const status = {
    ...payload,
    shopId: String(shop._id),
    updatedAt: isoDate(shop.updatedAt),
    evaluatedAt: payload.evaluatedAt || new Date(evaluatedAt).toISOString(),
    deleted: payload.deleted === true || shop.deleted === true,
  };
  _io.to(`shop:${shop._id}`).emit("shop-status", status);
  _io.to(`shop-availability:${shop._id}`).emit("shop-availability", status);
}

export function emitMenuAvailability(shopId, items) {
  if (!_io || !shopId || !Array.isArray(items) || !items.length) return;
  _io.to(`menu:${shopId}`).emit("menu:availability", items.map(menuAvailabilityPayload));
}

export function emitMenuItemDeleted(shopId, itemId) {
  if (!_io || !shopId || !itemId) return;
  _io.to(`menu:${shopId}`).emit("menu:item-deleted", { id: String(itemId) });
}

export function emitMenuReset(shopId) {
  if (!_io || !shopId) return;
  _io.to(`menu:${shopId}`).emit("menu:reset");
}

/** Broadcast a shop's whole menu (used after a background stock change). */
export async function emitMenuSnapshot(shopId) {
  if (!_io || !shopId) return;
  try {
    _io.to(`menu:${shopId}`).emit("menu:availability", await menuSnapshot(shopId));
  } catch (err) {
    console.error("emitMenuSnapshot error:", err);
  }
}
