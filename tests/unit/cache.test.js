import test from "node:test";
import assert from "node:assert/strict";
import { getOrLoad, bumpAll, _stats } from "../../utils/cache.js";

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

test.beforeEach(() => {
  enableCache();
  bumpAll();
});

test.after(() => restoreEnv());

test("getOrLoad misses once then returns cached value on hit", async () => {
  let calls = 0;
  const before = _stats();
  const first = await getOrLoad("unit-hit", 60_000, async () => {
    calls += 1;
    return { n: 1 };
  });
  const second = await getOrLoad("unit-hit", 60_000, async () => {
    calls += 1;
    return { n: 2 };
  });
  assert.equal(calls, 1);
  assert.deepEqual(first, { n: 1 });
  assert.deepEqual(second, { n: 1 });
  const after = _stats();
  assert.equal(after.misses - before.misses, 1);
  assert.equal(after.hits - before.hits, 1);
});

test("getOrLoad expires entries after TTL", async () => {
  let calls = 0;
  await getOrLoad("unit-ttl", 20, async () => {
    calls += 1;
    return calls;
  });
  await new Promise((resolve) => setTimeout(resolve, 40));
  await getOrLoad("unit-ttl", 20, async () => {
    calls += 1;
    return calls;
  });
  assert.equal(calls, 2);
});

test("bumpAll clears all cached entries", async () => {
  let calls = 0;
  await getOrLoad("unit-bump", 60_000, async () => {
    calls += 1;
    return calls;
  });
  bumpAll();
  assert.equal(_stats().entries, 0);
  await getOrLoad("unit-bump", 60_000, async () => {
    calls += 1;
    return calls;
  });
  assert.equal(calls, 2);
});

test("max 200 entries evicts oldest FIFO entry", async () => {
  for (let i = 0; i < 201; i++) {
    await getOrLoad(`unit-fifo-${i}`, 60_000, async () => i);
  }
  const stats = _stats();
  assert.ok(stats.entries <= 200);
  let calls = 0;
  await getOrLoad("unit-fifo-0", 60_000, async () => {
    calls += 1;
    return 0;
  });
  assert.equal(calls, 1, "oldest entry should have been evicted");
});

test("getOrLoad bypasses cache under NODE_ENV=test, NODE_TEST_CONTEXT, or CACHE_DISABLED=1", async () => {
  for (const setup of [
    () => { process.env.NODE_ENV = "test"; },
    () => { process.env.NODE_ENV = "development"; process.env.NODE_TEST_CONTEXT = "1"; },
    () => { process.env.NODE_ENV = "development"; process.env.CACHE_DISABLED = "1"; },
  ]) {
    restoreEnv();
    enableCache();
    setup();
    let calls = 0;
    await getOrLoad("unit-bypass", 60_000, async () => {
      calls += 1;
      return calls;
    });
    await getOrLoad("unit-bypass", 60_000, async () => {
      calls += 1;
      return calls;
    });
    assert.equal(calls, 2);
  }
});

test("loader rejection is propagated and not cached", async () => {
  let calls = 0;
  await assert.rejects(
    getOrLoad("unit-reject", 60_000, async () => {
      calls += 1;
      throw new Error("loader failed");
    }),
    /loader failed/,
  );
  const value = await getOrLoad("unit-reject", 60_000, async () => {
    calls += 1;
    return "ok";
  });
  assert.equal(calls, 2);
  assert.equal(value, "ok");
});
