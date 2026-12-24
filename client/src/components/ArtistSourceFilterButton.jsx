import React, { useRef, useState } from 'react';
import { Check, ListFilter, RotateCw } from 'lucide-react';
import { t, useLocale } from '../i18n/index.js';
import { SOURCE_LABELS, shortSourceLabel, sourceLabel } from '../utils/catalogIdentity.js';
import { handlePlayerMenuKeyDown } from '../utils/playerMenuKeyboard.js';
import FloatingTrackMenu from './catalog/FloatingTrackMenu.jsx';

function normalizeOption(source) {
  if (typeof source === 'string') {
    const id = source.trim();
    return id ? { id, label: sourceLabel(id) } : null;
  }
  const id = String(source?.id || '').trim();
  if (!id) return null;
  const label = (id === 'local' || id === 'r2')
    ? t('本地')
    : (Object.hasOwn(SOURCE_LABELS, id) ? sourceLabel(id) : (source?.displayName || sourceLabel(id)));
  return { id, label };
}

function warningStatusLabel(warningText) {
  return /timeout|timed\s*out|超时/iu.test(String(warningText || '')) ? t('超时') : t('暂不可用');
}

/**
 * 全局消费端筛选菜单按钮：排序（可选）+ 来源（可选）收进同一个下拉。
 * 触发器与全局操作圆钮共用 `.app-section-icon-btn`，选中态不改变尺寸与形状。
 */
export function SourceFilterMenuButton({
  sources = [],
  value = 'all',
  onChange,
  warningMap = {},
  onRetry = null,
  onHero = false,
  sortOptions = [],
  sortActive = false,
  sortLabel,
  ariaLabel,
  className = '',
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);
  const normalized = (Array.isArray(sources) ? sources : []).map(normalizeOption).filter(Boolean);
  const normalizedSort = (Array.isArray(sortOptions) ? sortOptions : []).filter((item) => item && item.label);
  const hasSources = normalized.length >= 2;
  const hasSort = normalizedSort.length > 0;
  if (!hasSources && !hasSort) return null;
  const sourceActive = hasSources && value !== 'all';
  const active = sourceActive || Boolean(sortActive);
  const resolvedSortLabel = sortLabel || t('排序方式');
  const label = ariaLabel || (hasSort ? t('筛选') : t('按音源筛选'));
  const warningKeys = hasSources ? normalized.map((item) => item.id).filter((id) => Boolean(warningMap?.[id])) : [];
  const hasWarnings = warningKeys.length > 0;
  const singleFailedLabel = warningKeys.length === 1
    ? (normalized.find((item) => item.id === warningKeys[0])?.label || sourceLabel(warningKeys[0]))
    : '';

  const close = (restoreFocus = true) => {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  };

  const select = (next) => {
    close(false);
    onChange?.(next);
  };

  const options = [{ id: 'all', label: t('全部来源') }, ...normalized];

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
      className={`app-section-icon-btn pointer-events-auto${onHero ? ' app-section-icon-btn--hero' : ''}${active ? ' is-active' : ''}${className ? ` ${className}` : ''}`}
    >
      {sourceActive
        ? <span className="app-section-icon-btn__short">{shortSourceLabel(value)}</span>
        : <ListFilter size={16} strokeWidth={2.1} aria-hidden="true" />}
      {hasWarnings && <span aria-hidden="true" className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-amber-500" />}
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
      {hasSort && <div role="group" aria-label={resolvedSortLabel}>
        <div className="action-filter-menu__heading">{resolvedSortLabel}</div>
        {normalizedSort.map((option) => <button
          key={option.key}
          type="button"
          role="menuitemradio"
          aria-checked={Boolean(option.checked)}
          disabled={option.disabled}
          className={`track-row__menu-item justify-between gap-3 ${option.checked ? 'text-[var(--accent)] font-semibold' : ''}`}
          onClick={event => {
            event.stopPropagation();
            close(false);
            option.onClick?.(event);
          }}
        >
          <span className="truncate">{option.label}</span>
          <span className="flex shrink-0 items-center">{option.checked && <Check size={15} aria-hidden="true" />}</span>
        </button>)}
      </div>}
      {hasSort && hasSources && <div className="my-1 border-t border-[var(--line)]" role="separator" />}
      {hasSources && <div role="group" aria-label={t('按音源筛选')}>
        {hasSort && <div className="action-filter-menu__heading">{t('按音源筛选')}</div>}
        {options.map(option => {
          const checked = value === option.id;
          const warningText = option.id !== 'all' ? warningMap?.[option.id] : '';
          return <button
            key={option.id}
            type="button"
            role="menuitemradio"
            aria-checked={checked}
            title={warningText || undefined}
            className={`track-row__menu-item justify-between gap-3 ${checked ? 'text-[var(--accent)] font-semibold' : ''}`}
            onClick={event => { event.stopPropagation(); select(option.id); }}
          >
            <span className="truncate">{option.label}</span>
            <span className="flex shrink-0 items-center gap-1.5">
              {warningText && (
                <span className="inline-flex items-center gap-1 text-[11px] font-normal text-amber-600 dark:text-amber-400">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden="true" />
                  {warningStatusLabel(warningText)}
                </span>
              )}
              {checked && <Check size={15} aria-hidden="true" />}
            </span>
          </button>;
        })}
      </div>}
      {hasWarnings && onRetry && <>
        <div className="my-1 border-t border-[var(--line)]" role="separator" />
        <button
          type="button"
          role="menuitem"
          className="track-row__menu-item gap-2 text-[var(--accent)]"
          onClick={event => { event.stopPropagation(); close(false); onRetry(); }}
        >
          <RotateCw size={14} aria-hidden="true" />
          <span>{warningKeys.length === 1 ? t('重试 {p0}', { p0: singleFailedLabel }) : t('重试异常来源')}</span>
        </button>
      </>}
    </FloatingTrackMenu>}
  </>;
}

export default SourceFilterMenuButton;
