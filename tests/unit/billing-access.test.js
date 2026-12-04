import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { PDFDocument } from "pdf-lib";

process.env.BILLING_STORAGE_DIR = path.join(
  os.tmpdir(),
  `flashfoods-billing-access-${Date.now()}`,
);

const { Shop } = await import("../../models/Shop.js");
const { User } = await import("../../models/User.js");
const { Order } = await import("../../models/Order.js");
const { Invoice } = await import("../../models/Invoice.js");
const { InvoiceTemplate } = await import("../../models/InvoiceTemplate.js");
const { InvoiceCounter } = await import("../../models/InvoiceCounter.js");
const { ordersRouter } = await import("../../routes/orders.js");
const { billingRouter } = await import("../../routes/billing.js");
const { vendorRouter } = await import("../../routes/vendor.js");
const { ensureInvoiceForOrder } = await import(
  "../../utils/invoice/invoice-resolver.js"
);
const { createTemplateVersion, saveMapping, renderSampleInvoice, activateVersion } =
  await import("../../utils/invoice/template-service.js");

const sha256 = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");

let mongo;
let server;
let baseUrl;

let shopA;
let shopB;
let shopC;
let vendorA;
let vendorB;
let vendorC;
let studentA;
let studentB;

let templateCounter = 0;

async function makeTemplateBytes() {
  templateCounter += 1;
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  page.drawText(`CANTEEN INVOICE v${templateCounter}`, { x: 48, y: 800, size: 16 });
  return Buffer.from(await doc.save());
}

async function activateTemplateFor(shopId) {
  const bytes = await makeTemplateBytes();
  const created = await createTemplateVersion({
    shopId,
    bytes,
    originalFileName: "invoice.pdf",
  });
  assert.equal(created.ok, true, created.reason);

  const rawMapping = {
    schemaVersion: 1,
    page: 0,
    taxMode: "none",
    fields: {
      invoiceNumber: { x: 500, y: 760, align: "right", fontSize: 10, font: "bold", maxWidth: 150, maxLines: 1 },
      invoiceDate: { x: 500, y: 744, align: "right", fontSize: 9, font: "regular", maxWidth: 150, maxLines: 1 },
      customerName: { x: 48, y: 720, align: "left", fontSize: 10, font: "medium", maxWidth: 240, maxLines: 1 },
      subtotal: { x: 500, y: 300, align: "right", fontSize: 9, font: "regular", maxWidth: 140, maxLines: 1 },
      total: { x: 500, y: 270, align: "right", fontSize: 12, font: "bold", maxWidth: 160, maxLines: 1 },
      amountInWords: { x: 48, y: 220, align: "left", fontSize: 9, font: "regular", maxWidth: 420, maxLines: 3 },
    },
    itemTable: {
      originX: 48,
      originY: 580,
      rowHeight: 16,
      maxRowsFirstPage: 10,
      baselineOffsetFromRowTop: 11,
      columns: [
        { key: "description", x: 48, width: 260, align: "left", fontSize: 9, maxLines: 2 },
        { key: "quantity", x: 308, width: 48, align: "center", fontSize: 9, maxLines: 1 },
        { key: "unitRate", x: 356, width: 72, align: "right", fontSize: 9, maxLines: 1 },
        { key: "lineAmount", x: 428, width: 90, align: "right", fontSize: 9, maxLines: 1 },
      ],
    },
    continuationTotals: {
      subtotal: { x: 420, y: 180, align: "right", fontSize: 9, font: "regular", maxWidth: 140, maxLines: 1 },
      total: { x: 420, y: 150, align: "right", fontSize: 12, font: "bold", maxWidth: 160, maxLines: 1 },
      amountInWords: { x: 48, y: 110, align: "left", fontSize: 9, font: "regular", maxWidth: 400, maxLines: 3 },
    },
  };

  const saved = await saveMapping({
    shopId,
    versionId: created.version._id,
    rawMapping,
  });
  assert.equal(saved.ok, true, saved.reason);

  const shop = await Shop.findById(shopId).lean();
  const preview = await renderSampleInvoice({
    shopId,
    versionId: created.version._id,
    shop,
  });
  assert.equal(preview.ok, true, preview.reason);

  const activated = await activateVersion({
    shopId,
    versionId: created.version._id,
  });
  assert.equal(activated.ok, true, activated.reason);
}

function orderPayload({
  shop = shopA,
  customer = studentA,
  status = "completed",
  collectedAt = new Date(),
  total = 247.5,
  pickupOtp = "123456",
  paymentNote = "pay_test",
  amountChargedPaise = Math.round(total * 100),
} = {}) {
  return {
    customer: customer._id,
    shop: shop._id,
    items: [
      { name: "Veg Burger", price: 120, quantity: 2, status: "active" },
      { name: "Coffee", price: 35, quantity: 1, status: "active" },
    ],
    orderType: "dinein",
    discountPercent: 10,
    discountAmountPaise: 2750,
    total,
    status,
    pickupOtp,
    collectedAt,
    pickupMethod: "qr",
    paymentNote,
    transactionId: paymentNote,
    razorpayPaymentId: `pay_${new mongoose.Types.ObjectId().toString()}`,
    amountChargedPaise,
  };
}

function makeOrder(overrides) {
  return Order.create(orderPayload(overrides));
}

function fetchAs(pathname, as, options = {}) {
  const separator = pathname.includes("?") ? "&" : "?";
  const url = as ? `${baseUrl}${pathname}${separator}as=${as}` : `${baseUrl}${pathname}`;
  return fetch(url, {
    redirect: "manual",
    headers: { Accept: "text/html" },
    ...options,
  });
}

async function invoiceCount(orderId) {
  return Invoice.countDocuments({ order: orderId });
}

function postAs(pathname, as, body) {
  return fetch(`${baseUrl}${pathname}?as=${as}`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  });
}

before(async () => {
  mongo = await MongoMemoryServer.create();
  const uri = mongo.getUri();
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\/?$/);
  assert.notEqual(uri, process.env.MONGODB_URI || "");
  assert.notEqual(uri, process.env.MONGO_URI || "");
  await mongoose.connect(uri);
  await Promise.all([
    Shop.init(),
    User.init(),
    Order.init(),
    Invoice.init(),
    InvoiceTemplate.init(),
    InvoiceCounter.init(),
  ]);

  shopA = await Shop.create({ name: "Canteen A", slug: "canteen-a" });
  shopB = await Shop.create({ name: "Canteen B", slug: "canteen-b" });
  shopC = await Shop.create({ name: "Canteen C", slug: "canteen-c" });

  vendorA = await User.create({
    name: "Vendor A",
    email: "billing.vendor.a@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    phone: "9000000001",
    shop: shopA._id,
  });
  vendorB = await User.create({
    name: "Vendor B",
    email: "billing.vendor.b@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    phone: "9000000002",
    shop: shopB._id,
  });
  vendorC = await User.create({
    name: "Vendor C",
    email: "billing.vendor.c@flashfoods.test",
    passwordHash: "hash",
    role: "vendor",
    phone: "9000000003",
    shop: shopC._id,
  });
  studentA = await User.create({
    name: "Asha Verma",
    email: "billing.student.a@flashfoods.test",
    passwordHash: "hash",
    role: "student",
    phone: "9876543210",
  });
  studentB = await User.create({
    name: "Rohit Sen",
    email: "billing.student.b@flashfoods.test",
    passwordHash: "hash",
    role: "student",
    phone: "9123456780",
  });

  await activateTemplateFor(shopA._id);

  const app = express();
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(session({ secret: "test-secret", resave: false, saveUninitialized: false }));

  const sessions = { sa: studentA, sb: studentB, va: vendorA, vb: vendorB, vc: vendorC };
  app.use((req, _res, next) => {
    const user = sessions[req.query.as];
    if (user) req.session.userId = String(user._id);
    req.flash = () => [];
    next();
  });

  app.use(ordersRouter);
  app.use(billingRouter);
  app.use(vendorRouter);

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
  await fs.rm(process.env.BILLING_STORAGE_DIR, { recursive: true, force: true });
});

test("student GET on an eligible order without an invoice never creates one", async () => {
  const order = await makeOrder();

  const response = await fetchAs(`/orders/${order._id}/invoice`, "sa");

  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), `/orders/${order._id}`);
  assert.equal(await invoiceCount(order._id), 0);
});

test("student downloads only an already-issued invoice for their own order", async () => {
  const order = await makeOrder();
  const issued = await ensureInvoiceForOrder(order._id);
  assert.equal(issued.ok, true, issued.reason);

  const view = await fetchAs(`/orders/${order._id}/invoice`, "sa");
  assert.equal(view.status, 200);
  assert.match(view.headers.get("content-type"), /application\/pdf/);
  assert.match(view.headers.get("content-disposition"), /^inline/);
  const viewBytes = Buffer.from(await view.arrayBuffer());
  assert.equal(viewBytes.subarray(0, 5).toString(), "%PDF-");
  assert.equal(sha256(viewBytes), sha256(issued.bytes));

  const download = await fetchAs(`/orders/${order._id}/invoice?download=1`, "sa");
  assert.equal(download.status, 200);
  assert.match(download.headers.get("content-disposition"), /^attachment/);
  assert.equal(sha256(Buffer.from(await download.arrayBuffer())), sha256(viewBytes));

  const again = await fetchAs(`/orders/${order._id}/invoice`, "sa");
  assert.equal(again.status, 200);
  assert.equal(await invoiceCount(order._id), 1);
});

test("student cannot reach another student's invoice", async () => {
  const order = await makeOrder();
  const issued = await ensureInvoiceForOrder(order._id);
  assert.equal(issued.ok, true, issued.reason);

  const response = await fetchAs(`/orders/${order._id}/invoice`, "sb");

  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/orders");
  assert.equal(await invoiceCount(order._id), 1);
});

test("vendor generates an invoice for their own eligible completed order", async () => {
  const order = await makeOrder();

  const response = await fetchAs(`/vendor/orders/${order._id}/invoice`, "va");

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /application\/pdf/);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
  assert.equal(await invoiceCount(order._id), 1);
});

test("repeated vendor requests reuse the existing invoice and number", async () => {
  const order = await makeOrder();

  const first = await fetchAs(`/vendor/orders/${order._id}/invoice?download=1`, "va");
  assert.equal(first.status, 200);
  assert.match(first.headers.get("content-disposition"), /^attachment/);
  const firstBytes = Buffer.from(await first.arrayBuffer());
  const stored = await Invoice.findOne({ order: order._id }).lean();

  const second = await fetchAs(`/vendor/orders/${order._id}/invoice`, "va");
  assert.equal(second.status, 200);
  assert.match(second.headers.get("content-disposition"), /^inline/);
  const secondBytes = Buffer.from(await second.arrayBuffer());

  assert.equal(sha256(secondBytes), sha256(firstBytes));
  assert.equal(await invoiceCount(order._id), 1);
  assert.equal((await Invoice.findOne({ order: order._id }).lean()).number, stored.number);
});

test("vendor cannot generate an invoice for another shop's order", async () => {
  const order = await makeOrder();

  const response = await fetchAs(`/vendor/orders/${order._id}/invoice`, "vb");

  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/vendor/orders/pending");
  assert.equal(await invoiceCount(order._id), 0);
});

test("non-completed orders cannot generate invoices", async () => {
  for (const status of ["paid", "accepted", "ready_for_pickup", "cancelled"]) {
    const order = await makeOrder({ status, collectedAt: null, pickupOtp: `1${status.length}3456` });

    const response = await fetchAs(`/vendor/orders/${order._id}/invoice`, "va");

    assert.equal(response.status, 302, status);
    assert.equal(await invoiceCount(order._id), 0, status);
  }
});

test("orders without collection or payment evidence are not invoiced", async () => {
  const uncollected = await makeOrder({ collectedAt: null });
  const unpaid = await makeOrder({ paymentNote: "pending", amountChargedPaise: null });

  for (const order of [uncollected, unpaid]) {
    const response = await fetchAs(`/vendor/orders/${order._id}/invoice`, "va");
    assert.equal(response.status, 302);
    assert.equal(await invoiceCount(order._id), 0);
  }
});

test("a shop without a usable template cannot generate an invoice", async () => {
  const order = await makeOrder({ shop: shopC });

  const response = await fetchAs(`/vendor/orders/${order._id}/invoice`, "vc");

  assert.equal(response.status, 302);
  assert.equal(await invoiceCount(order._id), 0);
});

test("concurrent vendor requests create exactly one invoice", async () => {
  const order = await makeOrder();

  const responses = await Promise.all(
    Array.from({ length: 6 }, () =>
      fetchAs(`/vendor/orders/${order._id}/invoice`, "va"),
    ),
  );

  assert.equal(responses.every((response) => response.status === 200), true);
  const hashes = await Promise.all(
    responses.map(async (response) => sha256(Buffer.from(await response.arrayBuffer()))),
  );
  assert.equal(new Set(hashes).size, 1);
  assert.equal(await invoiceCount(order._id), 1);
  assert.equal(await InvoiceCounter.countDocuments({ shop: shopA._id }), 1);
});

test("pickup completion still issues one invoice and later requests reuse it", async () => {
  const order = await makeOrder({
    status: "ready_for_pickup",
    collectedAt: null,
    pickupOtp: "123456",
  });

  const completion = await postAs("/vendor/verify", "va", { otp: "123456" });
  assert.equal(completion.status, 200, await completion.text());

  const invoice = await Invoice.findOne({ order: order._id }).lean();
  assert.ok(invoice);
  assert.match(invoice.number, /^INV-canteen-a-\d{6}$/);
  assert.equal(await invoiceCount(order._id), 1);

  const manual = await fetchAs(`/vendor/orders/${order._id}/invoice`, "va");
  assert.equal(manual.status, 200);
  assert.equal(await invoiceCount(order._id), 1);
  assert.equal(
    (await Invoice.findOne({ order: order._id }).lean()).number,
    invoice.number,
  );
});

test("manual completion issues one invoice and records the manual method", async () => {
  const order = await makeOrder({
    status: "ready_for_pickup",
    collectedAt: null,
    pickupMethod: null,
    pickupOtp: "123456",
  });

  const completion = await postAs(`/vendor/orders/${order._id}/complete`, "va", {});
  const completionText = await completion.text();
  assert.equal(completion.status, 200, completionText);
  const body = JSON.parse(completionText);
  assert.equal(body.handover.method, "manual");

  const invoice = await Invoice.findOne({ order: order._id }).lean();
  assert.ok(invoice);
  assert.equal(invoice.snapshot.order.pickupMethod, "manual");
  assert.equal(await invoiceCount(order._id), 1);

  const download = await fetchAs(`/vendor/orders/${order._id}/invoice`, "va");
  assert.equal(download.status, 200);
  assert.equal(await invoiceCount(order._id), 1);
  assert.equal((await Invoice.findOne({ order: order._id }).lean()).number, invoice.number);
});

test("unauthenticated requests are redirected before any invoice work", async () => {
  const order = await makeOrder();

  const response = await fetchAs(`/orders/${order._id}/invoice`, null);

  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/login");
  assert.equal(await invoiceCount(order._id), 0);
});
