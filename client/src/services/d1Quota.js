export const D1_QUOTA_CODE = 'D1_READ_QUOTA_EXCEEDED';
const retryByOrigin = new Map();
const DEFAULT_RETRY_MS = 60_000;

const originOf = input => new URL(input?.url ?? (input || '/'), globalThis.location?.origin ?? 'http://localhost').origin;
const storageKey = origin => `flaretune:d1-quota-retry:${origin}`;

function savedRetry(origin) {
  try { return Number(globalThis.localStorage?.getItem(storageKey(origin))) || 0; }
  catch { return 0; }
}

export function quotaRetryAt(input, now = Date.now()) {
  const origin = originOf(input);
  const retry = Math.max(retryByOrigin.get(origin) ?? 0, savedRetry(origin));
  if (retry <= now) {
    retryByOrigin.delete(origin);
    if (retry) {
      try { globalThis.localStorage?.removeItem(storageKey(origin)); }
      catch { /* The active tab can still honor the in-memory limit. */ }
    }
  }
  return retry > now ? retry : 0;
}

export function observeD1Quota(input, response, payload, now = Date.now()) {
  if (response.status !== 503 || payload?.error !== D1_QUOTA_CODE) return;
  const header = response.headers?.get('Retry-After')?.trim();
  const parsed = /^\d+$/u.test(header ?? '') ? now + Number(header) * 1000 : Date.parse(header);
  const origin = originOf(input);
  const retry = Math.max(quotaRetryAt(origin, now), Number.isFinite(parsed) && parsed > now ? parsed : now + DEFAULT_RETRY_MS);
  retryByOrigin.set(origin, retry);
  try { globalThis.localStorage?.setItem(storageKey(origin), String(retry)); }
  catch { /* The active tab can still honor the in-memory limit. */ }
}
