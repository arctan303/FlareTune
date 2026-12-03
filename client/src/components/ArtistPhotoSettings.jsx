import React, { useEffect, useRef, useState } from 'react';
import { t } from '../i18n/index.js';
import { instanceRequest, InstanceApiError } from '../instance/api.js';
import { runtimeFetch } from '../services/runtimeFetch.js';
import { decodeUserImage, encodeUserImage, IMAGE_INPUT_LIMIT } from '../services/imageProcessing.js';
import SettingsEditDialog from './SettingsEditDialog.jsx';
import { SettingsActions, SettingsButton } from './SettingsControls.jsx';
import ArtistPhotoCredit from './ArtistPhotoCredit.jsx';

const imageTypes = ['image/jpeg', 'image/png', 'image/webp'];

async function uploadPhoto(path, file, revision, session, signal) {
  const response = await runtimeFetch(`/api/${path}/upload?expectedRevision=${revision}`, {
    method: 'PUT', body: file, credentials: 'same-origin', cache: 'no-store', signal,
    headers: { 'Content-Type': file.type, 'X-FlareTune-Media-Size': String(file.size),
      'X-Requested-With': 'FlareTune', 'X-CSRF-Token': session.csrfToken,
      'X-FlareTune-Expected-Account': session.user.accountId },
  });
  const payload = await response.json();
  if (!response.ok || payload?.ok !== true) throw new InstanceApiError(response.status, payload?.error);
  return payload.data;
}

export default function ArtistPhotoSettings({ artist, session, onClose, onSaved }) {
  const path = `artists/${encodeURIComponent(artist.id)}/photos`;
  const [current, setCurrent] = useState(null);
  const [candidates, setCandidates] = useState(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(null);
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [working, setWorking] = useState(null);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const lifetime = useRef(null);
  const accountId = session.user.accountId;

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    instanceRequest(path, { expectedAccountId: accountId, signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setCurrent(value); })
      .catch(() => { if (!controller.signal.aborted) setError('写真加载失败，请关闭后重试。'); });
    return () => controller.abort();
  }, [path, accountId]);

  useEffect(() => {
    if (!file) { setPreview(null); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  async function act(action, operation) {
    const signal = lifetime.current?.signal;
    if (pending.current || !current || !signal || signal.aborted) return;
    pending.current = true;
    setWorking(action);
    setError('');
    try { await operation(signal); }
    catch (failure) {
      if (!signal.aborted) setError(failure.status === 409 ? '写真已更新，请关闭后重新打开。' : '操作未完成，请重试。');
    } finally {
      pending.current = false;
      if (!signal.aborted) setWorking(null);
    }
  }

  const auth = { csrfToken: session.csrfToken, expectedAccountId: accountId };
  const search = event => {
    event.preventDefault();
    void act('search', async signal => {
      const name = query.trim();
      const result = await instanceRequest(`${path}/candidates`, { ...auth, signal, method: 'POST', body: name ? { query: name } : {} });
      if (signal.aborted) return;
      setCandidates(result.candidates);
      setSelected(null);
    });
  };
  const save = () => void act('save', async signal => {
    let updated;
    if (file) {
      const image = await decodeUserImage(file);
      try {
        const encoded = await encodeUserImage(image, { purpose: 'artist-photo' });
        if (signal.aborted) return;
        updated = await uploadPhoto(path, encoded, current.revision, session, signal);
      }
      finally { image.close(); }
    } else updated = await instanceRequest(path, { ...auth, signal, method: 'PUT', body: { candidateId: selected, expectedRevision: current.revision } });
    if (!signal.aborted) onSaved(updated);
  });

  const primary = current?.photos?.[0];
  return <SettingsEditDialog title={`${t('手动替换')} · ${artist.name}`} size="large" busy={Boolean(working)} onClose={onClose} message={error}>
    <div className="space-y-4">
      {!current && !error && <p role="status">{t('正在加载…')}</p>}
      {primary && <div className="flex items-center gap-3">
        <img alt="" src={primary.url} className="aspect-video h-14 rounded-lg bg-[var(--surface)] object-contain" referrerPolicy="no-referrer" />
        <div><p>{t('当前写真')}</p>
          {primary.source === 'local_album' && <p className="text-xs text-[var(--muted)]">{t('专辑封面')} · {primary.albumTitle}</p>}
          <ArtistPhotoCredit photo={primary} className="text-xs break-words text-[var(--muted)]" />
        </div>
      </div>}
      <form className="flex flex-wrap items-end gap-2" onSubmit={search}>
        <label className="min-w-0 flex-1 text-sm">{t('歌手')}
          <input className="settings-field mt-1 block w-full" value={query} placeholder={artist.name} maxLength={100}
            disabled={!current || Boolean(working)} onChange={event => setQuery(event.target.value)} />
        </label>
        <SettingsButton type="submit" disabled={!current || Boolean(working)}>{t(working === 'search' ? '正在加载…' : '查找候选')}</SettingsButton>
      </form>
      {candidates?.length === 0 && <p role="status" className="text-sm text-[var(--muted)]">{t('没有找到可用的写真。')}</p>}
      {!!candidates?.length && <fieldset className="grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label={t('候选照片')}>
        {candidates.map(photo => <div key={photo.id} className="min-w-0 space-y-1">
          <label className="relative block cursor-pointer rounded-xl border border-[var(--line)] p-1">
            <input type="radio" className="absolute left-2 top-2" name="artist-photo" value={photo.id}
              aria-label={[photo.entityName || artist.name, photo.description].filter(Boolean).join(' · ')}
              checked={selected === photo.id && !file} disabled={Boolean(working)}
              onChange={() => { setSelected(photo.id); setFile(null); }} />
            <img alt="" src={photo.url} referrerPolicy="no-referrer" loading="lazy"
              className="aspect-video w-full rounded-lg bg-[var(--surface)] object-contain" />
          </label>
          <p className="text-xs break-words">{photo.source === 'local_album' ? `${t('专辑封面')} · ${photo.albumTitle}` : (photo.entityName || artist.name)}</p>
          {photo.width > 0 && photo.height > 0 && <p className="text-xs text-[var(--muted)]">{photo.width} × {photo.height}</p>}
          {photo.description && <p className="text-xs break-words text-[var(--muted)]">{photo.description}</p>}
          <ArtistPhotoCredit photo={photo} className="text-xs break-words text-[var(--muted)]" />
        </div>)}
      </fieldset>}
      <label className="block text-sm">{t('上传写真')}
        <input type="file" accept={imageTypes.join(',')} className="settings-field mt-1 block w-full"
          disabled={!current || Boolean(working)} onChange={event => {
            const next = event.target.files?.[0];
            event.target.value = '';
            if (!next) return;
            if (!imageTypes.includes(next.type) || !next.size || next.size > IMAGE_INPUT_LIMIT) {
              setError('请选择不超过 5 MiB 的 JPEG、PNG 或 WebP 图片。'); return;
            }
            setError(''); setSelected(null); setFile(next);
          }} />
      </label>
      {file && preview && <img src={preview} alt={file.name} className="max-h-52 max-w-full rounded-lg object-contain" />}
      <SettingsActions className="settings-actions--footer">
        <SettingsButton closeDialog variant="quiet" disabled={Boolean(working)}>{t('取消')}</SettingsButton>
        <SettingsButton variant="primary" disabled={!current || Boolean(working) || (!selected && !file)} onClick={save}>
          {t(working === 'save' ? '正在保存…' : '保存')}
        </SettingsButton>
      </SettingsActions>
    </div>
  </SettingsEditDialog>;
}
