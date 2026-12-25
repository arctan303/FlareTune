import React from 'react';
import { Check, MoreVertical } from 'lucide-react';
import FloatingTrackMenu, { TrackMenuGroup } from './FloatingTrackMenu.jsx';
import { t } from '../../i18n/index.js';

export default function DetailMoreMenu({
  items = [],
  icon: TriggerIcon = MoreVertical,
  label = t('更多操作'),
  buttonClassName = '',
  hasWarning = false,
}) {
  const [open, setOpen] = React.useState(false);
  const triggerRef = React.useRef(null);
  const visibleItems = React.useMemo(() => items.filter(Boolean), [items]);

  const dismiss = React.useCallback((restoreFocus = true) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  if (!visibleItems.length) return null;

  const renderEntry = (item) => {
    if (item.divider) {
      return <div key={item.key} role="separator" className="my-1 border-t border-[var(--line)]" />;
    }
    if (item.heading) {
      return <div key={item.key} className="action-filter-menu__heading">{item.label}</div>;
    }
    if (Array.isArray(item.submenuItems)) {
      return (
        <TrackMenuGroup
          key={item.key}
          icon={item.icon}
          label={item.submenuTitle || item.label}
          valueLabel={item.valueLabel}
          warning={Boolean(item.warning)}
        >
          {item.submenuItems.filter(Boolean).map(renderEntry)}
        </TrackMenuGroup>
      );
    }
    const Icon = item.icon;
    const isRadio = item.role === 'menuitemradio';
    return (
      <button
        key={item.key}
        type="button"
        role={item.role || 'menuitem'}
        aria-checked={isRadio ? Boolean(item.checked) : undefined}
        disabled={item.disabled}
        title={item.title || undefined}
        className={`track-row__menu-item ${isRadio ? 'justify-between gap-3' : ''} ${item.danger ? 'text-[var(--danger)]' : ''} ${item.accent ? 'text-[var(--accent)]' : ''} ${item.checked ? 'text-[var(--accent)] font-semibold' : ''}`}
        onClick={(event) => {
          event.stopPropagation();
          dismiss(false);
          item.onClick?.(event);
        }}
      >
        {isRadio ? (
          <>
            <span className="truncate">{item.label}</span>
            <span className="flex shrink-0 items-center gap-1.5">
              {item.warning && (
                <span className="inline-flex items-center gap-1 text-[11px] font-normal text-amber-600 dark:text-amber-400">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden="true" />
                  {item.warning}
                </span>
              )}
              {item.checked && <Check size={15} aria-hidden="true" />}
            </span>
          </>
        ) : (
          <>
            {Icon ? <Icon size={16} aria-hidden="true" /> : item.checked !== undefined ? (
              <span className="inline-flex w-4 justify-center" aria-hidden="true">
                {item.checked ? <Check size={15} /> : null}
              </span>
            ) : null}
            <span>{item.label}</span>
          </>
        )}
      </button>
    );
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          setOpen((prev) => !prev);
        }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        className={`app-section-icon-btn ${open ? 'is-open' : ''} ${buttonClassName}`.trim()}
      >
        <TriggerIcon size={18} aria-hidden="true" />
        {hasWarning && <span aria-hidden="true" className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-amber-500" />}
      </button>
      {open && (
        <FloatingTrackMenu
          anchorRef={triggerRef}
          onDismiss={() => dismiss()}
          label={label}
          autoFocusFirstItem
          onClick={(event) => event.stopPropagation()}
        >
          {visibleItems.map(renderEntry)}
        </FloatingTrackMenu>
      )}
    </>
  );
}
