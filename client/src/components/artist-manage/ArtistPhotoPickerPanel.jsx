import React from 'react';
import { Check, Loader2, Search, X } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { SettingsButton } from '../SettingsControls.jsx';

export default function ArtistPhotoPickerPanel({
  artistName,
  name,
  photoQuery,
  setPhotoQuery,
  searchPhotos,
  photoSearched,
  candidates,
  selectedCandidateId,
  previewCandidate,
  selectCandidate,
  applySelectedCandidate,
  closePicker,
  busy,
  working,
  compact = false,
}) {
  const applying = working === 'photo-select';
  const searching = working === 'photo-search';

  return (
    <section
      className={`artist-manage__picker${compact ? ' artist-manage__picker--mobile' : ''}`}
      aria-label={t('挑选写真')}
    >
      <div className="artist-manage__picker-header">
        <h3 className="artist-manage__picker-title">{t('挑选写真')}</h3>
        <button
          type="button"
          className="artist-manage__picker-close"
          disabled={applying}
          onClick={closePicker}
          title={compact ? t('关闭挑选写真') : t('返回来源')}
          aria-label={compact ? t('关闭挑选写真') : t('返回来源')}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>

      <form
        onSubmit={searchPhotos}
        className="artist-manage__search-box"
        style={compact ? { background: 'var(--surface-raised)' } : undefined}
      >
        <input
          maxLength={100}
          value={photoQuery}
          placeholder={artistName || t('写真关键词')}
          aria-label={t('写真关键词')}
          onChange={event => setPhotoQuery(event.target.value)}
        />
        <button
          type="submit"
          disabled={Boolean(working)}
          className="artist-manage__search-btn"
          title={t(searching ? '查找中…' : '搜索')}
        >
          {searching ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : <Search size={13} aria-hidden="true" />}
          <span className="sr-only">{t(searching ? '查找中…' : '搜索')}</span>
        </button>
      </form>

      {searching && (
        <p role="status" className="inline-flex items-center gap-1.5 text-xs text-[var(--muted)]">
          <Loader2 size={12} className="animate-spin" aria-hidden="true" />
          {t('查找中…')}
        </p>
      )}
      {!photoSearched && !searching && (
        <p className="text-xs text-[var(--muted)]">{t('输入关键词回车查找写真')}</p>
      )}
      {photoSearched && candidates?.length === 0 && !searching && (
        <p role="status" className="text-xs text-[var(--muted)]">{t('没有找到可用的写真。')}</p>
      )}

      {!!candidates?.length && (
        <>
          <div className="artist-manage__picker-grid custom-scrollbar" role="group" aria-label={t('候选照片')}>
            {candidates.map(photo => {
              const key = photo.id || photo.url;
              const isSelected = selectedCandidateId === key;
              return (
                <button
                  key={key}
                  type="button"
                  disabled={applying}
                  aria-pressed={isSelected}
                  onClick={() => selectCandidate(photo)}
                  title={photo.description || photo.entityName || name}
                  className={`artist-manage__picker-thumb${isSelected ? ' is-selected' : ''}`}
                >
                  <img
                    alt=""
                    src={photo.url}
                    referrerPolicy="no-referrer"
                    loading="lazy"
                    className="h-full w-full object-cover"
                  />
                  {isSelected && (
                    <span className="artist-manage__picker-check" aria-hidden="true">
                      <Check size={11} strokeWidth={2.75} />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <p className="text-xs text-[var(--muted)]">{t('点击缩略图预览，确认后点击应用')}</p>
        </>
      )}

      <div className="artist-manage__picker-footer">
        <SettingsButton
          variant="quiet"
          disabled={applying}
          onClick={closePicker}
        >
          {t('取消')}
        </SettingsButton>
        <SettingsButton
          variant="primary"
          disabled={busy || !previewCandidate}
          onClick={applySelectedCandidate}
        >
          {applying ? (
            <span className="inline-flex items-center gap-1.5">
              <Loader2 size={13} className="animate-spin" aria-hidden="true" />
              {t('正在应用…')}
            </span>
          ) : t('应用此写真')}
        </SettingsButton>
      </div>
    </section>
  );
}
