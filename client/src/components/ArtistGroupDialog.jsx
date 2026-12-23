import React, { useEffect, useRef, useState } from 'react';
import { t } from '../i18n/index.js';
import { instanceRequest, InstanceApiError } from '../instance/api.js';
import { runtimeFetch } from '../services/runtimeFetch.js';
import { sourceLabel } from '../utils/catalogIdentity.js';
import PrivateCoverImage from './PrivateCoverImage.jsx';
import SettingsEditDialog from './SettingsEditDialog.jsx';
import { SettingsActions, SettingsButton } from './SettingsControls.jsx';

const imageTypes = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_COVER_BYTES = 8 * 1024 * 1024;

function normalizeGroup(group) {
  if (!group) return null;
  return {
    id: group.id,
    name: group.name,
    aliases: group.aliases ?? group.metadata?.aliases ?? [],
    coverSourceArtistId: group.coverSourceArtistId ?? null,
    coverRef: group.coverRef ?? null,
    coverUrl: group.coverUrl ?? null,
    sources: group.sources ?? [],
    members: (group.members || []).map(member => ({
      id: member.id, source: member.source, name: member.name, coverUrl: member.coverUrl ?? null,
    })),
  };
}

async function uploadCover(groupId, file, revision, session, signal) {
  const response = await runtimeFetch(`/api/artist-groups/${groupId}/cover?expectedRevision=${revision}`, {
    method: 'PUT', body: file, credentials: 'same-origin', cache: 'no-store', signal,
    headers: {
      'Content-Type': file.type, 'X-Requested-With': 'FlareTune', 'X-CSRF-Token': session.csrfToken,
      'X-FlareTune-Expected-Account': session.user.accountId,
    },
  });
  const payload = await response.json();
  if (!response.ok || payload?.ok !== true) throw new InstanceApiError(response.status, payload?.error);
  return payload.data;
}

export default function ArtistGroupDialog({ groupId, group: initialGroup = null, session, onClose, onSaved, onDissolved }) {
  const [group, setGroup] = useState(() => normalizeGroup(initialGroup));
  const [revision, setRevision] = useState(null);
  const [name, setName] = useState(() => initialGroup?.name || '');
  const [aliasesText, setAliasesText] = useState(() => (initialGroup?.aliases || []).join('\n'));
  const [query, setQuery] = useState('');
  const [candidates, setCandidates] = useState(null);
  const [selectedCandidate, setSelectedCandidate] = useState(null);
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [confirmDissolve, setConfirmDissolve] = useState(false);
  const [working, setWorking] = useState(null);
  const [message, setMessage] = useState('');
  const [tone, setTone] = useState('error');
  const [needsReload, setNeedsReload] = useState(false);
  const lifetime = useRef(null);
  const pending = useRef(false);
  const accountId = session.user.accountId;
  const auth = { expectedAccountId: accountId, csrfToken: session.csrfToken };

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    instanceRequest('artists/links?includeCandidates=0', { expectedAccountId: accountId, signal: controller.signal })
      .then(data => {
        if (controller.signal.aborted) return;
        const current = normalizeGroup(data.groups?.[groupId]);
        if (!current) { setTone('error'); setMessage('总歌手信息加载失败，请关闭后重试。'); return; }
        setGroup(current);
        setRevision(data.revision);
        setName(current.name);
        setAliasesText(current.aliases.join('\n'));
      })
      .catch(() => {
        if (!controller.signal.aborted) { setTone('error'); setMessage('总歌手信息加载失败，请关闭后重试。'); }
      });
    return () => controller.abort();
  }, [groupId, accountId]);

  useEffect(() => {
    if (!file || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      setPreview(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  async function act(action, operation) {
    const signal = lifetime.current?.signal;
    if (pending.current || !signal || signal.aborted) return;
    pending.current = true;
    setWorking(action);
    setMessage('');
    try { await operation(signal); }
    catch (error) {
      if (signal.aborted) return;
      if (error?.status === 409) {
        setNeedsReload(true);
        setTone('error');
        setMessage('总歌手已更新，请关闭后重新打开。');
      } else {
        setTone('error');
        setMessage('操作未完成，请重试。');
      }
    } finally {
      pending.current = false;
      if (!signal.aborted) setWorking(null);
    }
  }

  function applyGroup(data) {
    const next = normalizeGroup(data?.group);
    if (next) {
      setGroup(next);
      setName(next.name);
      setAliasesText(next.aliases.join('\n'));
    }
    if (Number.isSafeInteger(data?.revision)) setRevision(data.revision);
    setFile(null);
    onSaved?.(next);
  }

  const disabled = Boolean(working) || revision === null || needsReload;
  const memberIds = new Set((group?.members || []).map(member => member.id));
  const addable = (candidates?.artists || []).filter(candidate => candidate?.id
    && !memberIds.has(candidate.id) && !candidates?.links?.[candidate.id]
    && !String(candidate.id).startsWith('art_grp_'));

  const saveIdentity = () => void act('identity', async signal => {
    const aliases = [...new Set(aliasesText.split(/\r?\n/u).map(value => value.trim()).filter(Boolean))];
    const data = await instanceRequest(`artist-groups/${groupId}`, {
      ...auth, method: 'PATCH', signal,
      body: { expectedRevision: revision, name: name.trim(), aliases },
    });
    if (signal.aborted) return;
    applyGroup(data);
    setTone('status');
    setMessage('总歌手信息已更新。');
  });

  const selectCover = member => void act('cover', async signal => {
    const data = await instanceRequest(`artist-groups/${groupId}`, {
      ...auth, method: 'PATCH', signal,
      body: { expectedRevision: revision, coverSourceArtistId: member.id },
    });
    if (signal.aborted) return;
    applyGroup(data);
    setTone('status');
    setMessage('总歌手头像已更新。');
  });

  const clearCover = () => void act('cover', async signal => {
    const data = await instanceRequest(`artist-groups/${groupId}`, {
      ...auth, method: 'PATCH', signal, body: { expectedRevision: revision, clearCover: true },
    });
    if (signal.aborted) return;
    applyGroup(data);
    setTone('status');
    setMessage('总歌手头像已更新。');
  });

  const upload = () => void act('upload', async signal => {
    if (!file) return;
    const data = await uploadCover(groupId, file, revision, session, signal);
    if (signal.aborted) return;
    applyGroup(data);
    setTone('status');
    setMessage('总歌手头像已更新。');
  });

  const search = event => {
    event.preventDefault();
    void act('search', async signal => {
      const params = new URLSearchParams({ q: query.trim() });
      if (query.trim()) params.set('online', '1');
      const data = await instanceRequest(`artists/links?${params}`, { expectedAccountId: accountId, signal });
      if (signal.aborted) return;
      setCandidates({ artists: data.artists || [], links: data.links || {} });
      setSelectedCandidate(null);
    });
  };

  const addMember = () => void act('add', async signal => {
    if (!selectedCandidate) return;
    const data = await instanceRequest(`artist-groups/${groupId}/members`, {
      ...auth, method: 'POST', signal, body: { expectedRevision: revision, artistId: selectedCandidate.id },
    });
    if (signal.aborted) return;
    applyGroup(data);
    setCandidates(null);
    setSelectedCandidate(null);
    setTone('status');
    setMessage('已加入总歌手。');
  });

  const removeMember = member => void act('remove', async signal => {
    const remaining = (group?.members || []).filter(item => item.id !== member.id);
    const data = await instanceRequest(`artist-groups/${groupId}/members/${encodeURIComponent(member.id)}`, {
      ...auth, method: 'DELETE', signal, body: { expectedRevision: revision },
    });
    if (signal.aborted) return;
    if (data.dissolved) {
      onDissolved?.(remaining);
      onClose?.();
      return;
    }
    applyGroup(data);
    setTone('status');
    setMessage('已移出成员。');
  });

  const dissolve = () => void act('dissolve', async signal => {
    const members = group?.members || [];
    await instanceRequest(`artist-groups/${groupId}`, { ...auth, method: 'DELETE', signal, body: { expectedRevision: revision } });
    if (signal.aborted) return;
    onDissolved?.(members);
    onClose?.();
  });

  return <SettingsEditDialog title={`${t('管理总歌手')} · ${group?.name || ''}`} size="large" busy={Boolean(working)}
    onClose={onClose} message={message || undefined} messageTone={tone}>
    <div className="space-y-5">
      {!group && !message && <p role="status">{t('正在加载…')}</p>}
      {group && <>
        <div className="flex items-center gap-3">
          <PrivateCoverImage alt="" src={group.coverUrl || ''} className="h-16 w-16 shrink-0 rounded-full object-cover" />
          <div className="min-w-0">
            <p className="text-sm font-medium">{group.name}</p>
            <p className="text-xs text-[var(--muted)]">{t('总歌手头像')} · {group.members.map(member => sourceLabel(member.source)).filter(Boolean).join(' · ')}</p>
          </div>
        </div>
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">{t('总歌手名称')}</h3>
          <label className="block text-sm">{t('总歌手名称')}
            <input className="settings-field mt-1 block w-full" maxLength={256} value={name} disabled={disabled}
              onChange={event => setName(event.target.value)} />
          </label>
          <label className="block text-sm">{t('别名，每行一个')}
            <textarea className="settings-field mt-1 block w-full" rows={2} value={aliasesText} disabled={disabled}
              onChange={event => setAliasesText(event.target.value)} />
          </label>
          <SettingsButton variant="primary" disabled={disabled || !name.trim()} onClick={saveIdentity}>
            {t(working === 'identity' ? '正在保存…' : '保存总歌手')}
          </SettingsButton>
        </section>
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">{t('总歌手头像')}</h3>
          <div className="flex flex-wrap gap-2">
            {group.members.map(member => <button key={member.id} type="button" disabled={disabled}
              aria-pressed={group.coverSourceArtistId === member.id}
              className={`flex items-center gap-2 rounded-lg border p-2 text-left text-xs ${group.coverSourceArtistId === member.id ? 'border-[var(--accent)]' : 'border-[var(--line)]'}`}
              onClick={() => selectCover(member)}>
              <PrivateCoverImage alt="" src={member.coverUrl || ''} className="h-9 w-9 shrink-0 rounded-full object-cover" />
              <span className="min-w-0 break-words">{member.name}<span className="block text-[var(--muted)]">{sourceLabel(member.source)} · {t('设为封面')}</span></span>
            </button>)}
          </div>
          {(group.coverSourceArtistId || group.coverRef) && <SettingsButton variant="quiet" disabled={disabled} onClick={clearCover}>
            {t('恢复默认')}
          </SettingsButton>}
          <label className="block text-sm">{t('上传总歌手头像')}
            <input type="file" accept={imageTypes.join(',')} className="settings-field mt-1 block w-full" disabled={disabled}
              onChange={event => {
                const next = event.target.files?.[0];
                event.target.value = '';
                if (!next) return;
                if (!imageTypes.includes(next.type) || !next.size || next.size > MAX_COVER_BYTES) {
                  setTone('error');
                  setMessage('请选择不超过 8 MiB 的 JPEG、PNG 或 WebP 图片。');
                  return;
                }
                setTone('error');
                setMessage('');
                setFile(next);
              }} />
          </label>
          {preview && <img src={preview} alt={file?.name || ''} className="max-h-40 max-w-full rounded-lg object-contain" />}
          {file && <SettingsButton variant="primary" disabled={disabled} onClick={upload}>
            {t(working === 'upload' ? '正在上传…' : '上传总歌手头像')}
          </SettingsButton>}
        </section>
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">{t('成员')}</h3>
          <div className="space-y-1">
            {group.members.map(member => <div key={member.id} className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <PrivateCoverImage alt="" src={member.coverUrl || ''} className="h-9 w-9 shrink-0 rounded-full object-cover" />
                <div className="min-w-0 break-words">
                  <p className="text-sm font-medium">{member.name}</p>
                  <p className="text-xs text-[var(--muted)]">{sourceLabel(member.source)}</p>
                </div>
              </div>
              <SettingsButton variant="quiet" disabled={disabled} onClick={() => removeMember(member)}>{t('移除')}</SettingsButton>
            </div>)}
          </div>
          <form className="flex flex-wrap items-end gap-2" onSubmit={search}>
            <label className="min-w-0 flex-1 text-sm">{t('添加成员')}
              <input className="settings-field mt-1 block w-full" maxLength={256} value={query}
                disabled={Boolean(working) || needsReload || revision === null}
                onChange={event => setQuery(event.target.value)} />
            </label>
            <SettingsButton type="submit" disabled={Boolean(working) || needsReload || revision === null}>
              {t(working === 'search' ? '正在加载…' : '搜索')}
            </SettingsButton>
          </form>
          {candidates && addable.length === 0 && working !== 'search' && <p role="status" className="text-sm text-[var(--muted)]">
            {t('没有可添加的歌手。')}
          </p>}
          {addable.length > 0 && <fieldset disabled={disabled} className="max-h-48 space-y-1 overflow-y-auto">
            {addable.map(candidate => <label key={candidate.id} className="flex cursor-pointer items-center gap-2 rounded-lg p-2 hover:bg-[var(--surface)]">
              <input type="radio" name="artist-group-member" checked={selectedCandidate?.id === candidate.id}
                onChange={() => setSelectedCandidate(candidate)} />
              <PrivateCoverImage alt="" src={candidate.coverUrl || ''} className="h-8 w-8 shrink-0 rounded-full object-cover" />
              <span className="min-w-0 break-words text-sm">{candidate.name}
                <span className="block text-xs text-[var(--muted)]">{sourceLabel(candidate.source)}</span>
              </span>
            </label>)}
          </fieldset>}
          {selectedCandidate && <SettingsButton variant="primary" disabled={disabled} onClick={addMember}>
            {t(working === 'add' ? '正在保存…' : '加入当前总歌手')}
          </SettingsButton>}
        </section>
        <section className="space-y-2 rounded-xl border border-[var(--line)] p-3">
          <h3 className="text-sm font-semibold">{t('解散合并')}</h3>
          <p className="text-xs text-[var(--muted)]">{t('解散后，各成员将恢复为独立歌手，作品与封面保持不变。')}</p>
          {!confirmDissolve
            ? <SettingsButton variant="danger" disabled={disabled} onClick={() => setConfirmDissolve(true)}>{t('解散合并')}</SettingsButton>
            : <div className="flex flex-wrap gap-2">
              <SettingsButton variant="danger" disabled={disabled} onClick={dissolve}>
                {t(working === 'dissolve' ? '正在保存…' : '确认解散')}
              </SettingsButton>
              <SettingsButton variant="quiet" disabled={Boolean(working)} onClick={() => setConfirmDissolve(false)}>{t('取消')}</SettingsButton>
            </div>}
        </section>
      </>}
      <SettingsActions className="settings-actions--footer">
        <SettingsButton closeDialog variant="quiet" disabled={Boolean(working)}>{t('关闭')}</SettingsButton>
      </SettingsActions>
    </div>
  </SettingsEditDialog>;
}
