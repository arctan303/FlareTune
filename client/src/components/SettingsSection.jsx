import { ChevronRight } from 'lucide-react';

export function SettingsListLink({ title, count, onClick }) {
  return <button type="button" className="settings-row w-full text-left group" onClick={onClick}>
    <span className="settings-row__label">{title}</span>
    <span className="flex items-center gap-2 text-sm text-[var(--muted)] group-hover:text-[var(--ink)]">
      {count}<ChevronRight size={18} aria-hidden="true" />
    </span>
  </button>;
}

export function SettingsGroup({ title, children, className = '' }) {
  return (
    <div className={`settings-group ${className}`}>
      {title && (
        <h2 className="pb-2.5 text-[14px] font-semibold text-[var(--muted)] border-b border-[var(--line)]">
          {title}
        </h2>
      )}
      <div className="settings-group__card divide-y divide-[var(--line)] border-b border-[var(--line)]">
        {children}
      </div>
    </div>
  );
}

export default function SettingsSection({ title, meta, description, action, children, className = '' }) {
  const hasChildren = Boolean(children && (!Array.isArray(children) || children.some(Boolean)));
  return (
    <section className={`settings-section ${hasChildren ? 'space-y-3.5' : ''} py-4 ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <h2 className="text-[15px] font-semibold text-[var(--ink)]">{title}</h2>
            {meta && <span className="text-[14px] font-normal text-[var(--muted)]">{meta}</span>}
          </div>
          {description && <p className="mt-1 text-[14px] leading-relaxed text-[var(--muted)]">{description}</p>}
        </div>
        {action && <div className="ml-auto max-w-full shrink-0">{action}</div>}
      </div>
      {hasChildren && <div>{children}</div>}
    </section>
  );
}
