#!/usr/bin/env node
/**
 * Read-only inventory reservation audit.
 *
 * Answers "which records account for the reserved units?" without writing
 * anything: no order, menu item or reservation is modified.
 *
 *  1. For every tracked item, compares `inventoryReserved` (the aggregate) with
 *     the units held by orders whose reservation is still active, and lists
 *     those orders. A mismatch means the aggregate drifted and needs review.
 *  2. Lists `pending_payment` orders past the hold window (the server sweep will
 *     cancel and release them) and `paid` orders still holding stock.
 *
 * Usage:
 *   node scripts/audit-inventory-reservations.mjs
 *   node scripts/audit-inventory-reservations.mjs --shop <24-hex-shop-id>
 *   node scripts/audit-inventory-reservations.mjs --json
 */
import "dotenv/config";
import mongoose from "mongoose";
import connectDb from "../config/db.js";
import { Order } from "../models/Order.js";
import { MenuItem } from "../models/MenuItem.js";
import { PENDING_PAYMENT_RESERVATION_TTL_MS } from "../utils/inventory.js";

const argv = process.argv.slice(2);
const AS_JSON = argv.includes("--json");
const shopFlag = argv.indexOf("--shop");
const SHOP_ID = shopFlag !== -1 ? argv[shopFlag + 1] : null;

function moneyFreeOrder(order, quantity) {
  return {
    orderId: String(order._id),
    status: order.status,
    reservationStatus: order.inventoryReservation?.status || "none",
    createdAt: order.createdAt,
    quantity,
  };
}

async function main() {
  await connectDb();

  const itemFilter = {
    $or: [{ inventoryEnabled: true }, { inventoryReserved: { $gt: 0 } }],
  };
  if (SHOP_ID) itemFilter.shop = SHOP_ID;

  const orderFilter = {
    "inventoryReservation.status": { $in: ["reserved", "releasing", "consuming"] },
  };
  if (SHOP_ID) orderFilter.shop = SHOP_ID;

  const [items, orders] = await Promise.all([
    MenuItem.find(itemFilter)
      .select("name shop inventoryEnabled inventoryStock inventoryReserved")
      .lean(),
    Order.find(orderFilter)
      .select("_id shop status createdAt inventoryReservation")
      .sort({ createdAt: 1 })
      .lean(),
  ]);

  const heldByItem = new Map();
  for (const order of orders) {
    for (const entry of order.inventoryReservation?.items || []) {
      const id = String(entry.menuItem);
      const bucket = heldByItem.get(id) || { units: 0, orders: [] };
      bucket.units += Number(entry.quantity) || 0;
      bucket.orders.push(moneyFreeOrder(order, entry.quantity));
      heldByItem.set(id, bucket);
    }
  }

  const cutoff = new Date(Date.now() - PENDING_PAYMENT_RESERVATION_TTL_MS);
  const rows = items.map((item) => {
    const held = heldByItem.get(String(item._id)) || { units: 0, orders: [] };
    const aggregate = Number(item.inventoryReserved) || 0;
    return {
      itemId: String(item._id),
      name: item.name,
      tracked: item.inventoryEnabled === true,
      onHand: item.inventoryStock ?? null,
      reservedAggregate: aggregate,
      reservedByOrders: held.units,
      sellable: item.inventoryEnabled === true ? Math.max(0, (item.inventoryStock || 0) - aggregate) : null,
      consistent: aggregate === held.units,
      orders: held.orders,
    };
  });

  const report = {
    generatedAt: new Date().toISOString(),
    holdWindowMinutes: Math.round(PENDING_PAYMENT_RESERVATION_TTL_MS / 60000),
    items: rows,
    stalePendingPaymentOrders: orders
      .filter((order) => order.status === "pending_payment" && order.createdAt <= cutoff)
      .map((order) => ({
        ...moneyFreeOrder(order, null),
        items: order.inventoryReservation.items.map((entry) => ({
          menuItem: String(entry.menuItem),
          quantity: entry.quantity,
        })),
      })),
    paidOrdersHoldingStock: orders
      .filter((order) => order.status === "paid")
      .map((order) => moneyFreeOrder(order, null)),
    staleTerminalOrdersHoldingStock: orders
      .filter((order) => ["completed", "cancelled"].includes(order.status))
      .map((order) => moneyFreeOrder(order, null)),
  };

  if (AS_JSON) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Inventory reservation audit — ${report.generatedAt}`);
    console.log(`Hold window: ${report.holdWindowMinutes} minutes\n`);
    for (const row of rows) {
      console.log(`${row.name} (${row.itemId})`);
      console.log(
        `  tracked=${row.tracked} onHand=${row.onHand} reserved=${row.reservedAggregate} ` +
          `sellable=${row.sellable} reservedByOrders=${row.reservedByOrders}` +
          (row.consistent ? "" : "  <-- DRIFT: aggregate differs from order records"),
      );
      for (const order of row.orders) {
        console.log(`  ${order.status} ${order.orderId} qty=${order.quantity} at ${order.createdAt.toISOString()}`);
      }
    }
    if (!rows.length) console.log("No tracked or reserved items found.");
    console.log(`\nStale pending-payment orders (will be released by the sweep): ${report.stalePendingPaymentOrders.length}`);
    for (const order of report.stalePendingPaymentOrders) {
      console.log(`  ${order.orderId} at ${order.createdAt.toISOString()} holds ${JSON.stringify(order.items)}`);
    }
    console.log(`Paid orders still holding stock: ${report.paidOrdersHoldingStock.length}`);
    console.log(`Completed/cancelled orders still holding stock (manual review): ${report.staleTerminalOrdersHoldingStock.length}`);
    for (const order of report.staleTerminalOrdersHoldingStock) {
      console.log(`  ${order.status} ${order.orderId} reservation=${order.reservationStatus}`);
    }
  }

  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error("Audit failed:", error?.message || error);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
