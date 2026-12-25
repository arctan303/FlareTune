import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseEntitySource,
  isExternalEntity,
  isLocalEntity,
  isYouTubeEntity,
  isUnifiedArtistId,
  canUseLocalSongLibrary,
  canReferenceAccountSong,
  canonicalArtist,
  artistIdentity,
  artistFromSong,
  canRestartExternalSongSearch,
  continuedSongSearchWarnings,
  formatSearchSourceWarning,
} from './musicSource.js';
import { sourceLabel, shortSourceLabel, trackSourceLabel, identityDraft } from './catalogIdentity.js';
import { setUiLanguage } from '../i18n/index.js';
import { collectArtistSources, filterArtistCatalogBySource } from './artistSourceFilter.js';
import { playlistSongView } from './playlistSongView.js';
import { formatPath, parsePathname, parseAppLocation } from './navigation.js';
import { deriveTopArtists } from './topArtists.js';
import { songAssignmentDraft, createQuickSongPatch } from './quickSongEditPatch.js';
import { saveRecentSearchEntity, loadRecentSearchEntities, removeRecentSearchEntity } from './searchHistory.js';
import { libraryEntityReference } from '../personalLibrary.js';

test('parseEntitySource and predicates handle local, youtube, legacy yt:, and arbitrary external sources', () => {
  assert.equal(parseEntitySource('trk_mocksrc_song1'), 'mocksrc');
  assert.equal(parseEntitySource('art_mocksrc_artist1'), 'mocksrc');
  assert.equal(parseEntitySource('alb_mocksrc_album1'), 'mocksrc');
  assert.equal(parseEntitySource({ source: 'mocksrc', id: 'trk_mocksrc_song1' }), 'mocksrc');
  assert.equal(parseEntitySource('trk_loc_local1'), 'local');
  assert.equal(parseEntitySource('yt:QBtVFL0Qefs'), 'youtube');
  assert.equal(parseEntitySource('art_youtube_UC123'), 'youtube');

  assert.equal(isExternalEntity('trk_mocksrc_song1'), true);
  assert.equal(isLocalEntity('trk_mocksrc_song1'), false);
  assert.equal(isYouTubeEntity('trk_mocksrc_song1'), false);
  assert.equal(canUseLocalSongLibrary({ id: 'trk_mocksrc_song1', source: 'mocksrc' }), false);
  assert.equal(canReferenceAccountSong({ id: 'trk_mocksrc_song1', source: 'mocksrc' }), true);
  assert.equal(canReferenceAccountSong({ id: 'invalid', source: 'mocksrc' }), false);

  assert.equal(isUnifiedArtistId('art_mocksrc_artist1'), true);
  assert.equal(isUnifiedArtistId('art_loc_artist1'), true);
  assert.equal(isUnifiedArtistId('art_youtube_UC123'), true);
  assert.equal(isUnifiedArtistId('yt:artist:UC123'), false);
  assert.equal(isUnifiedArtistId('Plain Name'), false);
});

test('sourceLabel keeps full names while shortSourceLabel and trackSourceLabel use short data-stream labels', async () => {
  await setUiLanguage('zh');
  assert.equal(sourceLabel('youtube'), 'YouTube Music');
  assert.equal(sourceLabel('kugou'), '酷狗音乐');
  await setUiLanguage('en');
  assert.equal(sourceLabel('kugou'), 'KuGou Music');
  assert.equal(sourceLabel('mocksrc'), 'mocksrc');
  assert.equal(shortSourceLabel('local'), 'R2');
  assert.equal(shortSourceLabel('youtube'), 'YT');
  assert.equal(shortSourceLabel('kugou'), 'KG');
  assert.equal(shortSourceLabel('mocksrc'), 'mocksrc');
  assert.equal(trackSourceLabel({ id: 'trk_loc_1' }), 'R2');
  assert.equal(trackSourceLabel({ id: 'trk_mocksrc_1' }), 'mocksrc');
  assert.equal(trackSourceLabel({ id: 'trk_youtube_abc' }), 'YT');
  assert.equal(trackSourceLabel({ id: 'trk_kugou_abc' }), 'KG');

  const draft = identityDraft({ artistId: 'art_mocksrc_42', artist: 'Mock Artist' });
  assert.equal(draft.artist.source, 'mocksrc');
  assert.equal(draft.artist.id, 'art_mocksrc_42');
});

test('mixed playlist and artist catalog filter across local, youtube, and mocksrc', () => {
  const songs = [
    { id: 'trk_loc_1', source: 'local', title: 'Local Song', artist: 'A', albumId: 'alb_loc_1', audio_url: '/media/tracks/trk_loc_1' },
    { id: 'trk_youtube_2', source: 'youtube', title: 'YT Song', artist: 'A', albumId: 'alb_youtube_2', audio_url: '/media/tracks/trk_youtube_2' },
    { id: 'trk_mocksrc_3', source: 'mocksrc', title: 'Mock Song', artist: 'A', albumId: 'alb_mocksrc_3', audio_url: '/media/tracks/trk_mocksrc_3' },
  ];
  const albums = [
    { id: 'alb_loc_1', title: 'Local Album' },
    { id: 'alb_youtube_2', title: 'YT Album' },
    { id: 'alb_mocksrc_3', title: 'Mock Album' },
  ];

  const playlistAll = playlistSongView(songs);
  assert.deepEqual(playlistAll.sources, ['local', 'mocksrc', 'youtube']);
  assert.equal(playlistAll.visible.length, 3);

  const playlistMock = playlistSongView(songs, { source: 'mocksrc' });
  assert.deepEqual(playlistMock.visible.map(s => s.id), ['trk_mocksrc_3']);

  assert.deepEqual(collectArtistSources({ songs, albums }), ['local', 'mocksrc', 'youtube']);
  const filtered = filterArtistCatalogBySource({ songs, albums, source: 'mocksrc' });
  assert.deepEqual(filtered.songs.map(s => s.id), ['trk_mocksrc_3']);
  assert.deepEqual(filtered.albums.map(a => a.id), ['alb_mocksrc_3']);
});

test('search warnings format and retain state for arbitrary external sources', async () => {
  await setUiLanguage('zh');
  const mockUnavailable = { source: 'mocksrc', code: 'unavailable' };
  const mockRateLimited = { source: 'mocksrc', code: 'rate_limited' };
  const mockPartial = { source: 'mocksrc', code: 'rate_limited', reason: 'MOCKSRC_SEARCH_CONTINUATION_PARTIAL' };
  const mockLang = { source: 'mocksrc', code: 'language_filter' };

  assert.equal(canRestartExternalSongSearch([mockUnavailable]), true);
  assert.equal(canRestartExternalSongSearch([mockRateLimited]), true);
  assert.equal(canRestartExternalSongSearch([mockPartial]), false);
  assert.equal(canRestartExternalSongSearch([mockLang]), false);

  assert.ok(formatSearchSourceWarning([mockUnavailable]).includes('mocksrc'));
  assert.ok(formatSearchSourceWarning([mockRateLimited]).includes('mocksrc'));
  assert.ok(formatSearchSourceWarning([mockPartial]).includes('mocksrc'));
  assert.ok(formatSearchSourceWarning([mockLang]).includes('mocksrc'));
  assert.equal(formatSearchSourceWarning([{ source: 'mocksrc', code: 'not_configured' }]), '');

  const retained = continuedSongSearchWarnings([mockUnavailable], []);
  assert.deepEqual(retained, [mockUnavailable]);
  assert.deepEqual(continuedSongSearchWarnings([mockPartial], []), []);

  const kugouTimeout = { source: 'kugou', code: 'SOURCE_TIMEOUT' };
  const kugouUnavailable = { source: 'kugou', code: 'SOURCE_UNAVAILABLE' };
  const kugouExpired = { source: 'kugou', code: 'SOURCE_AUTH_EXPIRED' };
  const kugouDisabled = { source: 'kugou', code: 'SOURCE_DISABLED' };

  assert.equal(canRestartExternalSongSearch([kugouTimeout]), true);
  assert.equal(canRestartExternalSongSearch([kugouUnavailable]), true);
  assert.equal(canRestartExternalSongSearch([kugouExpired]), false);
  assert.equal(canRestartExternalSongSearch([kugouDisabled]), false);

  assert.ok(formatSearchSourceWarning([kugouTimeout]).includes('酷狗音乐'));
  assert.ok(formatSearchSourceWarning([kugouUnavailable]).includes('酷狗音乐'));
  assert.ok(formatSearchSourceWarning([kugouExpired]).includes('酷狗音乐'));
  assert.ok(formatSearchSourceWarning([kugouDisabled]).includes('酷狗音乐'));
});

test('navigation, artist identity, top artists, quick edit, personal library, cache, and search history support mocksrc', () => {
  const href = formatPath({ type: 'artist', id: 'art_mocksrc_42', name: 'Mock Artist', view: 'songs' });
  assert.equal(href, '/artist/art_mocksrc_42/songs');
  assert.deepEqual(parsePathname(href), { type: 'artist', id: 'art_mocksrc_42', name: 'art_mocksrc_42', source: 'mocksrc', view: 'songs' });

  const byNameHref = formatPath({ type: 'artist', name: 'Same Artist', source: 'mocksrc' });
  assert.equal(byNameHref, '/artist/Same%20Artist?source=mocksrc');
  assert.deepEqual(parseAppLocation({ pathname: '/artist/Same%20Artist', search: '?source=mocksrc' }), {
    type: 'artist', name: 'Same Artist', source: 'mocksrc', view: 'overview',
  });

  const mockSong = {
    id: 'trk_mocksrc_99',
    source: 'mocksrc',
    title: 'Mock Track',
    artist: 'Mock Artist',
    artistId: 'art_mocksrc_42',
    album: 'Mock Album',
    albumId: 'alb_mocksrc_7',
    language: null,
  };
  assert.equal(artistFromSong(mockSong).source, 'mocksrc');
  assert.equal(artistFromSong(mockSong).id, 'art_mocksrc_42');
  assert.equal(canonicalArtist({ id: 'art_loc_1', canonicalArtistId: 'art_mocksrc_42' }).source, 'mocksrc');
  assert.equal(artistIdentity({ id: 'art_mocksrc_42', name: 'Mock Artist' }), 'art_mocksrc_42');

  const top = deriveTopArtists([mockSong]);
  assert.equal(top.length, 1);
  assert.equal(top[0].source, 'mocksrc');
  assert.equal(top[0].id, 'art_mocksrc_42');

  const draft = songAssignmentDraft(mockSong);
  assert.equal(draft.creditedArtists[0].source, 'mocksrc');
  assert.equal(draft.release.source, 'mocksrc');
  assert.deepEqual(createQuickSongPatch(mockSong, { title: 'Updated', artist: 'Ignored', album: 'Ignored' }), { title: 'Updated' });

  assert.deepEqual(libraryEntityReference('album', { id: 'alb_mocksrc_7' }), {
    kind: 'album', source: 'mocksrc', id: 'alb_mocksrc_7',
  });

  const before = globalThis.localStorage;
  const store = new Map();
  globalThis.localStorage = { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v) };
  try {
    saveRecentSearchEntity({ type: 'artist', name: 'Same', source: 'local' }, 'U1');
    saveRecentSearchEntity({ type: 'artist', id: 'art_mocksrc_42', name: 'Same', source: 'mocksrc' }, 'U1');
    assert.equal(loadRecentSearchEntities('U1').length, 2);
    removeRecentSearchEntity({ type: 'artist', id: 'art_mocksrc_42', name: 'Same', source: 'mocksrc' }, 'U1');
    assert.equal(loadRecentSearchEntities('U1').length, 1);
  } finally {
    globalThis.localStorage = before;
  }
});
