import React from 'react';
import { CheckSquare, Play, Search, X } from 'lucide-react';
import { t } from '../i18n/index.js';
import { useCatalogPage } from '../hooks/useCatalogPage.js';
import { useUIStore } from '../store/useUIStore.js';
import { useEnabledSearchSources, buildSourceWarningMap } from './search/SearchSourceFilterBar.jsx';
import { SourceFilterMenuButton } from './ArtistSourceFilterButton.jsx';
import { formatSearchSourceWarning } from '../utils/musicSource.js';
import { formatPath, returnToParentRoute, syncBrowserHistory } from '../utils/navigation.js';
import { playSingleAsNextWithFeedback } from '../services/playerActions.js';
import TrackRow from './TrackRow.jsx';
import ArtistCard from './catalog/ArtistCard.jsx';
import ArtistPreviewRow from './catalog/ArtistPreviewRow.jsx';
import AlbumPreviewGrid from './catalog/AlbumPreviewGrid.jsx';
import SectionHeading from './catalog/SectionHeading.jsx';
import SongColumnShelf from './catalog/SongColumnShelf.jsx';
import CatalogSkeleton from './catalog/CatalogSkeleton.jsx';
import { CatalogRefreshStatus } from './catalog/CatalogReadState.jsx';
import PageBackButton from './PageBackButton.jsx';
import BatchSongBar from './catalog/BatchSongBar.jsx';
import { hasPreviewOverflow } from './catalog/previewVisibility.js';

const LANGUAGE_PILLS = [
  { key: 'all', label: '全部' },
  { key: 'zh', label: '中文' },
  { key: 'en', label: '英语' },
  { key: 'ja', label: '日语' },
  { key: 'ko', label: '韩语' },
  { key: 'instrumental', label: '纯音乐' },
  { key: 'other', label: '其他语言' },
];

export default function DiscoverView({
  route,
  currentSong,
  isPlaying,
  onPlaySong,
  onInsertNext,
  onAddToPlaylist,
  onToggleLiked,
  isSongLiked,
}) {
  const language = route?.language || 'all';
  const view = ['songs', 'artists', 'albums'].includes(route?.view) ? route.view : 'overview';
  const authSession = useUIStore((state) => state.authSession);
  const { sources: enabledSources } = useEnabledSearchSources(
    Boolean(authSession?.authenticated), authSession?.user?.accountId || '');
  const showSource = enabledSources.length >= 2;

  const [sourceFilter, setSourceFilter] = React.useState('all');
  // Browsing and search share one source filter: a single picked source hides
  // the per-item badges that would only repeat the same label.
  const activeSourceParam = sourceFilter === 'all' ? '' : sourceFilter;
  const showSourceLabels = showSource && sourceFilter === 'all';

  const [songSort, setSongSort] = React.useState('desc');
  const [artistFilter, setArtistFilter] = React.useState('');
  const [artistVisibleCount, setArtistVisibleCount] = React.useState(0);
  const [albumVisibleCount, setAlbumVisibleCount] = React.useState(0);
  const [songScrollOverflow, setSongScrollOverflow] = React.useState(false);
  const [isSelecting, setIsSelecting] = React.useState(false);
  const [selectedIds, setSelectedIds] = React.useState(() => new Set());

  React.useEffect(() => {
    setIsSelecting(false);
    setSelectedIds(new Set());
  }, [language, view, songSort]);

  const artists = useCatalogPage('artists', {
    language,
    source: activeSourceParam,
    allowAll: true,
    limit: view === 'artists' ? 40 : 12,
    enabled: view === 'overview' || view === 'artists',
  });
  const albums = useCatalogPage('albums', {
    language,
    source: activeSourceParam,
    allowAll: true,
    limit: view === 'albums' ? 24 : 12,
    enabled: view === 'overview' || view === 'albums',
  });
  const songs = useCatalogPage('songs', {
    language,
    source: activeSourceParam,
    allowAll: true,
    sort: view === 'songs' ? songSort : '',
    limit: view === 'songs' ? 30 : 16,
    enabled: view === 'overview' || view === 'songs',
  });

  const discoverWarnings = view === 'artists' ? (artists.sourceWarnings || [])
    : view === 'albums' ? (albums.sourceWarnings || [])
      : view === 'songs' ? (songs.sourceWarnings || [])
        : [...(artists.sourceWarnings || []), ...(albums.sourceWarnings || []), ...(songs.sourceWarnings || [])];
  const discoverWarningMap = buildSourceWarningMap(discoverWarnings, formatSearchSourceWarning);
  const retryDiscover = () => {
    if (view === 'artists') artists.retry();
    else if (view === 'albums') albums.retry();
    else if (view === 'songs') songs.retry();
    else { artists.retry(); albums.retry(); songs.retry(); }
  };
  const sourceFilterButton = () => (
    <SourceFilterMenuButton
      sources={enabledSources}
      value={sourceFilter}
      onChange={setSourceFilter}
      warningMap={discoverWarningMap}
      onRetry={retryDiscover}
      compact
    />
  );

  const navigateDiscover = (nextView, nextLang = language, { replace = false } = {}) => {
    const url = formatPath({ type: 'page', page: 'discover', view: nextView, language: nextLang });
    if (nextView === 'overview' && view !== 'overview') {
      returnToParentRoute(url);
    } else {
      syncBrowserHistory(url, { replace });
    }
  };

  const openArtist = (artist) => useUIStore.getState().openArtistDrawer({
    ...artist,
    name: artist.name,
    coverUrl: artist.photoUrl || artist.coverUrl,
  });
  const openAlbum = (album) => syncBrowserHistory(formatPath({ type: 'album', id: album.id }));

  const filteredArtists = React.useMemo(() => {
    const keyword = artistFilter.trim().toLowerCase();
    if (!keyword) return artists.items;
    return artists.items.filter((artist) => String(artist.name || '').toLowerCase().includes(keyword));
  }, [artists.items, artistFilter]);

  const toggleSelectSong = (song) => {
    const id = String(song.id);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const languagePillBar = () => (
    <div className="discover-pills" role="tablist" aria-label={t('语种筛选')}>
      {LANGUAGE_PILLS.map((item) => {
        const active = language === item.key;
        return (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={active}
            className={`discover-pill ${active ? 'is-active' : ''}`}
            onClick={() => navigateDiscover(view, item.key, { replace: true })}
          >
            <span>{t(item.label)}</span>
          </button>
        );
      })}
    </div>
  );

  if (view === 'songs') {
    return (
      <div className="app-page catalog-browser-page pb-24">
        <PageBackButton onClick={() => navigateDiscover('overview')} className="mb-4" />
        <header className="discover-subpage-header">
          <h1 className="text-3xl sm:text-4xl font-bold text-[var(--ink)]">{t('全部歌曲')}</h1>
          <div className="discover-subpage-header__actions">
            {songs.items.length > 0 && (
              <>
                <button
                  type="button"
                  className={`secondary-button px-3.5 py-2 text-xs font-medium inline-flex items-center gap-1.5 ${isSelecting ? 'is-active' : ''}`}
                  onClick={() => {
                    setIsSelecting((prev) => !prev);
                    setSelectedIds(new Set());
                  }}
                >
                  <CheckSquare size={15} aria-hidden="true" />
                  <span>{isSelecting ? t('退出多选') : t('多选')}</span>
                </button>
                <button
                  type="button"
                  className="app-section-link"
                  onClick={() => onPlaySong(songs.items[0], songs.items)}
                >
                  <Play size={14} fill="currentColor" aria-hidden="true" />
                  <span>{t('播放全部')}</span>
                </button>
              </>
            )}
          </div>
        </header>

        <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
          {languagePillBar()}
          <div className="flex items-center gap-2">
            <div className="discover-sort-group" role="group" aria-label={t('排序方式')}>
              <button
                type="button"
                className={`discover-sort-btn ${songSort === 'desc' ? 'is-active' : ''}`}
                onClick={() => setSongSort('desc')}
              >
                {t('最新收录')}
              </button>
              <button
                type="button"
                className={`discover-sort-btn ${songSort === 'asc' ? 'is-active' : ''}`}
                onClick={() => setSongSort('asc')}
              >
                {t('最早收录')}
              </button>
            </div>
            {sourceFilterButton()}
          </div>
        </div>

        {isSelecting && (
          <BatchSongBar
            songs={songs.items}
            selectedIds={selectedIds}
            onToggleSelectAll={() => setSelectedIds(new Set(songs.items.map((s) => String(s.id))))}
            onClearSelection={() => setSelectedIds(new Set())}
            onExit={() => { setIsSelecting(false); setSelectedIds(new Set()); }}
            onAddToPlaylist={onAddToPlaylist}
          />
        )}

        {songs.status === 'ready' && <CatalogRefreshStatus resource={songs} type="songs" />}
        {songs.status === 'loading' ? (
          <CatalogSkeleton type="songs" overview={false} />
        ) : songs.status === 'error' ? (
          <div className="app-inline-notice" role="alert">
            <span>{t('{p0}加载失败', { p0: t('歌曲') })}</span>
            <button type="button" className="app-section-link" onClick={songs.retry}>{t('重试')}</button>
          </div>
        ) : songs.items.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">{t('暂无{p0}', { p0: t('歌曲') })}</p>
        ) : (
          <>
            <div className="home-track-grid">
              {songs.items.map((song) => (
                <TrackRow
                  key={song.id}
                  song={song}
                  songs={songs.items}
                  showPlayCount={false}
                  currentSong={currentSong}
                  isPlaying={isPlaying}
                  playSong={(selected) => playSingleAsNextWithFeedback(selected)}
                  isLiked={isSongLiked(song)}
                  onToggleLiked={onToggleLiked}
                  onInsertNext={onInsertNext}
                  onAddToPlaylist={onAddToPlaylist}
                  selectable={isSelecting}
                  selected={selectedIds.has(String(song.id))}
                  onToggleSelect={toggleSelectSong}
                />
              ))}
            </div>
            {songs.hasMore && (
              <div className="mt-6">
                <button
                  type="button"
                  className="secondary-button px-4 py-2"
                  onClick={songs.loadMore}
                  disabled={songs.loadingMore}
                >
                  {songs.loadingMore ? t('加载中…') : t('加载更多')}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  if (view === 'artists') {
    return (
      <div className="app-page catalog-browser-page pb-24">
        <PageBackButton onClick={() => navigateDiscover('overview')} className="mb-4" />
        <header className="discover-subpage-header">
          <h1 className="text-3xl sm:text-4xl font-bold text-[var(--ink)]">{t('歌手')}</h1>
          <div className="discover-inline-filter">
            <Search size={15} aria-hidden="true" className="text-[var(--muted)] shrink-0" />
            <input
              type="text"
              value={artistFilter}
              onChange={(event) => setArtistFilter(event.target.value)}
              placeholder={t('筛选歌手…')}
              aria-label={t('筛选歌手…')}
              className="discover-inline-filter__input"
            />
            {artistFilter && (
              <button type="button" onClick={() => setArtistFilter('')} aria-label={t('清空筛选')} className="text-[var(--muted)] hover:text-[var(--ink)]">
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        </header>
        <div className="mb-6 flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">{languagePillBar()}</div>
          {sourceFilterButton()}
        </div>
        {artists.status === 'ready' && <CatalogRefreshStatus resource={artists} type="artists" />}
        {artists.status === 'loading' ? (
          <CatalogSkeleton type="artists" overview={false} />
        ) : artists.status === 'error' ? (
          <div className="app-inline-notice" role="alert">
            <span>{t('{p0}加载失败', { p0: t('歌手') })}</span>
            <button type="button" className="app-section-link" onClick={artists.retry}>{t('重试')}</button>
          </div>
        ) : filteredArtists.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">{t('暂无{p0}', { p0: t('歌手') })}</p>
        ) : (
          <>
            <div className="artist-full-grid">
              {filteredArtists.map((artist) => (
                <ArtistCard key={artist.id || artist.name} artist={artist} showSource={showSourceLabels} onOpen={openArtist} />
              ))}
            </div>
            {artists.hasMore && !artistFilter.trim() && (
              <div className="mt-6">
                <button
                  type="button"
                  className="secondary-button px-4 py-2"
                  onClick={artists.loadMore}
                  disabled={artists.loadingMore}
                >
                  {artists.loadingMore ? t('加载中…') : t('加载更多')}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  if (view === 'albums') {
    return (
      <div className="app-page catalog-browser-page pb-24">
        <PageBackButton onClick={() => navigateDiscover('overview')} className="mb-4" />
        <header className="discover-subpage-header">
          <h1 className="text-3xl sm:text-4xl font-bold text-[var(--ink)]">{t('全部专辑')}</h1>
        </header>
        <div className="mb-6 flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">{languagePillBar()}</div>
          {sourceFilterButton()}
        </div>
        {albums.status === 'ready' && <CatalogRefreshStatus resource={albums} type="albums" />}
        {albums.status === 'loading' ? (
          <CatalogSkeleton type="albums" overview={false} />
        ) : albums.status === 'error' ? (
          <div className="app-inline-notice" role="alert">
            <span>{t('{p0}加载失败', { p0: t('专辑') })}</span>
            <button type="button" className="app-section-link" onClick={albums.retry}>{t('重试')}</button>
          </div>
        ) : albums.items.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">{t('暂无{p0}', { p0: t('专辑') })}</p>
        ) : (
          <>
            <AlbumPreviewGrid albums={albums.items} maxRows={Infinity} onOpen={openAlbum} showSource={showSourceLabels} />
            {albums.hasMore && (
              <div className="mt-6">
                <button
                  type="button"
                  className="secondary-button px-4 py-2"
                  onClick={albums.loadMore}
                  disabled={albums.loadingMore}
                >
                  {albums.loadingMore ? t('加载中…') : t('加载更多')}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  return (
    <div className="app-page discover-page pb-24">
      <header className="app-page-heading">
        <h1>{t('发现')}</h1>
      </header>
      <div className="mb-8 flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">{languagePillBar()}</div>
        {sourceFilterButton()}
      </div>

      <div className="space-y-11">
        {/* 1. 歌手信息流 */}
        <section className="app-content-section" aria-label={t('歌手')} aria-busy={artists.status === 'loading'}>
          <div className="app-section-heading">
            <SectionHeading
              title={t('歌手')}
              className="text-[clamp(22px,2vw,27px)] font-bold text-[var(--ink)]"
              onViewAll={hasPreviewOverflow({
                renderedCount: artists.items.length,
                visibleCount: artistVisibleCount,
                totalCount: artists.items.length,
                hasMore: artists.hasMore,
              }) ? () => navigateDiscover('artists') : null}
            />
          </div>
          {artists.status === 'ready' && <CatalogRefreshStatus resource={artists} type="artists" />}
          {artists.status === 'loading' ? (
            <CatalogSkeleton type="artists" overview />
          ) : artists.status === 'error' ? (
            <div className="app-inline-notice" role="alert">
              <span>{t('{p0}加载失败', { p0: t('歌手') })}</span>
              <button type="button" className="app-section-link" onClick={artists.retry}>{t('重试')}</button>
            </div>
          ) : artists.items.length > 0 ? (
            <ArtistPreviewRow artists={artists.items} onOpen={openArtist} showSource={showSourceLabels} onVisibleCountChange={setArtistVisibleCount} />
          ) : (
            <p className="text-sm text-[var(--muted)]">{t('暂无{p0}', { p0: t('歌手') })}</p>
          )}
        </section>

        {/* 2. 你的专辑 */}
        <section className="app-content-section" aria-label={t('专辑')} aria-busy={albums.status === 'loading'}>
          <div className="app-section-heading">
            <SectionHeading
              title={t('你的专辑')}
              className="text-[clamp(22px,2vw,27px)] font-bold text-[var(--ink)]"
              onViewAll={hasPreviewOverflow({
                renderedCount: albums.items.length,
                visibleCount: albumVisibleCount,
                totalCount: albums.items.length,
                hasMore: albums.hasMore,
              }) ? () => navigateDiscover('albums') : null}
            />
          </div>
          {albums.status === 'ready' && <CatalogRefreshStatus resource={albums} type="albums" />}
          {albums.status === 'loading' ? (
            <CatalogSkeleton type="albums" overview />
          ) : albums.status === 'error' ? (
            <div className="app-inline-notice" role="alert">
              <span>{t('{p0}加载失败', { p0: t('专辑') })}</span>
              <button type="button" className="app-section-link" onClick={albums.retry}>{t('重试')}</button>
            </div>
          ) : albums.items.length > 0 ? (
            <AlbumPreviewGrid albums={albums.items} onOpen={openAlbum} onVisibleCountChange={setAlbumVisibleCount} showSource={showSourceLabels} />
          ) : (
            <p className="text-sm text-[var(--muted)]">{t('暂无{p0}', { p0: t('专辑') })}</p>
          )}
        </section>

        {/* 3. 来自你的曲库 */}
        <section className="app-content-section" aria-label={t('来自你的曲库')} aria-busy={songs.status === 'loading'}>
          <div className="app-section-heading">
            <SectionHeading
              title={t('来自你的曲库')}
              className="text-[clamp(22px,2vw,27px)] font-bold text-[var(--ink)]"
              onViewAll={hasPreviewOverflow({
                renderedCount: songs.items.length,
                visibleCount: songs.items.length,
                totalCount: songs.items.length,
                hasMore: songs.hasMore,
                scrollOverflow: songScrollOverflow,
              }) ? () => navigateDiscover('songs') : null}
            />
            {songs.items.length > 0 && (
              <button
                type="button"
                className="app-section-icon-btn"
                onClick={() => onPlaySong(songs.items[0], songs.items)}
                aria-label={t('播放全部')}
                title={t('播放全部')}
              >
                <Play size={18} fill="currentColor" className="ml-0.5" aria-hidden="true" />
              </button>
            )}
          </div>
          {songs.status === 'ready' && <CatalogRefreshStatus resource={songs} type="songs" />}
          {songs.status === 'loading' ? (
            <CatalogSkeleton type="songs" overview />
          ) : songs.status === 'error' ? (
            <div className="app-inline-notice" role="alert">
              <span>{t('{p0}加载失败', { p0: t('歌曲') })}</span>
              <button type="button" className="app-section-link" onClick={songs.retry}>{t('重试')}</button>
            </div>
          ) : songs.items.length > 0 ? (
            <SongColumnShelf key={language} label={t('来自你的曲库')} onOverflowChange={setSongScrollOverflow}>
              {songs.items.map((song) => (
                <TrackRow
                  key={song.id}
                  song={song}
                  songs={songs.items}
                  showPlayCount={false}
                  currentSong={currentSong}
                  isPlaying={isPlaying}
                  playSong={(selected) => playSingleAsNextWithFeedback(selected)}
                  isLiked={isSongLiked(song)}
                  onToggleLiked={onToggleLiked}
                  onInsertNext={onInsertNext}
                  onAddToPlaylist={onAddToPlaylist}
                />
              ))}
            </SongColumnShelf>
          ) : (
            <p className="text-sm text-[var(--muted)]">{t('暂无{p0}', { p0: t('歌曲') })}</p>
          )}
        </section>
      </div>
    </div>
  );
}
