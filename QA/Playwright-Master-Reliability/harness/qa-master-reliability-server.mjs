/**
 * Isolated QA harness for the FlashFoods Master Reliability browser pass.
 *
 * Boots an in-memory MongoDB, seeds the shops/orders used by the Playwright
 * spec, then starts the real application against that database. Every
 * external integration (FCM, Resend, Cloudinary, all payment gateways) is
 * disabled before server.js loads, so no real message, charge or upload can
 * occur. Nothing here reads MONGO_URI or any production configuration.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const QA_DIR = path.join(ROOT, "QA", "Playwright-Master-Reliability");
const ARTIFACTS = path.join(QA_DIR, "artifacts");
const PORT = Number(process.env.QA_PORT || 3135);
const FIXTURE_FILE = path.join(ARTIFACTS, "fixture.json");
const LOG_FILE = path.join(ARTIFACTS, "server.log");

fs.mkdirSync(ARTIFACTS, { recursive: true });

// Mirror the app's stdout/stderr into a file so the spec can prove the real
// notification and scheduler paths ran (without any external delivery).
const logStream = fs.createWriteStream(LOG_FILE, { flags: "w" });
for (const stream of [process.stdout, process.stderr]) {
  const original = stream.write.bind(stream);
  stream.write = (chunk, ...args) => {
    try {
      logStream.write(chunk);
    } catch {
      /* ignore */
    }
    return original(chunk, ...args);
  };
}

const fileUrl = (relPath) => pathToFileURL(path.join(ROOT, relPath)).href;

const { MongoMemoryServer } = await import("mongodb-memory-server-core");
const mongo = await MongoMemoryServer.create();
const uri = mongo.getUri();

process.env.MONGO_URI = uri;
process.env.MONGODB_URI = uri;
process.env.PORT = String(PORT);
process.env.SESSION_SECRET = "qa-master-reliability-secret";
process.env.QR_SECRET = "qa-master-reliability-qr-secret";
process.env.BILLING_STORAGE_DIR = path.join(ARTIFACTS, "billing-storage");

for (const key of [
  "FIREBASE_SERVICE_ACCOUNT_KEY",
  "FIREBASE_API_KEY",
  "FIREBASE_APP_ID",
  "FIREBASE_AUTH_DOMAIN",
  "FIREBASE_PROJECT_ID",
  "FIREBASE_MESSAGING_SENDER_ID",
  "FIREBASE_STORAGE_BUCKET",
  "FIREBASE_VAPID_KEY",
  "RESEND_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_OAUTH_REDIRECT_URI",
  "CLOUDINARY_CLOUD_NAME",
  "CLOUDINARY_API_KEY",
  "CLOUDINARY_API_SECRET",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "RAZORPAY_KEY_ID",
  "RAZORPAY_KEY_SECRET",
  "RAZORPAY_WEBHOOK_SECRET",
  "RAZORPAY_TEST_KEY_ID",
  "RAZORPAY_TEST_KEY_SECRET",
  "EASEBUZZ_MERCHANT_KEY",
  "EASEBUZZ_SALT",
  "PHONEPE_CLIENT_ID",
  "PHONEPE_CLIENT_SECRET",
  "PHONEPE_CLIENT_VERSION",
]) {
  process.env[key] = "";
}

// Force a non-production environment: an inherited NODE_ENV=production would
// make session cookies `secure` and break login over http://127.0.0.1.
process.env.NODE_ENV = "test";

const mongoose = (await import("mongoose")).default;
await mongoose.connect(uri);

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    await mongoose.disconnect();
    await mongo.stop();
  } catch {
    /* best effort */
  }
  process.exit(0);
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);

const bcrypt = (await import("bcryptjs")).default;
const { Shop } = await import(fileUrl("models/Shop.js"));
const { User } = await import(fileUrl("models/User.js"));
const { Order } = await import(fileUrl("models/Order.js"));
const { MenuItem } = await import(fileUrl("models/MenuItem.js"));
const { createPickupQr } = await import(fileUrl("utils/qr-pickup.js"));

const PASSWORD = "QaPass123!";
const passwordHash = await bcrypt.hash(PASSWORD, 10);
const now = new Date();

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
function istClock(date = new Date()) {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  return { hours: ist.getUTCHours(), minutes: ist.getUTCMinutes() };
}
function hhmm(hours, minutes) {
  return `${String(((hours % 24) + 24) % 24).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}
function minutesFromNow(minutes) {
  const future = new Date(now.getTime() + minutes * 60 * 1000);
  const clock = istClock(future);
  return hhmm(clock.hours, clock.minutes);
}

const email = (name) => `qa.master.${name}@flashfoods.test`;
const passwordHashForAll = passwordHash;

async function makeUser(name, role, shopId = null) {
  return User.create({
    name,
    email: email(name),
    passwordHash: passwordHashForAll,
    role,
    shop: shopId,
    phone: "9876500000",
  });
}

async function makeShop({ name, slug, vendor, isOpen = true, openingTime = "", closingTime = "", isActive = true, automation }) {
  const shop = await Shop.create({
    name,
    slug,
    isOpen,
    openingTime,
    closingTime,
    isActive,
    ...(automation === undefined ? {} : { orderAutomation: { autoReadyAtPickupTime: automation } }),
  });
  if (vendor) {
    vendor.shop = shop._id;
    await vendor.save();
    shop.vendor = vendor._id;
    await shop.save();
  }
  return shop;
}

// --- Shops and vendors ------------------------------------------------------
const vendorA = await makeUser("vendor-a", "vendor");
const shopA = await makeShop({
  name: "QA Master Canteen",
  slug: "qa-master",
  vendor: vendorA,
  isOpen: true,
  openingTime: "00:00",
  closingTime: "23:59",
  automation: true,
});

const vendorB = await makeUser("vendor-b", "vendor");
const shopB = await makeShop({
  name: "QA Hours Canteen",
  slug: "qa-hours",
  vendor: vendorB,
  isOpen: true,
  // Definitively outside the window for the whole QA run.
  openingTime: minutesFromNow(30),
  closingTime: minutesFromNow(31),
});

const vendorD = await makeUser("vendor-d", "vendor");
const shopD = await makeShop({
  name: "QA No Hours Canteen",
  slug: "qa-nohours",
  vendor: vendorD,
  isOpen: true,
  automation: false,
});

const vendorE = await makeUser("vendor-e", "vendor");
const shopE = await makeShop({
  name: "QA Inactive Canteen",
  slug: "qa-inactive",
  vendor: vendorE,
  isOpen: true,
  isActive: false,
});

const vendorF = await makeUser("vendor-f", "vendor");
const shopF = await makeShop({
  name: "QA Manual Closed Canteen",
  slug: "qa-manual-closed",
  vendor: vendorF,
  isOpen: false,
  openingTime: minutesFromNow(30),
  closingTime: minutesFromNow(31),
});

const vendorS = await makeUser("vendor-s", "vendor");
const shopS = await makeShop({
  name: "QA Closing Soon Canteen",
  slug: "qa-closing",
  vendor: vendorS,
  isOpen: true,
  openingTime: "00:00",
  closingTime: "23:59",
});

const vendorH = await makeUser("vendor-h", "vendor");
const shopH = await makeShop({
  name: "QA Delete Canteen",
  slug: "qa-delete",
  vendor: vendorH,
  isOpen: true,
});

// Legacy shop: raw insert without orderAutomation, proving the safe OFF path.
const legacyShopId = new mongoose.Types.ObjectId();
const vendorL = await makeUser("vendor-l", "vendor");
vendorL.shop = legacyShopId;
await vendorL.save();
await Shop.collection.insertOne({
  _id: legacyShopId,
  name: "QA Legacy Canteen",
  slug: "qa-legacy",
  isOpen: true,
  isActive: true,
  vendor: vendorL._id,
  openingTime: "",
  closingTime: "",
  paymentGateway: "razorpay",
});

const adminUser = await makeUser("admin", "admin");
const student = await makeUser("student", "student");
const otherStudent = await makeUser("student-2", "student");

// --- Menu -------------------------------------------------------------------
const burger = await MenuItem.create({
  shop: shopA._id,
  name: "QA Burger",
  price: 120,
  category: "Snacks",
  available: true,
  manualAvailable: true,
  inventoryEnabled: true,
  inventoryStock: 8,
  defaultStock: 10,
  variants: [{ label: "Regular", price: 120 }],
});
const coffee = await MenuItem.create({
  shop: shopA._id,
  name: "QA Coffee",
  price: 35,
  category: "Beverages",
  available: true,
  manualAvailable: true,
  variants: [{ label: "Regular", price: 35 }],
});
const closedItem = await MenuItem.create({
  shop: shopB._id,
  name: "QA Closed Item",
  price: 50,
  available: true,
  manualAvailable: true,
  variants: [{ label: "Regular", price: 50 }],
});
const deleteItem = await MenuItem.create({
  shop: shopH._id,
  name: "QA Delete Item",
  price: 60,
  available: true,
  manualAvailable: true,
  variants: [{ label: "Regular", price: 60 }],
});
// A survivor proves the shop-deletion menu:reset actually removes live rows,
// rather than the row count being zero because the only item was deleted first.
const deleteItemKeep = await MenuItem.create({
  shop: shopH._id,
  name: "QA Delete Survivor",
  price: 65,
  available: true,
  manualAvailable: true,
  variants: [{ label: "Regular", price: 65 }],
});
const noHoursItem = await MenuItem.create({
  shop: shopD._id,
  name: "QA No Hours Item",
  price: 25,
  available: true,
  manualAvailable: true,
  variants: [{ label: "Regular", price: 25 }],
});

// --- Orders -----------------------------------------------------------------
function baseOrder(shop, otp, overrides = {}) {
  return {
    customer: student._id,
    shop: shop._id,
    items: [{ menuItem: burger._id, name: "QA Burger", price: 120, quantity: 2, status: "active" }],
    orderType: "dinein",
    total: 240,
    pickupOtp: otp,
    paymentNote: `pay_qa_${otp}`,
    transactionId: `pay_qa_${otp}`,
    razorpayPaymentId: `pay_qa_${otp}`,
    amountChargedPaise: 24000,
    ...overrides,
  };
}

const due = new Date(now.getTime() - 5 * 60 * 1000);
const future = new Date(now.getTime() + 2 * 60 * 60 * 1000);

const orderEligibleDue = await Order.create(baseOrder(shopA, "111111", {
  status: "accepted",
  pickupTime: due,
  orderAutomation: { autoReadyAtPickupTime: true },
  inventoryDeduction: {
    status: "deducted",
    items: [{ menuItem: burger._id, quantity: 2 }],
    deductedAt: new Date(now.getTime() - 10 * 60 * 1000),
  },
}));
const orderIneligibleSnapshot = await Order.create(baseOrder(shopA, "222222", {
  status: "accepted",
  pickupTime: due,
  orderAutomation: { autoReadyAtPickupTime: false },
}));
const orderFuturePickup = await Order.create(baseOrder(shopA, "333333", {
  status: "accepted",
  pickupTime: future,
  orderAutomation: { autoReadyAtPickupTime: true },
}));
const orderPaidAuto = await Order.create(baseOrder(shopA, "444444", {
  status: "paid",
  pickupTime: due,
  orderAutomation: { autoReadyAtPickupTime: false },
}));
const orderPaidNoPickup = await Order.create(baseOrder(shopA, "555555", {
  status: "paid",
  pickupTime: null,
}));
const orderReadyOtp = await Order.create(baseOrder(shopA, "666666", {
  status: "ready_for_pickup",
  pickupTime: new Date(now.getTime() + 10 * 60 * 1000),
  readyAt: now,
}));
const orderReadyQr = await Order.create(baseOrder(shopA, "777777", {
  status: "ready_for_pickup",
  pickupTime: new Date(now.getTime() + 10 * 60 * 1000),
  readyAt: now,
}));
const orderReadyCamera = await Order.create(baseOrder(shopA, "888888", {
  status: "ready_for_pickup",
  pickupTime: new Date(now.getTime() + 10 * 60 * 1000),
  readyAt: now,
}));
const orderReadyDetails = await Order.create(baseOrder(shopA, "999999", {
  status: "ready_for_pickup",
  pickupTime: new Date(now.getTime() + 10 * 60 * 1000),
  readyAt: now,
}));
const orderReadyManual = await Order.create(baseOrder(shopA, "131313", {
  status: "ready_for_pickup",
  pickupTime: new Date(now.getTime() + 10 * 60 * 1000),
  readyAt: now,
  // Stock was deducted at payment. Completion must not deduct or restore it.
  inventoryDeduction: {
    status: "deducted",
    items: [{ menuItem: burger._id, quantity: 2 }],
    deductedAt: new Date(now.getTime() - 10 * 60 * 1000),
  },
}));
const orderReadyNoJs = await Order.create(baseOrder(shopA, "121212", {
  status: "ready_for_pickup",
  pickupTime: new Date(now.getTime() + 10 * 60 * 1000),
  readyAt: now,
}));
const orderReadyPoll = await Order.create(baseOrder(shopA, "161616", {
  status: "ready_for_pickup",
  pickupTime: new Date(now.getTime() + 10 * 60 * 1000),
  readyAt: now,
}));
const orderReadyClosedShop = await Order.create(baseOrder(shopB, "171717", {
  status: "ready_for_pickup",
  pickupTime: new Date(now.getTime() + 10 * 60 * 1000),
  readyAt: now,
}));

const qrCamera = createPickupQr(orderReadyCamera);
const qrQr = createPickupQr(orderReadyQr);

const fixture = {
  port: PORT,
  baseUrl: `http://127.0.0.1:${PORT}`,
  mongoUri: uri,
  password: PASSWORD,
  emails: {
    vendorA: vendorA.email,
    vendorB: vendorB.email,
    vendorD: vendorD.email,
    vendorE: vendorE.email,
    vendorF: vendorF.email,
    vendorS: vendorS.email,
    vendorH: vendorH.email,
    vendorL: vendorL.email,
    admin: adminUser.email,
    student: student.email,
    otherStudent: otherStudent.email,
  },
  ids: {
    vendorA: String(vendorA._id),
    shopA: String(shopA._id),
    shopB: String(shopB._id),
    shopD: String(shopD._id),
    shopE: String(shopE._id),
    shopF: String(shopF._id),
    shopS: String(shopS._id),
    shopH: String(shopH._id),
    legacyShop: String(legacyShopId),
    burger: String(burger._id),
    coffee: String(coffee._id),
    closedItem: String(closedItem._id),
    deleteItem: String(deleteItem._id),
    deleteItemKeep: String(deleteItemKeep._id),
    noHoursItem: String(noHoursItem._id),
    eligibleDue: String(orderEligibleDue._id),
    ineligibleSnapshot: String(orderIneligibleSnapshot._id),
    futurePickup: String(orderFuturePickup._id),
    paidAuto: String(orderPaidAuto._id),
    paidNoPickup: String(orderPaidNoPickup._id),
    readyOtp: String(orderReadyOtp._id),
    readyQr: String(orderReadyQr._id),
    readyCamera: String(orderReadyCamera._id),
    readyDetails: String(orderReadyDetails._id),
    readyManual: String(orderReadyManual._id),
    readyNoJs: String(orderReadyNoJs._id),
    readyPoll: String(orderReadyPoll._id),
    readyClosedShop: String(orderReadyClosedShop._id),
  },
  slugs: {
    shopA: shopA.slug,
    shopB: shopB.slug,
    shopD: shopD.slug,
    shopE: shopE.slug,
    shopH: shopH.slug,
    legacyShop: "qa-legacy",
  },
  qr: { camera: qrCamera, qr: qrQr },
  serverLog: LOG_FILE,
  seededAt: new Date().toISOString(),
};

fs.writeFileSync(FIXTURE_FILE, JSON.stringify(fixture, null, 2));
console.log(`[qa-master] fixture at ${path.relative(ROOT, FIXTURE_FILE)}`);
console.log(`[qa-master] starting app on http://127.0.0.1:${PORT}`);

await import(fileUrl("server.js"));
