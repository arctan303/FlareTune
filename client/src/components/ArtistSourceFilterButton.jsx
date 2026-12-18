import React, { useRef, useState } from 'react';
import { Check, ListFilter } from 'lucide-react';
import { t } from '../i18n/index.js';
import { sourceLabel } from '../utils/catalogIdentity.js';
import { handlePlayerMenuKeyDown } from '../utils/playerMenuKeyboard.js';
import FloatingTrackMenu from './catalog/FloatingTrackMenu.jsx';

export default function ArtistSourceFilterButton({ sources = [], value = 'all', onChange, onHero = false }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);
  if (sources.length < 2) return null;
  const active = value !== 'all';
  const label = t('按音源筛选');

  const close = (restoreFocus = true) => {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  };

  const select = (next) => {
    close(false);
    onChange?.(next);
  };

  const options = [
    { id: 'all', label: t('全部') },
    ...sources.map(source => ({ id: source, label: sourceLabel(source) })),
  ];

  return <>
    <button
      ref={trigger}
      type="button"
      title={label}
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={open}
      data-active={active || undefined}
      onClick={() => setOpen(previous => !previous)}
      onKeyDown={event => {
        if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); }
      }}
      className={`pointer-events-auto relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-current ${
        onHero
          ? (active ? 'bg-white/25 text-white drop-shadow-md' : 'text-white/90 hover:text-white drop-shadow-md')
          : (active ? 'bg-[var(--accent-soft,rgba(var(--accent-rgb,59,130,246),0.14))] text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--ink)]')
      }`}
    >
      <ListFilter size={20} aria-hidden="true" />
      {active && <span aria-hidden="true" className="absolute right-2.5 top-2.5 h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />}
    </button>
    {open && <FloatingTrackMenu
      anchorRef={trigger}
      label={label}
      onDismiss={() => close()}
      autoFocusFirstItem
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
        else handlePlayerMenuKeyDown(event, event.currentTarget);
      }}
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close(false);
      }}
    >
      {options.map(option => {
        const checked = value === option.id;
        return <button
          key={option.id}
          type="button"
          role="menuitemradio"
          aria-checked={checked}
          className={`track-row__menu-item justify-between ${checked ? 'text-[var(--accent)] font-semibold' : ''}`}
          onClick={event => { event.stopPropagation(); select(option.id); }}
        >
          <span>{option.label}</span>
          {checked && <Check size={15} aria-hidden="true" />}
        </button>;
      })}
    </FloatingTrackMenu>}
  </>;
}
