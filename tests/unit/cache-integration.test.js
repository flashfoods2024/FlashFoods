import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server-core";
import { Shop } from "../../models/Shop.js";
import { MenuItem } from "../../models/MenuItem.js";
import { Promotion } from "../../models/Promotion.js";
import { shopsRouter } from "../../routes/shops.js";
import { _stats, bumpAll } from "../../utils/cache.js";

const savedEnv = {
  NODE_ENV: process.env.NODE_ENV,
  NODE_TEST_CONTEXT: process.env.NODE_TEST_CONTEXT,
  CACHE_DISABLED: process.env.CACHE_DISABLED,
};

let mongo;
let server;
let baseUrl;

function enableCache() {
  process.env.NODE_ENV = "development";
  delete process.env.NODE_TEST_CONTEXT;
  delete process.env.CACHE_DISABLED;
}

before(async () => {
  enableCache();
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri("cache-integration"));
  const app = express();
  app.use((req, res, next) => {
    req.flash = () => [];
    res.render = (view, locals) => res.json({ view, ...locals });
    next();
  });
  app.use(shopsRouter);
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
  for (const key of ["NODE_ENV", "NODE_TEST_CONTEXT", "CACHE_DISABLED"]) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

beforeEach(async () => {
  await Promise.all([
    Shop.deleteMany({}),
    MenuItem.deleteMany({}),
    Promotion.deleteMany({}),
  ]);
  bumpAll();
});

function modelPayload(model) {
  if (model === Shop) {
    return { name: "Cache Canteen", slug: `cache-${Math.random().toString(36).slice(2)}`, description: "old" };
  }
  if (model === MenuItem) {
    return {
      shop: new mongoose.Types.ObjectId(),
      name: `Item-${Math.random().toString(36).slice(2)}`,
      price: 10,
      description: "old",
      variants: [{ label: "Regular", price: 10 }],
    };
  }
  return { title: `Promo-${Math.random().toString(36).slice(2)}`, subtitle: "old" };
}

function updateField(model) {
  if (model === Shop) return { description: "new" };
  if (model === MenuItem) return { description: "new" };
  return { subtitle: "new" };
}

async function createDoc(model) {
  return model.create(modelPayload(model));
}

test("every Shop/MenuItem/Promotion write hook bumps the cache", async () => {
  for (const model of [Shop, MenuItem, Promotion]) {
    const operations = [
      ["save", null, () => createDoc(model)],
      ["updateOne", () => createDoc(model), (doc) => model.updateOne({ _id: doc._id }, { $set: updateField(model) })],
      ["updateMany", () => createDoc(model), (doc) => model.updateMany({ _id: doc._id }, { $set: updateField(model) })],
      ["findOneAndUpdate", () => createDoc(model), (doc) => model.findOneAndUpdate({ _id: doc._id }, { $set: updateField(model) })],
      ["findOneAndDelete", () => createDoc(model), (doc) => model.findOneAndDelete({ _id: doc._id })],
      ["deleteOne", () => createDoc(model), (doc) => model.deleteOne({ _id: doc._id })],
      ["deleteMany", () => createDoc(model), (doc) => model.deleteMany({ _id: doc._id })],
      ["insertMany", null, () => model.insertMany([modelPayload(model)])],
      ["bulkWrite", () => createDoc(model), (doc) => model.bulkWrite([{ updateOne: { filter: { _id: doc._id }, update: { $set: updateField(model) } } }])],
    ];
    for (const [hook, prepare, run] of operations) {
      const doc = prepare ? await prepare() : null;
      const before = _stats().version;
      await run(doc);
      assert.equal(
        _stats().version,
        before + 1,
        `${model.modelName}.${hook} should bump cache once`,
      );
    }
  }
});

test("shops list and menu routes cache hits and invalidate immediately on writes", async () => {
  const shop = await Shop.create({ name: "Cache Canteen", slug: "cache-canteen", isOpen: true });
  const item = await MenuItem.create({
    shop: shop._id,
    name: "Pasta",
    price: 50,
    variants: [{ label: "Regular", price: 50 }],
  });
  bumpAll();

  const shopsBefore = _stats();
  const firstList = await fetch(`${baseUrl}/shops`).then((r) => r.json());
  const secondList = await fetch(`${baseUrl}/shops`).then((r) => r.json());
  assert.equal(firstList.shops[0].name, "Cache Canteen");
  assert.equal(secondList.shops[0].name, "Cache Canteen");
  const shopsAfter = _stats();
  assert.equal(shopsAfter.misses - shopsBefore.misses, 1);
  assert.equal(shopsAfter.hits - shopsBefore.hits, 1);

  const menuBefore = _stats();
  const firstMenu = await fetch(`${baseUrl}/shops/cache-canteen`).then((r) => r.json());
  const secondMenu = await fetch(`${baseUrl}/shops/cache-canteen`).then((r) => r.json());
  assert.ok(firstMenu.menuItems.some((m) => m.name === "Pasta"));
  assert.ok(secondMenu.menuItems.some((m) => m.name === "Pasta"));
  const menuAfter = _stats();
  assert.equal(menuAfter.misses - menuBefore.misses, 3);
  assert.equal(menuAfter.hits - menuBefore.hits, 3);

  await MenuItem.findOneAndUpdate({ _id: item._id }, { $set: { name: "Pasta Updated" } });
  const invalidatedMenu = await fetch(`${baseUrl}/shops/cache-canteen`).then((r) => r.json());
  assert.ok(invalidatedMenu.menuItems.some((m) => m.name === "Pasta Updated"));
  assert.ok(!invalidatedMenu.menuItems.some((m) => m.name === "Pasta"));

  await Shop.findOneAndUpdate({ _id: shop._id }, { $set: { name: "Cache Canteen V2" } });
  const invalidatedList = await fetch(`${baseUrl}/shops`).then((r) => r.json());
  assert.equal(invalidatedList.shops[0].name, "Cache Canteen V2");
});
