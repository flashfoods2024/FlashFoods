import mongoose from "mongoose";
import { synchronizeShopAvailability } from "../../utils/shop-availability.js";

const uri = process.env.MONGODB_URI;
const [beforeAt, afterAt] = JSON.parse(process.env.SHOP_AVAILABILITY_TIMES || "[]");

try {
  if (!uri || !beforeAt || !afterAt) {
    throw new Error("MONGODB_URI and SHOP_AVAILABILITY_TIMES are required");
  }
  await mongoose.connect(uri);
  const events = [];
  const onChange = (shop, payload) => {
    events.push({ shopId: String(shop._id), available: payload.available });
  };
  const before = await synchronizeShopAvailability({ now: new Date(beforeAt), onChange });
  const after = await synchronizeShopAvailability({ now: new Date(afterAt), onChange });
  process.stdout.write(JSON.stringify({ before, after, events }) + "\n");
  await mongoose.disconnect();
} catch (error) {
  console.error(error.message);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
}
