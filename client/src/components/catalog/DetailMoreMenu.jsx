import React from 'react';
import { Check, MoreVertical } from 'lucide-react';
import FloatingTrackMenu from './FloatingTrackMenu.jsx';
import { t } from '../../i18n/index.js';

export default function DetailMoreMenu({
  items = [],
  icon: TriggerIcon = MoreVertical,
  label = t('更多操作'),
  buttonClassName = '',
}) {
  const [open, setOpen] = React.useState(false);
  const triggerRef = React.useRef(null);
  const visibleItems = React.useMemo(() => items.filter(Boolean), [items]);

  const dismiss = React.useCallback((restoreFocus = true) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  React.useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dismiss, open]);

  if (!visibleItems.length) return null;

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
      </button>
      {open && (
        <FloatingTrackMenu
          anchorRef={triggerRef}
          onDismiss={() => dismiss()}
          label={label}
          autoFocusFirstItem
          onClick={(event) => event.stopPropagation()}
        >
          {visibleItems.map((item) => {
            if (item.divider) {
              return <div key={item.key} role="separator" className="my-1 border-t border-[var(--line)]" />;
            }
            const Icon = item.icon;
            return (
              <button
                key={item.key}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                className={`track-row__menu-item ${item.danger ? 'text-[var(--danger)]' : ''} ${item.checked ? 'text-[var(--accent)] font-semibold' : ''}`}
                onClick={(event) => {
                  event.stopPropagation();
                  dismiss(false);
                  item.onClick?.(event);
                }}
              >
                {Icon ? <Icon size={16} aria-hidden="true" /> : item.checked !== undefined ? (
                  <span className="inline-flex w-4 justify-center" aria-hidden="true">
                    {item.checked ? <Check size={15} /> : null}
                  </span>
                ) : null}
                <span>{item.label}</span>
              </button>
            );
          })}
        </FloatingTrackMenu>
      )}
    </>
  );
}
