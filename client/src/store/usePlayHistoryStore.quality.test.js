import assert from 'node:assert/strict';
import test from 'node:test';

const memoryStore = new Map();
globalThis.localStorage = {
  getItem: (key) => memoryStore.get(key) ?? null,
  setItem: (key, value) => memoryStore.set(key, String(value)),
  removeItem: (key) => memoryStore.delete(key),
  clear: () => memoryStore.clear(),
};
globalThis.window = { localStorage: globalThis.localStorage };
globalThis.document = { documentElement: { classList: { contains: () => false } } };
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });

const { usePlayHistoryStore } = await import('./usePlayHistoryStore.js');

test('persisted past queues keep clean audio URLs without quality parameters', () => {
  memoryStore.clear();
  const store = usePlayHistoryStore.getState();
  store.setSubject('acc-1');
  store.recordPastQueue({
    songs: [
      { id: 'trk_kugou_1', title: 'Song', artist: 'Artist', audio_url: '/media/tracks/trk_kugou_1?quality=lossless' },
      { id: 'trk_loc_2', title: 'Local', artist: 'Artist', audio_url: '/media/tracks/trk_loc_2' },
    ],
    currentSong: { id: 'trk_kugou_1', title: 'Song', artist: 'Artist', audio_url: '/media/tracks/trk_kugou_1?quality=lossless' },
  });
  const stored = JSON.parse(memoryStore.get('music-play-history-v2')).state;
  assert.deepEqual(stored.pastQueues[0].songs.map(song => song.audio_url), [
    '/media/tracks/trk_kugou_1',
    '/media/tracks/trk_loc_2',
  ]);
});
