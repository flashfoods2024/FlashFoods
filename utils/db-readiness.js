import { Order } from "../models/Order.js";
import { DailyOrderCounter } from "../models/DailyOrderCounter.js";

/**
 * Guarantee the indexes numbering and checkout idempotency depend on exist
 * before the app serves traffic: the partial-unique daily-number index, the
 * sparse-unique checkout-attempt index (both on orders), and the unique
 * per-shop per-day counter index. Rejects when Mongo cannot ensure them so
 * boot fails closed instead of running unverifiable allocations.
 */
export async function ensureCriticalIndexes() {
  await Order.syncIndexes();
  await DailyOrderCounter.syncIndexes();
}
