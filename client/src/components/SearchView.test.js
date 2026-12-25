import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readSource = (relativePath) => readFileSync(new URL(relativePath, import.meta.url), 'utf8');

test('SearchView source keeps current category filters, batch actions, keyboard nav, and stable layout', () => {
  const source = readSource('./SearchView.jsx');
  const songsHeader = readSource('./search/SearchSongsHeader.jsx');
  const row = readSource('./TrackRow.jsx');
  const recentCard = readSource('./search/RecentSearchCard.jsx');
  const globalPlaylistModal = readSource('./AddToPlaylistModal.jsx');
  const keyboard = readSource('../hooks/useKeyboard.js');
  const css = readSource('../styles/components.css');

  // Artist spotlight section & ArtistDrawer integration
  assert.match(source, /matchedArtists/);
  assert.match(source, /openArtistDrawer/);
  assert.match(source, /artist-list-row/);
  assert.match(source, /useCatalogPage\('artists'/);
  assert.match(source, /useCatalogPage\('albums'/);
  assert.doesNotMatch(source, /最佳结果/);
  assert.doesNotMatch(source, /查看专区/);
  assert.doesNotMatch(source, /search-scope-tabs/);
  assert.doesNotMatch(source, /majorCategory/);

  // Language filters are retired from search view per user request
  assert.doesNotMatch(source, /search-subfilter-bar/);
  assert.doesNotMatch(source, /search-subfilter-pill/);
  assert.match(source, /songSubCategory/);
  assert.match(source, /subFilterOptions/);
  assert.match(source, /languageParam/);
  assert.match(source, /language=\$\{encodeURIComponent\(songSubCategory\)\}/);
  // Server page cursors are verified behaviorally in the catalog page tests;
  // merged sources may return more than PAGE_SIZE rows.
  assert.match(source, /searchGenerationRef/);
  assert.match(source, /loadMoreControllerRef\.current\?\.abort\(\)/);
  assert.match(source, /generation !== searchGenerationRef\.current/);
  assert.match(source, /resolveSongLanguage/);

  // Batch playback & queueing
  assert.match(source, /播放全部/);
  assert.match(songsHeader, /全部加为下一首/);
  assert.match(source, /handlePlayAll/);
  assert.match(source, /handleInsertAllNext/);

  // Batch playlist adding keeps selection in SearchView and delegates the actual
  // target loading/submission to the single global playlist modal.
  assert.match(source, /BatchSongBar/);
  assert.match(source, /toggleSearchBulkSelection/);
  assert.match(source, /resolveSelectedSearchSongs/);
  assert.match(row, /aria-pressed=\{isSelecting \? isSelected : undefined\}/);
  assert.doesNotMatch(source, /selectedTargetIds/);
  assert.doesNotMatch(source, /addSongs\(/);
  assert.match(globalPlaylistModal, /songIds\.length \* selectedTargetIds\.length > 500/);

  // Keyboard navigation & highlighting
  assert.match(source, /HighlightText/);
  assert.match(source, /is-active-nav/);
  assert.match(source, /handleInputKeyDown/);
  assert.match(source, /ArrowDown/);
  assert.match(source, /ArrowUp/);
  assert.match(source, /Escape/);

  // Recent searches (popular tags removed, extracted into SearchRecentSection)
  const recentSection = readSource('./search/SearchRecentSection.jsx');
  assert.match(recentSection, /最近搜索/);
  assert.match(recentSection, /recent-search-chips--collapsed/);
  assert.doesNotMatch(source, /热门探索/);
  assert.doesNotMatch(source, /POPULAR_TAGS/);
  assert.match(source, /handleRemoveRecentQuery/);
  assert.match(recentCard, /search-tag-chip/);
  assert.match(source, /<SearchRecentSection[\s\S]{0,220}showSource=\{showSearchSource\}/);
  assert.match(recentSection, /<RecentSearchCard[\s\S]{0,220}showSource=\{showSource\}/);
  assert.equal((source.match(/<AlbumPreviewGrid[\s\S]{0,220}showSource=\{showSearchSource\}/gu) || []).length, 2);
  assert.match(source, /<CollectionCard[\s\S]{0,160}showSource=\{showSearchSource\}/);

  // Global shortcuts
  assert.match(keyboard, /Ctrl\+K \/ Cmd\+K/);
  assert.match(keyboard, /e\.key === 'k' \|\| e\.key === 'K'/);
  assert.match(keyboard, /e\.key === '\/'/);

  // Search bar layout, unified source filter menu & button loading state
  assert.match(source, /search-kbd[^>]*whitespace-nowrap/);
  assert.match(source, /aria-busy=\{isSearching \|\| undefined\}/);
  assert.match(source, /isSearching \? <Loader2/);
  assert.match(source, /SourceFilterMenuButton/);
  assert.match(source, /warningMap=\{sourceWarningMap\}/);
  assert.match(source, /onRetry=\{refreshSearch\}/);
  assert.match(source, /showTopSourceWarning/);

  // Styles & Layout stability
  assert.match(css, /scrollbar-gutter:\s*stable/);
  assert.doesNotMatch(row, /search-type-badge/);
  assert.doesNotMatch(css, /\.search-type-badge/);
  assert.match(css, /\.search-highlight/);
  assert.match(css, /\.track-row\.is-active-nav/);
});
