import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../i18n/index.js';
import { instanceRequest, InstanceApiError } from '../instance/api.js';
import { apiRequest } from '../services/apiRequest.js';
import { getApiBaseUrl } from '../services/apiBase.js';
import { decodeUserImage, encodeUserImage, IMAGE_INPUT_LIMIT } from '../services/imageProcessing.js';
import { getCatalogEntity, updateCatalogEntity } from '../services/catalogAdminApi.js';
import { publishArtistPhotoUpdate } from '../utils/artistPhotoEvents.js';
import { invalidateArtistCatalog } from '../hooks/useCatalogPage.js';
import { isGroupArtistId } from '../utils/musicSource.js';
import SettingsEditDialog from './SettingsEditDialog.jsx';
import { SettingsActions, SettingsButton } from './SettingsControls.jsx';
import ArtistIdentityPanel from './artist-manage/ArtistIdentityPanel.jsx';
import ArtistPhotoPanel from './artist-manage/ArtistPhotoPanel.jsx';
import ArtistPhotoPickerPanel from './artist-manage/ArtistPhotoPickerPanel.jsx';
import ArtistMergePanel from './artist-manage/ArtistMergePanel.jsx';
import './artist-manage/artist-manage-picker.css';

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
  if (photo.source === 'upload') return t('上传的图片');
  if (photo.source === 'kugou') return t('酷狗写真');
  if (photo.source === 'commons') return t('网络写真');
  if (photo.source === 'local_album') return t('专辑封面');
  return t('刮削写真');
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
  const [previewCandidate, setPreviewCandidate] = useState(null);

  const [query, setQuery] = useState(() => artist?.name || '');
  const [searchResult, setSearchResult] = useState(null);
  const [groupSearching, setGroupSearching] = useState(false);
  const [confirmDissolve, setConfirmDissolve] = useState(false);
  const [isCompactViewport, setIsCompactViewport] = useState(() => (
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 639px)').matches
      : false
  ));
  const [activeTab, setActiveTab] = useState('identity');
  const [tabDirection, setTabDirection] = useState('forward');
  const [working, setWorking] = useState('init');

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(max-width: 639px)');
    const update = event => setIsCompactViewport(event.matches);
    setIsCompactViewport(mq.matches);
    mq.addEventListener?.('change', update);
    return () => mq.removeEventListener?.('change', update);
  }, []);

  const TAB_ORDER = ['identity', 'photo', 'members'];
  const switchMobileTab = (next) => {
    if (next === activeTab) return;
    setTabDirection(TAB_ORDER.indexOf(next) > TAB_ORDER.indexOf(activeTab) ? 'forward' : 'backward');
    setActiveTab(next);
  };
  const [errorText, setErrorText] = useState('');
  const [noticeText, setNoticeText] = useState('');
  const [initFailed, setInitFailed] = useState(false);

  const lifetime = useRef(null);
  const initialPreferredGroupIdRef = useRef(groupId || initialGroup?.id || (isGroupArtistId(artist?.id) ? artist.id : null));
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
  const auth = { expectedAccountId: accountId };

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
  // Keyed on accountId only so redirecting an outer route from member id to art_grp_*
  // after merge never aborts in-flight dialog operations or resets unsaved edits.
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    setWorking('init');
    loadGroupsState(controller.signal, initialPreferredGroupIdRef.current)
      .then(() => { if (!controller.signal.aborted) setInitFailed(false); })
      .catch(() => { if (!controller.signal.aborted) { setInitFailed(true); setErrorText(t('无法读取歌手关联，请重试。')); } })
      .finally(() => { if (!controller.signal.aborted) setWorking(null); });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId]);

  const retryInit = () => {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || pending.current) return;
    pending.current = true;
    setWorking('init');
    setErrorText('');
    void loadGroupsState(signal, groupRef.current?.id || initialPreferredGroupIdRef.current)
      .then(() => { if (!signal.aborted) setInitFailed(false); })
      .catch(() => { if (!signal.aborted) { setInitFailed(true); setErrorText(t('无法读取歌手关联，请重试。')); } })
      .finally(() => {
        pending.current = false;
        if (!signal.aborted) setWorking(null);
      });
  };

  // Load photo workspace whenever the active entity (single artist vs group) changes.
  useEffect(() => {
    if (!photoTargetId) return undefined;
    const controller = new AbortController();
    setPhotoWorkspace(null);
    setPhotoManaged(null);
    setCandidates(null);
    setPhotoSearched(false);
    setSelectedCandidateId(null);
    setPreviewCandidate(null);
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
        } else if (error?.status === 409) {
          try { await loadPhotoWorkspace(photoTargetId, signal); } catch { /* keep message */ }
          setErrorText(t('写真已被更新，请重试。'));
        } else {
          setErrorText(error?.message && error instanceof Error && !error.status
            ? error.message
            : t('操作未完成，请重试。'));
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

  const closePicker = () => {
    setPreviewCandidate(null);
    setSelectedCandidateId(null);
    setPickerOpen(false);
  };

  const togglePicker = () => {
    if (pickerOpen) {
      closePicker();
      return;
    }
    setPreviewCandidate(null);
    setSelectedCandidateId(null);
    setPickerOpen(true);
  };

  const runAutomatic = () => void act('auto', async signal => {
    const ws = await freshPhotoWorkspace(signal);
    const result = await instanceRequest(`${photoBase}/automatic`, {
      ...auth, method: 'POST', signal, body: { expectedRevision: ws.revision },
    });
    if (signal.aborted) return;
    if (result.outcome === 'no_match') {
      setNoticeText(t('没有找到合适的高清横图，可尝试刮削挑选或上传。'));
      return;
    }
    if (result.outcome === 'unchanged') {
      setPhotoWorkspace({ revision: result.revision, managed: result.managed !== false, photo: result.photo ?? null, mode: result.mode ?? null });
      setPhotoManaged(result.managed !== false);
      setNoticeText(t('当前写真已是最新。'));
      return;
    }
    setPreviewCandidate(null);
    setSelectedCandidateId(null);
    applyPhotoResult(result, photoTargetId);
    setNoticeText(t('写真已更新。'));
  }, { conflictReload: false });

  const searchPhotos = event => {
    event?.preventDefault();
    void act('photo-search', async signal => {
      const keyword = photoQuery.trim();
      const result = await instanceRequest(`${photoBase}/candidates`, {
        ...auth, method: 'POST', signal, body: keyword ? { query: keyword } : {},
      });
      if (signal.aborted) return;
      setCandidates(result.candidates || []);
      setPreviewCandidate(null);
      setSelectedCandidateId(null);
      setPhotoSearched(true);
    }, { conflictReload: false });
  };

  const selectCandidate = photo => {
    if (!photo?.url && !photo?.id) return;
    setSelectedCandidateId(photo.id || photo.url);
    setPreviewCandidate(photo);
  };

  const applySelectedCandidate = () => {
    const photo = previewCandidate;
    if (!photo?.url && !photo?.id) return;
    void act('photo-select', async signal => {
      const ws = await freshPhotoWorkspace(signal);
      const result = await instanceRequest(photoBase, {
        ...auth, method: 'PUT', signal, body: { candidate: photo, expectedRevision: ws.revision },
      });
      if (signal.aborted) return;
      applyPhotoResult(result, photoTargetId);
      setPreviewCandidate(null);
      setSelectedCandidateId(null);
      setPickerOpen(false);
      setNoticeText(t('写真已更新。'));
    }, { conflictReload: false });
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
      const { response, payload } = await apiRequest(`${photoBase}/upload?expectedRevision=${ws.revision}`, {
        base: getApiBaseUrl(),
        method: 'PUT',
        expectedAccountId: accountId,
        rawBody: encoded,
        signal,
        headers: {
          'Content-Type': encoded.type || 'image/webp',
          'X-FlareTune-Media-Size': String(encoded.size),
        },
      });
      if (!response.ok || payload?.ok !== true) throw new InstanceApiError(response.status, payload?.error);
      if (signal.aborted) return;
      setPreviewCandidate(null);
      setSelectedCandidateId(null);
      applyPhotoResult(payload.data, photoTargetId);
      setNoticeText(t('写真已更新。'));
    }, { conflictReload: false });
  };

  const runGroupSearch = event => {
    event?.preventDefault();
    const signal = lifetime.current?.signal;
    const keyword = query.trim();
    if (!keyword || !signal || signal.aborted) return;
    const seq = ++groupSearchSeq.current;
    setErrorText('');
    setGroupSearching(true);
    void (async () => {
      try {
        const data = await instanceRequest(`${GROUPS_PATH}/candidates?q=${encodeURIComponent(keyword)}&online=1`, {
          expectedAccountId: accountId, signal,
        });
        if (signal.aborted || seq !== groupSearchSeq.current) return;
        setSearchResult({ candidates: data.candidates || [] });
      } catch {
        if (!signal.aborted && seq === groupSearchSeq.current) setErrorText(t('无法读取歌手关联，请重试。'));
      } finally {
        if (!signal.aborted && seq === groupSearchSeq.current) setGroupSearching(false);
      }
    })();
  };

  const mergeCandidate = item => {
    if (!item?.id || group || isGroupArtistId(artist?.id)) return;
    const memberIds = [...new Set([artist?.id, item.id].filter(Boolean))];
    const existingGroupId = linksRef.current?.[artist?.id];
    if (!existingGroupId && memberIds.length < 2) return;
    void act('merge', async signal => {
      const desiredName = name.trim();
      const customName = desiredName && desiredName !== (artist?.name || '').trim() ? desiredName : undefined;
      let created;
      try {
        created = existingGroupId
          ? await instanceRequest(`${GROUPS_PATH}/${existingGroupId}/members`, {
            ...auth, method: 'POST', signal,
            body: { expectedRevision: linksRevisionRef.current, artistId: item.id },
          })
          : await instanceRequest(GROUPS_PATH, {
            ...auth, method: 'POST', signal,
            body: { expectedRevision: linksRevisionRef.current, memberIds, ...(customName ? { name: customName } : {}) },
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
        onDissolved?.(remaining.length ? remaining : [member]);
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

  // Returns true when safe to close.
  const saveDirtyIdentity = async (signal, effectiveAliases = aliases) => {
    if (group && !name.trim()) {
      if (!signal.aborted) setErrorText(t('名称不能为空，请输入名称。'));
      return false;
    }
    if (group) {
      const dedupedAliases = [...new Set(effectiveAliases.map(item => String(item || '').trim()).filter(item => item && item !== name.trim()))].slice(0, 64);
      const dirty = name.trim() !== group.name || !sameList(dedupedAliases, group.aliases);
      if (!dirty) return true;
      const bodyBase = { name: name.trim(), aliases: dedupedAliases };
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const data = await instanceRequest(`${GROUPS_PATH}/${group.id}`, {
            ...auth, method: 'PATCH', signal,
            body: { ...bodyBase, expectedRevision: linksRevisionRef.current },
          });
          const savedGroup = applyGroupResult(data);
          if (savedGroup) setAliases([...new Set(savedGroup.aliases)]);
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
    if (pending.current || working) return;
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted) return;
    let nextAliases = aliases;
    const pendingAlias = aliasDraft.trim();
    if (group && pendingAlias) {
      const deduped = [...new Set(aliases.map(item => String(item || '').trim()).filter(Boolean))];
      nextAliases = !deduped.includes(pendingAlias) && pendingAlias !== name.trim() && deduped.length < 64
        ? [...deduped, pendingAlias]
        : deduped;
      setAliases(nextAliases);
      setAliasDraft('');
    }
    pending.current = true;
    void (async () => {
      setWorking('finish');
      setErrorText('');
      try {
        const ok = await saveDirtyIdentity(signal, nextAliases);
        if (ok && !signal.aborted) onClose();
      } finally {
        pending.current = false;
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
      if (links[item.id]) return false;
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
    ? `${photoSourceText(previewPhoto)}${previewPhoto.url?.includes('/media/artist-photos/') ? ` · ${t('已固定 R2')}` : ''}`
    : (photoManaged === false ? t('未入库 · 暂不可固定写真') : (previewSrc ? t('当前展示封面 · 尚未固定写真') : t('暂无写真')));

  const busy = Boolean(working);
  const linkBusy = Boolean(working) || linksRevision === null;

  const identityPanel = (
    <ArtistIdentityPanel
      group={group}
      isAdmin={isAdmin}
      photoManaged={photoManaged}
      linkBusy={linkBusy}
      name={name}
      setName={setName}
      aliases={aliases}
      setAliases={setAliases}
      aliasDraft={aliasDraft}
      setAliasDraft={setAliasDraft}
      addAlias={addAlias}
    />
  );

  const photoPanel = (
    <ArtistPhotoPanel
      artistName={artist?.name}
      name={name}
      previewSrc={previewSrc}
      previewPhoto={previewPhoto}
      previewCaption={previewCaption}
      previewCandidate={previewCandidate}
      photoManaged={photoManaged}
      busy={busy}
      working={working}
      noticeText={noticeText}
      pickerOpen={pickerOpen}
      togglePicker={togglePicker}
      closePicker={closePicker}
      fileInputRef={fileInputRef}
      imageTypes={imageTypes}
      runAutomatic={runAutomatic}
      uploadFile={uploadFile}
      photoQuery={photoQuery}
      setPhotoQuery={setPhotoQuery}
      searchPhotos={searchPhotos}
      photoSearched={photoSearched}
      candidates={candidates}
      selectedCandidateId={selectedCandidateId}
      selectCandidate={selectCandidate}
      applySelectedCandidate={applySelectedCandidate}
      renderInlinePicker={isCompactViewport}
    />
  );

  const photoPickerPanel = (
    <ArtistPhotoPickerPanel
      artistName={artist?.name}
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
    />
  );

  const mergePanel = (
    <ArtistMergePanel
      group={group}
      groupMembers={groupMembers}
      linkBusy={linkBusy}
      query={query}
      setQuery={setQuery}
      groupSearching={groupSearching}
      runGroupSearch={runGroupSearch}
      searchResult={searchResult}
      candidatesForMerge={candidatesForMerge}
      addMember={addMember}
      removeMember={removeMember}
      mergeCandidate={mergeCandidate}
    />
  );

  return <SettingsEditDialog
    title={t('歌手管理')}
    size="wide"
    busy={Boolean(working)}
    onClose={onClose}
    message={errorText || undefined}
    messageTone="error"
  >
    <div className="space-y-5">
      {initFailed && <div className="flex items-center gap-3 text-xs text-[var(--muted)]">
        <span>{t('歌手关联读取失败')}</span>
        <button type="button" className="text-[var(--ink)] underline-offset-4 hover:underline disabled:opacity-40"
          disabled={Boolean(working)} onClick={retryInit}>{t('重试')}</button>
      </div>}

      {isCompactViewport ? (
        <div>
          <div
            className="artist-manage__tabs"
            role="tablist"
            style={{ '--tab-index': Math.max(0, TAB_ORDER.indexOf(activeTab)) }}
          >
            <span className="artist-manage__tab-indicator" aria-hidden="true" />
            <button type="button" role="tab" aria-selected={activeTab === 'identity'}
              className={`artist-manage__tab ${activeTab === 'identity' ? 'is-active' : ''}`}
              onClick={() => switchMobileTab('identity')}>{t('名称')}</button>
            <button type="button" role="tab" aria-selected={activeTab === 'photo'}
              className={`artist-manage__tab ${activeTab === 'photo' ? 'is-active' : ''}`}
              onClick={() => switchMobileTab('photo')}>{t('写真')}</button>
            <button type="button" role="tab" aria-selected={activeTab === 'members'}
              className={`artist-manage__tab ${activeTab === 'members' ? 'is-active' : ''}`}
              onClick={() => switchMobileTab('members')}>
              {group ? `${t('来源')} (${groupMembers.length})` : t('来源')}
            </button>
          </div>
          <div key={activeTab} className="artist-manage__tab-panel" data-dir={tabDirection}>
            {activeTab === 'identity' ? identityPanel : activeTab === 'photo' ? photoPanel : mergePanel}
          </div>
        </div>
      ) : (
        <div className="artist-manage__split">
          <div className="artist-manage__col">
            {photoPanel}
            {identityPanel}
          </div>
          <div className="artist-manage__col artist-manage__col--right">
            {pickerOpen && photoManaged === true ? photoPickerPanel : mergePanel}
          </div>
        </div>
      )}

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
