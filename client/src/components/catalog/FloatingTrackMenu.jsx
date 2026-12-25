import React from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { focusPlayerMenuItem, getPlayerMenuItems, handlePlayerMenuKeyDown } from '../../utils/playerMenuKeyboard.js';
import { registerPlayerMenuEscape } from '../../utils/playerOverlayKeyboard.js';
import { placeSubmenu, pointerAimsAtSubmenu } from '../../utils/submenuPlacement.js';

const MenuContext = React.createContext(null);

export function TrackMenuGroup({ icon: Icon, label, valueLabel, warning = false, children }) {
  const menu = React.useContext(MenuContext);
  const id = React.useId();
  const trigger = React.useRef(null);
  const expanded = menu.submenu?.id === id;
  const open = (focus) => menu.open({ id, label, content: children, trigger, focus });
  React.useLayoutEffect(() => {
    if (expanded) menu.updateContent(id, label, children);
  }, [expanded, id, label, children, menu.updateContent]);
  return (
    <button type="button" role="menuitem" className="track-row__menu-item track-row__menu-group"
      ref={trigger} aria-haspopup="menu" aria-expanded={expanded} aria-controls={expanded ? id : undefined}
      onClick={() => open(true)}
      onKeyDown={event => {
        if (event.key !== 'ArrowRight') return;
        event.preventDefault();
        event.stopPropagation();
        open(true);
      }}
      onPointerMove={event => {
        if (expanded && event.pointerType === 'mouse') menu.trackActivePointer(event);
        if (event.pointerType === 'mouse' && window.innerWidth >= 640 && !expanded && !menu.isProtected(event)) {
          event.stopPropagation();
          open(false);
        }
      }}
      onPointerLeave={event => {
        if (expanded && event.pointerType === 'mouse') menu.trackExit(event);
      }}>
      {Icon && <Icon size={16} aria-hidden="true" />}
      <span>{label}</span>
      {warning && <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />}
      {valueLabel && <span className="max-w-[7rem] shrink-0 truncate text-xs font-normal text-[var(--muted)]">{valueLabel}</span>}
      {expanded && menu.side === 'left' ? <ChevronLeft size={14} aria-hidden="true" />
        : <ChevronRight size={14} aria-hidden="true" />}
    </button>
  );
}

export default function FloatingTrackMenu({ anchorRef, onDismiss, label, children, onClick, onKeyDown, onBlur,
  autoFocusFirstItem = false, focusPosition = 'first', direction = 'down', playerMenu = false,
}) {
  const menuRef = React.useRef(null);
  const submenuRef = React.useRef(null);
  const didAutoFocusRef = React.useRef(false);
  const pointerExit = React.useRef(null);
  const returnFocus = React.useRef(null);
  const [position, setPosition] = React.useState(null);
  const [submenu, setSubmenu] = React.useState(null);
  const [childPosition, setChildPosition] = React.useState(null);
  const inline = childPosition?.side === 'inline';
  const layoutEpoch = React.useRef(null);
  const updateContent = React.useCallback((id, label, content) => {
    setSubmenu(current => current?.id === id && (current.label !== label || current.content !== content)
      ? { ...current, label, content } : current);
  }, []);

  const closeSubmenu = React.useCallback((restore) => {
    if (restore) returnFocus.current = submenu?.trigger;
    pointerExit.current = null;
    setSubmenu(null);
    setChildPosition(null);
  }, [submenu]);

  React.useLayoutEffect(() => {
    if (!submenu && returnFocus.current) {
      returnFocus.current.current?.focus({ preventScroll: true });
      returnFocus.current = null;
    }
  }, [submenu]);

  const openSubmenu = (next) => {
    pointerExit.current = null;
    if (next.id === submenu?.id) {
      if (next.focus) focusPlayerMenuItem(submenuRef.current, 'first');
      return;
    }
    setChildPosition(null);
    setSubmenu(next);
  };

  const trackExit = (event) => {
    pointerExit.current ??= { x: event.clientX, y: event.clientY };
  };
  const trackActivePointer = (event) => {
    pointerExit.current = { x: event.clientX, y: event.clientY };
  };

  const isProtected = (event) => {
    if (!submenuRef.current || !pointerExit.current || !childPosition) return false;
    return pointerAimsAtSubmenu(pointerExit.current, { x: event.clientX, y: event.clientY },
      submenuRef.current.getBoundingClientRect(), childPosition.side);
  };

  React.useLayoutEffect(() => {
    const update = () => {
      const anchor = anchorRef.current;
      const menu = menuRef.current;
      if (!anchor || !menu) return;
      const anchorBox = anchor.getBoundingClientRect();
      const menuBox = { width: menu.offsetWidth, height: menu.offsetHeight };
      const left = Math.max(8, Math.min(window.innerWidth - menuBox.width - 8, anchorBox.right - menuBox.width));
      const below = anchorBox.bottom + 4;
      const above = anchorBox.top - menuBox.height - 4;
      const openAbove = direction === 'up' ? above >= 8
        : below + menuBox.height > window.innerHeight - 8 && above >= 8;
      const top = openAbove ? above : Math.max(8, Math.min(below, window.innerHeight - menuBox.height - 8));
      setPosition(prev => (prev && prev.left === left && prev.top === top ? prev : { left, top }));
      const branch = submenu?.trigger.current;
      const child = submenuRef.current;
      if (!branch || !child) return;
      const branchTop = top + (menu.clientTop || 0) + branch.offsetTop - menu.scrollTop;
      const branchBox = {
        top: branchTop,
        bottom: branchTop + branch.offsetHeight,
        left,
        right: left + menuBox.width,
      };
      const nextChild = placeSubmenu({ left, top, right: left + menuBox.width }, branchBox,
        { width: child.offsetWidth, height: child.offsetHeight }, { width: window.innerWidth, height: window.innerHeight });
      setChildPosition(prev => (prev && prev.side === nextChild.side && prev.left === nextChild.left && prev.top === nextChild.top ? prev : nextChild));
    };
    update();
    const child = submenuRef.current;
    const childObserver = child && typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    childObserver?.observe(child);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      childObserver?.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [anchorRef, direction, submenu]);

  React.useLayoutEffect(() => {
    if (submenu && childPosition && layoutEpoch.current !== submenu.id) {
      layoutEpoch.current = submenu.id;
      if (submenu.focus || inline) focusPlayerMenuItem(submenuRef.current, 'first');
    }
    if (!submenu) layoutEpoch.current = null;
  }, [childPosition, inline, submenu]);

  React.useEffect(() => registerPlayerMenuEscape({
    trigger: anchorRef.current,
    onClose: () => {
      if (submenu) {
        closeSubmenu(true);
        return false;
      }
      onDismiss();
    },
  }), [onDismiss, anchorRef, closeSubmenu, submenu]);

  React.useEffect(() => {
    if (autoFocusFirstItem && position && !didAutoFocusRef.current) {
      focusPlayerMenuItem(menuRef.current, focusPosition);
      didAutoFocusRef.current = true;
    }
  }, [autoFocusFirstItem, focusPosition, position]);

  const handleMenuFocus = (event) => {
    const items = getPlayerMenuItems(event.currentTarget);
    if (!items.includes(event.target)) return;
    items.forEach(item => { item.tabIndex = item === event.target ? 0 : -1; });
    const panel = event.currentTarget.getBoundingClientRect();
    const item = event.target.getBoundingClientRect();
    if (item.top < panel.top) event.currentTarget.scrollTop += item.top - panel.top;
    else if (item.bottom > panel.bottom) event.currentTarget.scrollTop += item.bottom - panel.bottom;
  };
  const handleBlur = (event) => {
    const target = event.relatedTarget;
    if (target && target !== anchorRef.current && !menuRef.current?.contains(target) && !submenuRef.current?.contains(target)) {
      onDismiss(false);
    }
    onBlur?.(event);
  };
  const panelClassName = `track-row__menu${playerMenu ? ' track-row__menu--player' : ''}`;
  const portal = playerMenu ? anchorRef.current?.closest('.app-player-surface') : null;

  return createPortal(<MenuContext.Provider value={{
    submenu, side: childPosition?.side, open: openSubmenu, updateContent, trackExit, trackActivePointer, isProtected,
  }}>
    <div className="fixed inset-0 z-[110]" onClick={(event) => { event.stopPropagation(); onDismiss(); }} />
    <div ref={menuRef} className={panelClassName} role="menu" aria-label={label} aria-hidden={inline || undefined} inert={inline ? '' : undefined}
      data-player-interaction={playerMenu ? 'controls' : undefined}
      onClick={onClick}
      onFocus={handleMenuFocus}
      onKeyDown={event => {
        onKeyDown?.(event);
        if (!event.defaultPrevented) handlePlayerMenuKeyDown(event, event.currentTarget);
      }}
      onBlur={handleBlur}
      onPointerMove={event => {
        if (!submenu || inline || event.pointerType !== 'mouse'
          || submenu.trigger.current?.contains(event.target) || isProtected(event)) return;
        closeSubmenu(false);
      }}
      style={{ position: 'fixed', right: 'auto', left: position?.left ?? 0, top: position?.top ?? 0,
        visibility: position && !inline ? 'visible' : 'hidden', animation: position ? undefined : 'none' }}>
      {children}
    </div>
    {submenu && <div id={submenu.id} ref={submenuRef} className={panelClassName} role="menu" aria-label={submenu.label}
      data-player-interaction={playerMenu ? 'controls' : undefined}
      onClick={onClick}
      onFocus={handleMenuFocus}
      onBlur={handleBlur}
      onPointerEnter={() => { pointerExit.current = null; }}
      onKeyDown={event => {
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          event.stopPropagation();
          closeSubmenu(true);
        } else handlePlayerMenuKeyDown(event, event.currentTarget);
      }}
      style={{ position: 'fixed', right: 'auto', left: childPosition?.left ?? 0, top: childPosition?.top ?? 0,
        visibility: childPosition ? 'visible' : 'hidden', animation: childPosition ? undefined : 'none' }}>
      {inline && <button type="button" className="track-row__menu-item" role="menuitem" onClick={() => closeSubmenu(true)}>
        <ChevronLeft size={16} aria-hidden="true" /><span>{t('返回')}</span>
      </button>}
      {submenu.content}
    </div>}
  </MenuContext.Provider>, portal || document.body);
}
