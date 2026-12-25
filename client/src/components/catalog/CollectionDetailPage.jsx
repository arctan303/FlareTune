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
  mainHeader,
  children,
  onBack,
  className = '',
  coverClassName = '',
  titleNode,
  subtitleNode,
  metaNode,
  bodyClassName = '',
}) {
  return (
    <div className={`app-page collection-detail-page detail-page-shell pb-24 ${className}`.trim()}>
      <div className="detail-page-topbar">
        <PageBackButton onClick={onBack} />
        {topRight && <div className="detail-page-topbar__right">{topRight}</div>}
      </div>
      <div className="detail-split-layout">
        <aside className="detail-split-layout__aside">
          <div className={`detail-split-layout__cover overflow-hidden rounded-2xl bg-[var(--surface-raised)] ${coverClassName}`.trim()}>
            {cover}
          </div>
          <div className="detail-split-layout__copy">
            {kind && <p className="text-xs font-medium tracking-wide text-[var(--muted)]">{kind}</p>}
            {titleNode ?? (
              <h1 className="detail-split-layout__title mt-1.5 font-bold text-[var(--ink)] break-words leading-tight">{title}</h1>
            )}
            {subtitleNode ?? (subtitle && <div className="mt-2 text-sm text-[var(--muted)]">{subtitle}</div>)}
            {metaNode ?? <p className="detail-split-layout__meta mt-1.5 text-xs text-[var(--muted)] tabular-nums">{meta || '\u00a0'}</p>}
            <div className="detail-icon-actions mt-5 justify-center">{actions}</div>
          </div>
        </aside>
        <div className={`detail-split-layout__main custom-scrollbar ${bodyClassName}`.trim()}>
          {mainHeader && <div className="detail-split-layout__main-header">{mainHeader}</div>}
          {children}
        </div>
      </div>
    </div>
  );
}
