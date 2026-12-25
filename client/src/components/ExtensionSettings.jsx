import React from 'react';
import { Settings2 } from 'lucide-react';
import { t, useLocale } from '../i18n/index.js';
import { YOUTUBE_CONTENT_LOCALES } from '../../../shared/youtubeContentLocales.js';
import { useSourceExtensionSettings } from '../hooks/useSourceExtensionSettings.js';
import SettingsSection from './SettingsSection.jsx';
import SettingsEditDialog from './SettingsEditDialog.jsx';
import { SettingsActions, SettingsButton, SettingsToggle } from './SettingsControls.jsx';
import SettingsSkeleton from './SettingsSkeleton.jsx';
import SelectControl from './SelectControl.jsx';

const youtubePath = 'admin/extensions/youtube';

function connectionLabel(status) {
  if (!status.enabled) return t('已停用');
  if (status.authExpired || status.needsReconnect) return t('授权需要更新');
  if (status.status === 'error') return t('来源暂不可用');
  return status.connected ? t('已连接') : t('未连接');
}

export default function ExtensionSettings({ session, description }) {
  const [dialog, setDialog] = React.useState(null);
  const onDenied = React.useCallback(() => setDialog(null), []);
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

  async function updateConnection(path, body, method) {
    const snapshot = dialog;
    const updated = await submit(path, body, method, snapshot.revision);
    if (updated) {
      setDialog(current => current?.revision === snapshot.revision
        ? { ...current, revision: updated.revision, confirmDisconnect: false }
        : current);
    }
  }

  return <SettingsSection title="YouTube Music" description={description} meta={status ? connectionLabel(status) : undefined}
    action={status && <SettingsButton variant="icon" disabled={unavailable} title={t('配置')} aria-label={t('配置')} onClick={() => {
      setError('');
      const { contentLocale, lyricsEnabled } = status.config;
      setDialog({ draft: { contentLocale, lyricsEnabled }, revision: status.revision, confirmDisconnect: false });
    }}><Settings2 size={16} aria-hidden="true" /></SettingsButton>}>
    {error && (!dialog || !status) && <p role="alert" className="text-sm text-[var(--danger)]">{t(error)}</p>}
    {loadError && !denied && !dialog && <p role="alert" className="text-sm text-[var(--danger)]">{t('无法读取 YouTube Music 状态。')}</p>}
    {(!status || (loadError && !dialog)) && <SettingsButton disabled={loading || busy}
      onClick={() => { setError(''); void reload(); }}>{t('重试')}</SettingsButton>}
    {dialog && status && <SettingsEditDialog title={t('配置 YouTube Music')} size="medium"
      busy={busy} onClose={() => { setDialog(null); setError(''); }} message={error} messageTone="error">
      <div className="space-y-5">
        <div className="settings-form-group">
          <SettingsToggle label={t('启用 YouTube Music')} checked={status.enabled} disabled={unavailable || stale}
            onChange={event => { void updateConnection('/state', { enabled: event.target.checked }, 'PUT'); }} />
          {pending ? <div className="settings-form-row text-sm">
            <p className="min-w-0 text-[var(--ink)]">{t('设备授权码')}{' '}<code className="rounded-md bg-[var(--surface-raised)] px-2 py-0.5 font-mono font-semibold tracking-wider border border-[var(--line)]">{pending.userCode}</code></p>
            <div className="flex flex-wrap items-center gap-2">
              <a href={pending.verificationUrl} target="_blank" rel="noreferrer" className="text-sm font-medium text-[var(--accent)] hover:underline">{t('打开授权页面')}</a>
              <SettingsButton disabled={unavailable || stale} onClick={() => { void updateConnection('/oauth/poll', { pendingId: pending.pendingId }); }}>
                {t('检查授权')}
              </SettingsButton>
            </div>
          </div> : <div className="settings-form-row">
            <span className="inline-flex min-w-0 items-center gap-2 text-sm text-[var(--ink)]">
              <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                !status.enabled ? 'bg-[var(--muted)]'
                  : status.authExpired || status.needsReconnect || status.status === 'error' ? 'bg-amber-500'
                    : status.connected ? 'bg-emerald-500' : 'bg-[var(--muted)]'
              }`} aria-hidden="true" />
              <span className="truncate">{connectionLabel(status)}</span>
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {status.hasCredentials && <SettingsButton variant="danger" disabled={unavailable || stale} onClick={() => {
                setDialog(current => ({ ...current, confirmDisconnect: true }));
              }}>{t('断开连接')}</SettingsButton>}
              <SettingsButton disabled={unavailable || stale} onClick={() => { void updateConnection('/oauth/start', {}); }}>
                {t(status.connected ? '重新授权' : '连接 YouTube Music')}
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
