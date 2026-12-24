import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { t } from '../i18n/index.js';
import { instanceRequest, InstanceApiError } from '../instance/api.js';
import { runtimeFetch } from '../services/runtimeFetch.js';
import { getApiBaseUrl } from '../services/apiBase.js';
import { decodeUserImage, encodeUserImage, IMAGE_INPUT_LIMIT } from '../services/imageProcessing.js';
import { getCatalogEntity, updateCatalogEntity } from '../services/catalogAdminApi.js';
import { publishArtistPhotoUpdate } from '../utils/artistPhotoEvents.js';
import { invalidateArtistCatalog } from '../hooks/useCatalogPage.js';
import { isGroupArtistId } from '../utils/musicSource.js';
import { sourceLabel } from '../utils/catalogIdentity.js';
import PrivateCoverImage from './PrivateCoverImage.jsx';
import ArtistPhotoCredit from './ArtistPhotoCredit.jsx';
import SettingsEditDialog from './SettingsEditDialog.jsx';
import { SettingsActions, SettingsButton } from './SettingsControls.jsx';

const GROUPS_PATH = 'artist-groups';
const imageTypes = ['image/jpeg', 'image/png', 'image/webp'];

function normalizeGroup(raw) {
  if (!raw?.id) return null;
  return {
    id: raw.id,
    name: raw.name || '',
    aliases: Array.isArray(raw.aliases) ? raw.aliases : [],
    coverUrl: raw.coverUrl ?? null,
    members: (raw.members || []).map(member => ({
      id: member.id, source: member.source, name: member.name, coverUrl: member.coverUrl ?? null,
    })),
  };
}

function sameList(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function photoSourceText(photo) {
  if (!photo) return '';
  if (photo.temporary) return t('源封面兜底');
  if (photo.source === 'upload') return t('上传的图片');
  if (photo.source === 'kugou') return t('酷狗写真');
  if (photo.source === 'commons') return t('网络写真');
  if (photo.source === 'local_album') return t('专辑封面');
  return t('挂削写真');
}

function renderArtistLine(item, right) {
  return <div key={item?.id} className="flex items-center justify-between gap-3 py-2">
    <div className="flex min-w-0 items-center gap-2.5">
      <PrivateCoverImage alt="" src={item?.coverUrl || ''} className="h-8 w-8 shrink-0 rounded-full object-cover" />
      <div className="min-w-0">
        <p className="truncate text-sm text-[var(--ink)]">{item?.name}</p>
        {item?.source && <p className="truncate text-xs text-[var(--muted)]">{sourceLabel(item.source)}</p>}
      </div>
    </div>
    {right}
  </div>;
}

export default function ArtistManageDialog({
  artist,
  group: initialGroupProp = null,
  groupId = null,
  session,
  onClose,
  onUpdated,
  onDissolved,
}) {
  const initialGroup = useMemo(() => normalizeGroup(initialGroupProp), [initialGroupProp]);
  const initialResolvedGroup = isGroupArtistId(initialGroup?.id) ? initialGroup : null;
  const [group, setGroup] = useState(() => initialResolvedGroup || null);
  const [linksRevision, setLinksRevision] = useState(null);
  const [links, setLinks] = useState({});
  const [name, setName] = useState(() => initialResolvedGroup?.name || artist?.name || '');
  const [aliases, setAliases] = useState(() => initialResolvedGroup?.aliases || []);
  const [aliasDraft, setAliasDraft] = useState('');

  const [photoWorkspace, setPhotoWorkspace] = useState(null);
  const [photoManaged, setPhotoManaged] = useState(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [photoQuery, setPhotoQuery] = useState(() => artist?.name || '');
  const [candidates, setCandidates] = useState(null);
  const [photoSearched, setPhotoSearched] = useState(false);
  const [selectedCandidateId, setSelectedCandidateId] = useState(null);

  const [query, setQuery] = useState(() => artist?.name || '');
  const [searchResult, setSearchResult] = useState(null);
  const [confirmDissolve, setConfirmDissolve] = useState(false);
  const [working, setWorking] = useState('init');
  const [errorText, setErrorText] = useState('');
  const [noticeText, setNoticeText] = useState('');
  const [initFailed, setInitFailed] = useState(false);

  const lifetime = useRef(null);
  const pending = useRef(false);
  const linksRevisionRef = useRef(null);
  const groupRef = useRef(group);
  groupRef.current = group;
  const groupsRef = useRef({});
  const linksRef = useRef(links);
  linksRef.current = links;
  const groupSearchSeq = useRef(0);
  const fileInputRef = useRef(null);
  const accountId = session.user.accountId;
  const isAdmin = session?.user?.role === 'admin' && !session?.mustChangePassword;
  const auth = { expectedAccountId: accountId, csrfToken: session.csrfToken };

  const photoTargetId = group?.id || artist?.id || '';
  const photoBase = `artists/${encodeURIComponent(photoTargetId)}/photos`;

  const rebuildLinks = useCallback((groupsMap) => {
    const next = {};
    for (const record of Object.values(groupsMap)) {
      for (const member of record.members || []) next[member.id] = record.id;
    }
    linksRef.current = next;
    setLinks(next);
    return next;
  }, []);

  const applyGroupRecord = useCallback((raw, { syncIdentity = false } = {}) => {
    const nextGroup = normalizeGroup(raw);
    setGroup(nextGroup);
    groupRef.current = nextGroup;
    if (nextGroup) {
      const nextGroups = { ...groupsRef.current, [nextGroup.id]: nextGroup };
      groupsRef.current = nextGroups;
      rebuildLinks(nextGroups);
      if (syncIdentity) {
        setName(nextGroup.name);
        setAliases(nextGroup.aliases);
      }
    }
    return nextGroup;
  }, [rebuildLinks]);

  const applyGroupsState = useCallback((data, preferredGroupId, { syncIdentity = true } = {}) => {
    const list = Array.isArray(data?.groups) ? data.groups : [];
    const nextGroups = {};
    for (const record of list) {
      const normalized = normalizeGroup(record);
      if (normalized) nextGroups[normalized.id] = normalized;
    }
    groupsRef.current = nextGroups;
    const nextLinks = rebuildLinks(nextGroups);
    const previousGroup = groupRef.current;
    const candidatesOrder = [preferredGroupId, previousGroup?.id, groupId, initialGroup?.id, artist?.id].filter(Boolean);
    let resolved = null;
    for (const candidate of candidatesOrder) {
      const targetId = nextLinks[candidate] || (nextGroups[candidate] ? candidate : null);
      if (targetId && nextGroups[targetId]) {
        resolved = nextGroups[targetId];
        break;
      }
    }
    if (Number.isSafeInteger(data?.revision)) {
      setLinksRevision(data.revision);
      linksRevisionRef.current = data.revision;
    }
    setGroup(resolved);
    groupRef.current = resolved;
    if (resolved && (syncIdentity || resolved.id !== previousGroup?.id)) {
      setName(resolved.name);
      setAliases(resolved.aliases);
    } else if (!resolved && previousGroup && syncIdentity) {
      setName(artist?.name || '');
      setAliases([]);
    }
    return resolved;
  }, [artist?.id, artist?.name, groupId, initialGroup?.id, rebuildLinks]);

  const loadGroupsState = useCallback(async (signal, preferredGroupId, options) => {
    const data = await instanceRequest(GROUPS_PATH, { expectedAccountId: accountId, signal });
    if (signal?.aborted) return null;
    return applyGroupsState(data, preferredGroupId, options);
  }, [accountId, applyGroupsState]);

  const loadPhotoWorkspace = useCallback(async (id, signal) => {
    if (!id) { setPhotoManaged(false); return null; }
    try {
      const data = await instanceRequest(`artists/${encodeURIComponent(id)}/photos`, { expectedAccountId: accountId, signal });
      if (signal?.aborted) return null;
      setPhotoWorkspace(data);
      setPhotoManaged(data?.managed !== false);
      return data;
    } catch (error) {
      if (signal?.aborted) return null;
      if (error?.status !== 404) {
        // Network hiccups still allow management; mutations re-read a fresh revision.
        setPhotoWorkspace(null);
        setPhotoManaged(true);
      } else {
        setPhotoWorkspace(null);
        setPhotoManaged(false);
      }
      return null;
    }
  }, [accountId]);

  // Initial mount: only stored group metadata (no online search).
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    setWorking('init');
    loadGroupsState(controller.signal, groupId || initialGroup?.id || (isGroupArtistId(artist?.id) ? artist.id : null))
      .then(() => { if (!controller.signal.aborted) setInitFailed(false); })
      .catch(() => { if (!controller.signal.aborted) { setInitFailed(true); setErrorText(t('无法读取歌手关联，请重试。')); } })
      .finally(() => { if (!controller.signal.aborted) setWorking(null); });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artist?.id, accountId]);

  // Load photo workspace whenever the active entity (single artist vs group) changes.
  useEffect(() => {
    if (!photoTargetId) return undefined;
    const controller = new AbortController();
    setPhotoWorkspace(null);
    setPhotoManaged(null);
    setCandidates(null);
    setPhotoSearched(false);
    setSelectedCandidateId(null);
    void loadPhotoWorkspace(photoTargetId, controller.signal);
    return () => controller.abort();
  }, [photoTargetId, loadPhotoWorkspace]);

  async function act(kind, operation, { conflictReload = true } = {}) {
    const signal = lifetime.current?.signal;
    if (pending.current || !signal || signal.aborted) return false;
    pending.current = true;
    setWorking(kind);
    setErrorText('');
    setNoticeText('');
    try {
      await operation(signal);
      return true;
    } catch (error) {
      if (!signal.aborted) {
        if (error?.status === 409 && conflictReload) {
          try { await loadGroupsState(signal, groupRef.current?.id); } catch { /* keep message */ }
          setErrorText(t('合并信息刚有变动，已同步最新状态，请重试。'));
        } else {
          setErrorText(error?.message && error instanceof Error && !error.status
            ? error.message
            : t(error?.status === 409 ? '写真已被更新，请重试。' : '操作未完成，请重试。'));
        }
      }
      return false;
    } finally {
      pending.current = false;
      if (!signal.aborted) setWorking(null);
    }
  }

  const applyPhotoResult = useCallback((result, id) => {
    if (!result) return;
    const photo = result.photo ?? null;
    const managed = result.managed !== false;
    setPhotoWorkspace({ revision: result.revision, managed, photo, mode: result.mode ?? null });
    setPhotoManaged(managed);
    invalidateArtistCatalog();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('flaretune:catalog-song-updated', { detail: { artistId: id, identityChanged: true } }));
    }
    publishArtistPhotoUpdate(id, photo);
  }, []);

  const freshPhotoWorkspace = async signal => {
    const ws = await instanceRequest(photoBase, { expectedAccountId: accountId, signal });
    setPhotoWorkspace(ws);
    setPhotoManaged(ws?.managed !== false);
    return ws;
  };

  const runAutomatic = () => void act('auto', async signal => {
    const ws = await freshPhotoWorkspace(signal);
    const result = await instanceRequest(`${photoBase}/automatic`, {
      ...auth, method: 'POST', signal, body: { expectedRevision: ws.revision },
    });
    if (signal.aborted) return;
    if (result.outcome === 'no_match') {
      setNoticeText(t('没有找到合适的高清横图，可尝试挂削挑选或上传。'));
      return;
    }
    applyPhotoResult(result, photoTargetId);
    setNoticeText(t('写真已更新。'));
  });

  const searchPhotos = event => {
    event?.preventDefault();
    void act('photo-search', async signal => {
      const keyword = photoQuery.trim();
      const result = await instanceRequest(`${photoBase}/candidates`, {
        ...auth, method: 'POST', signal, body: keyword ? { query: keyword } : {},
      });
      if (signal.aborted) return;
      setCandidates(result.candidates || []);
      setPhotoSearched(true);
    });
  };

  const chooseCandidate = photo => {
    if (!photo?.id) return;
    setSelectedCandidateId(photo.id);
    void act('photo-select', async signal => {
      const ws = await freshPhotoWorkspace(signal);
      const result = await instanceRequest(photoBase, {
        ...auth, method: 'PUT', signal, body: { candidateId: photo.id, expectedRevision: ws.revision },
      });
      if (signal.aborted) return;
      applyPhotoResult(result, photoTargetId);
      setNoticeText(t('写真已更新。'));
    });
  };

  const uploadFile = event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!imageTypes.includes(file.type) || !file.size || file.size > IMAGE_INPUT_LIMIT) {
      setErrorText(t('请选择不超过 5 MiB 的 JPEG、PNG 或 WebP 图片。'));
      return;
    }
    void act('upload', async signal => {
      const image = await decodeUserImage(file);
      let encoded;
      try { encoded = await encodeUserImage(image, { purpose: 'artist-photo' }); }
      finally { image.close(); }
      if (signal.aborted) return;
      const ws = await freshPhotoWorkspace(signal);
      const response = await runtimeFetch(`${getApiBaseUrl()}/api/${photoBase}/upload?expectedRevision=${ws.revision}`, {
        method: 'PUT', body: encoded, credentials: 'same-origin', cache: 'no-store', signal,
        headers: {
          'Content-Type': encoded.type || 'image/webp', 'X-FlareTune-Media-Size': String(encoded.size),
          'X-Requested-With': 'FlareTune', 'X-CSRF-Token': session.csrfToken,
          'X-FlareTune-Expected-Account': accountId,
        },
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || payload?.ok !== true) throw new InstanceApiError(response.status, payload?.error);
      if (signal.aborted) return;
      applyPhotoResult(payload.data, photoTargetId);
      setNoticeText(t('写真已更新。'));
    });
  };

  const runGroupSearch = event => {
    event?.preventDefault();
    const signal = lifetime.current?.signal;
    const keyword = query.trim();
    if (!keyword || !signal || signal.aborted) return;
    const seq = ++groupSearchSeq.current;
    setErrorText('');
    void (async () => {
      try {
        const data = await instanceRequest(`${GROUPS_PATH}/candidates?q=${encodeURIComponent(keyword)}&online=1`, {
          expectedAccountId: accountId, signal,
        });
        if (signal.aborted || seq !== groupSearchSeq.current) return;
        setSearchResult({ candidates: data.candidates || [] });
      } catch {
        if (!signal.aborted && seq === groupSearchSeq.current) setErrorText(t('无法读取歌手关联，请重试。'));
      }
    })();
  };

  const mergeCandidate = item => {
    if (!item?.id || group || isGroupArtistId(artist?.id)) return;
    void act('merge', async signal => {
      const desiredName = name.trim();
      let created;
      const existingGroupId = linksRef.current?.[artist.id];
      try {
        created = existingGroupId
          ? await instanceRequest(`${GROUPS_PATH}/${existingGroupId}/members`, {
            ...auth, method: 'POST', signal,
            body: { expectedRevision: linksRevisionRef.current, artistId: item.id },
          })
          : await instanceRequest(GROUPS_PATH, {
            ...auth, method: 'POST', signal,
            body: { expectedRevision: linksRevisionRef.current, memberIds: [artist.id, item.id] },
          });
      } catch (error) {
        if (error?.status !== 409 || error?.code !== 'ARTIST_ALREADY_LINKED') throw error;
        await loadGroupsState(signal, null, { syncIdentity: false });
        const linkedGroupId = linksRef.current?.[artist.id];
        if (!linkedGroupId) throw error;
        created = await instanceRequest(`${GROUPS_PATH}/${linkedGroupId}/members`, {
          ...auth, method: 'POST', signal,
          body: { expectedRevision: linksRevisionRef.current, artistId: item.id },
        });
      }
      if (signal.aborted) return;
      if (Number.isSafeInteger(created?.revision)) {
        setLinksRevision(created.revision);
        linksRevisionRef.current = created.revision;
      }
      let nextGroup = applyGroupRecord(created?.group, { syncIdentity: false });
      let renameFailed = false;
      if (desiredName && nextGroup && desiredName !== nextGroup.name) {
        let saved = false;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            const renamed = await instanceRequest(`${GROUPS_PATH}/${nextGroup.id}`, {
              ...auth, method: 'PATCH', signal,
              body: { expectedRevision: linksRevisionRef.current, name: desiredName },
            });
            if (signal.aborted) return;
            if (Number.isSafeInteger(renamed?.revision)) {
              setLinksRevision(renamed.revision);
              linksRevisionRef.current = renamed.revision;
            }
            if (renamed?.group) nextGroup = applyGroupRecord(renamed.group, { syncIdentity: false });
            saved = true;
            break;
          } catch (error) {
            if (signal.aborted) return;
            if (error?.status === 409 && attempt === 0) {
              try {
                nextGroup = (await loadGroupsState(signal, nextGroup.id, { syncIdentity: false })) || nextGroup;
                continue;
              } catch { if (signal.aborted) return; }
            }
            break;
          }
        }
        // 合并已成功但改名失败：不静默吞错，保留用户输入的名称供「完成」再次保存。
        if (!saved) {
          renameFailed = true;
          nextGroup = { ...nextGroup, name: desiredName };
          setErrorText(t('歌手已合并，但名称尚未保存。点击完成重试保存。'));
        }
      }
      if (nextGroup) {
        setName(nextGroup.name);
        setAliases(nextGroup.aliases);
      }
      onUpdated?.({ group: nextGroup, justMerged: true, renameFailed });
    });
  };

  function applyGroupResult(data) {
    if (Number.isSafeInteger(data?.revision)) {
      setLinksRevision(data.revision);
      linksRevisionRef.current = data.revision;
    }
    return applyGroupRecord(data?.group);
  }

  const removeStoredGroup = useCallback((removedGroupId, revision) => {
    if (Number.isSafeInteger(revision)) {
      setLinksRevision(revision);
      linksRevisionRef.current = revision;
    }
    const nextGroups = { ...groupsRef.current };
    delete nextGroups[removedGroupId];
    groupsRef.current = nextGroups;
    rebuildLinks(nextGroups);
    setGroup(null);
    groupRef.current = null;
  }, [rebuildLinks]);

  const addMember = item => {
    if (!group || !item?.id) return;
    void act('add-member', async signal => {
      const data = await instanceRequest(`${GROUPS_PATH}/${group.id}/members`, {
        ...auth, method: 'POST', signal,
        body: { expectedRevision: linksRevisionRef.current, artistId: item.id },
      });
      if (signal.aborted) return;
      applyGroupResult(data);
      onUpdated?.({ group: groupRef.current });
    });
  };

  const removeMember = member => {
    if (!group || !member?.id) return;
    void act('remove-member', async signal => {
      const removingGroup = group;
      const remaining = removingGroup.members.filter(item => item.id !== member.id);
      const data = await instanceRequest(`${GROUPS_PATH}/${removingGroup.id}/members/${encodeURIComponent(member.id)}`, {
        ...auth, method: 'DELETE', signal, body: { expectedRevision: linksRevisionRef.current },
      });
      if (signal.aborted) return;
      if (data?.dissolved || !data?.group) {
        removeStoredGroup(removingGroup.id, data?.revision);
        onDissolved?.(remaining);
        return;
      }
      applyGroupResult(data);
      onUpdated?.({ group: groupRef.current });
    });
  };

  const dissolve = () => {
    if (!group) return;
    void act('dissolve', async signal => {
      const dissolvingGroup = group;
      const data = await instanceRequest(`${GROUPS_PATH}/${dissolvingGroup.id}`, {
        ...auth, method: 'DELETE', signal, body: { expectedRevision: linksRevisionRef.current },
      });
      if (signal.aborted) return;
      removeStoredGroup(dissolvingGroup.id, data?.revision);
      onDissolved?.(dissolvingGroup.members);
    });
  };

  const addAlias = raw => {
    const value = (raw ?? aliasDraft).trim();
    if (!value) return;
    if (!aliases.includes(value) && value !== name.trim() && aliases.length < 64) {
      setAliases(previous => [...previous, value]);
    }
    setAliasDraft('');
  };

  const identityDirty = group
    ? (name.trim() !== group.name || !sameList(aliases, group.aliases))
    : Boolean(isAdmin && photoManaged && name.trim() !== (artist?.name || ''));

  // Returns true when safe to close.
  const saveDirtyIdentity = async signal => {
    if (group && !name.trim()) {
      if (!signal.aborted) setErrorText(t('名称不能为空，请输入名称。'));
      return false;
    }
    if (group) {
      if (!identityDirty) return true;
      const bodyBase = { name: name.trim(), aliases };
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const data = await instanceRequest(`${GROUPS_PATH}/${group.id}`, {
            ...auth, method: 'PATCH', signal,
            body: { ...bodyBase, expectedRevision: linksRevisionRef.current },
          });
          applyGroupResult(data);
          onUpdated?.({ group: groupRef.current });
          return true;
        } catch (error) {
          if (error?.status === 409 && attempt === 0) {
            try { await loadGroupsState(signal, group.id, { syncIdentity: false }); continue; }
            catch { /* fall through to error */ }
          }
          if (!signal.aborted) setErrorText(t('名称保存失败，请重试。'));
          return false;
        }
      }
      return false;
    }
    if (isAdmin && photoManaged && name.trim() && name.trim() !== (artist?.name || '')) {
      try {
        const item = await getCatalogEntity('artists', artist.id, signal);
        const target = name.trim();
        if (target !== (item.displayName || item.originalName || item.name)) {
          await updateCatalogEntity('artists', item, { displayName: target });
        }
        onUpdated?.({ group: null, renamed: true });
      } catch {
        if (!signal.aborted) setErrorText(t('名称保存失败，请重试。'));
        return false;
      }
    }
    return true;
  };

  const finish = () => {
    if (working) return;
    const signal = lifetime.current?.signal;
    void (async () => {
      if (!signal || signal.aborted) return;
      setWorking('finish');
      setErrorText('');
      try {
        const ok = await saveDirtyIdentity(signal);
        if (ok && !signal.aborted) onClose();
      } finally {
        if (!signal.aborted) setWorking(null);
      }
    })();
  };

  const groupMembers = group?.members || [];
  const memberIds = new Set(groupMembers.map(member => member.id));
  const candidatesForMerge = useMemo(() => {
    const rows = searchResult?.candidates || [];
    const seen = new Set();
    return rows.filter(item => {
      if (!item?.id || isGroupArtistId(item.id) || seen.has(item.id)) return false;
      seen.add(item.id);
      if (item.groupId) return false;
      if (group) return !memberIds.has(item.id);
      return item.id !== artist?.id;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchResult, group, links, artist?.id]);

  const previewPhoto = photoWorkspace?.photo || null;
  const previewSrc = previewPhoto?.url
    || group?.coverUrl
    || artist?.coverUrl
    || '';
  const previewCaption = previewPhoto
    ? `${photoSourceText(previewPhoto)}${!previewPhoto.temporary && previewPhoto.url?.includes('/media/artist-photos/') ? ` · ${t('已固定 R2')}` : ''}`
    : (photoManaged === false ? t('现场挂削写真 · 未入库不固定') : (previewSrc ? t('当前展示封面 · 尚未固定写真') : t('暂无写真')));

  const busy = Boolean(working);
  const linkBusy = Boolean(working) || linksRevision === null;

  return <SettingsEditDialog
    title={t('歌手管理')}
    size="large"
    busy={Boolean(working)}
    onClose={onClose}
    message={errorText || undefined}
    messageTone="error"
  >
    <div className="space-y-6">
      {initFailed && <div className="flex items-center gap-3 text-xs text-[var(--muted)]">
        <span>{t('歌手关联读取失败')}</span>
        <button type="button" className="text-[var(--ink)] underline-offset-4 hover:underline" onClick={() => {
          const signal = lifetime.current?.signal;
          if (!signal) return;
          void loadGroupsState(signal, groupId).then(() => setInitFailed(false)).catch(() => {});
        }}>{t('重试')}</button>
      </div>}

      {/* 1. 名称 / 别名 */}
      <section>
        <h3 className="text-xs font-medium text-[var(--muted)]">{t('名称')}</h3>
        <input
          className="settings-field mt-2 w-full text-sm"
          maxLength={256}
          value={name}
          aria-label={t('名称')}
          disabled={group ? linkBusy : !(isAdmin && photoManaged) || linkBusy}
          onChange={event => setName(event.target.value)}
        />
        {group && <>
          <h3 className="mt-4 text-xs font-medium text-[var(--muted)]">{t('别名')}</h3>
          {aliases.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">
            {aliases.map(alias => <span key={alias} className="inline-flex items-center gap-1 rounded-full bg-[var(--surface)] px-2.5 py-1 text-xs text-[var(--ink)]">
              <span>{alias}</span>
              <button type="button" aria-label={alias} className="text-[var(--muted)] hover:text-[var(--ink)] disabled:opacity-40"
                disabled={linkBusy} onClick={() => setAliases(previous => previous.filter(item => item !== alias))}>×</button>
            </span>)}
          </div>}
          <input
            className="settings-field mt-2 w-full text-xs"
            maxLength={128}
            value={aliasDraft}
            placeholder={t('输入别名后回车添加')}
            aria-label={t('添加别名')}
            disabled={linkBusy}
            onChange={event => setAliasDraft(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter') { event.preventDefault(); addAlias(); }
            }}
            onBlur={() => { if (aliasDraft.trim()) addAlias(); }}
          />
        </>}
      </section>

      {/* 2. 写真 */}
      <section className="border-t border-[var(--line)] pt-5">
        <h3 className="text-xs font-medium text-[var(--muted)]">{t('写真')}</h3>
        <div className="mt-3 flex items-start gap-4">
          <div className="aspect-video w-40 shrink-0 overflow-hidden rounded-lg bg-[var(--surface)] sm:w-48">
            {previewSrc ? (
              <PrivateCoverImage alt={t('写真')} src={previewSrc} fallback={previewSrc}
                className="h-full w-full object-cover" />
            ) : null}
          </div>
          <div className="min-w-0 flex-1 pt-0.5">
            <p className="text-xs text-[var(--muted)]">{previewCaption}</p>
            {previewPhoto && <ArtistPhotoCredit photo={previewPhoto} className="mt-1 block break-words text-xs text-[var(--muted)]" />}
            {photoManaged === true ? (
              <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
                <button type="button" className="font-medium text-[var(--ink)] hover:text-[var(--accent)] disabled:opacity-40"
                  disabled={busy} onClick={runAutomatic}>
                  {t(working === 'auto' ? '正在匹配…' : '自动匹配')}
                </button>
                <button type="button" className="font-medium text-[var(--ink)] hover:text-[var(--accent)] disabled:opacity-40"
                  disabled={busy} onClick={() => setPickerOpen(open => !open)}>
                  {t('挂削挑选')}
                </button>
                <button type="button" className="font-medium text-[var(--ink)] hover:text-[var(--accent)] disabled:opacity-40"
                  disabled={busy} onClick={() => fileInputRef.current?.click()}>
                  {t(working === 'upload' ? '正在上传…' : '上传图片')}
                </button>
              </div>
            ) : photoManaged === false ? (
              <p className="mt-2 text-xs leading-relaxed text-[var(--muted)]">{t('临时歌手仅现场展示写真；入库或合并后即可固定保存。')}</p>
            ) : null}
            {working && working !== 'finish' && working !== 'photo-search' && working !== 'init' && (
              <p role="status" className="mt-2 inline-flex items-center gap-1.5 text-xs text-[var(--muted)]">
                <Loader2 size={12} className="animate-spin" aria-hidden="true" />{t('正在处理…')}
              </p>
            )}
            {noticeText && !working && <p role="status" className="mt-2 text-xs text-[var(--muted)]">{noticeText}</p>}
          </div>
        </div>
        <input ref={fileInputRef} type="file" accept={imageTypes.join(',')} className="hidden" onChange={uploadFile} />

        {pickerOpen && photoManaged === true && <div className="mt-4">
          <form onSubmit={searchPhotos} className="flex items-center gap-3">
            <input
              className="settings-field min-w-0 flex-1 text-xs"
              maxLength={100}
              value={photoQuery}
              placeholder={artist?.name || t('写真关键词')}
              aria-label={t('写真关键词')}
              onChange={event => setPhotoQuery(event.target.value)}
            />
            <button type="submit" disabled={Boolean(working)}
              className="shrink-0 text-xs font-medium text-[var(--ink)] hover:text-[var(--accent)] disabled:opacity-40">
              {t(working === 'photo-search' ? '查找中…' : '搜索')}
            </button>
          </form>
          {!photoSearched && working !== 'photo-search' && (
            <p className="mt-2 text-xs text-[var(--muted)]">{t('输入关键词回车查找写真')}</p>
          )}
          {photoSearched && candidates?.length === 0 && working !== 'photo-search' && (
            <p role="status" className="mt-2 text-xs text-[var(--muted)]">{t('没有找到可用的写真。')}</p>
          )}
          {!!candidates?.length && <>
            <div className="mt-3 grid grid-cols-3 gap-2.5" role="group" aria-label={t('候选照片')}>
              {candidates.map(photo => (
                <button key={photo.id} type="button" disabled={busy} onClick={() => chooseCandidate(photo)}
                  title={photo.description || photo.entityName || name}
                  className={`aspect-video w-full overflow-hidden rounded-md bg-[var(--surface)] transition-opacity disabled:opacity-60 ${selectedCandidateId === photo.id ? 'ring-2 ring-[var(--accent)]' : 'hover:opacity-85'}`}>
                  <img alt="" src={photo.url} referrerPolicy="no-referrer" loading="lazy" className="h-full w-full object-cover" />
                </button>
              ))}
            </div>
            <p className="mt-2 text-xs text-[var(--muted)]">{t('点击缩略图立即设为当前写真')}</p>
          </>}
        </div>}
      </section>

      {/* 3. 合并来源 / 来源 */}
      <section className="border-t border-[var(--line)] pt-5">
        <h3 className="text-xs font-medium text-[var(--muted)]">{t(group ? '来源' : '合并来源')}</h3>
        {group ? <>
          <div className="mt-1 divide-y divide-[var(--line)]">
            {groupMembers.map(member => renderArtistLine(member,
              <button type="button" className="shrink-0 text-xs text-[var(--muted)] hover:text-[var(--danger)] disabled:opacity-40"
                disabled={linkBusy} onClick={() => removeMember(member)}>{t('移出')}</button>
            ))}
          </div>
          <form onSubmit={runGroupSearch} className="mt-3 flex items-center gap-3">
            <input
              className="settings-field min-w-0 flex-1 text-xs"
              maxLength={256}
              value={query}
              placeholder={t('搜索要加入的歌手（回车搜索）')}
              aria-label={t('搜索要加入的歌手')}
              onChange={event => setQuery(event.target.value)}
            />
            <button type="submit" disabled={linkBusy || !query.trim()}
              className="shrink-0 text-xs font-medium text-[var(--ink)] hover:text-[var(--accent)] disabled:opacity-40">{t('搜索')}</button>
          </form>
        </> : <>
          <p className="mt-1.5 text-xs text-[var(--muted)]">{t('合并同名或别名的其他来源，统一展示歌曲、名称与写真。')}</p>
          <form onSubmit={runGroupSearch} className="mt-3 flex items-center gap-3">
            <input
              className="settings-field min-w-0 flex-1 text-xs"
              maxLength={256}
              value={query}
              placeholder={t('搜索其他来源的歌手（回车搜索）')}
              aria-label={t('搜索其他来源的歌手')}
              onChange={event => setQuery(event.target.value)}
            />
            <button type="submit" disabled={linkBusy || !query.trim()}
              className="shrink-0 text-xs font-medium text-[var(--ink)] hover:text-[var(--accent)] disabled:opacity-40">{t('搜索')}</button>
          </form>
        </>}

        {searchResult && <div className="mt-2">
          {candidatesForMerge.length === 0
            ? <p role="status" className="py-2 text-xs text-[var(--muted)]">{t('没有可合并的结果，请换个名称试试。')}</p>
            : <div className="max-h-56 divide-y divide-[var(--line)] overflow-y-auto">
                {candidatesForMerge.map(item => renderArtistLine(item,
                  <button type="button" className="shrink-0 text-xs font-medium text-[var(--accent)] hover:underline disabled:opacity-40"
                    disabled={linkBusy} onClick={() => (group ? addMember(item) : mergeCandidate(item))}>
                    {t(group ? '加入' : '合并')}
                  </button>
                ))}
              </div>}
        </div>}
      </section>

      <SettingsActions className="settings-actions--footer">
        {group && (confirmDissolve ? (
          <span className="mr-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--danger)]">
            <span>{t('确认解散当前合并？')}</span>
            <button type="button" className="font-medium underline underline-offset-4 disabled:opacity-40"
              disabled={linkBusy} onClick={dissolve}>{t('确认解散')}</button>
            <button type="button" className="text-[var(--muted)] hover:text-[var(--ink)]"
              onClick={() => setConfirmDissolve(false)}>{t('取消')}</button>
          </span>
        ) : (
          <button type="button" className="settings-actions__start text-xs text-[var(--danger)] hover:underline disabled:opacity-40"
            disabled={linkBusy} onClick={() => setConfirmDissolve(true)}>{t('解散合并')}</button>
        ))}
        <SettingsButton variant="primary" onClick={finish} disabled={Boolean(working)}>
          {t(working === 'finish' ? '正在保存…' : '完成')}
        </SettingsButton>
      </SettingsActions>
    </div>
  </SettingsEditDialog>;
}
