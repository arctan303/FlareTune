import React from 'react';
import { CheckCircle2, QrCode, RefreshCw, Settings2 } from 'lucide-react';
import { t, useLocale } from '../i18n/index.js';
import { instanceRequest } from '../instance/api.js';
import { useSourceExtensionSettings } from '../hooks/useSourceExtensionSettings.js';
import SettingsSection from './SettingsSection.jsx';
import SettingsEditDialog from './SettingsEditDialog.jsx';
import { SettingsActions, SettingsButton, SettingsToggle } from './SettingsControls.jsx';
import SettingsSkeleton from './SettingsSkeleton.jsx';

const KUGOU_BASE_PATH = 'admin/extensions/kugou';
const QR_POLL_INTERVAL_MS = 2000;
const QR_CONFIRMED_DELAY_MS = 1400;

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
  const [qrLoading, setQrLoading] = React.useState(false);
  const [dialog, setDialog] = React.useState(null);
  const [qr, setQr] = React.useState(null);

  const pollTimer = React.useRef(null);
  const confirmTimer = React.useRef(null);
  const pollInFlight = React.useRef(false);
  const mountedRef = React.useRef(true);

  const stopPolling = React.useCallback(() => {
    if (pollTimer.current !== null) {
      clearInterval(pollTimer.current);
      pollTimer.current = null;
    }
    pollInFlight.current = false;
  }, []);

  const stopConfirmTimer = React.useCallback(() => {
    if (confirmTimer.current !== null) {
      clearTimeout(confirmTimer.current);
      confirmTimer.current = null;
    }
  }, []);

  const onDenied = React.useCallback(() => {
    stopPolling();
    stopConfirmTimer();
    setDialog(null);
    setQr(null);
  }, [stopPolling, stopConfirmTimer]);
  const isConnected = React.useCallback(item => Boolean(item?.account?.connected), []);
  const { status, loading, loadError, denied, busy, error, setError, setData, refresh, reload, submit } = useSourceExtensionSettings({
    sourceId: 'kugou',
    statusPath: `${KUGOU_BASE_PATH}/status`,
    actionBasePath: KUGOU_BASE_PATH,
    session,
    readErrorMessage: '无法读取酷狗音乐状态。',
    isConnected,
    onDenied,
  });

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopPolling();
      stopConfirmTimer();
    };
  }, [stopPolling, stopConfirmTimer]);

  const closeDialog = React.useCallback(() => {
    stopPolling();
    stopConfirmTimer();
    setQr(null);
    setDialog(null);
    setError('');
  }, [stopPolling, stopConfirmTimer, setError]);

  async function startQrLogin() {
    if (qrLoading || busy) return;
    stopPolling();
    stopConfirmTimer();
    setQrLoading(true);
    setError('');
    try {
      const started = await instanceRequest(`${KUGOU_BASE_PATH}/qr/start`, {
        method: 'POST',
        body: {},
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
        });
        if (cancelled || !mountedRef.current) return;
        const nextState = result?.state || 'waiting';
        if (nextState === 'confirmed') {
          stopPolling();
          stopConfirmTimer();
          setQr(current => (current && current.key === activeQrKey ? { ...current, state: 'confirmed' } : current));
          confirmTimer.current = setTimeout(() => {
            confirmTimer.current = null;
            if (mountedRef.current) setQr(null);
          }, QR_CONFIRMED_DELAY_MS);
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
  }, [activeQrKey, dialogOpen, refresh, setData, stopConfirmTimer, stopPolling]);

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
                  {qr.state === 'confirmed' ? (
                    <div
                      role="status"
                      className="flex h-44 w-44 flex-col items-center justify-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                    >
                      <CheckCircle2 size={44} strokeWidth={2} aria-hidden="true" />
                      <span className="text-sm font-semibold">{t('登录成功')}</span>
                    </div>
                  ) : qrImageSrc ? (
                    <div className="relative h-44 w-44 overflow-hidden rounded-xl border border-[var(--line)] bg-white p-2">
                      <img
                        src={qrImageSrc}
                        alt={t('酷狗登录二维码')}
                        className="h-full w-full"
                      />
                      {qr.state === 'scanned' && (
                        <div className="absolute inset-0 flex items-center justify-center bg-black/60 p-3 backdrop-blur-[2px]">
                          <span className="text-xs font-medium leading-snug text-white">
                            {t('已扫码，请在酷狗 App 确认')}
                          </span>
                        </div>
                      )}
                    </div>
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
                  {qr.state !== 'confirmed' && (
                    <p role="status" className="text-sm text-[var(--ink)]">
                      {qrStateMessage(qr.state)}
                    </p>
                  )}
                  {qr.state !== 'confirmed' && (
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
                        onClick={() => { stopPolling(); stopConfirmTimer(); setQr(null); }}
                      >
                        {t('取消扫码')}
                      </SettingsButton>
                    </div>
                  )}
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
