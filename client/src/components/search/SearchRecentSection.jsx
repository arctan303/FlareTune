import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, History, X } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { artistIdentity } from '../../utils/musicSource.js';
import RecentSearchCard from './RecentSearchCard.jsx';

export default function SearchRecentSection({
  recentQueries = [],
  recentEntities = [],
  showSource = true,
  onSelectQuery,
  onRemoveQuery,
  onPlaySong,
  onOpenArtist,
  onRemoveEntity,
  onClearAll,
}) {
  const chipsRef = useRef(null);
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [canExpand, setCanExpand] = useState(false);

  const totalCount = recentQueries.length + recentEntities.length;
  const queryKey = recentQueries.join('\0');

  useEffect(() => {
    if (totalCount === 0 && editing) setEditing(false);
  }, [totalCount, editing]);

  useLayoutEffect(() => {
    const el = chipsRef.current;
    if (!el) {
      setCanExpand(false);
      return undefined;
    }
    const check = () => {
      if (!el) return;
      const twoRowHeight = 68;
      setCanExpand(el.scrollHeight > twoRowHeight + 2);
    };
    check();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check);
    observer?.observe(el);
    window.addEventListener('resize', check);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', check);
    };
  }, [queryKey, expanded]);

  return (
    <div className={`mb-8 space-y-4${editing ? ' is-recent-editing' : ''}`}>
      <div className="flex items-center justify-between gap-3">
        <span className="text-base font-bold text-[var(--ink)] tracking-tight select-none">{t('最近搜索')}</span>
        <div className="flex items-center gap-3">
          {recentQueries.length > 0 && (canExpand || expanded) && (
            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              aria-expanded={expanded}
              className="inline-flex items-center gap-0.5 text-xs font-medium text-[var(--muted)] transition-colors hover:text-[var(--ink)] cursor-pointer"
            >
              <span>{t(expanded ? '收起' : '展开')}</span>
              {expanded ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
            </button>
          )}
          <button
            type="button"
            onClick={() => setEditing((prev) => !prev)}
            aria-pressed={editing}
            className={`text-sm font-medium transition-colors cursor-pointer ${editing ? 'text-[var(--accent)] hover:opacity-80' : 'text-[var(--muted)] hover:text-[var(--ink)]'}`}
          >{t(editing ? '完成' : '编辑')}</button>
          <button
            type="button"
            onClick={() => { setEditing(false); onClearAll?.(); }}
            className="text-sm font-medium text-[var(--muted)] transition-colors hover:text-[var(--danger)] cursor-pointer"
            aria-label={t('清空最近搜索历史')}
          >{t('清空')}</button>
        </div>
      </div>

      {recentQueries.length > 0 && (
        <div
          ref={chipsRef}
          className={`recent-search-chips${!expanded ? ' recent-search-chips--collapsed' : ''}`}
          role="list"
          aria-label={t('最近搜索词')}
        >
          {recentQueries.map((term) => (
            <div key={term} role="listitem" className={`recent-search-chip${editing ? ' is-editing' : ''}`}>
              <button
                type="button"
                className="recent-search-chip__term"
                onClick={(e) => (editing ? onRemoveQuery?.(term, e) : onSelectQuery?.(term))}
              >
                <History size={12} aria-hidden="true" className="opacity-65 shrink-0" />
                <span className="truncate max-w-[180px]">{term}</span>
              </button>
              <button
                type="button"
                className="recent-search-chip__remove"
                onClick={(e) => onRemoveQuery?.(term, e)}
                aria-label={t('移除搜索词 {p0}', { p0: term })}
              >
                <X size={11} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      )}

      {recentEntities.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
          {recentEntities.map((item) => (
            <RecentSearchCard
              key={item.type === 'song' ? `song-${item.id}` : `artist-${artistIdentity(item)}`}
              item={item}
              showSource={showSource}
              editing={editing}
              onPlaySong={onPlaySong}
              onOpenArtist={onOpenArtist}
              onRemove={onRemoveEntity}
            />
          ))}
        </div>
      )}
    </div>
  );
}
