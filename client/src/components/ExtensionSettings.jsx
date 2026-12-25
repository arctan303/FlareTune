import React from 'react';
import { Check, Copy, Settings2 } from 'lucide-react';
import { t, useLocale } from '../i18n/index.js';
import { YOUTUBE_CONTENT_LOCALES } from '../../../shared/youtubeContentLocales.js';
import { useSourceExtensionSettings } from '../hooks/useSourceExtensionSettings.js';
import SettingsSection from './SettingsSection.jsx';
import SettingsEditDialog from './SettingsEditDialog.jsx';
import { SettingsActions, SettingsButton, SettingsToggle } from './SettingsControls.jsx';
import SettingsSkeleton from './SettingsSkeleton.jsx';
import SelectControl from './SelectControl.jsx';

const youtubePath = 'admin/extensions/youtube';
const COPY_FEEDBACK_MS = 1800;

function statusSummaryLabel(status) {
  if (!status.enabled) return t('已停用');
  if (status.authExpired || status.needsReconnect) return t('授权需要更新');
  if (status.status === 'error') return t('来源暂不可用');
  return t('已启用');
}

async function copyTextSafe(value) {
  if (!value) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // Fall through to execCommand fallback below.
    }
  }
  if (typeof document === 'undefined' || !document.body) return false;
  const focus = document.activeElement;
  const input = document.createElement('textarea');
  input.value = String(value);
  input.readOnly = true;
  input.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;';
  document.body.appendChild(input);
  try {
    input.select();
    return Boolean(document.execCommand?.('copy'));
  } catch {
    return false;
  } finally {
    input.remove();
    if (focus?.isConnected) focus.focus?.({ preventScroll: true });
  }
}

export default function ExtensionSettings({ session, description }) {
  const [dialog, setDialog] = React.useState(null);
  const [copiedField, setCopiedField] = React.useState(null);
  const [copyError, setCopyError] = React.useState('');
  const copyTimerRef = React.useRef(null);
  const mountedRef = React.useRef(true);

  const clearCopyTimer = React.useCallback(() => {
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearCopyTimer();
    };
  }, [clearCopyTimer]);

  const onDenied = React.useCallback(() => {
    clearCopyTimer();
    setCopiedField(null);
    setCopyError('');
    setDialog(null);
  }, [clearCopyTimer]);
  const { status, loading, loadError, denied, busy, error, setError, reload, submit } = useSourceExtensionSettings({
    sourceId: 'youtube',
    notifyId: 'youtube-music',
    statusPath: youtubePath,
    actionBasePath: youtubePath,
    session,
    readErrorMessage: '无法读取 YouTube Music 状态。',
    onDenied,
  });

  if (!status && loading) return <SettingsSkeleton cards={1} rows={2} />;
  const pending = status?.pending;
  const unavailable = busy || loading;
  const stale = dialog && status?.revision !== dialog.revision;
  const needsAttention = Boolean(status?.enabled && (status.authExpired || status.needsReconnect || status.status === 'error'));

  async function handleCopy(field, value) {
    clearCopyTimer();
    setCopyError('');
    const ok = await copyTextSafe(value);
    if (!mountedRef.current) return;
    if (ok) {
      setCopiedField(field);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        if (mountedRef.current) setCopiedField(null);
      }, COPY_FEEDBACK_MS);
    } else {
      setCopiedField(null);
      setCopyError(t('复制失败，请手动复制'));
    }
  }

  async function updateConnection(path, body, method) {
    const snapshot = dialog;
    const updated = await submit(path, body, method, snapshot.revision);
    if (updated) {
      setDialog(current => current?.revision === snapshot.revision
        ? { ...current, revision: updated.revision, confirmDisconnect: false }
        : current);
    }
  }

  const closeDialog = () => {
    clearCopyTimer();
    setCopiedField(null);
    setCopyError('');
    setDialog(null);
    setError('');
  };

  return <SettingsSection title="YouTube Music" description={description} meta={status ? statusSummaryLabel(status) : undefined}
    action={status && <SettingsButton variant="icon" disabled={unavailable} title={t('配置')} aria-label={t('配置')} onClick={() => {
      setError('');
      setCopiedField(null);
      setCopyError('');
      const { contentLocale, lyricsEnabled } = status.config;
      setDialog({ draft: { contentLocale, lyricsEnabled }, revision: status.revision, confirmDisconnect: false });
    }}><Settings2 size={16} aria-hidden="true" /></SettingsButton>}>
    {error && (!dialog || !status) && <p role="alert" className="text-sm text-[var(--danger)]">{t(error)}</p>}
    {loadError && !denied && !dialog && <p role="alert" className="text-sm text-[var(--danger)]">{t('无法读取 YouTube Music 状态。')}</p>}
    {(!status || (loadError && !dialog)) && <SettingsButton disabled={loading || busy}
      onClick={() => { setError(''); void reload(); }}>{t('重试')}</SettingsButton>}
    {dialog && status && <SettingsEditDialog title={t('配置 YouTube Music')} size="medium"
      busy={busy} onClose={closeDialog} message={error} messageTone="error">
      <div className="space-y-5">
        <div className="settings-form-group">
          <SettingsToggle label={t('启用 YouTube Music')} checked={status.enabled} disabled={unavailable || stale}
            onChange={event => { void updateConnection('/state', { enabled: event.target.checked }, 'PUT'); }} />
          {pending ? <div className="space-y-2.5 text-sm">
            <div className="settings-form-row">
              <span className="shrink-0 text-[var(--muted)]">{t('设备授权码')}</span>
              <button
                type="button"
                aria-label={t('复制设备授权码')}
                onClick={() => { void handleCopy('code', pending.userCode); }}
                className="inline-flex min-w-0 items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--surface-raised)] px-2.5 py-1 font-mono font-semibold tracking-wider text-[var(--ink)] transition-colors hover:border-[var(--accent)] cursor-pointer"
              >
                <code className="truncate">{pending.userCode}</code>
                {copiedField === 'code' ? (
                  <span className="inline-flex shrink-0 items-center gap-1 font-sans text-xs font-medium text-emerald-600 dark:text-emerald-400">
                    <Check size={13} aria-hidden="true" />
                    {t('已复制')}
                  </span>
                ) : (
                  <Copy size={13} className="shrink-0 text-[var(--muted)]" aria-hidden="true" />
                )}
              </button>
            </div>
            <div className="settings-form-row">
              <span className="shrink-0 text-[var(--muted)]">{t('授权链接')}</span>
              <button
                type="button"
                aria-label={t('复制授权链接')}
                onClick={() => { void handleCopy('url', pending.verificationUrl); }}
                className="inline-flex min-w-0 max-w-full items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--surface-raised)] px-2.5 py-1 text-left text-xs text-[var(--ink)] transition-colors hover:border-[var(--accent)] cursor-pointer"
              >
                <span className="truncate">{pending.verificationUrl}</span>
                {copiedField === 'url' ? (
                  <span className="inline-flex shrink-0 items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400">
                    <Check size={13} aria-hidden="true" />
                    {t('已复制')}
                  </span>
                ) : (
                  <Copy size={13} className="shrink-0 text-[var(--muted)]" aria-hidden="true" />
                )}
              </button>
            </div>
            {copyError && <p role="alert" className="text-xs text-[var(--danger)]">{copyError}</p>}
            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <a href={pending.verificationUrl} target="_blank" rel="noreferrer" className="text-sm font-medium text-[var(--accent)] hover:underline">{t('打开授权页面')}</a>
              <SettingsButton disabled={unavailable || stale} onClick={() => { void updateConnection('/oauth/poll', { pendingId: pending.pendingId }); }}>
                {t('检查授权')}
              </SettingsButton>
            </div>
          </div> : <div className="settings-form-row">
            <span className="inline-flex min-w-0 items-center gap-2 text-sm text-[var(--ink)]">
              {needsAttention && (
                <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
              )}
              <span className="truncate">{statusSummaryLabel(status)}</span>
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {status.hasCredentials && <SettingsButton variant="danger" disabled={unavailable || stale} onClick={() => {
                setDialog(current => ({ ...current, confirmDisconnect: true }));
              }}>{t('断开连接')}</SettingsButton>}
              <SettingsButton disabled={unavailable || stale} onClick={() => { void updateConnection('/oauth/start', {}); }}>
                {t(status.hasCredentials ? '重新授权' : '连接 YouTube Music')}
              </SettingsButton>
            </div>
          </div>}
          {dialog.confirmDisconnect && <div className="settings-inline-confirm space-y-3">
            <p className="text-sm leading-relaxed text-[var(--ink)]">{t('断开后，成员将无法播放 YouTube Music，直到管理员重新授权。')}</p>
            <SettingsActions>
              <SettingsButton variant="quiet" disabled={unavailable} onClick={() => setDialog(current => ({ ...current, confirmDisconnect: false }))}>{t('取消')}</SettingsButton>
              <SettingsButton variant="danger" disabled={unavailable || stale} onClick={() => {
                void updateConnection('/connection', {}, 'DELETE');
              }}>{t('断开 YouTube Music')}</SettingsButton>
            </SettingsActions>
          </div>}
        </div>
        {loadError && <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/20 bg-rose-500/10 px-3.5 py-2.5" role="alert">
          <p className="text-sm text-[var(--danger)]">{t('无法读取 YouTube Music 状态。')}</p>
          <SettingsButton disabled={unavailable} onClick={() => void reload()}>{t('重试')}</SettingsButton>
        </div>}
        <YouTubeConfigForm draft={dialog.draft} legacyConfig={status.config} busy={unavailable} stale={stale}
          change={(key, value) => setDialog(current => ({ ...current, draft: { ...current.draft, [key]: value } }))}
          save={async () => {
            const { contentLocale, lyricsEnabled } = dialog.draft;
            const config = { lyricsEnabled, ...(contentLocale !== 'legacy' && { contentLocale }) };
            if (await submit('/config', { config }, 'PUT', dialog.revision)) setDialog(null);
          }} />
      </div>
    </SettingsEditDialog>}
  </SettingsSection>;
}

function YouTubeConfigForm({ draft, legacyConfig, busy, stale, change, save }) {
  const locale = useLocale();
  const languages = new Intl.DisplayNames([locale], { type: 'language' });
  const regions = new Intl.DisplayNames([locale], { type: 'region' });
  function presetLabel({ metadataLanguage, region }) {
    const language = metadataLanguage === 'zh-CN' ? 'zh-Hans' : ['zh-TW', 'zh-HK'].includes(metadataLanguage)
      ? 'zh-Hant' : metadataLanguage.split('-')[0];
    return `${languages.of(language)} (${regions.of(region)})`;
  }
  return <form className="space-y-4" onSubmit={event => { event.preventDefault(); if (!busy && !stale) void save(); }}>
    <label className="block"><span className="settings-field-label">{t('内容地区')}</span>
      <SelectControl className="settings-field w-full" value={draft.contentLocale} disabled={busy || stale}
        onChange={event => change('contentLocale', event.target.value)}>
        {Object.entries(YOUTUBE_CONTENT_LOCALES).map(([key, preset]) => <option value={key} key={key}>
          {key === 'auto' ? t('智能（优先原名）') : presetLabel(preset)}
        </option>)}
        {legacyConfig.contentLocale === 'legacy' && <option value="legacy">{presetLabel(legacyConfig)}</option>}
      </SelectControl>
    </label>
    <div className="settings-form-group">
      <SettingsToggle label={t('获取 YouTube 歌词')} checked={draft.lyricsEnabled} disabled={busy}
        onChange={event => change('lyricsEnabled', event.target.checked)} />
    </div>
    <SettingsActions className="settings-actions--footer">
      <SettingsButton closeDialog variant="quiet" disabled={busy}>{t('取消')}</SettingsButton>
      <SettingsButton type="submit" variant="primary" disabled={busy || stale}>{t('保存')}</SettingsButton>
    </SettingsActions>
  </form>;
}
