import React, { useRef, useState } from 'react';
import { BookmarkMinus, BookmarkPlus, Ellipsis, Loader2, RotateCw, UserCog } from 'lucide-react';
import { t } from '../i18n/index.js';
import { libraryItemKey, personalLibraryStore, usePersonalLibrary } from '../personalLibrary.js';
import { showToast } from '../store/useUIStore.js';
import { handlePlayerMenuKeyDown } from '../utils/playerMenuKeyboard.js';
import ArtistManageDialog from './ArtistManageDialog.jsx';
import { isGroupArtistId } from '../utils/musicSource.js';
import FloatingTrackMenu from './catalog/FloatingTrackMenu.jsx';

export default function ArtistMoreMenu({
  artist,
  session,
  libraryRef = null,
  linkArtist = artist,
  group = null,
  groupId = null,
  onArtistLinksSaved,
  onGroupSaved,
  onGroupDissolved,
  onManageSaved,
  extraItems = [],
  onHero = false,
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const trigger = useRef(null);
  const accountId = session?.user?.accountId && !session?.mustChangePassword ? session.user.accountId : null;
  const hasLibraryItem = Boolean(libraryRef && accountId);
  const library = usePersonalLibrary(hasLibraryItem ? accountId : null);
  const label = t('更多操作');
  const isSaved = Boolean(hasLibraryItem && library.data?.items.some(item => libraryItemKey(item) === libraryItemKey(libraryRef)));

  const closeMenu = (restoreFocus = true) => {
    setMenuOpen(false);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  };

  async function changeLibrary() {
    if (!hasLibraryItem) return;
    if (!library.data) {
      if (library.status === 'error') await library.refresh().catch(() => {});
      return;
    }
    closeMenu();
    try {
      await library.save({ action: isSaved ? 'remove' : 'add', item: libraryRef }, session);
      showToast(t(isSaved ? '已从资料库移除' : '已加入资料库'));
    } catch {
      if (personalLibraryStore.getState().subject === accountId) {
        showToast(t('操作未完成，请重试。'));
        void library.refresh().catch(() => {});
      }
    }
  }

  const visibleExtras = Array.isArray(extraItems) ? extraItems.filter(Boolean) : [];
  const targetArtist = artist?.id ? artist : linkArtist;
  const mergeGroupId = group?.id || groupId || (isGroupArtistId(linkArtist?.id) ? linkArtist.id : null)
    || (isGroupArtistId(targetArtist?.id) ? targetArtist.id : null);
  const canManage = Boolean(accountId && (targetArtist?.id || mergeGroupId));
  if (!visibleExtras.length && !hasLibraryItem && !canManage) return null;

  return <>
    <button ref={trigger} type="button" title={label} aria-label={label} aria-haspopup="menu"
      aria-expanded={menuOpen}
      onClick={() => setMenuOpen(open => !open)}
      onKeyDown={event => {
        if (event.key === 'ArrowDown') { event.preventDefault(); setMenuOpen(true); }
      }}
      className={`pointer-events-auto app-section-icon-btn${onHero ? ' app-section-icon-btn--hero' : ''}`}>
      <Ellipsis size={18} className="rotate-90" aria-hidden="true" />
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
        {library.data
          ? (isSaved ? <BookmarkMinus size={16} aria-hidden="true" /> : <BookmarkPlus size={16} aria-hidden="true" />)
          : library.status === 'error'
            ? <RotateCw size={16} aria-hidden="true" />
            : <Loader2 size={16} className="animate-spin" aria-hidden="true" />}
        <span>{t(library.data ? (isSaved ? '从资料库移除' : '加入资料库')
          : library.status === 'error' ? '重试加载资料库' : '正在加载资料库…')}</span>
      </button>}
      {visibleExtras.map(item => {
        const Icon = item.icon;
        return <button key={item.key} type="button" role="menuitem" disabled={item.disabled}
          className={`track-row__menu-item ${item.danger ? 'text-[var(--danger)]' : ''}`}
          onClick={event => { event.stopPropagation(); closeMenu(false); item.onClick?.(event); }}>
          {Icon && <Icon size={16} aria-hidden="true" />}
          <span>{item.label}</span>
        </button>;
      })}
      {canManage && (visibleExtras.length > 0 || hasLibraryItem) && <div role="separator" className="my-1 border-t border-[var(--line)]" />}
      {canManage && <button type="button" role="menuitem" className="track-row__menu-item"
        onClick={() => { closeMenu(); setManageOpen(true); }}>
        <UserCog size={16} aria-hidden="true" />
        <span>{t('歌手管理')}</span>
      </button>}
    </FloatingTrackMenu>}
    {manageOpen && canManage && <ArtistManageDialog
      artist={targetArtist}
      group={group}
      groupId={mergeGroupId}
      session={session}
      onClose={() => setManageOpen(false)}
      onUpdated={info => {
        if (info?.justMerged) showToast(t('歌手已合并。'));
        (onGroupSaved || onArtistLinksSaved)?.(info);
        onManageSaved?.(info);
      }}
      onDissolved={members => {
        setManageOpen(false);
        if (onGroupDissolved) onGroupDissolved(members);
        else onArtistLinksSaved?.();
        showToast(t('总歌手已解散。'));
      }}
    />}
  </>;
}
