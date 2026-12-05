import { runtimeFetch } from './runtimeFetch.js';
import { notifyAuthenticationRequired } from '../authNavigation.js';
import { observeD1Quota } from './d1Quota.js';

export async function authenticatedFetch(input, init, fetchImpl = runtimeFetch) {
  const response = await fetchImpl(input, init);
  if (response?.status === 503 && typeof response.clone === 'function') {
    const payload = await response.clone().json().catch(() => null);
    observeD1Quota(input, response, payload);
  }
  return notifyAuthenticationRequired(response);
}
