import { t } from '../i18n/index.js';
import React from 'react';
import { ChevronRight, Play, User } from 'lucide-react';
import { EXPLORE_PRESETS } from '../constants/explore.js';
import { useCatalogPage } from '../hooks/useCatalogPage.js';
import { useUIStore } from '../store/useUIStore.js';
import { useShowSourceBadges } from '../store/sourceBadgePreference.js';
import { useEnabledSearchSources } from './search/SearchSourceFilterBar.jsx';
import { SourceFilterMenuButton } from './ArtistSourceFilterButton.jsx';
import { formatPath, returnToParentRoute, syncBrowserHistory } from '../utils/navigation.js';
import { shortSourceLabel } from '../utils/catalogIdentity.js';
import { resolveCoverUrl } from '../utils.js';
import TrackRow from './TrackRow.jsx';
import LazyImage from './LazyImage.jsx';
import ArtistPreviewRow from './catalog/ArtistPreviewRow.jsx';
import SectionHeading from './catalog/SectionHeading.jsx';
import CollectionDetailPage from './catalog/CollectionDetailPage.jsx';
import InfiniteSongLoader from './catalog/InfiniteSongLoader.jsx';
import SongColumnShelf from './catalog/SongColumnShelf.jsx';
import AlbumPreviewGrid from './catalog/AlbumPreviewGrid.jsx';
import { hasPreviewOverflow } from './catalog/previewVisibility.js';
import PageBackButton from './PageBackButton.jsx';
import CatalogSkeleton from './catalog/CatalogSkeleton.jsx';
import { CatalogRefreshStatus } from './catalog/CatalogReadState.jsx';

const TYPES = [
  { key: 'songs', label: '歌曲' },
  { key: 'artists', label: '歌手' },
  { key: 'albums', label: '专辑' },
];

export default function CatalogBrowserView({ route, onBack, currentSong, isPlaying, onPlaySong, onInsertNext, onAddToPlaylist, onToggleLiked, isSongLiked }) {
  const [artistVisibleCount, setArtistVisibleCount] = React.useState(0);
  const [albumVisibleCount, setAlbumVisibleCount] = React.useState(0);
  const [songScrollOverflow, setSongScrollOverflow] = React.useState(false);
  const language = route.language;
  const view = route.view || 'overview';
  const authSession = useUIStore((state) => state.authSession);
  const { sources: enabledSources } = useEnabledSearchSources(
    Boolean(authSession?.authenticated), authSession?.user?.accountId || '');
  const showSource = enabledSources.length >= 2;
  const [sourceFilter, setSourceFilter] = React.useState('all');
  const activeSourceParam = sourceFilter === 'all' ? '' : sourceFilter;
  // A picked single source makes the per-item badges redundant.
  const showSourceLabels = showSource && sourceFilter === 'all';
  const showSourceBadges = useShowSourceBadges();
  const selected = TYPES.some((type) => type.key === view) ? view : 'overview';
  const songs = useCatalogPage('songs', { language, source: activeSourceParam, limit: selected === 'songs' ? 40 : 20, enabled: selected === 'overview' || selected === 'songs' });
  const artists = useCatalogPage('artists', { language, source: activeSourceParam, limit: selected === 'artists' ? 20 : 7, enabled: selected === 'overview' || selected === 'artists' });
  const albums = useCatalogPage('albums', { language, source: activeSourceParam, limit: selected === 'albums' ? 20 : 10, enabled: selected === 'overview' || selected === 'albums' });
  const datasets = { songs, artists, albums };
  const navigate = (target) => {
    const url = formatPath({ type: 'explore', language, view: target });
    if (target === 'overview') returnToParentRoute(url);
    else syncBrowserHistory(url);
  };
  const openArtist = (artist) => useUIStore.getState().openArtistDrawer({ ...artist, name: artist.name, coverUrl: artist.coverUrl });
  const openAlbum = (album) => syncBrowserHistory(formatPath({ type: 'album', id: album.id }));
  const label = t(EXPLORE_PRESETS[language]?.subtitle || EXPLORE_PRESETS[language]?.label || '曲库');
  const renderItems = (type, items) => {
    if (type === 'songs') return selected === 'overview' ? <SongColumnShelf key={language} label={t("歌曲")} onOverflowChange={setSongScrollOverflow}>{items.map((song) => <TrackRow key={song.id} song={song} songs={items}
      currentSong={currentSong} isPlaying={isPlaying} playSong={onPlaySong} playContext="feed" isLiked={isSongLiked(song)}
      onToggleLiked={onToggleLiked} onInsertNext={onInsertNext} onAddToPlaylist={onAddToPlaylist} />)}</SongColumnShelf>
      : <div className="track-list track-list--detail full-song-list">{items.map((song, index) => <TrackRow key={song.id} song={song} songs={items}
      index={index} variant="detail" showPlayCount={false} currentSong={currentSong} isPlaying={isPlaying} playSong={onPlaySong} playContext="feed" isLiked={isSongLiked(song)}
      onToggleLiked={onToggleLiked} onInsertNext={onInsertNext} onAddToPlaylist={onAddToPlaylist} />)}</div>;
    if (type === 'artists') return selected === 'overview'
      ? <ArtistPreviewRow artists={items} onOpen={openArtist} showSource={showSourceLabels} onVisibleCountChange={setArtistVisibleCount} />
      : <ul className="artist-list-rows max-w-[960px]">{items.map((artist) => {
        const isGroupArtist = Boolean(artist.merged) || String(artist.id || '').startsWith('art_grp_')
          || (Array.isArray(artist.sources) && artist.sources.length > 1);
        const metaText = !isGroupArtist && showSourceLabels && showSourceBadges
          ? shortSourceLabel(artist.source || artist.sources?.[0])
          : '';
        const cover = resolveCoverUrl(artist.coverUrl || artist.thumbnailUrl);
        return <li key={artist.id || artist.name}><button type="button" className="artist-list-row" onClick={() => openArtist(artist)}>
          <span className="artist-list-row__avatar">{cover ? <LazyImage src={cover} alt="" className="h-full w-full object-cover" /> : <User size={20} aria-hidden="true" />}</span>
          <span className="artist-list-row__copy"><span className="artist-list-row__name">{artist.name}</span>{metaText && <span className="artist-list-row__meta">{metaText}</span>}</span>
          <ChevronRight size={16} className="artist-list-row__chevron" aria-hidden="true" />
        </button></li>;
      })}</ul>;
    if (selected === 'overview') return <AlbumPreviewGrid albums={items} onOpen={openAlbum} showSource={showSourceLabels}
      onVisibleCountChange={setAlbumVisibleCount} />;
    return <AlbumPreviewGrid albums={items} maxRows={Infinity} onOpen={openAlbum} showSource={showSourceLabels} />;
  };
  if (selected === 'songs') {
    const data = datasets.songs;
    const items = data.items;
    const localizedTitle = t('歌曲');
    const leadCover = resolveCoverUrl(items[0]?.cover_url) || '/placeholder-album.svg';
    return (
      <CollectionDetailPage
        className="catalog-browser-page"
        title={localizedTitle}
        meta={items.length > 0 ? t('{p0} 首歌曲', { p0: items.length }) : undefined}
        onBack={() => navigate('overview')}
        topRight={showSource ? <SourceFilterMenuButton sources={enabledSources} value={sourceFilter} onChange={setSourceFilter} compact /> : null}
        cover={<LazyImage src={leadCover} fallback="/placeholder-album.svg" alt={localizedTitle} className="h-full w-full object-cover" />}
        actions={items.length > 0 ? (
          <button
            type="button"
            className="detail-circle-btn detail-circle-btn--primary"
            onClick={() => onPlaySong(items[0], items)}
            title={t('播放全部')}
            aria-label={t('播放全部')}
          >
            <Play size={21} fill="currentColor" className="ml-0.5" aria-hidden="true" />
          </button>
        ) : null}
      >
        <section className="space-y-4" aria-label={localizedTitle} aria-busy={data.status === 'loading'}>
          {data.status === 'ready' && <CatalogRefreshStatus resource={data} type="songs" />}
          {data.status === 'loading' ? <CatalogSkeleton type="songs" overview={false} trackGridClassName="track-list track-list--detail full-song-list" />
            : data.status === 'error' ? <p role="alert" className="text-sm text-[var(--muted)]">{t("{p0}加载失败", { p0: localizedTitle })}</p>
              : items.length ? <div className="catalog-results">{renderItems('songs', items)}</div>
                : <p className="text-sm text-[var(--muted)]">{t("暂无{p0}", { p0: localizedTitle })}</p>}
          <InfiniteSongLoader enabled={data.status === 'ready' && items.length > 0} hasMore={data.hasMore} loadingMore={data.loadingMore} onLoadMore={() => data.loadMore()} resetKey={`${language}:${sourceFilter}`} />
        </section>
      </CollectionDetailPage>
    );
  }
  return (
  <div className="app-page catalog-browser-page pb-24">
  <div>
    <PageBackButton onClick={selected === 'overview' ? onBack : () => navigate('overview')} className="mb-5" />
    <div className="mb-8 flex items-center justify-between gap-3">
      <h1 className="text-3xl sm:text-4xl font-bold text-[var(--ink)]">{selected === 'overview' ? label : t(TYPES.find((type) => type.key === selected).label)}</h1>
      <SourceFilterMenuButton sources={enabledSources} value={sourceFilter} onChange={setSourceFilter} compact />
    </div>
    <div className="space-y-12">{TYPES.filter((type) => selected === 'overview' || type.key === selected).map(({ key, label: title }) => {
      const data = datasets[key];
      const previewLimit = key === 'songs' ? 20 : key === 'albums' ? 10 : 6;
      const items = selected === 'overview' ? data.items.slice(0, previewLimit) : data.items;
      const localizedTitle = t(title);
      return <section key={key} className="space-y-4" aria-label={localizedTitle} aria-busy={data.status === 'loading'}>
        {selected === 'overview' && <SectionHeading title={localizedTitle} onViewAll={hasPreviewOverflow({
          renderedCount: items.length,
          visibleCount: key === 'artists' ? artistVisibleCount : key === 'albums' ? albumVisibleCount : items.length,
          totalCount: data.items.length, hasMore: data.hasMore,
          scrollOverflow: key === 'songs' && songScrollOverflow,
        }) ? () => navigate(key) : null} />}
        {data.status === 'ready' && <CatalogRefreshStatus resource={data} type={key} />}
        {data.status === 'loading' ? <CatalogSkeleton type={key} overview={selected === 'overview'} trackGridClassName={selected !== 'overview' && key === 'songs' ? 'track-list track-list--detail full-song-list' : undefined} />
          : data.status === 'error' ? <p role="alert" className="text-sm text-[var(--muted)]">{t("{p0}加载失败", { p0: localizedTitle })}</p>
            : items.length ? <div className="catalog-results">{renderItems(key, items)}</div>
              : <p className="text-sm text-[var(--muted)]">{t("暂无{p0}", { p0: localizedTitle })}</p>}
        {selected !== 'overview' && (
          <InfiniteSongLoader
            enabled={data.status === 'ready' && items.length > 0}
            hasMore={data.hasMore}
            loadingMore={data.loadingMore}
            onLoadMore={() => data.loadMore()}
            resetKey={`${language}:${sourceFilter}:${key}`}
          />
        )}
      </section>;
    })}    </div>
  </div>
  </div>
  );
}
