import React from 'react';
import { t } from '../../i18n/index.js';
import PageBackButton from '../PageBackButton.jsx';
import CatalogSkeleton from './CatalogSkeleton.jsx';

export default function CollectionDetailSkeleton({ onBack }) {
  return (
    <div className="app-page collection-detail-page detail-page-shell pb-24" aria-busy="true">
      <div className="detail-page-topbar">
        <PageBackButton onClick={onBack} />
      </div>
      <div role="status" aria-label={t('正在加载专辑…')} className="detail-split-layout">
        <aside aria-hidden="true" inert="" className="detail-split-layout__aside">
          <div className="detail-split-layout__cover catalog-skeleton__block rounded-2xl" />
          <div className="detail-split-layout__copy flex flex-col items-center">
            <div className="catalog-skeleton__block h-3 w-12" />
            <div className="catalog-skeleton__block h-8 w-48 mt-2.5" />
            <div className="catalog-skeleton__block h-3.5 w-28 mt-3" />
            <div className="detail-icon-actions mt-5 justify-center">
              <span className="catalog-skeleton__block rounded-full w-14 h-14" />
              <span className="catalog-skeleton__block rounded-full w-11 h-11" />
            </div>
          </div>
        </aside>
        <div className="detail-split-layout__main custom-scrollbar" aria-hidden="true">
          <CatalogSkeleton type="songs" overview={false} trackGridClassName="track-list track-list--detail" />
        </div>
      </div>
    </div>
  );
}
