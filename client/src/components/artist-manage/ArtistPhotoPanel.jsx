import React, { useEffect, useState } from 'react';
import { Image as ImageIcon, Info, Loader2, Search, Sparkles, Upload } from 'lucide-react';
import { t } from '../../i18n/index.js';
import PrivateCoverImage from '../PrivateCoverImage.jsx';
import ArtistPhotoCredit from '../ArtistPhotoCredit.jsx';

export default function ArtistPhotoPanel({
  artistName,
  name,
  previewSrc,
  previewPhoto,
  previewCaption,
  photoManaged,
  busy,
  working,
  noticeText,
  pickerOpen,
  setPickerOpen,
  fileInputRef,
  imageTypes,
  runAutomatic,
  uploadFile,
  photoQuery,
  setPhotoQuery,
  searchPhotos,
  photoSearched,
  candidates,
  selectedCandidateId,
  chooseCandidate,
}) {
  const [creditOpen, setCreditOpen] = useState(false);
  useEffect(() => {
    setCreditOpen(false);
  }, [previewSrc]);

  const showCreditPill = Boolean(previewPhoto || previewCaption);
  const pillLabel = previewPhoto?.source === 'kugou'
    ? t('酷狗写真')
    : previewPhoto?.source === 'commons'
      ? 'Wikimedia'
      : previewPhoto?.source === 'upload'
        ? t('上传的图片')
        : t('写真');

  return (
    <section className="space-y-3">
      <div className="artist-manage__hero">
        {previewSrc ? (
          <PrivateCoverImage alt={t('写真')} src={previewSrc}
            className="h-full w-full object-cover" />
        ) : null}
        {showCreditPill && (
          <button
            type="button"
            className="artist-manage__credit-pill"
            onClick={() => setCreditOpen(open => !open)}
            title={previewCaption}
            aria-expanded={creditOpen}
          >
            <Info size={12} aria-hidden="true" />
            <span>{pillLabel}</span>
          </button>
        )}
        {creditOpen && (
          <div className="artist-manage__credit-popover">
            <p>{previewCaption}</p>
            {previewPhoto && <ArtistPhotoCredit photo={previewPhoto} className="mt-1 block break-words text-[11px] text-white/85" />}
          </div>
        )}
        {photoManaged === true && (
          <div className="artist-manage__hero-actions" role="toolbar" aria-label={t('写真')}>
            <button
              type="button"
              className="artist-manage__hero-icon"
              disabled={busy}
              onClick={runAutomatic}
              title={t(working === 'auto' ? '正在匹配…' : '自动匹配')}
            >
              {working === 'auto' ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Sparkles size={15} aria-hidden="true" />}
              <span className="sr-only">{t(working === 'auto' ? '正在匹配…' : '自动匹配')}</span>
            </button>
            <button
              type="button"
              className={`artist-manage__hero-icon ${pickerOpen ? 'is-active' : ''}`}
              disabled={busy}
              onClick={() => setPickerOpen(open => !open)}
              title={t('刮削挑选')}
            >
              <ImageIcon size={15} aria-hidden="true" />
              <span className="sr-only">{t('刮削挑选')}</span>
            </button>
            <button
              type="button"
              className="artist-manage__hero-icon"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              title={t(working === 'upload' ? '正在上传…' : '上传图片')}
            >
              {working === 'upload' ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Upload size={15} aria-hidden="true" />}
              <span className="sr-only">{t(working === 'upload' ? '正在上传…' : '上传图片')}</span>
            </button>
          </div>
        )}
      </div>

      {photoManaged === false && (
        <p className="text-xs leading-relaxed text-[var(--muted)]">{t('未入库歌手暂不支持固定写真；入库或合并后即可保存。')}</p>
      )}
      {working && working !== 'finish' && working !== 'photo-search' && working !== 'init' && (
        <p role="status" className="inline-flex items-center gap-1.5 text-xs text-[var(--muted)]">
          <Loader2 size={12} className="animate-spin" aria-hidden="true" />{t('正在处理…')}
        </p>
      )}
      {noticeText && !working && <p role="status" className="text-xs text-[var(--muted)]">{noticeText}</p>}

      <input ref={fileInputRef} type="file" accept={imageTypes.join(',')} className="hidden" onChange={uploadFile} />

      {pickerOpen && photoManaged === true && <div className="artist-manage__drawer">
        <form onSubmit={searchPhotos} className="artist-manage__search-box" style={{ background: 'var(--surface-raised)' }}>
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
            title={t(working === 'photo-search' ? '查找中…' : '搜索')}
          >
            {working === 'photo-search' ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : <Search size={13} aria-hidden="true" />}
            <span className="sr-only">{t(working === 'photo-search' ? '查找中…' : '搜索')}</span>
          </button>
        </form>
        {!photoSearched && working !== 'photo-search' && (
          <p className="text-xs text-[var(--muted)]">{t('输入关键词回车查找写真')}</p>
        )}
        {photoSearched && candidates?.length === 0 && working !== 'photo-search' && (
          <p role="status" className="text-xs text-[var(--muted)]">{t('没有找到可用的写真。')}</p>
        )}
        {!!candidates?.length && <>
          <div className="grid grid-cols-3 gap-2" role="group" aria-label={t('候选照片')}>
            {candidates.map(photo => (
              <button key={photo.id || photo.url} type="button" disabled={busy} onClick={() => chooseCandidate(photo)}
                title={photo.description || photo.entityName || name}
                className={`aspect-video w-full overflow-hidden rounded-md bg-[var(--surface)] transition-opacity disabled:opacity-60 ${selectedCandidateId === (photo.id || photo.url) ? 'ring-2 ring-[var(--ink)]' : 'hover:opacity-85'}`}>
                <img alt="" src={photo.url} referrerPolicy="no-referrer" loading="lazy" className="h-full w-full object-cover" />
              </button>
            ))}
          </div>
          <p className="text-xs text-[var(--muted)]">{t('点击缩略图立即设为当前写真')}</p>
        </>}
      </div>}
    </section>
  );
}
