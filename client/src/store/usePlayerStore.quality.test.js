import test from 'node:test';
import assert from 'node:assert/strict';
import { AUDIO_QUALITY_STORAGE_KEY, writeStoredAudioQuality } from '../../../shared/audioQuality.js';

const storageValues = new Map();
const localStorage = {
  getItem: key => storageValues.get(key) ?? null,
  setItem: (key, value) => storageValues.set(key, String(value)),
  removeItem: key => storageValues.delete(key),
};
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage });
Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage } });
Object.defineProperty(globalThis, 'document', {
  configurable: true,
  value: { documentElement: { classList: { contains: () => false } } },
});
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });

const { usePlayerStore } = await import('./usePlayerStore.js');

const externalSong = id => ({
  id: `trk_youtube_${id}`,
  source: 'youtube',
  title: `External ${id}`,
  audio_url: `/media/tracks/trk_youtube_${id}`,
  duration: 180,
  availability: { status: 'available' },
});
const localSong = id => ({
  id: `trk_loc_${id}`,
  source: 'local',
  title: `Local ${id}`,
  audio_url: `/media/tracks/trk_loc_${id}`,
  duration: 180,
  availability: { status: 'available' },
});

test('selectSongForPlayback applies local quality tier to external songs only and leaves clean playlists', () => {
  storageValues.clear();
  writeStoredAudioQuality('lossless');
  usePlayerStore.setState({ currentSong: null, playlist: [], audioRef: null, playMode: 'sequence' });
  const a = externalSong('a');
  const b = externalSong('b');
  const c = localSong('c');
  usePlayerStore.getState().playSong(a, [a, b, c]);
  let state = usePlayerStore.getState();
  assert.equal(state.currentSong.audio_url, '/media/tracks/trk_youtube_a?quality=lossless');
  assert.equal(a.audio_url, '/media/tracks/trk_youtube_a');
  assert.deepEqual(state.playlist.map(song => song.audio_url), [
    '/media/tracks/trk_youtube_a',
    '/media/tracks/trk_youtube_b',
    '/media/tracks/trk_loc_c',
  ]);

  // Changing quality only affects the next selected song; the playing URL stays locked.
  writeStoredAudioQuality('standard');
  state = usePlayerStore.getState();
  assert.equal(state.currentSong.audio_url, '/media/tracks/trk_youtube_a?quality=lossless');
  state.playNext();
  state = usePlayerStore.getState();
  assert.equal(state.currentSong.id, 'trk_youtube_b');
  assert.equal(state.currentSong.audio_url, '/media/tracks/trk_youtube_b?quality=standard');

  state.playSong(c, [c]);
  assert.equal(usePlayerStore.getState().currentSong.audio_url, '/media/tracks/trk_loc_c');
});

test('player persistence and hydration strip quality parameters from current song and queue', () => {
  storageValues.clear();
  writeStoredAudioQuality('lossless');
  usePlayerStore.setState({ currentSong: null, playlist: [], audioRef: null, playMode: 'sequence' });
  const a = externalSong('x');
  const b = externalSong('y');
  usePlayerStore.getState().playSong(a, [a, b]);
  const state = usePlayerStore.getState();
  assert.ok(state.currentSong.audio_url.includes('quality=lossless'));

  const persisted = usePlayerStore.persist.getOptions().partialize(state);
  assert.equal(persisted.currentSong.audio_url, '/media/tracks/trk_youtube_x');
  assert.deepEqual(persisted.playlist.map(song => song.audio_url), [
    '/media/tracks/trk_youtube_x',
    '/media/tracks/trk_youtube_y',
  ]);

  const dirtyPersisted = {
    currentSong: { ...externalSong('x'), audio_url: '/media/tracks/trk_youtube_x?quality=lossless' },
    playlist: [{ ...externalSong('x'), audio_url: '/media/tracks/trk_youtube_x?quality=lossless&keep=1' }],
  };
  const merged = usePlayerStore.persist.getOptions().merge(dirtyPersisted, state);
  assert.equal(merged.currentSong.audio_url, '/media/tracks/trk_youtube_x');
  assert.equal(merged.playlist[0].audio_url, '/media/tracks/trk_youtube_x?keep=1');
  assert.equal(storageValues.get(AUDIO_QUALITY_STORAGE_KEY), 'lossless');
});

test('restored and first-play external songs apply the stored quality without rewriting a started track', async () => {
  storageValues.clear();
  writeStoredAudioQuality('standard');
  const a = externalSong('restore');
  const audio = { paused: true, currentTime: 0, src: 'https://media.test/a', play: () => Promise.resolve() };
  usePlayerStore.setState({
    currentSong: a,
    playlist: [a],
    audioRef: { current: audio },
    isPlaying: false,
    shouldAutoPlay: false,
    progress: 0,
    playMode: 'sequence',
  });

  // Hydrated external currentSong has a clean URL; first play applies the stored tier.
  usePlayerStore.getState().togglePlay();
  let state = usePlayerStore.getState();
  assert.equal(state.currentSong.audio_url, '/media/tracks/trk_youtube_restore?quality=standard');
  assert.equal(a.audio_url, '/media/tracks/trk_youtube_restore');
  assert.equal(state.shouldAutoPlay, true);

  // A paused restore keeps the clean URL until playback actually starts.
  usePlayerStore.setState({ currentSong: null, playlist: [], audioRef: null, shouldAutoPlay: false });
  writeStoredAudioQuality('lossless');
  usePlayerStore.getState().setCurrentSong(externalSong('direct'));
  state = usePlayerStore.getState();
  assert.equal(state.currentSong.audio_url, '/media/tracks/trk_youtube_direct');
  usePlayerStore.setState({
    playlist: [externalSong('direct')],
    audioRef: { current: audio },
    isPlaying: false,
    shouldAutoPlay: false,
  });
  usePlayerStore.getState().togglePlay();
  state = usePlayerStore.getState();
  assert.equal(state.currentSong.audio_url, '/media/tracks/trk_youtube_direct?quality=lossless');

  // A started external track with a quality URL is locked even after preference changes.
  writeStoredAudioQuality('standard');
  const playing = {
    ...externalSong('locked'),
    audio_url: '/media/tracks/trk_youtube_locked?quality=lossless',
  };
  usePlayerStore.setState({
    currentSong: playing,
    playlist: [playing],
    audioRef: { current: audio },
    isPlaying: false,
    shouldAutoPlay: false,
  });
  usePlayerStore.getState().togglePlay();
  assert.equal(usePlayerStore.getState().currentSong.audio_url, '/media/tracks/trk_youtube_locked?quality=lossless');
});
