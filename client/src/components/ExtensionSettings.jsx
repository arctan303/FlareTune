import React from 'react';
import { t, useLocale } from '../i18n/index.js';
import { YOUTUBE_CONTENT_LOCALES } from '../../../shared/youtubeContentLocales.js';
import { instanceRequest } from '../instance/api.js';
import { useSettingsResource } from '../hooks/useSettingsResource.js';
import { notifyMusicSourcesChanged } from '../services/musicSources.js';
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
  return status.connected ? t('YouTube Music 已连接') : t('YouTube Music 未连接');
}

export default function ExtensionSettings({ session }) {
  const accountId = session.user.accountId;
  const load = React.useCallback(signal => instanceRequest(youtubePath, { expectedAccountId: accountId, signal }), [accountId]);
  const { data, loading, error: loadError, setData, refresh } = useSettingsResource(load);
  const denied = loadError?.code === 'ACCOUNT_MISMATCH' || loadError?.status === 401 || loadError?.status === 403;
  const status = denied ? null : data;
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [dialog, setDialog] = React.useState(null);
  const inFlight = React.useRef(false);
  const lastStatus = React.useRef(null);
  const reload = () => refresh().catch(() => {});

  React.useEffect(() => {
    if (denied) {
      lastStatus.current = null;
      setData(null);
      setDialog(null);
      setError('无法读取 YouTube Music 状态。');
      return;
    }
    if (!status) return;
    const previous = lastStatus.current;
    lastStatus.current = status;
    if (previous && (previous.epoch !== status.epoch || previous.connected !== status.connected
      || previous.enabled !== status.enabled || previous.status !== status.status)) {
      notifyMusicSourcesChanged('youtube-music');
    }
  }, [denied, status, setData]);

  async function submit(path, body, method = 'POST', expectedRevision = status?.revision) {
    if (!status || inFlight.current || loading) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const updated = await instanceRequest(youtubePath + path, {
        method,
        body: { ...body, expectedRevision },
        csrfToken: session.csrfToken,
        expectedAccountId: accountId,
      });
      setData(updated);
      return updated;
    } catch (failure) {
      const needsReload = failure.status === 409 || failure.status >= 500 || failure.status === 0;
      setError(failure.status === 409 ? '状态已变更，请核对后重试。'
        : failure.status === 429 ? '请稍后再检查授权。' : '操作暂时无法完成，请稍后重试。');
      if (needsReload) void reload();
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  }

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

  return <SettingsSection title="YouTube Music" meta={status ? connectionLabel(status) : undefined}
    action={status && <SettingsButton disabled={unavailable} onClick={() => {
      setError('');
      const { contentLocale, lyricsEnabled } = status.config;
      setDialog({ draft: { contentLocale, lyricsEnabled }, revision: status.revision, confirmDisconnect: false });
    }}>{t('配置')}</SettingsButton>}>
    {error && (!dialog || !status) && <p role="alert" className="text-sm text-[var(--danger)]">{t(error)}</p>}
    {loadError && !denied && !dialog && <p role="alert" className="text-sm text-[var(--danger)]">{t('无法读取 YouTube Music 状态。')}</p>}
    {(!status || (loadError && !dialog)) && <SettingsButton disabled={loading || busy}
      onClick={() => { setError(''); void reload(); }}>{t('重试')}</SettingsButton>}
    {dialog && status && <SettingsEditDialog title={t('配置 YouTube Music')}
      busy={busy} onClose={() => { setDialog(null); setError(''); }} message={error} messageTone="error">
      <div className="space-y-4">
        <div className="space-y-2 border-b border-[var(--line)] pb-4">
          <SettingsToggle label={t('启用 YouTube Music')} checked={status.enabled} disabled={unavailable || stale}
            onChange={event => { void updateConnection('/state', { enabled: event.target.checked }, 'PUT'); }} />
          {pending ? <div className="space-y-2 text-sm">
            <p>{t('设备授权码')} <code className="font-semibold tracking-wider">{pending.userCode}</code></p>
            <div className="flex flex-wrap items-center gap-2">
              <a href={pending.verificationUrl} target="_blank" rel="noreferrer" className="underline">{t('打开授权页面')}</a>
              <SettingsButton disabled={unavailable || stale} onClick={() => { void updateConnection('/oauth/poll', { pendingId: pending.pendingId }); }}>
                {t('检查授权')}
              </SettingsButton>
            </div>
          </div> : <div className="flex flex-wrap justify-end gap-2">
            {status.hasCredentials && <SettingsButton disabled={unavailable || stale} onClick={() => {
              setDialog(current => ({ ...current, confirmDisconnect: true }));
            }}>{t('断开连接')}</SettingsButton>}
            <SettingsButton disabled={unavailable || stale} onClick={() => { void updateConnection('/oauth/start', {}); }}>
              {t(status.connected ? '重新授权' : '连接 YouTube Music')}
            </SettingsButton>
          </div>}
          {dialog.confirmDisconnect && <div className="space-y-2">
            <p className="text-sm">{t('断开后，成员将无法播放 YouTube Music，直到管理员重新授权。')}</p>
            <SettingsActions>
              <SettingsButton disabled={unavailable} onClick={() => setDialog(current => ({ ...current, confirmDisconnect: false }))}>{t('取消')}</SettingsButton>
              <SettingsButton variant="danger" disabled={unavailable || stale} onClick={() => {
                void updateConnection('/connection', {}, 'DELETE');
              }}>{t('断开 YouTube Music')}</SettingsButton>
            </SettingsActions>
          </div>}
        </div>
        {loadError && <div className="space-y-2" role="alert">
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
    <label className="block space-y-1 text-sm"><span>{t('内容地区')}</span>
      <SelectControl className="settings-field w-full" value={draft.contentLocale} disabled={busy || stale}
        onChange={event => change('contentLocale', event.target.value)}>
        {Object.entries(YOUTUBE_CONTENT_LOCALES).map(([key, preset]) => <option value={key} key={key}>
          {key === 'auto' ? t('智能') : presetLabel(preset)}
        </option>)}
        {legacyConfig.contentLocale === 'legacy' && <option value="legacy">{presetLabel(legacyConfig)}</option>}
      </SelectControl>
    </label>
    <SettingsToggle label={t('获取 YouTube 歌词')} checked={draft.lyricsEnabled} disabled={busy}
      onChange={event => change('lyricsEnabled', event.target.checked)} />
    <SettingsActions>
      <SettingsButton closeDialog disabled={busy}>{t('取消')}</SettingsButton>
      <SettingsButton type="submit" variant="primary" disabled={busy || stale}>{t('保存')}</SettingsButton>
    </SettingsActions>
  </form>;
}
