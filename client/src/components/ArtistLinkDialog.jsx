import React, { useEffect, useRef, useState } from 'react';
import { t } from '../i18n/index.js';
import { instanceRequest } from '../instance/api.js';
import { readArtist } from '../services/catalogRead.js';
import PrivateCoverImage from './PrivateCoverImage.jsx';
import SettingsEditDialog from './SettingsEditDialog.jsx';
import { SettingsActions, SettingsButton } from './SettingsControls.jsx';

const path = 'artists/links';
const sourceName = source => source === 'local' ? t('本地曲库') : source === 'youtube' ? 'YouTube Music' : source;

function ArtistIdentity({ artist }) {
  return <div className="flex min-w-0 items-center gap-3">
    <PrivateCoverImage alt="" src={artist.coverUrl} className="h-10 w-10 shrink-0 rounded-full object-cover" />
    <div className="min-w-0 break-words">
      <p className="text-sm font-medium">{artist.name}</p>
      <p className="text-xs text-[var(--muted)]">{sourceName(artist.source)}</p>
    </div>
  </div>;
}

export default function ArtistLinkDialog({ artist, aliases, session, onClose, onSaved }) {
  const [query, setQuery] = useState(artist.name);
  const [result, setResult] = useState(null);
  const [selected, setSelected] = useState(null);
  const [detachId, setDetachId] = useState(null);
  const [sample, setSample] = useState(null);
  const [working, setWorking] = useState(null);
  const [message, setMessage] = useState('');
  const [needsReload, setNeedsReload] = useState(false);
  const lifetime = useRef(null);
  const pending = useRef(null);
  const accountId = session.user.accountId;

  async function find(name, signal) {
    if (pending.current === signal) return;
    pending.current = signal;
    setWorking('search');
    try {
      const params = new URLSearchParams({ q: name.trim() });
      const data = await instanceRequest(`${path}?${params}`, { expectedAccountId: accountId, signal });
      if (signal.aborted) return;
      setResult(data);
      setSelected(null);
      setDetachId(null);
      setMessage('');
      setNeedsReload(false);
    } catch {
      if (!signal.aborted) setMessage(t('无法读取歌手关联，请重试。'));
    } finally {
      if (pending.current === signal) pending.current = null;
      if (!signal.aborted) setWorking(null);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void find(artist.name, controller.signal);
    return () => controller.abort();
  }, [artist.id, accountId]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    readArtist(selected.id, { limit: 3, signal: controller.signal })
      .then(detail => {
        const titles = detail.tracks?.slice(0, 3).map(track => track.title).filter(Boolean) || [];
        if (!controller.signal.aborted) setSample({ id: selected.id, titles });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [selected]);

  const links = result?.links ?? {};
  const primaryId = links[artist.id] ?? artist.id;
  const members = new Map([artist, ...aliases, ...(result?.artists ?? [])].map(item => [item.id, item]));
  const linkedIds = Object.keys(links).filter(id => links[id] === primaryId);
  const usedSources = new Set([primaryId, ...linkedIds].map(id => members.get(id)?.source).filter(Boolean));
  const assignedPrimaries = new Set(Object.values(links));
  const choices = (result?.artists ?? []).filter(item => item.id !== artist.id && item.id !== primaryId
    && !links[item.id] && !assignedPrimaries.has(item.id) && !usedSources.has(item.source));
  const disabled = Boolean(working) || !result || needsReload;

  async function apply() {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || pending.current === signal || disabled || (!selected && !detachId)) return;
    pending.current = signal;
    setWorking('save');
    setMessage('');
    try {
      await instanceRequest(path, {
        method: 'PUT', signal, expectedAccountId: accountId, csrfToken: session.csrfToken,
        body: { artistId: detachId || selected.id, canonicalArtistId: detachId ? null : primaryId, expectedRevision: result.revision },
      });
      if (!signal.aborted) onSaved(Boolean(detachId));
    } catch (error) {
      if (signal.aborted) return;
      const changed = error.status === 409;
      setNeedsReload(changed);
      setMessage(t(changed ? '歌手关联已变化，请重新查找后再提交。' : '操作未完成，请重试。'));
    } finally {
      if (pending.current === signal) pending.current = null;
      if (!signal.aborted) setWorking(null);
    }
  }

  return <SettingsEditDialog title={t('合并同一歌手')} onClose={onClose} busy={working === 'save'} message={message}>
    <div className="space-y-4">
      <div className="space-y-2">
        <p className="text-xs text-[var(--muted)]">{t('当前歌手')}</p>
        <ArtistIdentity artist={artist} />
      </div>
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
        event.preventDefault();
        const signal = lifetime.current?.signal;
        if (signal && !signal.aborted) void find(query, signal);
      }}>
        <label className="min-w-0 flex-1 text-sm">{t('查找其他来源的歌手')}
          <input className="settings-field mt-1" maxLength={256} value={query} disabled={working === 'save'}
            onChange={event => setQuery(event.target.value)} />
        </label>
        <SettingsButton type="submit" disabled={Boolean(working)}>{t(working === 'search' ? '正在加载…' : '搜索')}</SettingsButton>
      </form>
      {working === 'search' && <p role="status" className="text-sm text-[var(--muted)]">{t('正在加载…')}</p>}
      {result && choices.length === 0 && working !== 'search' && <p role="status" className="text-sm text-[var(--muted)]">
        {t('没有可合并的结果。可以先打开其他来源的歌手页，再回来查找。')}
      </p>}
      {choices.length > 0 && <fieldset disabled={disabled} aria-label={t('查找其他来源的歌手')} className="max-h-52 space-y-1 overflow-y-auto">
        {choices.map(candidate => <label key={candidate.id} className="flex cursor-pointer items-center gap-3 rounded-lg p-2 hover:bg-[var(--surface)]">
          <input type="radio" name="artist-link" value={candidate.id} checked={selected?.id === candidate.id}
            onChange={() => { setSelected(candidate); setDetachId(null); setSample(null); }} />
          <div className="min-w-0">
            <ArtistIdentity artist={candidate} />
            {sample?.id === candidate.id && sample.titles.length > 0 && <p className="mt-1 break-words text-xs text-[var(--muted)]">
              {sample.titles.join(' · ')}
            </p>}
          </div>
        </label>)}
      </fieldset>}
      {linkedIds.length > 0 && <fieldset disabled={disabled} aria-label={t('已合并的来源')} className="space-y-2">
        <legend className="text-sm">{t('已合并的来源')}</legend>
        {linkedIds.map(id => <div key={id} className="flex items-center justify-between gap-2">
          {members.has(id) ? <ArtistIdentity artist={members.get(id)} /> : <span className="min-w-0 break-all text-sm">{id}</span>}
          <SettingsButton variant="quiet" aria-pressed={detachId === id}
            onClick={() => { setDetachId(detachId === id ? null : id); setSelected(null); }}>
            {t('移出合并')}
          </SettingsButton>
        </div>)}
      </fieldset>}
      <p className="text-sm text-[var(--muted)]">{t(detachId
        ? '确认后，这个来源的歌手会在整个实例中恢复为独立条目。'
        : '合并后，所有成员都能在同一歌手页查看各来源的作品。')}</p>
      <SettingsActions className="settings-actions--footer">
        <SettingsButton closeDialog variant="quiet" disabled={working === 'save'}>{t('取消')}</SettingsButton>
        <SettingsButton variant="primary" onClick={apply} disabled={disabled || (!selected && !detachId)}>
          {t(working === 'save' ? '正在保存…' : detachId ? '确认移出' : '确认合并')}
        </SettingsButton>
      </SettingsActions>
    </div>
  </SettingsEditDialog>;
}
