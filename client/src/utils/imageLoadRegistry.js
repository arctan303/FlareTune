// Lightweight URL readiness registry backed by native <img> HTTP caching.
// Account isolation is enforced by InstanceGate unmounting the shell and
// calling setSessionScope on sign-out/switch.
export const IMAGE_READY_TTL_MS = 10 * 60 * 1000;
export const IMAGE_REGISTRY_MAX_ENTRIES = 160;
export const IMAGE_LOAD_STALE_MS = 8000;

const createBrowserImage = () => new Image();

export const createImageLoadRegistry = ({
  ttlMs = IMAGE_READY_TTL_MS,
  maxEntries = IMAGE_REGISTRY_MAX_ENTRIES,
  staleMs = IMAGE_LOAD_STALE_MS,
  now = () => Date.now(),
  createImage = createBrowserImage,
  origin = () => globalThis.location?.origin || '',
} = {}) => {
  const entries = new Map();
  const inflight = new Map();
  const visibilityListeners = new Set();
  let sessionScope = null;
  let routeEpoch = 0;
  let visibilityRevision = 0;

  const notifyVisibilityChange = () => {
    visibilityRevision += 1;
    for (const listener of visibilityListeners) listener();
  };

  const scopeForSession = (session) => session?.authenticated === true && session.mustChangePassword !== true
    && session.user?.accountId
    ? session.user.accountId : null;

  const isPrivateMediaUrl = (url) => {
    if (typeof url !== 'string' || !url) return false;
    if (url.startsWith('/media/') || url.startsWith('/api/account/images/')) return true;
    const currentOrigin = origin();
    if (!currentOrigin) return false;
    try {
      const parsed = new URL(url);
      return parsed.origin === currentOrigin
        && (parsed.pathname.startsWith('/media/') || parsed.pathname.startsWith('/api/account/images/'));
    } catch {
      return false;
    }
  };

  const prune = () => {
    const timestamp = now();
    for (const [url, entry] of entries) {
      if (entry.expiresAt <= timestamp) entries.delete(url);
    }
    while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
  };

  const touch = (url, entry) => {
    entries.delete(url);
    entries.set(url, entry);
  };

  const getEntry = (url) => {
    if (!url) return null;
    const entry = entries.get(url);
    if (!entry) return null;
    if (entry.expiresAt <= now()) {
      entries.delete(url);
      return null;
    }
    touch(url, entry);
    return entry;
  };

  const load = (url) => {
    if (!url) return Promise.reject(new Error('Image URL is empty'));
    const existing = getEntry(url);
    if (existing?.status === 'ready') return Promise.resolve({ url, fromCache: true });
    if (existing?.status === 'error') return Promise.reject(existing.error);

    const active = inflight.get(url);
    if (active && now() - active.startedAt < staleMs) return active.promise;
    if (active) inflight.delete(url);

    const entry = { startedAt: now(), promise: null };
    entry.promise = new Promise((resolve, reject) => {
      const image = createImage();
      const finish = (ok, err) => {
        if (inflight.get(url) === entry) inflight.delete(url);
        if (ok) {
          touch(url, { status: 'ready', url, expiresAt: now() + ttlMs });
          prune();
          resolve({ url, fromCache: false });
        } else {
          const error = err || new Error(`Image failed to load: ${url}`);
          touch(url, { status: 'error', url, error, expiresAt: now() + 3000 });
          prune();
          reject(error);
        }
      };
      image.onload = () => finish(true);
      image.onerror = () => finish(false);
      image.src = url;
    });
    inflight.set(url, entry);
    return entry.promise;
  };

  const clear = () => {
    entries.clear();
    inflight.clear();
    notifyVisibilityChange();
  };

  return {
    getReadySource(url, fallback = null) {
      if (!url) return null;
      const entry = getEntry(url);
      if (entry?.status === 'ready') return entry.url;
      if (entry?.status === 'error') return fallback || null;
      return null;
    },
    getDisplayAuthorization: () => null,
    canRetainSource: (url, source) => Boolean(url && source),
    resolveDisplaySource: (url, result) => ({ url: result?.url ?? url ?? null, displayAuthorization: null }),
    load,
    async loadWithFallback(url, fallback) {
      try {
        const result = await load(url);
        return { ...result, usedFallback: false };
      } catch (error) {
        if (fallback && fallback !== url) {
          return { url: fallback, fromCache: false, usedFallback: true };
        }
        throw error;
      }
    },
    shouldLoadPrivately: () => false,
    isPrivateMediaUrl,
    getRouteRevision: () => routeEpoch,
    getVisibilityRevision: () => visibilityRevision,
    subscribeVisibility(listener) {
      visibilityListeners.add(listener);
      return () => visibilityListeners.delete(listener);
    },
    invalidateRoute() {
      routeEpoch += 1;
      notifyVisibilityChange();
    },
    setSessionScope(session) {
      const next = scopeForSession(session);
      if (next === sessionScope) return;
      sessionScope = next;
      clear();
    },
    markReady(url) {
      if (!url || url.startsWith('blob:')) return;
      touch(url, { status: 'ready', url, expiresAt: now() + ttlMs });
      prune();
    },
    markError(url) {
      if (!url || url.startsWith('blob:')) return;
      touch(url, { status: 'error', url, error: new Error(`Image failed to display: ${url}`), expiresAt: now() + 3000 });
      prune();
    },
    get size() {
      prune();
      return entries.size;
    },
    snapshot() {
      prune();
      return [...entries.entries()].map(([url, entry]) => ({ url, status: entry.status }));
    },
    clear,
  };
};

export const imageLoadRegistry = createImageLoadRegistry();
if (typeof window !== 'undefined') {
  const invalidateRoute = () => imageLoadRegistry.invalidateRoute();
  window.addEventListener('flaretune:navigate', invalidateRoute);
  window.addEventListener('popstate', invalidateRoute);
  window.addEventListener('pageshow', invalidateRoute);
  import.meta.hot?.dispose(() => {
    window.removeEventListener('flaretune:navigate', invalidateRoute);
    window.removeEventListener('popstate', invalidateRoute);
    window.removeEventListener('pageshow', invalidateRoute);
  });
}
