import { runtimeFetch } from './runtimeFetch.js';
import { instanceRequest, InstanceApiError } from '../instance/api.js';
import { getApiBaseUrl } from './apiBase.js';
import { useUIStore } from '../store/useUIStore.js';
import { apiRequest } from './apiRequest.js';

const current = (accountId) => useUIStore.getState().authSession.user?.accountId === accountId;
const imageRoute = (purpose, target) => purpose === 'avatar'
  ? 'account/avatar'
  : `account/playlists/${encodeURIComponent(target)}/cover`;

export async function saveUserImage(purpose, target, blob, session, fetchImpl = runtimeFetch) {
  const accountId = session.user.accountId;
  if (!current(accountId)) throw new InstanceApiError(409, 'account_context_changed');
  const path = imageRoute(purpose, target);
  if (!blob) {
    const value = await instanceRequest(path, {
      method: 'DELETE',
      expectedAccountId: accountId,
      fetchImpl,
    });
    if (!current(accountId)) throw new InstanceApiError(409, 'account_context_changed');
    return value;
  }
  const { response, payload: value } = await apiRequest(path, {
    base: getApiBaseUrl(),
    method: 'PUT',
    rawBody: blob,
    credentials: 'include',
    expectedAccountId: accountId,
    headers: { 'Content-Type': 'image/webp' },
    fetchImpl,
  });
  if (!current(accountId)) throw new InstanceApiError(409, 'account_context_changed');
  if (!response.ok || value?.ok === false) throw new InstanceApiError(response.status, value?.error);
  return value?.ok === true ? value.data : value;
}

export function imageErrorMessage(error) {
  if (error?.code === 'user_images_migration_required') return '请管理员先完成数据库补充迁移。';
  if (error?.code === 'revision_conflict') return '图片已在其他页面更新，请刷新后重试。';
  if (error?.code === 'account_context_changed') return '账号状态已变化，已忽略旧请求结果。';
  return '图片保存失败，原图片已保留。';
}
