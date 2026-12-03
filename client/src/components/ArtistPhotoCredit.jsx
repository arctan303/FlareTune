import React from 'react';
import { t } from '../i18n/index.js';

export default function ArtistPhotoCredit({ photo, className = '' }) {
  const credit = photo?.source === 'kugou' ? t('酷狗音乐') : photo?.credit;
  if (!credit && !photo?.license && !photo?.pageUrl) return null;
  return <span className={className}>
    {photo.pageUrl ? <a className="underline" href={photo.pageUrl} target="_blank" rel="noreferrer">
      {credit || 'Wikimedia Commons'}</a> : credit}
    {photo.licenseUrl ? <> · <a className="underline" href={photo.licenseUrl} target="_blank" rel="noreferrer">
      {photo.license || t('图片许可')}</a></> : photo.license ? ` · ${photo.license}` : null}
  </span>;
}
