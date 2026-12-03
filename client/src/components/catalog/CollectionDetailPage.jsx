import React from 'react';
import PageBackButton from '../PageBackButton.jsx';

export default function CollectionDetailPage({
  kind,
  title,
  subtitle,
  meta,
  cover,
  actions,
  topRight,
  children,
  onBack,
  className = '',
}) {
  return (
    <div className={`app-page collection-detail-page detail-page-shell pb-24 ${className}`}>
      <div className="detail-page-topbar">
        <PageBackButton onClick={onBack} />
        {topRight && <div className="detail-page-topbar__right">{topRight}</div>}
      </div>
      <div className="detail-split-layout">
        <aside className="detail-split-layout__aside">
          <div className="detail-split-layout__cover overflow-hidden rounded-2xl bg-[var(--surface-raised)]">
            {cover}
          </div>
          <div className="detail-split-layout__copy">
            {kind && <p className="text-xs font-medium tracking-wide text-[var(--muted)]">{kind}</p>}
            <h1 className="detail-split-layout__title mt-1.5 font-bold text-[var(--ink)] break-words leading-tight">{title}</h1>
            {subtitle && <div className="mt-2 text-sm text-[var(--muted)]">{subtitle}</div>}
            {meta && <p className="mt-1.5 text-xs text-[var(--muted)]">{meta}</p>}
            {actions && <div className="detail-icon-actions mt-5 justify-center">{actions}</div>}
          </div>
        </aside>
        <div className="detail-split-layout__main custom-scrollbar">{children}</div>
      </div>
    </div>
  );
}
