import React from 'react';
import { t } from '../i18n/index.js';

function safeHttpsUrl(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : null;
  } catch {
    return null;
  }
}

export function hasArtistPhotoCredit(photo) {
  const credit = photo?.source === 'kugou' ? '酷狗音乐' : photo?.credit;
  return Boolean(credit || photo?.license || safeHttpsUrl(photo?.pageUrl));
}

export default function ArtistPhotoCredit({ photo, className = '' }) {
  const credit = photo?.source === 'kugou' ? t('酷狗音乐') : photo?.credit;
  const pageUrl = safeHttpsUrl(photo?.pageUrl);
  const licenseUrl = safeHttpsUrl(photo?.licenseUrl);
  if (!credit && !photo?.license && !pageUrl) return null;
  return <span className={className}>
    {pageUrl ? <a className="underline" href={pageUrl} target="_blank" rel="noreferrer">
      {credit || 'Wikimedia Commons'}</a> : credit}
    {licenseUrl ? <> · <a className="underline" href={licenseUrl} target="_blank" rel="noreferrer">
      {photo.license || t('图片许可')}</a></> : photo.license ? ` · ${photo.license}` : null}
  </span>;
}
