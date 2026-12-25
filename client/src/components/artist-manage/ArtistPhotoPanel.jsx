import React, { useEffect, useState } from 'react';
import { Eye, Image as ImageIcon, Info, Loader2, Sparkles, Upload } from 'lucide-react';
import { t } from '../../i18n/index.js';
import PrivateCoverImage from '../PrivateCoverImage.jsx';
import ArtistPhotoCredit from '../ArtistPhotoCredit.jsx';
import ArtistPhotoPickerPanel from './ArtistPhotoPickerPanel.jsx';

export default function ArtistPhotoPanel({
  artistName,
  name,
  previewSrc,
  previewPhoto,
  previewCaption,
  previewCandidate,
  photoManaged,
  busy,
  working,
  noticeText,
  pickerOpen,
  togglePicker,
  closePicker,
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
  selectCandidate,
  applySelectedCandidate,
  renderInlinePicker = false,
}) {
  const [creditOpen, setCreditOpen] = useState(false);
  const isPreviewingCandidate = Boolean(pickerOpen && previewCandidate?.url);
  const heroSrc = isPreviewingCandidate ? previewCandidate.url : previewSrc;

  useEffect(() => {
    setCreditOpen(false);
  }, [heroSrc]);

  const showCreditPill = !isPreviewingCandidate && Boolean(previewPhoto || previewCaption);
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
        {isPreviewingCandidate ? (
          <img
            alt={t('写真')}
            src={previewCandidate.url}
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover"
          />
        ) : heroSrc ? (
          <PrivateCoverImage alt={t('写真')} src={heroSrc}
            className="h-full w-full object-cover" />
        ) : null}
        {isPreviewingCandidate && (
          <span role="status" className="artist-manage__preview-badge">
            <Eye size={12} aria-hidden="true" />
            <span>{t('预览中')}</span>
          </span>
        )}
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
        {creditOpen && !isPreviewingCandidate && (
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
              onClick={togglePicker}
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

      {renderInlinePicker && pickerOpen && photoManaged === true && (
        <ArtistPhotoPickerPanel
          artistName={artistName}
          name={name}
          photoQuery={photoQuery}
          setPhotoQuery={setPhotoQuery}
          searchPhotos={searchPhotos}
          photoSearched={photoSearched}
          candidates={candidates}
          selectedCandidateId={selectedCandidateId}
          previewCandidate={previewCandidate}
          selectCandidate={selectCandidate}
          applySelectedCandidate={applySelectedCandidate}
          closePicker={closePicker}
          busy={busy}
          working={working}
          compact
        />
      )}
    </section>
  );
}
