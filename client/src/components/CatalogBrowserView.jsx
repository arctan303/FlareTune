import { t } from '../i18n/index.js';
import React from 'react';
import { EXPLORE_PRESETS } from '../constants/explore.js';
import { useCatalogPage } from '../hooks/useCatalogPage.js';
import { useUIStore } from '../store/useUIStore.js';
import { useEnabledSearchSources } from './search/SearchSourceFilterBar.jsx';
import { SourceFilterMenuButton } from './ArtistSourceFilterButton.jsx';
import { formatPath, returnToParentRoute, syncBrowserHistory } from '../utils/navigation.js';
import TrackRow from './TrackRow.jsx';
import ArtistCard from './catalog/ArtistCard.jsx';
import ArtistPreviewRow from './catalog/ArtistPreviewRow.jsx';
import SectionHeading from './catalog/SectionHeading.jsx';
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
  const openArtist = (artist) => useUIStore.getState().openArtistDrawer({ ...artist, name: artist.name, coverUrl: artist.photoUrl || artist.coverUrl });
  const openAlbum = (album) => syncBrowserHistory(formatPath({ type: 'album', id: album.id }));
  const label = t(EXPLORE_PRESETS[language]?.subtitle || EXPLORE_PRESETS[language]?.label || '曲库');
  const renderItems = (type, items) => {
    if (type === 'songs') return selected === 'overview' ? <SongColumnShelf key={language} label={t("歌曲")} onOverflowChange={setSongScrollOverflow}>{items.map((song) => <TrackRow key={song.id} song={song} songs={items}
      currentSong={currentSong} isPlaying={isPlaying} playSong={onPlaySong} isLiked={isSongLiked(song)}
      onToggleLiked={onToggleLiked} onInsertNext={onInsertNext} onAddToPlaylist={onAddToPlaylist} />)}</SongColumnShelf>
      : <div className="track-list track-list--detail full-song-list">{items.map((song, index) => <TrackRow key={song.id} song={song} songs={items}
      index={index} variant="detail" showPlayCount={false} currentSong={currentSong} isPlaying={isPlaying} playSong={onPlaySong} isLiked={isSongLiked(song)}
      onToggleLiked={onToggleLiked} onInsertNext={onInsertNext} onAddToPlaylist={onAddToPlaylist} />)}</div>;
    if (type === 'artists') return selected === 'overview'
      ? <ArtistPreviewRow artists={items} onOpen={openArtist} showSource={showSourceLabels} onVisibleCountChange={setArtistVisibleCount} />
      : <div className="artist-full-grid">{items.map((artist) => <ArtistCard key={artist.id || artist.name} artist={artist} showSource={showSourceLabels} onOpen={openArtist} />)}</div>;
    if (selected === 'overview') return <AlbumPreviewGrid albums={items} onOpen={openAlbum} showSource={showSourceLabels}
      onVisibleCountChange={setAlbumVisibleCount} />;
    return <AlbumPreviewGrid albums={items} maxRows={Infinity} onOpen={openAlbum} showSource={showSourceLabels} />;
  };
  return (
  <div className="app-page catalog-browser-page pb-24">
  <div className={selected === 'songs' ? 'full-song-page' : undefined}>
    {selected === 'songs' ? (
      <>
        <div className="detail-page-topbar">
          <PageBackButton onClick={() => navigate('overview')} />
          <div className="detail-page-topbar__right"><SourceFilterMenuButton sources={enabledSources} value={sourceFilter} onChange={setSourceFilter} compact /></div>
        </div>
        <h1 className="mb-6 text-3xl sm:text-4xl font-bold text-[var(--ink)]">{t(TYPES.find((type) => type.key === selected).label)}</h1>
      </>
    ) : (
      <>
        <PageBackButton onClick={selected === 'overview' ? onBack : () => navigate('overview')} className="mb-5" />
        <div className="mb-8 flex items-center justify-between gap-3">
          <h1 className="text-3xl sm:text-4xl font-bold text-[var(--ink)]">{selected === 'overview' ? label : t(TYPES.find((type) => type.key === selected).label)}</h1>
          <SourceFilterMenuButton sources={enabledSources} value={sourceFilter} onChange={setSourceFilter} compact />
        </div>
      </>
    )}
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
        {selected !== 'overview' && key === 'songs' && <InfiniteSongLoader enabled={data.status === 'ready' && items.length > 0} hasMore={data.hasMore} loadingMore={data.loadingMore} onLoadMore={() => data.loadMore()} resetKey={`${language}:${sourceFilter}`} />}
        {selected !== 'overview' && key !== 'songs' && data.hasMore && <button type="button" className="secondary-button px-4 py-2" onClick={data.loadMore} disabled={data.loadingMore}>{data.loadingMore ? t("加载中…") : t("加载更多")}</button>}
      </section>;
    })}    </div>
  </div>
  </div>
  );
}
