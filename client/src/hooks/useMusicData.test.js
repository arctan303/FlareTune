import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundModuleHarness } from '../test/fullscreenBackgroundHarness.js';

function fixture() {
  const favoriteSongs = [{ id: 'trk_kg_other', title: '其他歌曲', audio_url: '/media/tracks/trk_kg_other' }];
  const accountState = {
    subject: 'acct',
    playlists: [{ id: 'fav', kind: 'favorite', revision: 1 }],
    details: { fav: { revision: 1, songs: favoriteSongs } },
  };
  const uiState = { authSession: { authenticated: true, user: { accountId: 'acct' } } };
  const queueSong = {
    id: 'trk_kg_queued',
    source: 'kugou',
    title: '队列歌曲',
    artist: '凤凰传奇',
    audio_url: '/media/tracks/trk_kg_queued?quality=standard',
    cover_url: '/old-queue-cover.jpg',
    capabilities: { stream: true, seek: true },
    availability: { status: 'available' },
  };
  const playerState = {
    currentSong: {
      id: 'trk_kg_playing',
      source: 'kugou',
      title: '自由飞翔',
      artist: '凤凰传奇',
      audio_url: '/media/tracks/trk_kg_playing?quality=high',
      cover_url: '/old-cover.jpg',
      capabilities: { stream: true, seek: true },
      availability: { status: 'available', reason: null },
    },
    playlist: [],
  };
  playerState.playlist = [playerState.currentSong, queueSong];
  const player = {
    getState: () => playerState,
    setState: update => Object.assign(playerState, typeof update === 'function' ? update(playerState) : update),
  };
  const harness = createBackgroundModuleHarness({
    file: new URL('./useMusicData.js', import.meta.url),
    exportName: 'useMusicData',
    render: module => module.useMusicData(),
    modules: {
      '../utils.js': { hydratePlaylistIndex: playlist => playlist },
      '../store/usePlayerStore.js': { usePlayerStore: player },
      '../store/useUIStore.js': { useUIStore: selector => selector(uiState) },
      '../accountPlaylists.js': { refreshAccountBrowsing: async () => {}, useAccountPlaylists: (selector = state => state) => selector(accountState) },
    },
  });
  return { harness, accountState, playerState };
}

test('adding the playing Kugou song to favorites refreshes metadata without replacing its playback URL', () => {
  const { harness, accountState, playerState } = fixture();
  harness.render();
  assert.equal(playerState.currentSong.audio_url, '/media/tracks/trk_kg_playing?quality=high');

  accountState.details.fav = {
    revision: 2,
    songs: [
      accountState.details.fav.songs[0],
      {
        id: 'trk_kg_playing',
        source: 'kugou',
        title: '自由飞翔 (新版)',
        artist: '凤凰传奇',
        audio_url: '/media/tracks/trk_kg_playing',
        cover_url: '/new-cover.jpg',
        capabilities: { stream: true },
        availability: { status: 'available' },
      },
      {
        id: 'trk_kg_queued',
        source: 'kugou',
        title: '队列歌曲 (新版)',
        artist: '凤凰传奇',
        audio_url: '/media/tracks/trk_kg_queued',
        cover_url: '/new-queue-cover.jpg',
        capabilities: { stream: true },
        availability: { status: 'available' },
      },
    ],
  };
  harness.render();

  assert.equal(playerState.currentSong.audio_url, '/media/tracks/trk_kg_playing?quality=high');
  assert.equal(playerState.currentSong.title, '自由飞翔 (新版)');
  assert.equal(playerState.currentSong.cover_url, '/new-cover.jpg');
  assert.deepEqual(playerState.currentSong.capabilities, { stream: true, seek: true });
  assert.deepEqual(playerState.currentSong.availability, { status: 'available' });

  const queued = playerState.playlist.find(song => song.id === 'trk_kg_queued');
  assert.equal(queued.audio_url, '/media/tracks/trk_kg_queued?quality=standard');
  assert.equal(queued.title, '队列歌曲 (新版)');
  assert.equal(queued.cover_url, '/new-queue-cover.jpg');
  harness.unmount();
});

test('YouTube external tracks keep their quality-bearing playback URL too', () => {
  const { harness } = fixture();
  const playing = {
    id: 'trk_youtube_dQw4w9WgXcQ',
    source: 'youtube',
    title: 'YT Song',
    audio_url: '/media/tracks/trk_youtube_dQw4w9WgXcQ?quality=high',
    capabilities: { stream: true, seek: true },
    availability: { status: 'available' },
  };
  const favorite = { ...playing, title: 'YT Song (New)', audio_url: '/media/tracks/trk_youtube_dQw4w9WgXcQ' };
  const merged = harness.exports.mergeFavoriteSongMetadata(playing, favorite);
  assert.equal(merged.audio_url, '/media/tracks/trk_youtube_dQw4w9WgXcQ?quality=high');
  assert.equal(merged.title, 'YT Song (New)');
  harness.unmount();
});

test('availability refreshes from favorites (including track-level deletion) while playback resource stays frozen', () => {
  const { harness, accountState, playerState } = fixture();
  harness.render();
  const originalAudioUrl = playerState.currentSong.audio_url;
  const originalCapabilities = playerState.currentSong.capabilities;

  accountState.details.fav = {
    revision: 3,
    songs: [{
      id: 'trk_kg_playing',
      source: 'kugou',
      audio_url: '/media/tracks/trk_kg_playing',
      capabilities: { stream: false },
      availability: { status: 'deleted', reason: 'Track has been deleted' },
    }],
  };
  harness.render();

  assert.deepEqual(playerState.currentSong.availability, { status: 'deleted', reason: 'Track has been deleted' });
  assert.equal(playerState.currentSong.audio_url, originalAudioUrl);
  assert.equal(playerState.currentSong.capabilities, originalCapabilities);
  harness.unmount();
});
