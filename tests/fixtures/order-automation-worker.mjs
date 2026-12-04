// Runs one real bounded automatic-ready sweep in an independent Node.js process.
import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import mongoose from "mongoose";
import { Order } from "../../models/Order.js";
import { runDueAutomaticReadyOrders } from "../../utils/order-readiness.js";

const mongoUri = process.env.MONGODB_URI;
const notificationFile = process.env.ORDER_AUTOMATION_NOTIFY_FILE;

try {
  if (!mongoUri || !notificationFile) {
    throw new Error("MONGODB_URI and ORDER_AUTOMATION_NOTIFY_FILE are required");
  }
  await mongoose.connect(mongoUri);
  const summary = await runDueAutomaticReadyOrders({
    limit: 1,
    notify(order) {
      appendFileSync(notificationFile, `${JSON.stringify({ orderId: String(order._id) })}\n`);
    },
  });
  process.stdout.write(`ORDER_AUTOMATION_RESULT=${JSON.stringify(summary)}\n`);
  // The parent terminates this worker after receiving the completed sweep result.
  process.stdin.resume();
} catch (error) {
  console.error("ORDER_AUTOMATION_WORKER_ERROR", error?.stack || error);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
}
