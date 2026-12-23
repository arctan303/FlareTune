import React, { useEffect, useRef, useState } from 'react';
import { Ellipsis, Loader2 } from 'lucide-react';
import { t } from '../i18n/index.js';
import { instanceRequest } from '../instance/api.js';
import { libraryItemKey, personalLibraryStore, usePersonalLibrary } from '../personalLibrary.js';
import { showToast } from '../store/useUIStore.js';
import { handlePlayerMenuKeyDown } from '../utils/playerMenuKeyboard.js';
import ArtistLinkDialog from './ArtistLinkDialog.jsx';
import ArtistPhotoSettings from './ArtistPhotoSettings.jsx';
import ArtistGroupDialog from './ArtistGroupDialog.jsx';
import { isGroupArtistId } from '../utils/musicSource.js';
import { CatalogEntityDialog } from './CatalogEntityDialog.jsx';
import FloatingTrackMenu from './catalog/FloatingTrackMenu.jsx';

export default function ArtistPhotoMenu({
  artist,
  session,
  onSaved,
  onHero,
  libraryRef = null,
  canManagePhotos = true,
  onArtistLinksSaved,
  onGroupSaved,
  onGroupDissolved,
  linkArtist = artist,
  group = null,
  artistAliases = [],
  extraItems = [],
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [linksOpen, setLinksOpen] = useState(false);
  const [identityOpen, setIdentityOpen] = useState(false);
  const [groupOpen, setGroupOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const trigger = useRef(null);
  const request = useRef(null);
  const pendingLibrary = useRef(false);
  const accountId = session?.user?.accountId;
  const hasLibraryItem = Boolean(libraryRef && accountId);
  const library = usePersonalLibrary(hasLibraryItem ? accountId : null);
  const label = t('更多操作');
  const isSaved = Boolean(hasLibraryItem && library.data?.items.some(item => libraryItemKey(item) === libraryItemKey(libraryRef)));

  useEffect(() => () => request.current?.abort(), []);

  const closeMenu = (restoreFocus = true) => {
    setMenuOpen(false);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  };

  async function changeLibrary() {
    if (!hasLibraryItem || pendingLibrary.current) return;
    if (!library.data) {
      if (library.status === 'error') await library.refresh().catch(() => {});
      return;
    }
    closeMenu();
    pendingLibrary.current = true;
    setRunning(true);
    try {
      await library.save({ action: isSaved ? 'remove' : 'add', item: libraryRef }, session);
      showToast(t(isSaved ? '已从资料库移除' : '已加入资料库'));
    } catch (error) {
      if (personalLibraryStore.getState().subject === accountId && error?.name !== 'AbortError') {
        showToast(t('操作未完成，请重试。'));
        void library.refresh().catch(() => {});
      }
    } finally {
      pendingLibrary.current = false;
      setRunning(false);
    }
  }

  async function runAutomatic() {
    closeMenu();
    if (request.current || !canManagePhotos || !artist?.id) return;
    const controller = new AbortController();
    request.current = controller;
    setRunning(true);
    const path = `artists/${encodeURIComponent(artist.id)}/photos`;
    const options = { signal: controller.signal, expectedAccountId: session.user.accountId };
    try {
      const current = await instanceRequest(path, options);
      const result = await instanceRequest(`${path}/automatic`, {
        ...options,
        csrfToken: session.csrfToken,
        method: 'POST',
        body: { expectedRevision: current.revision },
      });
      if (controller.signal.aborted) return;
      if (result.outcome === 'no_match') showToast('没有找到合适的高清横图。');
      else {
        onSaved?.(result);
        showToast(result.outcome === 'updated' ? '写真已更新。' : '当前写真已是自动选择的结果。');
      }
    } catch (error) {
      if (!controller.signal.aborted) showToast(error.status === 409 ? '写真已被更新，请重试。' : '操作未完成，请重试。');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setRunning(false);
    }
  }

  const visibleExtras = Array.isArray(extraItems) ? extraItems.filter(Boolean) : [];
  const isAdmin = session?.user?.role === 'admin' && !session?.mustChangePassword;
  const editArtistId = linkArtist?.canonicalArtistId || linkArtist?.id;
  const isGroup = isGroupArtistId(linkArtist?.id) || Boolean(group);
  const hasPhotoItems = Boolean(canManagePhotos && artist?.id && accountId);
  const hasArtistLinks = Boolean(onArtistLinksSaved && linkArtist?.id && accountId);
  const hasGroupManage = Boolean(onArtistLinksSaved && isGroup && accountId);
  const hasEditDisplayName = Boolean(isAdmin && onArtistLinksSaved && editArtistId && accountId && !isGroup);
  if (!visibleExtras.length && !hasPhotoItems && !hasLibraryItem && !hasArtistLinks && !hasEditDisplayName && !hasGroupManage) return null;

  return <>
    <button ref={trigger} type="button" title={label} aria-label={label} aria-haspopup="menu"
      aria-expanded={menuOpen} aria-disabled={running || undefined} aria-busy={running || undefined}
      onClick={() => { if (!running) setMenuOpen(open => !open); }}
      onKeyDown={event => {
        if (!running && event.key === 'ArrowDown') { event.preventDefault(); setMenuOpen(true); }
      }}
      className={`pointer-events-auto inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-current ${onHero ? 'text-white/90 hover:text-white drop-shadow-md' : 'text-[var(--muted)] hover:text-[var(--ink)]'}`}>
      {running ? <Loader2 size={20} className="animate-spin" aria-hidden="true" /> : <Ellipsis size={20} className="rotate-90" aria-hidden="true" />}
    </button>
    {menuOpen && <FloatingTrackMenu anchorRef={trigger} label={label} onDismiss={() => closeMenu()} autoFocusFirstItem
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeMenu(); }
        else handlePlayerMenuKeyDown(event, event.currentTarget);
      }} onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) closeMenu(false);
      }}>
      {hasLibraryItem && <button type="button" role="menuitem" className="track-row__menu-item"
        aria-disabled={(!library.data && library.status !== 'error') || undefined} onClick={changeLibrary}>
        {t(library.data ? (isSaved ? '从资料库移除' : '加入资料库')
          : library.status === 'error' ? '重试加载资料库' : '正在加载资料库…')}
      </button>}
      {visibleExtras.length > 0 && visibleExtras.map(item => {
        const Icon = item.icon;
        return <button key={item.key} type="button" role="menuitem" disabled={item.disabled}
          className={`track-row__menu-item ${item.danger ? 'text-[var(--danger)]' : ''}`}
          onClick={event => { event.stopPropagation(); closeMenu(false); item.onClick?.(event); }}>
          {Icon && <Icon size={16} aria-hidden="true" />}
          <span>{item.label}</span>
        </button>;
      })}
      {hasPhotoItems && visibleExtras.length > 0 && <div role="separator" className="my-1 border-t border-[var(--line)]" />}
      {hasPhotoItems && <button type="button" role="menuitem" className="track-row__menu-item" onClick={runAutomatic}>
        {t(visibleExtras.length ? '自动获取写真' : '自动')}</button>}
      {hasPhotoItems && <button type="button" role="menuitem" className="track-row__menu-item" onClick={() => { closeMenu(); setManualOpen(true); }}>
        {t(visibleExtras.length ? '手动替换写真' : '手动替换')}</button>}
      {hasArtistLinks && <button type="button" role="menuitem" className="track-row__menu-item" onClick={() => { closeMenu(); setLinksOpen(true); }}>
        {t('合并同一歌手')}</button>}
      {hasGroupManage && <button type="button" role="menuitem" className="track-row__menu-item" onClick={() => { closeMenu(); setGroupOpen(true); }}>
        {t('管理总歌手')}</button>}
      {hasEditDisplayName && <button type="button" role="menuitem" className="track-row__menu-item" onClick={() => { closeMenu(); setIdentityOpen(true); }}>
        {t('修改歌手展示名')}</button>}
    </FloatingTrackMenu>}
    {manualOpen && hasPhotoItems && <ArtistPhotoSettings artist={artist} session={session} onClose={() => setManualOpen(false)}
      onSaved={value => { onSaved?.(value); setManualOpen(false); }} />}
    {linksOpen && hasArtistLinks && <ArtistLinkDialog artist={linkArtist} aliases={artistAliases} session={session}
      onClose={() => setLinksOpen(false)} onSaved={detached => {
        setLinksOpen(false);
        onArtistLinksSaved();
        showToast(t(detached ? '已移出合并。' : '歌手已合并。'));
      }} />}
    {identityOpen && hasEditDisplayName && <CatalogEntityDialog kind="artists" id={editArtistId}
      onClose={() => setIdentityOpen(false)} onSaved={() => {
        setIdentityOpen(false);
        onArtistLinksSaved();
        showToast(t('歌手展示名已更新。'));
      }} />}
    {groupOpen && hasGroupManage && <ArtistGroupDialog groupId={linkArtist?.id} group={group} session={session}
      onClose={() => setGroupOpen(false)}
      onSaved={updated => onGroupSaved?.(updated)}
      onDissolved={members => {
        setGroupOpen(false);
        onGroupDissolved?.(members);
      }} />}
  </>;
}
