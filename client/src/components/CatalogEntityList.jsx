import React from 'react';
import { ChevronLeft, ChevronRight, Disc3, Plus, Search, UserRound } from 'lucide-react';
import { t } from '../i18n/index.js';
import { createCatalogEntity, listCatalogEntities } from '../services/catalogAdminApi.js';
import { useSettingsResource } from '../hooks/useSettingsResource.js';
import { resolveCoverUrl } from '../utils.js';
import { entityName, identitySummary, sourceLabel } from '../utils/catalogIdentity.js';
import PrivateCoverImage from './PrivateCoverImage.jsx';
import { SettingsActions, SettingsButton } from './SettingsControls.jsx';
import { SettingsInput } from './SettingsReadOnly.jsx';
import SelectControl from './SelectControl.jsx';
import SettingsSkeleton from './SettingsSkeleton.jsx';

export function CatalogIdentity({ item, kind, compact = false, disambiguate = false, shortSource = false }) {
  const artist = kind === 'artists';
  const Placeholder = artist ? UserRound : Disc3;
  const cover = item.photoUrl || item.coverUrl;
  const shape = (compact ? 'h-8 w-8' : 'h-10 w-10') + ' shrink-0 object-cover ' + (artist ? 'rounded-full' : 'rounded-lg');
  const summary = identitySummary(item, { disambiguate, shortSource });
  return <>
    {cover ? <PrivateCoverImage alt="" src={resolveCoverUrl(cover)} className={shape} /> :
      <span className={shape + ' grid place-items-center bg-[var(--surface)] text-[var(--muted)]'}>
        <Placeholder size={19} aria-hidden="true" />
      </span>}
    <span className="min-w-0 flex-1 text-left">
      <span className="block truncate text-sm font-semibold text-[var(--ink)]">{entityName(item)}</span>
      {summary && <span className={'mt-0.5 block text-xs text-[var(--muted)] ' + (compact ? 'truncate' : 'break-words')}
        title={item.id}>{summary}</span>}
    </span>
  </>;
}

const pageSize = 40;

export default function CatalogEntityList({ kind, fixedSource = '', sources = null, initialQuery = '', revision, onCreate, onSelect, excluded = [], liveSearch = false, quickCreate = false, artistId = '', allowAllAlbums = false, onManageAlbums = null }) {
  const [query, setQuery] = React.useState(initialQuery);
  const [page, setPage] = React.useState({ q: initialQuery, source: fixedSource, offset: 0 });
  const [allAlbums, setAllAlbums] = React.useState(false);
  const [creatingQuick, setCreatingQuick] = React.useState(false);
  const [inlineCreateOpen, setInlineCreateOpen] = React.useState(false);
  const [inlineCreateName, setInlineCreateName] = React.useState('');
  const [createError, setCreateError] = React.useState('');
  const previousArtistId = React.useRef(artistId);
  React.useEffect(() => {
    if (previousArtistId.current === artistId) return;
    previousArtistId.current = artistId;
    setAllAlbums(false);
    setPage(previous => previous.offset === 0 ? previous : { ...previous, offset: 0 });
  }, [artistId]);
  const scopedArtistId = kind === 'albums' && artistId && !(allowAllAlbums && allAlbums) ? artistId : '';
  const load = React.useCallback(signal => listCatalogEntities(kind, { ...page, artistId: scopedArtistId, limit: pageSize, signal }), [kind, page, revision, scopedArtistId]);
  const { data, error, loading, refresh } = useSettingsResource(load);
  const items = data?.[kind] ?? [];

  React.useEffect(() => {
    if (!liveSearch) return undefined;
    const trimmed = query.trim();
    if (trimmed === page.q) return undefined;
    const timer = setTimeout(() => {
      setPage(previous => (previous.q === trimmed ? previous : { ...previous, q: trimmed, offset: 0 }));
    }, 250);
    return () => clearTimeout(timer);
  }, [liveSearch, query, page.q]);

  const trimmedQuery = query.trim();
  const hasExactMatch = React.useMemo(() => {
    if (!trimmedQuery) return false;
    const target = trimmedQuery.toLowerCase();
    return items.some(item => (
      entityName(item).trim().toLowerCase() === target
      || String(item.originalName || '').trim().toLowerCase() === target
    ));
  }, [items, trimmedQuery]);

  async function handleQuickCreate(name = trimmedQuery) {
    const clean = String(name || '').trim();
    if (!clean || creatingQuick) return;
    setCreatingQuick(true);
    setCreateError('');
    try {
      const payload = kind === 'artists' ? { name: clean } : {
        title: clean,
        ...(artistId ? { artistId } : {}),
      };
      const created = await createCatalogEntity(kind, payload);
      window.dispatchEvent(new CustomEvent('flaretune:catalog-song-updated', { detail: { identityChanged: false } }));
      setInlineCreateOpen(false);
      setInlineCreateName('');
      onSelect?.(created);
    } catch (cause) {
      setCreateError(cause?.message || t('保存失败，请重试。'));
    } finally {
      setCreatingQuick(false);
    }
  }
  const sourceOptions = React.useMemo(() => {
    const seen = new Set(Array.isArray(sources) && sources.length ? sources : ['local']);
    if (!Array.isArray(sources) || !sources.length) {
      for (const item of items) {
        if (item?.source) seen.add(item.source);
      }
      if (page.source) seen.add(page.source);
    }
    return [...seen].sort((a, b) => (a === 'local' ? -1 : b === 'local' ? 1 : a.localeCompare(b)));
  }, [sources, items, page.source]);
  const nameCounts = React.useMemo(() => {
    const counts = new Map();
    for (const item of items) {
      const key = `${entityName(item).toLowerCase()}\u0000${item.source || ''}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  }, [items]);
  const search = event => {
    event.preventDefault();
    event.stopPropagation();
    setPage({ ...page, q: query.trim(), offset: 0 });
  };
  const searchLabel = kind === 'artists' ? t('搜索歌手') : t('搜索专辑');
  const previous = Math.max(0, page.offset - pageSize);
  const createLabel = kind === 'artists' ? t('新建本地歌手') : artistId ? t('在此歌手下新建专辑') : t('新建本地专辑');
  const scopedCreateLabel = kind === 'artists'
    ? t('新建本地歌手')
    : artistId ? t('在此歌手下新建专辑') : t('新建本地专辑');
  return <div className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-center gap-2">
      <form onSubmit={search} className="flex min-w-0 flex-1 basis-52 items-center gap-2">
        <SettingsInput type="search" className="settings-field min-w-0 flex-1" value={query} maxLength={256}
          aria-label={searchLabel} placeholder={searchLabel} allowInReadOnly onChange={event => setQuery(event.target.value)} />
        <SettingsButton type="submit" aria-label={t('搜索')} title={t('搜索')}><Search size={16} /></SettingsButton>
      </form>
      {!fixedSource && <SelectControl className="settings-field w-auto max-w-full" aria-label={t('曲库源')}
        value={page.source} onChange={event => setPage({ ...page, source: event.target.value, offset: 0 })}>
        <option value="">{t('全部来源')}</option>
        {sourceOptions.map(id => <option value={id} key={id}>{sourceLabel(id)}</option>)}
      </SelectControl>}
      {kind === 'albums' && artistId && allowAllAlbums && (
        <SettingsButton type="button" aria-pressed={allAlbums} variant={allAlbums ? 'primary' : 'secondary'}
          onClick={() => { setAllAlbums(value => !value); setPage(previous => ({ ...previous, offset: 0 })); }}>
          {t('切换全部专辑')}
        </SettingsButton>
      )}
      {!quickCreate && onCreate && (!page.source || page.source === 'all' || page.source === 'local') &&
        <SettingsButton readOnlyAction onClick={() => onCreate(query.trim())}>
        {scopedCreateLabel}
      </SettingsButton>}
      {quickCreate && !trimmedQuery && !inlineCreateOpen && (
        <SettingsButton readOnlyAction onClick={() => { setInlineCreateOpen(true); setInlineCreateName(''); setCreateError(''); }}>
          {createLabel}
        </SettingsButton>
      )}
    </div>
    {quickCreate && inlineCreateOpen && !trimmedQuery && (
      <form onSubmit={event => { event.preventDefault(); event.stopPropagation(); void handleQuickCreate(inlineCreateName); }}
        className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-2.5">
        <SettingsInput className="settings-field min-w-0 flex-1" autoFocus maxLength={256}
          aria-label={kind === 'artists' ? t('歌手名称') : t('专辑名称')}
          placeholder={kind === 'artists' ? t('歌手名称') : t('专辑名称')}
          value={inlineCreateName} disabled={creatingQuick}
          onChange={event => setInlineCreateName(event.target.value)} />
        <SettingsButton type="submit" variant="primary" disabled={!inlineCreateName.trim() || creatingQuick}>
          {creatingQuick ? t('保存中…') : t('保存')}
        </SettingsButton>
        <SettingsButton variant="quiet" disabled={creatingQuick}
          onClick={() => { setInlineCreateOpen(false); setInlineCreateName(''); setCreateError(''); }}>
          {t('取消')}
        </SettingsButton>
      </form>
    )}
    {quickCreate && trimmedQuery && !hasExactMatch && (!loading || page.q === trimmedQuery) && (
      <button type="button" disabled={creatingQuick} onClick={() => void handleQuickCreate()}
        className="flex w-full items-center gap-2.5 rounded-xl border border-dashed border-[var(--accent)]/50 bg-[var(--surface)] px-3.5 py-2.5 text-left text-sm font-medium text-[var(--accent)] hover:bg-[var(--accent)]/10 focus-visible:outline-[var(--accent)] disabled:opacity-50">
        <Plus size={16} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 break-words">
          {kind === 'artists'
            ? t('新建本地歌手“{p0}”并选用', { p0: trimmedQuery })
            : artistId ? t('在此歌手下新建专辑“{p0}”并选用', { p0: trimmedQuery })
              : t('新建本地专辑“{p0}”并选用', { p0: trimmedQuery })}
        </span>
      </button>
    )}
    {createError && <div role="alert" className="app-inline-notice">
      <span>{createError}</span>
    </div>}
    {error && <div role="alert" className="app-inline-notice">
      <span>{t('曲库数据加载失败，请重试。')}</span>
      <SettingsButton disabled={loading} onClick={() => void refresh().catch(() => {})}>{t('重试')}</SettingsButton>
    </div>}
    {loading && !data && <SettingsSkeleton rows={3} cards={1} />}
    {!loading && !error && !items.length && <p role="status" className="py-6 text-center text-sm text-[var(--muted)]">
      {t('未找到匹配的结果')}
    </p>}
    <div className="divide-y divide-[var(--line)]" aria-busy={loading}>
      {items.map(item => {
        const key = `${entityName(item).toLowerCase()}\u0000${item.source || ''}`;
        const manageAlbums = kind === 'artists' && onManageAlbums;
        return <div key={item.id} className="flex min-w-0 items-center gap-1">
          <button type="button" disabled={excluded.includes(item.id)}
            onClick={() => onSelect(item)} title={item.id}
            className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-3 hover:bg-[var(--surface)] focus-visible:outline-[var(--accent)] disabled:opacity-50">
            <CatalogIdentity item={item} kind={kind} disambiguate={(nameCounts.get(key) || 0) > 1} shortSource />
            <ChevronRight size={16} className="shrink-0 text-[var(--muted)]" aria-hidden="true" />
          </button>
          {manageAlbums && <SettingsButton variant="quiet" readOnlyAction
            onClick={() => onManageAlbums(item)}>{t('管理专辑')}</SettingsButton>}
        </div>;
      })}
    </div>
    {(page.offset > 0 || data?.nextOffset != null) && <SettingsActions>
      <SettingsButton disabled={loading || !page.offset} aria-label={t('上一页')}
        onClick={() => setPage({ ...page, offset: previous })}><ChevronLeft size={16} /></SettingsButton>
      <span className="text-xs text-[var(--muted)]">{Math.floor(page.offset / pageSize) + 1}</span>
      <SettingsButton disabled={loading || data?.nextOffset == null} aria-label={t('下一页')}
        onClick={() => setPage({ ...page, offset: data.nextOffset })}><ChevronRight size={16} /></SettingsButton>
    </SettingsActions>}
  </div>;
}
