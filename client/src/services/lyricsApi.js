import { getApiBaseUrl } from '../utils.js';
import { authenticatedFetch } from './authenticatedFetch.js';
import { getLocale, t } from '../i18n/index.js';
import { apiRequest } from './apiRequest.js';

async function lyricRequest(path, { method = 'GET', body, signal, session,
  fetchImpl = authenticatedFetch } = {}) {
  const { response, payload } = await apiRequest(path, {
    base: `${getApiBaseUrl()}/api`,
    method,
    body,
    signal,
    credentials: 'include',
    expectedAccountId: session?.user?.accountId,
    headers: { 'Accept-Language': getLocale() },
    fetchImpl,
  });
  if (!response.ok || payload?.ok === false || Number.isInteger(payload?.code) && payload.code >= 400) {
    const error = new Error(payload?.message || payload?.error?.message || t('歌词请求暂时无法完成，请重试。'));
    error.status = !response.ok ? response.status : payload.code || 503;
    error.code = typeof payload?.error === 'string' ? payload.error : payload?.error?.code;
    throw error;
  }
  return payload;
}

export const requestLyricTranslation = (songId, resultRef, options) => lyricRequest(`/tracks/${encodeURIComponent(songId)}/lyrics/translate`, {
  ...options, method: 'POST', body: { resultRef },
});
