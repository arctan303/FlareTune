import test from 'node:test';
import assert from 'node:assert/strict';

import {
  extractSaveableQueueTrackIds,
  saveQueueAsPlaylist,
  validateQueuePlaylistName,
} from './saveQueueAsPlaylist.js';

test('extractSaveableQueueTrackIds preserves order, deduplicates, skips deleted/invalid items, and caps at max', () => {
  const playlist = [
    { id: 'trk_loc_1', title: 'One' },
    { id: 'trk_loc_2', title: 'Two' },
    { id: 'trk_loc_1', title: 'Duplicate One' },
    { id: 'trk_loc_del', title: 'Deleted', availability: { status: 'deleted' } },
    { id: 'bad id with spaces', title: 'Invalid' },
    { id: 'trk_loc_3', title: 'Three' },
    { id: 'trk_loc_4', title: 'Four' },
  ];

  const result = extractSaveableQueueTrackIds(playlist, 3);
  assert.deepEqual(result, {
    trackIds: ['trk_loc_1', 'trk_loc_2', 'trk_loc_3'],
    truncatedCount: 1,
    skippedCount: 2,
  });
});

test('validateQueuePlaylistName trims and enforces 1..40 code point bounds', () => {
  assert.equal(validateQueuePlaylistName('  深夜队列  '), '深夜队列');
  assert.equal(validateQueuePlaylistName('   '), null);
  assert.equal(validateQueuePlaylistName('a'.repeat(41)), null);
  assert.equal(validateQueuePlaylistName('a'.repeat(40)), 'a'.repeat(40));
});

test('saveQueueAsPlaylist posts ordered unique trackIds via createPlaylist contract', async () => {
  const calls = [];
  const saved = await saveQueueAsPlaylist({
    name: '  当前播放队列  ',
    playlist: [
      { id: 'trk_loc_a', title: 'A' },
      { id: 'trk_youtube_abcdefghijk', title: 'B' },
      { id: 'trk_loc_a', title: 'A dup' },
    ],
    idempotencyKey: 'queue_test_1',
    createPlaylist: async (input) => {
      calls.push(input);
      return { outcome: 'applied', playlist: { id: 'pl_1', name: input.name, songCount: input.trackIds.length } };
    },
  });

  assert.deepEqual(calls, [{
    name: '当前播放队列',
    trackIds: ['trk_loc_a', 'trk_youtube_abcdefghijk'],
    idempotencyKey: 'queue_test_1',
  }]);
  assert.equal(saved.name, '当前播放队列');
  assert.equal(saved.savedCount, 2);
  assert.equal(saved.truncatedCount, 0);

  await assert.rejects(
    () => saveQueueAsPlaylist({ name: '   ', playlist: [{ id: 'trk_loc_a' }], createPlaylist: async () => {} }),
    (err) => err.code === 'INVALID_NAME',
  );
  await assert.rejects(
    () => saveQueueAsPlaylist({ name: 'Valid', playlist: [], createPlaylist: async () => {} }),
    (err) => err.code === 'EMPTY_QUEUE',
  );
});
