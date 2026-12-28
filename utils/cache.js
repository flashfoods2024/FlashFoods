// In-memory TTL cache for shared read-path query results.
// cached value is shared — views must not mutate.

const MAX_ENTRIES = 200;
const store = new Map();
let version = 0;
let hits = 0;
let misses = 0;

function isDisabled() {
  return (
    process.env.NODE_ENV === "test" ||
    Boolean(process.env.NODE_TEST_CONTEXT) ||
    process.env.CACHE_DISABLED === "1"
  );
}

function debugLog(message) {
  if (process.env.CACHE_DEBUG === "1") console.log(message);
}

export async function getOrLoad(key, ttlMs, loader) {
  if (isDisabled()) return loader();

  const existing = store.get(key);
  if (existing && existing.expiresAt > Date.now()) {
    hits += 1;
    debugLog(`[CACHE] hit key=${key}`);
    return existing.value;
  }
  if (existing) store.delete(key);

  misses += 1;
  debugLog(`[CACHE] miss key=${key}`);

  const startVersion = version;
  const value = await loader();
  // A write during the load invalidates this result; do not cache it.
  if (version === startVersion) {
    if (!store.has(key) && store.size >= MAX_ENTRIES) {
      const oldest = store.keys().next().value;
      if (oldest !== undefined) store.delete(oldest);
    }
    store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }
  return value;
}

export function bumpAll() {
  store.clear();
  version += 1;
}

export function _stats() {
  return { entries: store.size, version, hits, misses, disabled: isDisabled() };
}
