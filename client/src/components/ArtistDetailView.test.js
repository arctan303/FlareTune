import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { collectArtistSources, filterArtistCatalogBySource } from '../utils/artistSourceFilter.js';

const readSource = (relativePath) => readFileSync(new URL(relativePath, import.meta.url), 'utf8');

test('ArtistDetailView provides full-width hero, photos, playback actions, and tracklist without drawer wrappers', () => {
  const artist = readSource('./ArtistDetailView.jsx');

  // 页面化结构
  assert.match(artist, /app-page artist-detail-page/);
  assert.match(artist, /onBack/);
  assert.match(artist, /返回/);

  // 歌手写真与标题（CC 署名已移入歌手管理弹窗，不在 hero 顶部遮挡）
  assert.match(artist, /displayAvatar/);
  assert.doesNotMatch(artist, /ArtistPhotoCredit/);
  assert.match(readSource('./artist-manage/ArtistPhotoPanel.jsx'), /ArtistPhotoCredit/);
  assert.doesNotMatch(artist, /\/api\/artist-photo|useArtistPhotos|getArtistPhotoApiBase|profile\?\.group|artistAliases/);
  assert.match(artist, /\{artistName\}/);
  assert.doesNotMatch(artist, /已关注歌手/);

  // 播放全部与队尾添加
  assert.match(artist, /handlePlayAll/);
  assert.match(artist, /handleQueueAll/);
  assert.match(artist, /播放全部/);
  assert.match(artist, /添加至队尾/);

  // 歌曲列表
  assert.match(artist, /TrackRow/);
  assert.match(artist, /onPlaySong/);
  assert.match(artist, /onInsertNext/);
  assert.match(artist, /onAddToPlaylist/);

  // 抽屉解耦：不使用 DrawerFrame 与抽屉过渡
  assert.doesNotMatch(artist, /DrawerFrame/);
  assert.doesNotMatch(artist, /useDrawerTransition/);

  // 统一二级页面与超量收敛
  assert.match(artist, /currentSubView === 'songs'/);
  assert.match(artist, /currentSubView === 'albums'/);
  assert.match(artist, /(?:filteredSongs|songs)\.slice\(0,\s*20\)/);
  assert.match(artist, /(?:filteredAlbums|albums)\.slice\(0,\s*10\)/);
  assert.match(artist, /<ArtistSourceFilterButton/);
  assert.match(artist, /availableSources/);
  assert.match(artist, /filterArtistCatalogBySource/);
  assert.match(artist, /<SectionHeading id="artist-tracks-title"/);
  assert.match(artist, /<SectionHeading id="artist-albums-title"/);
  assert.match(artist, /onOverflowChange=\{setSongScrollOverflow\}/);
  assert.doesNotMatch(artist, /sources\.join\(' · '\)}{sources\.length > 0 && otherNames\.length > 0/);
  assert.match(artist, /className="max-w-full truncate" title=\{sources\.join\(' · '\)\}/);
  assert.match(artist, /className="max-w-full truncate" title=\{t\('别名：\{p0\}', \{ p0: otherNames\.join\(' \/ '\) \}\)\}/);
  assert.match(artist, /<AlbumPreviewGrid[^>]*showSource=\{showSourceLabels\}/);
});

test('App.jsx does not treat isArtistDrawerOpen as secondaryModalOpen to prevent app-workspace inert lockup', () => {
  const app = readSource('../app.jsx');
  const modalExpression = app.match(/secondaryModalOpen\s*=\s*([^;]+);/)?.[1];
  assert.ok(modalExpression);
  assert.doesNotMatch(modalExpression, /isArtistDrawerOpen/);
});

test('filterArtistCatalogBySource filters both songs and albums consistently by source', () => {
  const songs = [
    { id: 'trk_loc_1', source: 'local', albumId: 'alb_loc_1' },
    { id: 'trk_youtube_1', source: 'youtube', albumId: 'alb_youtube_1' },
    { id: 'trk_youtube_2', source: 'youtube', albumId: 'alb_inferred' },
  ];
  const albums = [
    { id: 'alb_loc_1', source: 'local', title: 'Local Album' },
    { id: 'alb_youtube_1', source: 'youtube', title: 'YT Album' },
    { id: 'alb_inferred', title: 'Inferred YT Album' },
  ];
  assert.deepEqual(collectArtistSources({ songs, albums }), ['local', 'youtube']);

  const all = filterArtistCatalogBySource({ songs, albums, source: 'all' });
  assert.equal(all.songs.length, 3);
  assert.equal(all.albums.length, 3);

  const localOnly = filterArtistCatalogBySource({ songs, albums, source: 'local' });
  assert.deepEqual(localOnly.songs.map(item => item.id), ['trk_loc_1']);
  assert.deepEqual(localOnly.albums.map(item => item.id), ['alb_loc_1']);

  const ytOnly = filterArtistCatalogBySource({ songs, albums, source: 'youtube' });
  assert.deepEqual(ytOnly.songs.map(item => item.id), ['trk_youtube_1', 'trk_youtube_2']);
  assert.deepEqual(ytOnly.albums.map(item => item.id), ['alb_youtube_1', 'alb_inferred']);
});
