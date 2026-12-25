import { authenticatedFetch } from './authenticatedFetch.js';
import { requestErrorSource } from '../i18n/requestErrors.js';
import { apiRequest } from './apiRequest.js';

export async function requestAccountJson({
  fetchImpl,
  base,
  path,
  init = {},
  ErrorType,
  errorLabel,
}) {
  const { response, payload } = await apiRequest(path, {
    base,
    method: init.method || 'GET',
    rawBody: init.body,
    headers: init.headers,
    signal: init.signal,
    keepalive: init.keepalive,
    credentials: 'include',
    fetchImpl: (url, options) => authenticatedFetch(url, options, fetchImpl),
  });
  if (!response.ok || payload?.ok !== true) {
    throw new ErrorType(
      requestErrorSource(payload, errorLabel, response.status),
      { status: response.status, code: payload?.error, data: payload?.data },
    );
  }
  return payload.data;
}
