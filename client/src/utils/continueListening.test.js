import assert from 'node:assert/strict';
import test from 'node:test';
import { continueListening } from './continueListening.js';

const hour = 3_600_000;
const now = 1_800_000_000_000;
const cutoff = now - 30 * 24 * hour;
const item = (id, props) => ({
  id, playedAt: now, playCount: 2, lastManualAt: now, manualCount: 2, lastEventId: id,
  audio_url: '/media/' + id, ...props,
});
const playlist = (id, props) => item(id, { kind: 'playlist', ...props });
const cards = data => continueListening(data, now).map(row => row.key);

test('the shelf never fills with visits, metadata, unavailable tracks or unrelated songs', () => {
  assert.deepEqual(cards({}), []);
  assert.deepEqual(cards({
    history: [item('first', { artist: 'A', album: 'B', manualCount: 1 }),
      item('expired', { playedAt: cutoff - 1 }), item('offline', { audio_url: '' })],
    artistHistory: [item('A', { manualCount: 1, playCount: 50 }), item('inactive', { lastManualAt: cutoff - 1 })],
    collectionHistory: [item('B', { kind: 'album' }), playlist('empty'), playlist('gone'),
      playlist('looped', { manualCount: 1, playCount: 300 })],
    playlistIds: new Set(['looped']),
  }), ['song:first']);
});

test('a one-song favorite can qualify after two deliberate visits and replaces exactly its matching event', () => {
  const input = {
    history: [item('once', { lastEventId: 'event' }), item('another', { lastEventId: 'event2' })],
    collectionHistory: [playlist('favorite', { lastEventId: 'event' })],
    playlistIds: new Set(['favorite']),
  };
  assert.deepEqual(cards(input), ['song:another', 'playlist:favorite']);
  assert.deepEqual(cards({ ...input, playlistIds: new Set() }), ['song:another', 'song:once']);
  const artistHistory = [item('a', { lastEventId: 'event', playCount: 3 })];
  assert.deepEqual(cards({ ...input, artistHistory }), ['song:another', 'artist:a']);
});

test('manual recency beats automatic playback, with a bounded frequency boost and stable ties', () => {
  const history = [
    item('auto', { manualCount: 0, lastManualAt: null }),
    item('old', { lastManualAt: cutoff - 1, playedAt: now - 1 }),
    item('d', { lastManualAt: now - 5 * hour, playCount: 1024 }),
    item('a', { lastManualAt: now - hour, playCount: 1 }),
    item('b', { lastManualAt: now - hour, playCount: 1 }),
    item('c', { lastManualAt: now - 2 * hour, playCount: 8 }),
    item('cutoff', { playedAt: cutoff, lastManualAt: cutoff }),
  ];
  const expected = ['song:c', 'song:a', 'song:b', 'song:d', 'song:cutoff', 'song:auto', 'song:old'];
  assert.deepEqual(cards({ history }), expected);
  assert.deepEqual(cards({ history: history.reverse() }), expected);
});

test('mixed card limits preserve two tracks, playlist, track, artist then backfill with tracks', () => {
  const ids = Array.from({ length: 10 }, (_, i) => 'p' + i);
  const result = cards({
    history: Array.from({ length: 50 }, (_, i) => item('s' + String(i).padStart(2, '0'))),
    artistHistory: ids.map((_, i) => item('a' + i)),
    collectionHistory: ids.map(id => playlist(id)),
    playlistIds: new Set(ids),
  });
  assert.equal(result.length, 27);
  assert.equal(result.filter(key => key.startsWith('playlist:')).length, 5);
  assert.equal(result.filter(key => key.startsWith('artist:')).length, 4);
  assert.deepEqual(result.slice(0, 5), ['song:s00', 'song:s01', 'playlist:p0', 'song:s02', 'artist:a0']);
});
