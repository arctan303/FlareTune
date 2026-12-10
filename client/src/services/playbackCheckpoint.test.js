import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_CHECKPOINT_QUEUE_TRACKS,
  buildPlaybackCheckpointPayload,
  checkpointFingerprint,
  detectPlaybackDeviceLabel,
  getOrCreatePlaybackDeviceId,
  planCheckpointRestore,
  putPlaybackCheckpoint,
} from './playbackCheckpoint.js';

test('device identity persists stable deviceId and uses uniform Web deviceLabel', () => {
  const map = new Map();
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
  const first = getOrCreatePlaybackDeviceId(storage);
  const second = getOrCreatePlaybackDeviceId(storage);
  assert.ok(first.startsWith('web-'));
  assert.equal(first, second);

  assert.equal(detectPlaybackDeviceLabel({ userAgent: 'Mozilla/5.0 Chrome/120.0.0.0 Edg/120.0.0.0' }), 'Web');
  assert.equal(detectPlaybackDeviceLabel({ userAgent: 'Mozilla/5.0 Chrome/120.0.0.0 Safari/537.36' }), 'Web');
  assert.equal(detectPlaybackDeviceLabel({ userAgent: 'Mozilla/5.0 Firefox/120.0' }), 'Web');
  assert.equal(detectPlaybackDeviceLabel({ userAgent: 'Mozilla/5.0 Safari/605.1.15' }), 'Web');
  assert.equal(detectPlaybackDeviceLabel(), 'Web');
});

test('buildPlaybackCheckpointPayload caps queue to 50 tracks and checkpointFingerprint ignores positionSec', () => {
  const playlist = Array.from({ length: 65 }, (_, i) => ({ id: `track_${i}` }));
  const payload = buildPlaybackCheckpointPayload({
    currentSong: { id: 'track_5' },
    playlist: [{ id: 'track_5' }, ...playlist],
    progress: 42.3456,
    deviceId: 'web-1',
    deviceLabel: 'Web',
  });

  assert.equal(payload.trackId, 'track_5');
  assert.equal(payload.positionSec, 42.346);
  assert.equal(payload.queueTrackIds.length, MAX_CHECKPOINT_QUEUE_TRACKS);
  assert.equal(payload.queueIndex, 0);
  assert.equal(payload.deviceLabel, 'Web');

  const fpBase = checkpointFingerprint(payload);
  const fpDifferentPosition = checkpointFingerprint({ ...payload, positionSec: 189.9 });
  const fpDifferentTrack = checkpointFingerprint({ ...payload, trackId: 'track_6' });
  const fpDifferentIndex = checkpointFingerprint({ ...payload, queueIndex: 2 });
  const fpDifferentQueue = checkpointFingerprint({ ...payload, queueTrackIds: ['track_5', 'track_99'] });

  assert.equal(fpBase, fpDifferentPosition);
  assert.notEqual(fpBase, fpDifferentTrack);
  assert.notEqual(fpBase, fpDifferentIndex);
  assert.notEqual(fpBase, fpDifferentQueue);
});

test('putPlaybackCheckpoint sends CSRF, X-Requested-With, X-FlareTune-Expected-Account, and keepalive', async () => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, init });
    return new Response(JSON.stringify({ ok: true, data: { checkpoint: { trackId: 't1', revision: 2 } } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  const saved = await putPlaybackCheckpoint(
    { trackId: 't1', positionSec: 12, queueTrackIds: ['t1'], queueIndex: 0 },
    {
      base: '',
      fetchImpl,
      keepalive: true,
      authSession: { authenticated: true, csrfToken: 'csrf-xyz', user: { accountId: 'acc-1' } },
    },
  );
  assert.deepEqual(saved, { trackId: 't1', revision: 2 });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].init.method, 'PUT');
  assert.equal(requests[0].init.keepalive, true);
  assert.equal(requests[0].init.headers['X-CSRF-Token'], 'csrf-xyz');
  assert.equal(requests[0].init.headers['X-Requested-With'], 'FlareTune');
  assert.equal(requests[0].init.headers['X-FlareTune-Expected-Account'], 'acc-1');
});

test('planCheckpointRestore gracefully skips unavailableTrackIds and falls back to next playable track at position 0', () => {
  const plan = planCheckpointRestore({
    trackId: 'broken-1',
    positionSec: 88,
    queueIndex: 0,
    track: { id: 'broken-1', title: 'Broken', audio_url: '/a.mp3', availability: { status: 'unavailable' } },
    queueTracks: [
      { id: 'broken-1', title: 'Broken', audio_url: '/a.mp3', availability: { status: 'unavailable' } },
      { id: 'good-2', title: 'Good 2', audio_url: '/b.mp3', availability: { status: 'available' } },
      { id: 'good-3', title: 'Good 3', audio_url: '/c.mp3' },
    ],
    unavailableTrackIds: ['broken-1', 'deleted-9'],
  });

  assert.equal(plan.targetSong.id, 'good-2');
  assert.equal(plan.positionSec, 0);
  assert.equal(plan.originalTrackSkipped, true);
  assert.equal(plan.skippedCount, 2);
  assert.deepEqual(plan.playableQueue.map((s) => s.id), ['good-2', 'good-3']);
});
