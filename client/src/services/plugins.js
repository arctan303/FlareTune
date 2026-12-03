import { instanceRequest } from '../instance/api.js';
import { runtimeFetch } from './runtimeFetch.js';
import { getLocale } from '../i18n/index.js';

export function pluginsRequest(session, { admin = false, id, installed, revision, signal, fetchImpl = runtimeFetch } = {}) {
  if (signal?.aborted) return Promise.reject(new DOMException('Plugin session ended', 'AbortError'));
  const writing = id !== undefined;
  return instanceRequest(`${admin || writing ? 'admin' : 'account'}/plugins${writing ? `/${encodeURIComponent(id)}` : ''}`, {
    method: writing ? 'PUT' : 'GET',
    ...(writing ? { body: { installed, revision } } : {}),
    csrfToken: session.csrfToken, expectedAccountId: session.user.accountId,
    fetchImpl: (url, init) => fetchImpl(url, { ...init, signal,
      headers: { ...init.headers, 'Accept-Language': getLocale(), 'X-FlareTune-Expected-Account': session.user.accountId } }),
  });
}
