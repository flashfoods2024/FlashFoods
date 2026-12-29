import test, { beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { getOrderPickupQrDataUrl } from "../../routes/orders.js";
import { bumpAll, _stats } from "../../utils/cache.js";

const savedEnv = {
  NODE_ENV: process.env.NODE_ENV,
  NODE_TEST_CONTEXT: process.env.NODE_TEST_CONTEXT,
  CACHE_DISABLED: process.env.CACHE_DISABLED,
};

function enableCache() {
  process.env.NODE_ENV = "development";
  delete process.env.NODE_TEST_CONTEXT;
  delete process.env.CACHE_DISABLED;
}

function restoreEnv() {
  for (const key of ["NODE_ENV", "NODE_TEST_CONTEXT", "CACHE_DISABLED"]) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
}

beforeEach(() => {
  enableCache();
  bumpAll();
});

after(() => restoreEnv());

test("QR cache hit returns the same data URL without calling toDataURL again", async () => {
  let calls = 0;
  const generate = async (token) => {
    calls += 1;
    return `data:image/png;base64,${token}-${calls}`;
  };
  const order = { _id: "order-a", status: "ready_for_pickup" };

  const first = await getOrderPickupQrDataUrl(order, "token-1", generate);
  const second = await getOrderPickupQrDataUrl(order, "token-1", generate);

  assert.equal(calls, 1);
  assert.equal(first, "data:image/png;base64,token-1-1");
  assert.equal(second, first);
  const stats = _stats();
  assert.equal(stats.misses, 1);
  assert.equal(stats.hits, 1);
});

test("QR cache key separates order id, status and token", async () => {
  let calls = 0;
  const generate = async (token) => {
    calls += 1;
    return `data:image/png;base64,${token}-${calls}`;
  };

  await getOrderPickupQrDataUrl({ _id: "order-a", status: "ready_for_pickup" }, "token-1", generate);
  await getOrderPickupQrDataUrl({ _id: "order-b", status: "ready_for_pickup" }, "token-1", generate);
  await getOrderPickupQrDataUrl({ _id: "order-a", status: "out_for_delivery" }, "token-1", generate);
  await getOrderPickupQrDataUrl({ _id: "order-a", status: "ready_for_pickup" }, "token-2", generate);
  await getOrderPickupQrDataUrl({ _id: "order-a", status: "ready_for_pickup" }, "token-1", generate);

  assert.equal(calls, 4);
});

test("QR cache expires after the 60s TTL", async () => {
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    let calls = 0;
    const generate = async (token) => {
      calls += 1;
      return `data:image/png;base64,${token}-${calls}`;
    };
    const order = { _id: "order-ttl", status: "ready_for_pickup" };
    const first = await getOrderPickupQrDataUrl(order, "token-ttl", generate);
    now += 59_999;
    const stillCached = await getOrderPickupQrDataUrl(order, "token-ttl", generate);
    now += 2;
    const regenerated = await getOrderPickupQrDataUrl(order, "token-ttl", generate);

    assert.equal(calls, 2);
    assert.equal(first, stillCached);
    assert.notEqual(regenerated, first);
  } finally {
    Date.now = realNow;
  }
});

test("QR cache is bypassed when NODE_ENV=test", async () => {
  process.env.NODE_ENV = "test";
  let calls = 0;
  const generate = async (token) => {
    calls += 1;
    return `data:image/png;base64,${token}-${calls}`;
  };
  const order = { _id: "order-test", status: "ready_for_pickup" };
  await getOrderPickupQrDataUrl(order, "token-test", generate);
  await getOrderPickupQrDataUrl(order, "token-test", generate);
  assert.equal(calls, 2);
  assert.equal(_stats().entries, 0);
});
