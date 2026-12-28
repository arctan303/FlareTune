import React from 'react';
import { t } from '../i18n/index.js';
import { useListeningPreferences } from '../store/useListeningPreferences.js';
import { useShowSourceBadges, writeStoredShowSourceBadges } from '../store/sourceBadgePreference.js';
import { useUIStore } from '../store/useUIStore.js';
import { readEnabledSources } from '../services/catalogRead.js';
import { useMusicSourcesRevision } from '../hooks/useMusicSourcesRevision.js';
import {
  AUDIO_QUALITY_TIERS,
  isAudioQuality,
  readStoredAudioQuality,
  writeStoredAudioQuality,
} from '../../../shared/audioQuality.js';
import SelectControl from './SelectControl.jsx';

const SONG_CLICK_OPTIONS = [
  { id: 'insert', label: '插播并立即播放' },
  { id: 'replace', label: '从此曲播放当前列表' },
];

const QUALITY_OPTION_LABELS = Object.freeze({
  standard: '标准',
  high: '高品质',
  lossless: '无损',
});

export function ListeningPreferenceRows() {
  const { preferences, loading, saving, status, change } = useListeningPreferences();
  const authSession = useUIStore((state) => state.authSession);
  const sourceRevision = useMusicSourcesRevision();
  const [onlineQuality, setOnlineQuality] = React.useState(() => readStoredAudioQuality());
  const [hasExternalSource, setHasExternalSource] = React.useState(false);
  const [hasMultipleSources, setHasMultipleSources] = React.useState(false);
  const showSourceBadges = useShowSourceBadges();
  const authenticated = Boolean(authSession?.authenticated);
  const accountId = authSession?.user?.accountId || '';

  React.useEffect(() => {
    if (!authenticated) {
      setHasExternalSource(false);
      setHasMultipleSources(false);
      return undefined;
    }
    const controller = new AbortController();
    let active = true;
    readEnabledSources(controller.signal)
      .then((sources) => {
        if (!active || controller.signal.aborted) return;
        const list = Array.isArray(sources) ? sources : [];
        setHasExternalSource(list.some((item) => item?.isExternal));
        setHasMultipleSources(list.length >= 2);
      })
      .catch(() => {
        // Hide the local-only quality option when source availability is unknown.
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [authenticated, accountId, sourceRevision]);

  const changeOnlineQuality = (event) => {
    const next = event.target.value;
    if (!isAudioQuality(next)) return;
    setOnlineQuality(next);
    writeStoredAudioQuality(next);
  };

  const busy = loading || saving;

  return (
    <>
      <div className="settings-row" aria-busy={busy}>
        <span className="settings-row__label">{t('点按歌曲时')}</span>
        <SelectControl
          className="max-w-full"
          aria-label={t('点按歌曲时')}
          disabled={busy}
          value={preferences.songClickAction}
          onChange={(event) => void change('songClickAction', event.target.value)}
        >
          {SONG_CLICK_OPTIONS.map(({ id, label }) => (
            <option key={id} value={id}>{t(label)}</option>
          ))}
        </SelectControl>
      </div>

      <div className="py-1" aria-busy={busy}>
        <div className="settings-row">
          <span className="settings-row__label">{t('显示歌词间奏指示器')}</span>
          <input
            type="checkbox"
            role="switch"
            className="settings-switch shrink-0"
            aria-label={t('显示歌词间奏指示器')}
            checked={preferences.showLyricInterludes}
            disabled={busy}
            onChange={(event) => void change('showLyricInterludes', event.target.checked)}
          />
        </div>
        {status === 'local' && (
          <p role="status" className="pb-2 text-[13px] text-[var(--muted)]">
            {t('当前使用此设备的偏好')}
          </p>
        )}
        {status === 'error' && (
          <p role="alert" className="pb-2 text-[13px] text-red-600 dark:text-red-400">
            {t('请求暂时无法完成，请重试。')}
          </p>
        )}
      </div>

      {hasExternalSource && (
        <div className="py-1">
          <div className="settings-row">
            <span className="settings-row__label">{t('在线音源音质')}</span>
            <SelectControl
              className="max-w-full"
              aria-label={t('在线音源音质')}
                  value={onlineQuality}
              onChange={changeOnlineQuality}
            >
              {AUDIO_QUALITY_TIERS.map((tier) => (
                <option key={tier} value={tier}>{t(QUALITY_OPTION_LABELS[tier])}</option>
              ))}
            </SelectControl>
          </div>
        </div>
      )}

      {hasMultipleSources && (
        <div className="py-1">
          <div className="settings-row">
            <span className="settings-row__label">{t('显示音源标识')}</span>
            <input
              type="checkbox"
              role="switch"
              className="settings-switch shrink-0"
              aria-label={t('显示音源标识')}
              checked={showSourceBadges}
              onChange={(event) => writeStoredShowSourceBadges(event.target.checked)}
            />
          </div>
        </div>
      )}
    </>
  );
}

export default function ListeningPreferences() {
  return (
    <div
      className="space-y-6 animate-[fade-in_0.2s_ease-out]"
      aria-labelledby="listening-preferences-title"
    >
      <header className="border-b border-[var(--line)] pb-4">
        <h1
          id="listening-preferences-title"
          className="text-[22px] font-semibold tracking-tight text-[var(--ink)]"
        >
          {t('播放体验')}
        </h1>
      </header>

      <div className="divide-y divide-[var(--line)] border-b border-[var(--line)]">
        <ListeningPreferenceRows />
      </div>
    </div>
  );
}
