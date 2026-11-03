import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import session from "express-session";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { Shop } from "../../models/Shop.js";
import { User } from "../../models/User.js";
import { MenuItem } from "../../models/MenuItem.js";
import { cartRouter } from "../../routes/cart.js";

let mongo;
let server;
let baseUrl;
let shop;
let student;
let stocked;
let unlimited;
let currentCart;

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());

  const app = express();
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(session({ secret: "test-secret", resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => {
    req.session.userId = String(student._id);
    req.session.cart = currentCart;
    next();
  });
  app.use(cartRouter);

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([Shop.deleteMany({}), User.deleteMany({}), MenuItem.deleteMany({})]);
  shop = await Shop.create({ name: "Cart Canteen", slug: "cart-canteen" });
  student = await User.create({
    name: "Student",
    email: "student@flashfoods.test",
    passwordHash: "hash",
    role: "student",
    phone: "9000000001",
  });
  stocked = await MenuItem.create({
    shop: shop._id,
    name: "Stocked",
    price: 50,
    available: true,
    inventoryEnabled: true,
    inventoryStock: 5,
    variants: [{ label: "Regular", price: 50 }],
  });
  unlimited = await MenuItem.create({
    shop: shop._id,
    name: "Unlimited",
    price: 20,
    available: true,
    inventoryEnabled: false,
    variants: [{ label: "Regular", price: 20 }],
  });
  currentCart = {
    shopId: String(shop._id),
    items: [{ menuItemId: String(stocked._id), quantity: 1, variantId: 0, variantName: "Regular" }],
  };
});

async function setQuantity(menuItemId, quantity) {
  const res = await fetch(`${baseUrl}/cart/line`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ menuItemId: String(menuItemId), quantity }),
  });
  return { status: res.status, body: await res.json() };
}

test("quantity update returns authoritative line and cart totals in paise", async () => {
  const { status, body } = await setQuantity(stocked._id, 3);
  assert.equal(status, 200);
  assert.equal(body.success, true);
  assert.equal(body.line.quantity, 3);
  assert.equal(body.line.unitPaise, 5000);
  assert.equal(body.line.lineSubtotalPaise, 15000);
  assert.equal(body.subtotalPaise, 15000);
  assert.equal(body.line.maxQuantity, 5);
  assert.equal(currentCart.items[0].quantity, 3);
});

test("stock limit and unavailable items are rejected with authoritative state", async () => {
  const overStock = await setQuantity(stocked._id, 6);
  assert.equal(overStock.status, 409);
  assert.equal(overStock.body.success, false);
  assert.equal(overStock.body.line.quantity, 1);
  assert.equal(currentCart.items[0].quantity, 1);

  await MenuItem.updateOne({ _id: unlimited._id }, { $set: { available: false } });
  currentCart.items.push({
    menuItemId: String(unlimited._id),
    quantity: 1,
    variantId: 0,
    variantName: "Regular",
  });
  const unavailable = await setQuantity(unlimited._id, 2);
  assert.equal(unavailable.status, 409);
  assert.equal(unavailable.body.line.quantity, 1);
  assert.equal(currentCart.items[1].quantity, 1);
});

test("zero quantity removes the line and reports an empty cart", async () => {
  const { status, body } = await setQuantity(stocked._id, 0);
  assert.equal(status, 200);
  assert.equal(body.removed, true);
  assert.equal(body.empty, true);
  assert.equal(body.subtotalPaise, 0);
  assert.equal(currentCart.items.length, 0);
  assert.equal(currentCart.shopId, null);
});
