import { Server } from "socket.io";
import mongoose from "mongoose";
import { Order } from "../models/Order.js";
import { MenuItem } from "../models/MenuItem.js";
import { Shop } from "../models/Shop.js";
import { decorateMenuItem } from "../utils/inventory.js";

let _io;

// Pending = paid orders awaiting vendor action. Shared by the real-time
// `vendor:join` snapshot, the broadcast helper, and the unit tests so the
// definition of "pending" lives in exactly one place.
export function countPendingOrders(shopId) {
  return Order.countDocuments({ shop: shopId, status: "paid" });
}

export function shopStatusPayload(shop) {
  if (!shop) return { isOpen: false, isActive: false };
  return { isOpen: shop.isOpen !== false, isActive: shop.isActive !== false };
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
        const shop = await Shop.findById(shopId).select("isOpen isActive").lean();
        socket.emit("pending-count", await countPendingOrders(shopId));
        socket.emit("shop-status", shopStatusPayload(shop));
      } catch (err) {
        console.error("vendor:join snapshot error:", err);
      }
    });

    // Students watching a menu join that shop's menu room. The snapshot is
    // sent on every join so a reconnect resynchronises stale client state.
    socket.on("menu:join", async (shopId) => {
      if (!mongoose.isValidObjectId(shopId)) return;
      socket.join(`menu:${shopId}`);
      try {
        socket.emit("menu:availability", await menuSnapshot(shopId));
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

export function emitShopStatus(shop) {
  if (!_io || !shop?._id) return;
  _io.to(`shop:${shop._id}`).emit("shop-status", shopStatusPayload(shop));
}

export function emitMenuAvailability(shopId, items) {
  if (!_io || !shopId || !Array.isArray(items) || !items.length) return;
  _io.to(`menu:${shopId}`).emit("menu:availability", items.map(menuAvailabilityPayload));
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
