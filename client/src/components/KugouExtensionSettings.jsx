import React from 'react';
import { QrCode, RefreshCw, Settings2 } from 'lucide-react';
import { t, useLocale } from '../i18n/index.js';
import { instanceRequest } from '../instance/api.js';
import { useSettingsResource } from '../hooks/useSettingsResource.js';
import { applySourceStatus } from '../services/sourceAvailability.js';
import { notifyMusicSourcesChanged } from '../services/musicSources.js';
import SettingsSection from './SettingsSection.jsx';
import SettingsEditDialog from './SettingsEditDialog.jsx';
import { SettingsActions, SettingsButton, SettingsToggle } from './SettingsControls.jsx';
import SettingsSkeleton from './SettingsSkeleton.jsx';

const KUGOU_BASE_PATH = 'admin/extensions/kugou';
const QR_POLL_INTERVAL_MS = 2000;

function connectionLabel(status) {
  if (!status.enabled) return t('已停用');
  if (status.status === 'auth_expired') return t('授权需要更新');
  if (status.status === 'error') return t('来源暂不可用');
  return status.account?.connected ? t('已连接') : t('未连接');
}

function formatVipBadge(vipType) {
  if (!vipType || vipType === 'none' || vipType === '0') return '';
  if (typeof vipType === 'string' && vipType.toLowerCase() === 'svip') return 'SVIP';
  return 'VIP';
}

function qrSvgDataUrl(qrSvg) {
  if (typeof qrSvg !== 'string' || !qrSvg.trim()) return '';
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrSvg)}`;
}

function qrStateMessage(state) {
  if (state === 'scanned') return t('已扫码，请在酷狗 App 确认');
  if (state === 'confirmed') return t('登录成功');
  if (state === 'expired') return t('二维码已过期，请刷新二维码');
  return t('等待扫码，请使用酷狗音乐 App 扫描二维码');
}

export default function KugouExtensionSettings({ session, description }) {
  useLocale();
  const accountId = session.user.accountId;
  const load = React.useCallback(
    signal => instanceRequest(`${KUGOU_BASE_PATH}/status`, { expectedAccountId: accountId, signal }),
    [accountId],
  );
  const { data, loading, error: loadError, setData, refresh } = useSettingsResource(load);
  const denied = loadError?.code === 'ACCOUNT_MISMATCH' || loadError?.status === 401 || loadError?.status === 403;
  const status = denied ? null : data;

  const [busy, setBusy] = React.useState(false);
  const [qrLoading, setQrLoading] = React.useState(false);
  const [error, setError] = React.useState('');
  const [dialog, setDialog] = React.useState(null);
  const [qr, setQr] = React.useState(null);

  const inFlight = React.useRef(false);
  const pollTimer = React.useRef(null);
  const pollInFlight = React.useRef(false);
  const mountedRef = React.useRef(true);
  const lastStatus = React.useRef(null);

  const reload = React.useCallback(() => refresh().catch(() => {}), [refresh]);

  const stopPolling = React.useCallback(() => {
    if (pollTimer.current !== null) {
      clearInterval(pollTimer.current);
      pollTimer.current = null;
    }
    pollInFlight.current = false;
  }, []);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopPolling();
    };
  }, [stopPolling]);

  React.useEffect(() => {
    if (denied) {
      lastStatus.current = null;
      stopPolling();
      setData(null);
      setDialog(null);
      setQr(null);
      setError('无法读取酷狗音乐状态。');
      return;
    }
    if (!status) return;
    applySourceStatus('kugou', status);
    const previous = lastStatus.current;
    lastStatus.current = status;
    if (previous && (
      previous.epoch !== status.epoch
      || Boolean(previous.account?.connected) !== Boolean(status.account?.connected)
      || previous.enabled !== status.enabled
      || previous.status !== status.status
    )) {
      notifyMusicSourcesChanged('kugou');
    }
  }, [denied, status, setData, stopPolling]);

  const closeDialog = React.useCallback(() => {
    stopPolling();
    setQr(null);
    setDialog(null);
    setError('');
  }, [stopPolling]);

  async function submit(path, body, method = 'POST', expectedRevision = status?.revision) {
    if (!status || inFlight.current || loading) return null;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const updated = await instanceRequest(`${KUGOU_BASE_PATH}${path}`, {
        method,
        body: { ...body, expectedRevision },
        csrfToken: session.csrfToken,
        expectedAccountId: accountId,
      });
      applySourceStatus('kugou', updated);
      if (mountedRef.current) setData(updated);
      return updated;
    } catch (failure) {
      const needsReload = failure.status === 409 || failure.status >= 500 || failure.status === 0;
      if (mountedRef.current) {
        setError(failure.status === 409 ? '状态已变更，请核对后重试。' : '操作暂时无法完成，请稍后重试。');
      }
      if (needsReload) void reload();
      return null;
    } finally {
      if (mountedRef.current) setBusy(false);
      inFlight.current = false;
    }
  }

  async function startQrLogin() {
    if (qrLoading || busy) return;
    stopPolling();
    setQrLoading(true);
    setError('');
    try {
      const started = await instanceRequest(`${KUGOU_BASE_PATH}/qr/start`, {
        method: 'POST',
        body: {},
        csrfToken: session.csrfToken,
        expectedAccountId: accountId,
      });
      if (!mountedRef.current) return;
      if (started.status && typeof started.status === 'object') {
        setData(started.status);
        setDialog(current => (current ? { ...current, revision: started.status.revision } : current));
      }
      setQr({
        key: started.key,
        qrcodeUrl: started.qrcodeUrl || '',
        qrSvg: started.qrSvg || '',
        expiresInSec: started.expiresInSec,
        state: 'waiting',
      });
    } catch {
      if (mountedRef.current) setError('二维码获取失败，请稍后重试。');
    } finally {
      if (mountedRef.current) setQrLoading(false);
    }
  }

  const activeQrKey = qr && (qr.state === 'waiting' || qr.state === 'scanned') ? qr.key : null;
  const dialogOpen = Boolean(dialog);

  React.useEffect(() => {
    stopPolling();
    if (!activeQrKey || !dialogOpen) return undefined;
    let cancelled = false;
    let inFlightPoll = false;

    const pollOnce = async () => {
      if (cancelled || inFlightPoll || !mountedRef.current) return;
      inFlightPoll = true;
      pollInFlight.current = true;
      try {
        const result = await instanceRequest(`${KUGOU_BASE_PATH}/qr/poll`, {
          method: 'POST',
          body: { key: activeQrKey },
          csrfToken: session.csrfToken,
          expectedAccountId: accountId,
        });
        if (cancelled || !mountedRef.current) return;
        const nextState = result?.state || 'waiting';
        if (nextState === 'confirmed') {
          stopPolling();
          setQr(null);
          if (result.status && typeof result.status === 'object') {
            setData(result.status);
            setDialog(current => (current ? {
              ...current,
              revision: result.status.revision,
              confirmDisconnect: false,
            } : current));
          } else {
            const refreshed = await refresh().catch(() => null);
            if (!cancelled && mountedRef.current && refreshed) {
              setDialog(current => (current ? {
                ...current,
                revision: refreshed.revision,
                confirmDisconnect: false,
              } : current));
            }
          }
        } else {
          setQr(current => (current && current.key === activeQrKey ? { ...current, state: nextState } : current));
          if (nextState === 'expired') {
            stopPolling();
          }
        }
      } catch {
        // Keep polling on transient network errors until expired or cancelled.
      } finally {
        inFlightPoll = false;
        if (!cancelled) pollInFlight.current = false;
      }
    };

    pollTimer.current = setInterval(() => { void pollOnce(); }, QR_POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [activeQrKey, dialogOpen, accountId, session.csrfToken, refresh, setData, stopPolling]);

  if (!status && loading) return <SettingsSkeleton cards={1} rows={2} />;

  const unavailable = busy || loading;
  const stale = Boolean(dialog && status && status.revision !== dialog.revision);
  const connected = Boolean(status?.account?.connected);
  const hasCredentials = Boolean(status?.hasCredentials ?? status?.account);
  const vipBadge = formatVipBadge(status?.account?.vipType);
  const qrImageSrc = qr ? qrSvgDataUrl(qr.qrSvg) : '';

  async function updateAndSync(path, body, method) {
    const snapshot = dialog;
    const updated = await submit(path, body, method, snapshot.revision);
    if (updated && mountedRef.current) {
      setDialog(current => (current?.revision === snapshot.revision
        ? { ...current, revision: updated.revision, confirmDisconnect: false }
        : current));
    }
  }

  return (
    <SettingsSection
      title={t('酷狗音乐')}
      description={description}
      meta={status ? connectionLabel(status) : undefined}
      action={status && (
        <SettingsButton
          variant="icon"
          disabled={unavailable}
          title={t('配置')}
          aria-label={t('配置')}
          onClick={() => {
            setError('');
            setQr(null);
            setDialog({
              draft: {
                lyricsEnabled: Boolean(status.config?.lyricsEnabled),
              },
              revision: status.revision,
              confirmDisconnect: false,
            });
          }}
        >
          <Settings2 size={16} aria-hidden="true" />
        </SettingsButton>
      )}
    >
      {error && (!dialog || !status) && <p role="alert" className="text-sm text-[var(--danger)]">{t(error)}</p>}
      {loadError && !denied && !dialog && <p role="alert" className="text-sm text-[var(--danger)]">{t('无法读取酷狗音乐状态。')}</p>}
      {(!status || (loadError && !dialog)) && (
        <SettingsButton disabled={loading || busy} onClick={() => { setError(''); void reload(); }}>
          {t('重试')}
        </SettingsButton>
      )}
      {dialog && status && (
        <SettingsEditDialog
          title={t('配置酷狗音乐')}
          size="medium"
          busy={busy}
          onClose={closeDialog}
          message={error}
          messageTone="error"
        >
          <div className="space-y-5">
            <div className="settings-form-group">
              <SettingsToggle
                label={t('启用酷狗音乐')}
                checked={status.enabled}
                disabled={unavailable || stale}
                onChange={event => {
                  void updateAndSync('/enabled', { enabled: event.target.checked }, 'PUT');
                }}
              />
              <div className="settings-form-row">
                <span className="inline-flex min-w-0 items-center gap-2 text-sm text-[var(--ink)]">
                  <span
                    className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                      !status.enabled ? 'bg-[var(--muted)]'
                        : (status.status === 'error' || status.status === 'auth_expired') ? 'bg-amber-500'
                          : connected ? 'bg-emerald-500' : 'bg-[var(--muted)]'
                    }`}
                    aria-hidden="true"
                  />
                  <span className="truncate">
                    {connected && status.account?.nickname ? status.account.nickname : connectionLabel(status)}
                  </span>
                  {connected && vipBadge && (
                    <span className="rounded-md border border-[var(--line)] bg-[var(--surface-raised)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--accent)]">
                      {vipBadge}
                    </span>
                  )}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {hasCredentials && (
                    <SettingsButton
                      variant="danger"
                      disabled={unavailable || stale}
                      onClick={() => setDialog(current => ({ ...current, confirmDisconnect: true }))}
                    >
                      {t('断开连接')}
                    </SettingsButton>
                  )}
                  <SettingsButton
                    disabled={unavailable || qrLoading || stale}
                    onClick={() => { void startQrLogin(); }}
                  >
                    <QrCode size={15} aria-hidden="true" />
                    {t(connected ? '重新扫码' : '扫码登录')}
                  </SettingsButton>
                </div>
              </div>
              {dialog.confirmDisconnect && (
                <div className="settings-inline-confirm space-y-3">
                  <p className="text-sm leading-relaxed text-[var(--ink)]">
                    {t('断开后，成员将无法播放酷狗音乐，直到管理员重新扫码登录。')}
                  </p>
                  <SettingsActions>
                    <SettingsButton
                      variant="quiet"
                      disabled={unavailable}
                      onClick={() => setDialog(current => ({ ...current, confirmDisconnect: false }))}
                    >
                      {t('取消')}
                    </SettingsButton>
                    <SettingsButton
                      variant="danger"
                      disabled={unavailable || stale}
                      onClick={() => { void updateAndSync('/disconnect', {}, 'POST'); }}
                    >
                      {t('断开酷狗音乐')}
                    </SettingsButton>
                  </SettingsActions>
                </div>
              )}
              {qr && (
                <div className="settings-inline-confirm flex flex-col items-center gap-3 text-center">
                  {qrImageSrc ? (
                    <img
                      src={qrImageSrc}
                      alt={t('酷狗登录二维码')}
                      className="h-44 w-44 rounded-xl border border-[var(--line)] bg-white p-2"
                    />
                  ) : qr.qrcodeUrl ? (
                    <a
                      href={qr.qrcodeUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-sm font-medium text-[var(--accent)] hover:underline"
                    >
                      {t('打开扫码链接')}
                    </a>
                  ) : null}
                  <p role="status" className="text-sm text-[var(--ink)]">
                    {qrStateMessage(qr.state)}
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <SettingsButton
                      disabled={qrLoading || busy}
                      onClick={() => { void startQrLogin(); }}
                    >
                      <RefreshCw size={14} aria-hidden="true" />
                      {t('刷新二维码')}
                    </SettingsButton>
                    <SettingsButton
                      variant="quiet"
                      disabled={qrLoading}
                      onClick={() => { stopPolling(); setQr(null); }}
                    >
                      {t('取消扫码')}
                    </SettingsButton>
                  </div>
                </div>
              )}
            </div>
            {loadError && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/20 bg-rose-500/10 px-3.5 py-2.5" role="alert">
                <p className="text-sm text-[var(--danger)]">{t('无法读取酷狗音乐状态。')}</p>
                <SettingsButton disabled={unavailable} onClick={() => void reload()}>{t('重试')}</SettingsButton>
              </div>
            )}
            <form
              className="space-y-4"
              onSubmit={event => {
                event.preventDefault();
                if (unavailable || stale) return;
                const config = {
                  lyricsEnabled: Boolean(dialog.draft.lyricsEnabled),
                };
                void submit('/config', { config }, 'PUT', dialog.revision)
                  .then(updated => { if (updated && mountedRef.current) closeDialog(); });
              }}
            >
              <div className="settings-form-group">
                <SettingsToggle
                  label={t('获取酷狗歌词')}
                  checked={Boolean(dialog.draft.lyricsEnabled)}
                  disabled={unavailable || stale}
                  onChange={event => setDialog(current => ({
                    ...current,
                    draft: { ...current.draft, lyricsEnabled: event.target.checked },
                  }))}
                />
              </div>
              <SettingsActions className="settings-actions--footer">
                <SettingsButton closeDialog variant="quiet" disabled={busy}>{t('取消')}</SettingsButton>
                <SettingsButton type="submit" variant="primary" disabled={unavailable || stale}>{t('保存')}</SettingsButton>
              </SettingsActions>
            </form>
          </div>
        </SettingsEditDialog>
      )}
    </SettingsSection>
  );
}
