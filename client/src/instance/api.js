import { runtimeFetch } from '../services/runtimeFetch.js';
import { normalizeInstanceStatus, normalizeSession } from './state.js';
import { D1_QUOTA_CODE, observeD1Quota, quotaRetryAt } from '../services/d1Quota.js';

export class InstanceApiError extends Error {
  constructor(status, code = 'request_failed') {
    super('请求暂时无法完成');
    this.name = 'InstanceApiError';
    this.status = status;
    this.code = code;
  }
}

export async function instanceRequest(path, { method = 'GET', body, csrfToken, expectedAccountId, signal,
  fetchImpl = runtimeFetch } = {}) {
  const url = `/api/${path}`;
  if (method === 'GET' && quotaRetryAt(url)) throw new InstanceApiError(503, D1_QUOTA_CODE);
  const headers = { Accept: 'application/json' };
  if (expectedAccountId) headers['X-FlareTune-Expected-Account'] = expectedAccountId;
  if (method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    headers['X-Requested-With'] = 'FlareTune';
    if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
  }
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
      ...(signal ? { signal } : {}),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new InstanceApiError(0, 'network_unavailable');
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new InstanceApiError(response.status, 'invalid_response');
  }
  if (!response.ok || payload?.ok !== true) {
    observeD1Quota(url, response, payload);
    const status = response.ok && payload?.ok === false && Number.isInteger(payload.code) && payload.code >= 400 && payload.code <= 599
      ? payload.code : response.status;
    throw new InstanceApiError(status, typeof payload?.error === 'string' ? payload.error : 'request_failed');
  }
  if (!Object.hasOwn(payload, 'data')) throw new InstanceApiError(response.status, 'invalid_response');
  return payload.data;
}

export const getInstanceStatus = (fetchImpl, signal) => instanceRequest('instance/status', { fetchImpl, signal }).then(normalizeInstanceStatus);
export const getAdminMigrationStatus = (csrfToken, fetchImpl) => instanceRequest('admin/system/migration', { csrfToken, fetchImpl });

// A probe may refresh the HttpOnly cookie. Abort pending probes when changing credentials.
let probeController;
function cancelSessionProbes() {
  probeController?.abort();
  probeController = undefined;
}

export async function getSession(fetchImpl) {
  try {
    probeController ??= new AbortController();
    const { signal } = probeController;
    const data = await instanceRequest('auth/session', { fetchImpl, signal });
    signal.throwIfAborted();
    const session = normalizeSession(data);
    if (data?.authenticated !== false && (!session.authenticated || !session.csrfToken)) {
      throw new InstanceApiError(502, 'invalid_response');
    }
    return session;
  } catch (error) {
    if (error instanceof InstanceApiError && error.status === 401 && error.code === 'not_authenticated') {
      return normalizeSession(null);
    }
    throw error;
  }
}

export const verifySetupSecret = (body, fetchImpl) => instanceRequest('auth/verify-setup', { method: 'POST', body, fetchImpl });
export const setupInstance = (body, fetchImpl) => instanceRequest('auth/setup', { method: 'POST', body, fetchImpl });
export const verifyMaintenanceSecret = (body, fetchImpl) => instanceRequest('instance/verify-maintenance', { method: 'POST', body, fetchImpl });
export const runMaintenanceUpgrade = (body, fetchImpl) => instanceRequest('instance/upgrade', { method: 'POST', body, fetchImpl });
export const runAdminMigration = (csrfToken, fetchImpl) => instanceRequest('admin/system/migration', {
  method: 'POST', body: {}, csrfToken, fetchImpl,
});
function changeCredentials(path, options) {
  cancelSessionProbes();
  return instanceRequest(path, options).finally(cancelSessionProbes);
}
export const login = (body, fetchImpl) => changeCredentials('auth/login', { method: 'POST', body, fetchImpl });
export const logout = (csrfToken, fetchImpl) => changeCredentials('auth/logout', { method: 'POST', body: {}, csrfToken, fetchImpl });
export const changePassword = (body, csrfToken, fetchImpl) => changeCredentials('auth/change-password', { method: 'POST', body, csrfToken, fetchImpl });
export const updateOwnProfile = (body, csrfToken, accountId, fetchImpl) => instanceRequest('account/profile', {
  method: 'PATCH', body, csrfToken, expectedAccountId: accountId, fetchImpl,
});
export const updateOwnUiLanguage = (uiLanguage, csrfToken, accountId, fetchImpl) => instanceRequest('account/ui-language', {
  method: 'PATCH', body: { uiLanguage }, csrfToken, expectedAccountId: accountId, fetchImpl,
});

export function messageForError(error, context = 'request') {
  if (error?.status === 429) return '尝试次数较多，请稍后再试。';
  if (error?.status === 503 || error?.status === 0) return '服务暂时不可用，请稍后重试。';
  if (context === 'login') return '用户名或密码不正确。';
  if (context === 'verify_setup') return '初始化密钥无效或已过期，请检查后重试。';
  if (context === 'setup') return error?.status === 403
    ? '初始化验证已失效，请重新验证密钥。'
    : '无法完成初始化。请检查管理员用户名和密码后重试。';
  if (context === 'change') {
    if (error?.code === 'CURRENT_PASSWORD_INCORRECT') return '当前密码不正确。';
    if (error?.code === 'PASSWORD_REUSED') return '新密码不能与当前密码相同。';
    if (error?.status === 401 || error?.status === 403) return '登录状态已失效，请重新登录后再试';
    if (error?.status === 409 || error?.status >= 500) return '请求暂时无法完成，请重试。';
    return '无法修改密码，请检查输入后重试。';
  }
  return '请求暂时无法完成，请重试。';
}
