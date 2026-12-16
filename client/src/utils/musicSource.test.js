import assert from 'node:assert/strict';
import test from 'node:test';
import { isYouTubeEntity, canUseLocalSongLibrary, canReferenceAccountSong, songSourceMetadata, artistIdentity, artistFromSong,
  canRestartYouTubeSongSearch, continuedSongSearchWarnings, youtubeSearchWarning } from './musicSource.js';
import { parsePathname, formatPath } from './navigation.js';
import { saveRecentSearchEntity, loadRecentSearchEntities, removeRecentSearchEntity } from './searchHistory.js';

test('YouTube identity survives metadata-only queues and does not turn local ids into YouTube ids', () => {
  assert.equal(isYouTubeEntity('yt:QBtVFL0Qefs'), true);
  assert.equal(isYouTubeEntity({ id: 'yt:QBtVFL0Qefs' }), true);
  assert.equal(isYouTubeEntity({ source: 'youtube' }), true);
  assert.equal(canUseLocalSongLibrary({ id: 'yt:QBtVFL0Qefs' }), false);
  assert.equal(canUseLocalSongLibrary({ id: 'local', source: 'r2' }), true);
  assert.equal(canUseLocalSongLibrary('local'), true);
});

test('the same named local and YouTube artists retain separate deep links and histories', () => {
  const yt = { id: 'yt:artist:UCsame', name: 'Same Artist', source: 'youtube' };
  const local = { name: 'Same Artist' };
  assert.notEqual(artistIdentity(yt), artistIdentity(local));
  const url = formatPath({ type: 'artist', ...yt, view: 'albums' });
  assert.equal(url, '/artist/yt%3Aartist%3AUCsame/albums');
  assert.deepEqual(parsePathname(url), { type: 'artist', name: yt.id, id: yt.id, source: 'youtube', view: 'albums' });
  const before = globalThis.localStorage;
  const values = new Map();
  globalThis.localStorage = { getItem: key => values.get(key), setItem: (key,value) => values.set(key,value) };
  try {
    saveRecentSearchEntity({ type: 'artist', ...local }, 'A');
    saveRecentSearchEntity({ type: 'artist', ...yt }, 'A');
    assert.equal(loadRecentSearchEntities('A').length, 2);
    saveRecentSearchEntity({ type: 'artist', ...yt, id: 'yt:artist:UCsAME' }, 'A');
    assert.equal(loadRecentSearchEntities('A').length, 3, 'upstream ids remain case sensitive');
    removeRecentSearchEntity({ type:'artist', id:'yt:artist:UCsAME', source:'youtube' }, 'A');
    removeRecentSearchEntity({ type: 'artist', ...yt }, 'A');
    assert.deepEqual(loadRecentSearchEntities('A'), [{ type: 'artist', ...local }]);
  } finally { globalThis.localStorage = before; }
});

test('song artist links preserve the upstream browse id, including raw upstream ids', () => {
  const song = { id: 'yt:QBtVFL0Qefs', artist: 'A', cover_url: '/media/youtube/image?url=x', artists: [{ id: 'UCa', name: 'A' }] };
  assert.deepEqual(artistFromSong(song), { id: 'yt:artist:UCa', name: 'A', source: 'youtube', coverUrl: song.cover_url });
  assert.equal(artistFromSong({ ...song, artists: [{ id: 'yt:artist:UCa', name: 'A' }] }).id, 'yt:artist:UCa');
});

test('name-only artist links keep the song source available for lookup', () => {
  for (const source of ['local', 'youtube']) {
    const artist = artistFromSong({ source, artist: 'Same Artist' });
    assert.equal(artist.id, undefined);
    assert.equal(artist.source, source);
    assert.equal(formatPath({ type: 'artist', ...artist }), `/artist/Same%20Artist?source=${source}`);
  }
});

test('stable library artist links round trip their exact id from either source', () => {
  for (const [id, source] of [['art_loc_sample', 'local'], ['art_youtube_UCsample', 'youtube']]) {
    const href = formatPath({ type: 'artist', id, name: 'Same artist', view: 'albums' });
    assert.deepEqual(parsePathname(href), { type: 'artist', id, source, view: 'albums', name: id });
    assert.equal(artistIdentity({ id, name: 'Same artist' }), id);
    assert.equal(artistFromSong({ source, artist: 'Same artist', artistId: id }).id, id);
  }
});

test('YouTube source failures are visible while an unconfigured optional source remains quiet', () => {
  assert.equal(youtubeSearchWarning([{ source:'youtube', code:'not_configured' }]), '');
  assert.match(youtubeSearchWarning([{ source:'youtube', code:'unavailable' }]), /暂时不可用/);
  assert.match(youtubeSearchWarning([{ source:'youtube', code:'rate_limited' }]), /频繁/);
  assert.equal(youtubeSearchWarning([{ source:'other', code:'unavailable' }]), '');
});

test('partial YouTube song search can continue, while source fallback can restart the search', () => {
  const partial = { source: 'youtube', code: 'rate_limited', reason: 'YOUTUBE_SEARCH_CONTINUATION_PARTIAL' };
  const fallback = { source: 'youtube', code: 'unavailable', reason: 'YOUTUBE_SEARCH_CONTINUATION_UNAVAILABLE' };
  assert.match(youtubeSearchWarning([partial]), /继续加载/);
  assert.equal(canRestartYouTubeSongSearch([partial]), false);
  assert.equal(canRestartYouTubeSongSearch([fallback]), true);
  assert.equal(canRestartYouTubeSongSearch([{ source: 'youtube', code: 'not_configured' }]), false);
  assert.equal(canRestartYouTubeSongSearch([{ source: 'youtube', code: 'language_filter' }]), false);
});

test('successful later pages clear resumable warnings and retain warnings for skipped YouTube pages', () => {
  const partial = { source: 'youtube', code: 'rate_limited', reason: 'YOUTUBE_SEARCH_CONTINUATION_PARTIAL' };
  const fallback = { source: 'youtube', code: 'unavailable', reason: 'YOUTUBE_SEARCH_CONTINUATION_UNAVAILABLE' };
  assert.deepEqual(continuedSongSearchWarnings([partial], []), []);
  const afterSuccess = continuedSongSearchWarnings([fallback], []);
  assert.deepEqual(afterSuccess, [fallback]);
  const afterPartial = continuedSongSearchWarnings(afterSuccess, [partial]);
  assert.deepEqual(afterPartial, [fallback]);
  assert.equal(canRestartYouTubeSongSearch(afterPartial), true);
  assert.match(youtubeSearchWarning(afterPartial), /暂时不可用/);
});


test('account references accept local and canonical YouTube songs without granting catalog editing', () => {
  for (const song of ['local', {id:'local'}, 'yt:QBtVFL0Qefs', {id:'yt:QBtVFL0Qefs',source:'youtube'}]) {
    assert.equal(canReferenceAccountSong(song),true);
  }
  assert.equal(canUseLocalSongLibrary('yt:QBtVFL0Qefs'),false);
  for (const bad of [null, '', {}, 'yt:artist:UCtest', 'yt:album:MPREb_a', 'yt:short', ' yt:short ', {id:'local',source:'youtube'}]) {
    assert.equal(canReferenceAccountSong(bad),false);
  }
});

test('browser source metadata retains public stable references without transient player fields', () => {
  const song={id:'yt:QBtVFL0Qefs',source:'youtube',sourceId:'wrong',artists:[{id:'yt:artist:UCtest',name:'A',privateValue:'omit'}],
    albumId:'yt:album:MPREb_a',url:'https://example.invalid/signed',accessToken:'omit'};
  assert.deepEqual(songSourceMetadata(song),{source:'youtube',sourceId:'QBtVFL0Qefs',
    artists:[{id:'yt:artist:UCtest',name:'A'}],albumId:'yt:album:MPREb_a'});
  assert.deepEqual(songSourceMetadata({id:'local'}),{});
});

test('credits retain a canonical artist independent of the recording source', () => {
  const primary = { id: 'art_loc_jay', name: '周杰伦', source: 'local' };
  const recording = { source: 'youtube', id: 'trk_youtube_test', artists: [primary], artist: primary.name };
  assert.deepEqual(artistFromSong(recording), { ...primary, coverUrl: undefined });
  assert.deepEqual(songSourceMetadata(recording).artists, [primary]);
  const external = { source: 'local', id: 'trk_loc_song', artistId: 'art_youtube_UCtest', artist: 'Artist' };
  assert.equal(artistFromSong(external).source, 'youtube');
  assert.equal(artistFromSong(external).id, 'art_youtube_UCtest');
  assert.equal(artistIdentity({ ...primary, canonicalArtistId: 'art_youtube_UCtest' }), 'art_youtube_UCtest');
});
