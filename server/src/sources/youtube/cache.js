// Bounded isolate LRU cache backed optionally by Cloudflare KV (YTM_KV).
// Never throws if YTM_KV is unbound or unavailable; degrades seamlessly to
// isolate-local LRU memory caching.

const DEFAULT_MAX_ENTRIES = 128;
const isolateStore = new Map();

function lruGet(key, now) {
  const entry = isolateStore.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= now()) {
    isolateStore.delete(key);
    return null;
  }
  // Refresh LRU recency order.
  isolateStore.delete(key);
  isolateStore.set(key, entry);
  return entry.value;
}

function lruSet(key, value, ttlSeconds, now, maxEntries = DEFAULT_MAX_ENTRIES) {
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) return;
  if (isolateStore.has(key)) isolateStore.delete(key);
  else if (isolateStore.size >= maxEntries) {
    isolateStore.delete(isolateStore.keys().next().value);
  }
  isolateStore.set(key, {
    value,
    expiresAt: now() + ttlSeconds * 1000,
  });
}

function lruDelete(key) {
  isolateStore.delete(key);
}

export function clearIsolateCache() {
  isolateStore.clear();
}

export function createYouTubeCache(env, { now = Date.now, maxEntries = DEFAULT_MAX_ENTRIES } = {}) {
  const kv = env?.YTM_KV && typeof env.YTM_KV.get === 'function' && typeof env.YTM_KV.put === 'function'
    ? env.YTM_KV
    : null;

  return {
    kvBound: Boolean(kv),
    async get(key) {
      const local = lruGet(key, now);
      if (local !== null) return local;
      if (!kv) return null;
      try {
        const remote = await kv.get(key, 'json');
        if (remote == null) return null;
        // Populate isolate cache for subsequent reads within this isolate.
        const ttlMs = Number.isFinite(remote?.expiresAt) ? remote.expiresAt - now() : 60_000;
        if (ttlMs > 1000) {
          lruSet(key, remote, Math.min(3600, Math.floor(ttlMs / 1000)), now, maxEntries);
        }
        return remote;
      } catch {
        return null;
      }
    },
    async set(key, value, ttlSeconds, executionContext = null) {
      if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) return;
      lruSet(key, value, ttlSeconds, now, maxEntries);
      if (!kv) return;
      const write = Promise.resolve(
        kv.put(key, JSON.stringify(value), { expirationTtl: Math.max(60, Math.floor(ttlSeconds)) }),
      ).catch(() => {});
      if (executionContext && typeof executionContext.waitUntil === 'function') {
        executionContext.waitUntil(write);
      } else {
        await write;
      }
    },
    async delete(key) {
      lruDelete(key);
      if (!kv || typeof kv.delete !== 'function') return;
      try {
        await kv.delete(key);
      } catch {
        // Best-effort KV eviction.
      }
    },
  };
}
