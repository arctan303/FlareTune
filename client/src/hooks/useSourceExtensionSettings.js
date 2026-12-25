import React from 'react';
import { instanceRequest } from '../instance/api.js';
import { useSettingsResource } from './useSettingsResource.js';
import { applySourceStatus } from '../services/sourceAvailability.js';
import { notifyMusicSourcesChanged } from '../services/musicSources.js';

export function useSourceExtensionSettings({
  sourceId,
  notifyId = sourceId,
  statusPath,
  actionBasePath,
  session,
  readErrorMessage,
  isConnected = status => Boolean(status?.connected),
  onDenied,
}) {
  const accountId = session?.user?.accountId;
  const load = React.useCallback(
    signal => instanceRequest(statusPath, { expectedAccountId: accountId, signal }),
    [statusPath, accountId],
  );
  const { data, loading, error: loadError, setData, refresh } = useSettingsResource(load);
  const denied = loadError?.code === 'ACCOUNT_MISMATCH' || loadError?.status === 401 || loadError?.status === 403;
  const status = denied ? null : data;
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const inFlight = React.useRef(false);
  const lastStatus = React.useRef(null);
  const reload = React.useCallback(() => refresh().catch(() => {}), [refresh]);

  React.useEffect(() => {
    if (denied) {
      lastStatus.current = null;
      setData(null);
      setError(readErrorMessage);
      onDenied?.();
      return;
    }
    if (!status) return;
    applySourceStatus(sourceId, status);
    const previous = lastStatus.current;
    lastStatus.current = status;
    if (previous && (
      previous.epoch !== status.epoch
      || Boolean(isConnected(previous)) !== Boolean(isConnected(status))
      || previous.enabled !== status.enabled
      || previous.status !== status.status
    )) {
      notifyMusicSourcesChanged(notifyId);
    }
  }, [denied, status, setData, sourceId, notifyId, readErrorMessage, isConnected, onDenied]);

  const submit = React.useCallback(async (path, body, method = 'POST', expectedRevision = status?.revision) => {
    if (!status || inFlight.current || loading) return undefined;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const updated = await instanceRequest(`${actionBasePath}${path}`, {
        method,
        body: { ...body, expectedRevision },
      });
      applySourceStatus(sourceId, updated);
      setData(updated);
      return updated;
    } catch (failure) {
      const needsReload = failure.status === 409 || failure.status >= 500 || failure.status === 0;
      setError(failure.status === 409 ? '状态已变更，请核对后重试。'
        : failure.status === 429 ? '请稍后再检查授权。' : '操作暂时无法完成，请稍后重试。');
      if (needsReload) void reload();
      return undefined;
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  }, [status, loading, actionBasePath, sourceId, setData, reload]);

  return { status, loading, loadError, denied, busy, setBusy, error, setError, setData, refresh, reload, submit };
}
