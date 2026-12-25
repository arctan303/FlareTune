import { runtimeFetch } from './runtimeFetch.js';
import { getApiBaseUrl } from './apiBase.js';
import { useUIStore } from '../store/useUIStore.js';
import { D1_QUOTA_CODE, observeD1Quota, quotaRetryAt } from './d1Quota.js';

export function buildAuthHeaders({ method = 'GET', expectedAccountId, headers = {} } = {}) {
  const session = useUIStore?.getState?.()?.authSession;
  const resolvedAccountId = expectedAccountId ?? session?.user?.accountId;
  return {
    Accept: 'application/json',
    ...(resolvedAccountId ? { 'X-FlareTune-Expected-Account': resolvedAccountId } : {}),
    ...(method !== 'GET' ? {
      'Content-Type': 'application/json',
      'X-Requested-With': 'FlareTune',
    } : {}),
    ...headers,
  };
}

export async function apiRequest(path, {
  base,
  method = 'GET',
  body,
  rawBody,
  headers,
  expectedAccountId,
  signal,
  keepalive,
  credentials = 'same-origin',
  cache = 'no-store',
  fetchImpl = runtimeFetch,
} = {}) {
  const normalizedPath = path.startsWith('/') ? path : `/api/${path}`;
  const url = `${base ?? getApiBaseUrl()}${normalizedPath}`;
  if (method === 'GET' && quotaRetryAt(url)) {
    return { response: new Response(null, { status: 503 }), payload: { ok: false, error: D1_QUOTA_CODE }, url, quotaBlocked: true };
  }
  const requestHeaders = buildAuthHeaders({ method, expectedAccountId, headers });
  const response = await fetchImpl(url, {
    method,
    credentials,
    cache,
    headers: requestHeaders,
    ...(keepalive === undefined ? {} : { keepalive }),
    ...(signal ? { signal } : {}),
    ...(rawBody !== undefined ? { body: rawBody } : body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok || payload?.ok === false) observeD1Quota(url, response, payload);
  return { response, payload, url, quotaBlocked: false };
}
