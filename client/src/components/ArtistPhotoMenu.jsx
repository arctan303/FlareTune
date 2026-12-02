import React, { useEffect, useRef, useState } from 'react';
import { Ellipsis, Loader2 } from 'lucide-react';
import { t } from '../i18n/index.js';
import { instanceRequest } from '../instance/api.js';
import { showToast } from '../store/useUIStore.js';
import { handlePlayerMenuKeyDown } from '../utils/playerMenuKeyboard.js';
import ArtistPhotoSettings from './ArtistPhotoSettings.jsx';
import FloatingTrackMenu from './catalog/FloatingTrackMenu.jsx';

export default function ArtistPhotoMenu({ artist, session, onSaved, onHero }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const trigger = useRef(null);
  const request = useRef(null);
  const label = t('更多操作');

  useEffect(() => () => request.current?.abort(), []);

  const closeMenu = (restoreFocus = true) => {
    setMenuOpen(false);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  };

  async function runAutomatic() {
    closeMenu();
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setRunning(true);
    const path = `artists/${encodeURIComponent(artist.id)}/photos`;
    const options = { signal: controller.signal, expectedAccountId: session.user.accountId };
    try {
      const current = await instanceRequest(path, options);
      const result = await instanceRequest(`${path}/automatic`, { ...options, csrfToken: session.csrfToken,
        method: 'POST', body: { expectedRevision: current.revision } });
      if (controller.signal.aborted) return;
      if (result.outcome === 'no_match') showToast('没有找到合适的高清横图。');
      else {
        onSaved(result);
        showToast(result.outcome === 'updated' ? '写真已更新。' : '当前写真已是自动选择的结果。');
      }
    } catch (error) {
      if (!controller.signal.aborted) showToast(error.status === 409 ? '写真已被更新，请重试。' : '操作未完成，请重试。');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setRunning(false);
    }
  }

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
      <button type="button" role="menuitem" className="track-row__menu-item" onClick={runAutomatic}>{t('自动')}</button>
      <button type="button" role="menuitem" className="track-row__menu-item" onClick={() => { closeMenu(); setManualOpen(true); }}>{t('手动替换')}</button>
    </FloatingTrackMenu>}
    {manualOpen && <ArtistPhotoSettings artist={artist} session={session} onClose={() => setManualOpen(false)}
      onSaved={value => { onSaved(value); setManualOpen(false); }} />}
  </>;
}
