import React from 'react';
import { t, useLocale } from '../i18n/index.js';
import { YOUTUBE_CONTENT_LOCALES } from '../../../shared/youtubeContentLocales.js';
import { instanceRequest } from '../instance/api.js';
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
  const [status, setStatus] = React.useState(null);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [reload, setReload] = React.useState(0);
  const [dialog, setDialog] = React.useState(null);
  const inFlight = React.useRef(false);
  const lastStatus = React.useRef(null);

  const updateStatus = React.useCallback(next => {
    const previous = lastStatus.current;
    lastStatus.current = next;
    setStatus(next);
    if (previous && (previous.epoch !== next.epoch || previous.connected !== next.connected
      || previous.enabled !== next.enabled || previous.status !== next.status)) {
      notifyMusicSourcesChanged('youtube-music');
    }
  }, []);

  React.useEffect(() => {
    let current = true;
    setLoading(true);
    instanceRequest(youtubePath, { expectedAccountId: session.user.accountId }).then(value => {
      if (current) updateStatus(value);
    }).catch(failure => {
      if (!current) return;
      if (failure.code === 'ACCOUNT_MISMATCH' || failure.status === 401 || failure.status === 403) {
        lastStatus.current = null;
        setStatus(null);
        setDialog(null);
      }
      setError('无法读取 YouTube Music 状态。');
    }).finally(() => {
      if (current) setLoading(false);
    });
    return () => { current = false; };
  }, [reload, session.csrfToken, session.user.accountId, updateStatus]);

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
        expectedAccountId: session.user.accountId,
      });
      updateStatus(updated);
      return updated;
    } catch (failure) {
      const needsReload = failure.status === 409 || failure.status >= 500 || failure.status === 0;
      setError(failure.status === 409 ? '状态已变更，请核对后重试。'
        : failure.status === 429 ? '请稍后再检查授权。' : '操作暂时无法完成，请稍后重试。');
      if (needsReload) setReload(value => value + 1);
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  }

  if (!status && loading) return <SettingsSkeleton cards={1} rows={2} />;
  const pending = status?.pending;
  const unavailable = busy || loading;
  const stale = dialog && status.revision !== dialog.revision;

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
    {error && !dialog && <p role="alert" className="text-sm text-[var(--danger)]">{t(error)}</p>}
    {!status && <SettingsButton disabled={loading} onClick={() => { setError(''); setReload(value => value + 1); }}>{t('重试')}</SettingsButton>}
    {dialog && <SettingsEditDialog title={t('配置 YouTube Music')}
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
