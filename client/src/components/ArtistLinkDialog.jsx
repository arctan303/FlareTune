import React, { useEffect, useRef, useState } from 'react';
import { t } from '../i18n/index.js';
import { instanceRequest } from '../instance/api.js';
import { readArtist } from '../services/catalogRead.js';
import { sourceLabel } from '../utils/catalogIdentity.js';
import PrivateCoverImage from './PrivateCoverImage.jsx';
import SettingsEditDialog from './SettingsEditDialog.jsx';
import { SettingsActions, SettingsButton } from './SettingsControls.jsx';

const path = 'artists/links';

function ArtistIdentity({ artist, disambiguate = false }) {
  const detail = [sourceLabel(artist.source), disambiguate && artist.id ? `#${artist.id.slice(-8)}` : ''].filter(Boolean).join(' · ');
  return <div className="flex min-w-0 items-center gap-3">
    <PrivateCoverImage alt="" src={artist.coverUrl} className="h-10 w-10 shrink-0 rounded-full object-cover" />
    <div className="min-w-0 break-words">
      <p className="text-sm font-medium">{artist.name}</p>
      {detail && <p className="text-xs text-[var(--muted)]">{detail}</p>}
    </div>
  </div>;
}

export default function ArtistLinkDialog({ artist, aliases, session, onClose, onSaved }) {
  const [query, setQuery] = useState(artist.name);
  const [result, setResult] = useState(null);
  const [selected, setSelected] = useState(null);
  const [detachId, setDetachId] = useState(null);
  const [keepSelected, setKeepSelected] = useState(false);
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
      if (name.trim()) params.set('online', '1');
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
  const group = result?.groups?.[primaryId] || (result?.groups?.[artist.id] ?? null);
  const members = new Map([
    artist, ...aliases, ...(group?.members ?? []), ...(result?.artists ?? []),
  ].map(item => [item.id, item]));
  const primary = group
    ? { id: group.id, name: group.name, source: null, coverUrl: group.coverUrl ?? null }
    : members.get(primaryId) || artist;
  const linkedIds = group
    ? (group.members.length > 1 ? group.members.map(item => item.id) : [])
    : Object.keys(links).filter(id => links[id] === primaryId);
  const choices = (result?.artists ?? []).filter(item =>
    item.id !== artist.id && item.id !== primaryId && !linkedIds.includes(item.id) && !links[item.id]);
  const choiceKey = item => `${String(item?.name || '').toLowerCase()}\u0000${item?.source || ''}`;
  const choiceCounts = new Map();
  for (const item of choices) choiceCounts.set(choiceKey(item), (choiceCounts.get(choiceKey(item)) || 0) + 1);
  const disabled = Boolean(working) || !result || needsReload;

  async function apply() {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || pending.current === signal || disabled || (!selected && !detachId)) return;
    pending.current = signal;
    setWorking('save');
    setMessage('');
    try {
      const body = detachId
        ? { artistId: detachId, canonicalArtistId: null, expectedRevision: result.revision }
        : group
          ? { artistId: selected.id, canonicalArtistId: group.id, expectedRevision: result.revision }
          : {
            artistId: keepSelected ? primaryId : selected.id,
            canonicalArtistId: keepSelected ? selected.id : primaryId,
            expectedRevision: result.revision,
          };
      await instanceRequest(path, {
        method: 'PUT', signal, expectedAccountId: accountId, csrfToken: session.csrfToken, body,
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
        <label className="min-w-0 flex-1 text-sm">{t('查找歌手')}
          <input className="settings-field mt-1" maxLength={256} value={query} disabled={working === 'save'}
            onChange={event => setQuery(event.target.value)} />
        </label>
        <SettingsButton type="submit" disabled={Boolean(working)}>{t(working === 'search' ? '正在加载…' : '搜索')}</SettingsButton>
      </form>
      {working === 'search' && <p role="status" className="text-sm text-[var(--muted)]">{t('正在加载…')}</p>}
      {result && choices.length === 0 && working !== 'search' && <p role="status" className="text-sm text-[var(--muted)]">
        {t('没有可合并的结果。请尝试其他名称或先打开对应歌手页。')}
      </p>}
      {choices.length > 0 && <fieldset disabled={disabled} aria-label={t('查找歌手')} className="max-h-52 space-y-1 overflow-y-auto">
        {choices.map(candidate => <label key={candidate.id} className="flex cursor-pointer items-center gap-3 rounded-lg p-2 hover:bg-[var(--surface)]">
          <input type="radio" name="artist-link" value={candidate.id} checked={selected?.id === candidate.id}
            onChange={() => { setSelected(candidate); setKeepSelected(false); setDetachId(null); setSample(null); }} />
          <div className="min-w-0">
            <ArtistIdentity artist={candidate} disambiguate={(choiceCounts.get(choiceKey(candidate)) || 0) > 1} />
            {sample?.id === candidate.id && sample.titles.length > 0 && <p className="mt-1 break-words text-xs text-[var(--muted)]">
              {sample.titles.join(' · ')}
            </p>}
          </div>
        </label>)}
      </fieldset>}
      {selected && (group
        ? <p className="text-xs text-[var(--muted)]">{t('选中的歌手将加入当前总歌手。')}</p>
        : <fieldset disabled={disabled} className="space-y-2 text-sm">
          <legend className="font-semibold">{t('保留为主歌手')}</legend>
          {[primary, selected].map((candidate, index) =>
            <label key={candidate.id} className="flex cursor-pointer items-center gap-3">
              <input type="radio" name="primary-artist" checked={keepSelected === Boolean(index)}
                onChange={() => setKeepSelected(Boolean(index))} />
              <ArtistIdentity artist={candidate} />
            </label>)}
        </fieldset>)}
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
      <SettingsActions className="settings-actions--footer">
        <SettingsButton closeDialog variant="quiet" disabled={working === 'save'}>{t('取消')}</SettingsButton>
        <SettingsButton variant="primary" onClick={apply} disabled={disabled || (!selected && !detachId)}>
          {t(working === 'save' ? '正在保存…' : detachId ? '确认移出' : '确认合并')}
        </SettingsButton>
      </SettingsActions>
    </div>
  </SettingsEditDialog>;
}
