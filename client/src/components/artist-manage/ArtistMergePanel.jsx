import React from 'react';
import { Loader2, Minus, Plus, Search } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { sourceLabel } from '../../utils/catalogIdentity.js';
import PrivateCoverImage from '../PrivateCoverImage.jsx';

function renderArtistLine(item, right) {
  return <div key={item?.id} className="artist-manage__list-row">
    <div className="flex min-w-0 items-center gap-2.5">
      <PrivateCoverImage alt="" src={item?.coverUrl || ''} className="h-8 w-8 shrink-0 rounded-full object-cover" />
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-[var(--ink)]">{item?.name}</p>
        {item?.source && <p className="truncate text-xs text-[var(--muted)]">{sourceLabel(item.source)}</p>}
      </div>
    </div>
    {right}
  </div>;
}

export default function ArtistMergePanel({
  group,
  groupMembers,
  linkBusy,
  query,
  setQuery,
  groupSearching,
  runGroupSearch,
  searchResult,
  candidatesForMerge,
  addMember,
  removeMember,
  mergeCandidate,
}) {
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-medium text-[var(--muted)]">
          {group ? `${t('来源')} (${groupMembers.length})` : t('合并来源')}
        </h3>
      </div>
      {group ? <>
        <div className="artist-manage__list">
          {groupMembers.map(member => renderArtistLine(member,
            <button
              type="button"
              className="artist-manage__row-icon artist-manage__row-icon--danger"
              disabled={linkBusy}
              onClick={() => removeMember(member)}
              title={t('移出')}
            >
              <Minus size={14} aria-hidden="true" />
              <span className="sr-only">{t('移出')}</span>
            </button>
          ))}
        </div>
        <form onSubmit={runGroupSearch} className="artist-manage__search-box">
          <input
            maxLength={256}
            value={query}
            placeholder={t('搜索要加入的歌手（回车搜索）')}
            aria-label={t('搜索要加入的歌手')}
            onChange={event => setQuery(event.target.value)}
          />
          <button
            type="submit"
            disabled={linkBusy || groupSearching || !query.trim()}
            className="artist-manage__search-btn"
            title={t(groupSearching ? '查找中…' : '搜索')}
          >
            {groupSearching ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : <Search size={13} aria-hidden="true" />}
            <span className="sr-only">{t(groupSearching ? '查找中…' : '搜索')}</span>
          </button>
        </form>
      </> : <>
        <p className="text-xs text-[var(--muted)]">{t('合并同名或别名的其他来源，统一展示歌曲、名称与写真。')}</p>
        <form onSubmit={runGroupSearch} className="artist-manage__search-box">
          <input
            maxLength={256}
            value={query}
            placeholder={t('搜索其他来源的歌手（回车搜索）')}
            aria-label={t('搜索其他来源的歌手')}
            onChange={event => setQuery(event.target.value)}
          />
          <button
            type="submit"
            disabled={linkBusy || groupSearching || !query.trim()}
            className="artist-manage__search-btn"
            title={t(groupSearching ? '查找中…' : '搜索')}
          >
            {groupSearching ? <Loader2 size={13} className="animate-spin" aria-hidden="true" /> : <Search size={13} aria-hidden="true" />}
            <span className="sr-only">{t(groupSearching ? '查找中…' : '搜索')}</span>
          </button>
        </form>
      </>}
      {groupSearching && (
        <p role="status" className="inline-flex items-center gap-1.5 text-xs text-[var(--muted)]">
          <Loader2 size={12} className="animate-spin" aria-hidden="true" />{t('查找中…')}
        </p>
      )}

      {searchResult && (
        candidatesForMerge.length === 0
          ? <p role="status" className="py-2 text-xs text-[var(--muted)]">{t('没有可合并的结果，请换个名称试试。')}</p>
          : <div className="artist-manage__list max-h-56 overflow-y-auto custom-scrollbar">
              {candidatesForMerge.map(item => renderArtistLine(item,
                <button
                  type="button"
                  className="artist-manage__row-icon"
                  disabled={linkBusy}
                  onClick={() => (group ? addMember(item) : mergeCandidate(item))}
                  title={t(group ? '加入' : '合并')}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span className="sr-only">{t(group ? '加入' : '合并')}</span>
                </button>
              ))}
            </div>
      )}
    </section>
  );
}
