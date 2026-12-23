import assert from 'node:assert/strict';
import test from 'node:test';
import { planCheckpointRestore } from './playbackCheckpoint.js';

test('checkpoint restore strips persisted quality parameters from restored songs', () => {
  const dirty = { id: 'trk_kugou_1', title: 'Song', audio_url: '/media/tracks/trk_kugou_1?quality=lossless' };
  const dirtyNext = { id: 'trk_youtube_2', title: 'Next', audio_url: '/media/tracks/trk_youtube_2?quality=high&keep=1' };
  const plan = planCheckpointRestore({
    trackId: dirty.id,
    positionSec: 32,
    queueIndex: 0,
    track: dirty,
    queueTracks: [dirty, dirtyNext],
    unavailableTrackIds: [],
  });
  assert.equal(plan.targetSong.audio_url, '/media/tracks/trk_kugou_1');
  assert.deepEqual(plan.playableQueue.map(song => song.audio_url), [
    '/media/tracks/trk_kugou_1',
    '/media/tracks/trk_youtube_2?keep=1',
  ]);
  assert.equal(plan.positionSec, 32);
});
