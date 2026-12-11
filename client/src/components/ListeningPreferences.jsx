import React from 'react';
import { t } from '../i18n/index.js';
import { useListeningPreferences } from '../store/useListeningPreferences.js';

const SONG_CLICK_OPTIONS = [
  { id: 'insert', label: '插播并立即播放' },
  { id: 'replace', label: '从此曲播放当前列表' },
];

export default function ListeningPreferences({ playerModeSection = null }) {
  const { preferences, loading, saving, status, change } = useListeningPreferences();
  const busy = loading || saving;

  return (
    <div
      className="space-y-6 sm:space-y-7 animate-[fade-in_0.2s_ease-out]"
      aria-labelledby="listening-preferences-title"
      aria-busy={busy}
    >
      <header className="border-b border-[var(--line)] pb-4">
        <h1
          id="listening-preferences-title"
          className="text-xl sm:text-2xl font-bold tracking-tight text-[var(--ink)]"
        >
          {t('播放体验')}
        </h1>
      </header>

      {playerModeSection}

      <section className="wallpaper-content-surface rounded-2xl border border-[var(--line)] bg-[var(--surface-raised)] divide-y divide-[var(--line)] shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5 sm:py-4">
          <span className="text-sm font-semibold text-[var(--ink)]">{t('点按歌曲时')}</span>
          <div
            role="group"
            aria-label={t('点按歌曲时')}
            className="inline-flex max-w-full flex-wrap sm:flex-nowrap items-center gap-1 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-1"
          >
            {SONG_CLICK_OPTIONS.map(({ id, label }) => {
              const active = preferences.songClickAction === id;
              return (
                <button
                  key={id}
                  type="button"
                  disabled={busy}
                  aria-pressed={active}
                  onClick={() => {
                    if (!active) void change('songClickAction', id);
                  }}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-all cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)] ${
                    active
                      ? 'bg-[var(--surface-raised)] text-[var(--ink)] shadow-2xs ring-1 ring-[var(--line)]'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  {t(label)}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-between gap-4 px-4 py-3.5 sm:px-5 sm:py-4">
          <span className="text-sm font-semibold text-[var(--ink)]">{t('显示歌词间奏指示器')}</span>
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
      </section>

      {status === 'local' && (
        <p role="status" className="text-xs text-[var(--muted)]">
          {t('当前使用此设备的偏好')}
        </p>
      )}
      {status === 'error' && (
        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
          {t('请求暂时无法完成，请重试。')}
        </p>
      )}
    </div>
  );
}
