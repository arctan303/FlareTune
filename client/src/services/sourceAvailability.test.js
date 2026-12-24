import test from 'node:test';
import assert from 'node:assert/strict';
import { isPlayableSong, trackToSong } from '../utils.js';
import { playlistSongView } from '../utils/playlistSongView.js';
import {
  applyEnabledSourcesSnapshot,
  applySourceStatus,
  effectiveAvailability,
  getSourceRuntimeStatus,
  resetSourceAvailabilityStore,
  sourceAvailabilityStore,
  subscribeSourceAvailabilityChanges,
} from './sourceAvailability.js';

const ytSong = {
  id: 'trk_youtube_abcd1234',
  source: 'youtube',
  title: '晴天',
  audio_url: '/media/yt-1',
  availability: { status: 'available' },
};
const localSong = { id: 'trk_loc_1234', source: 'local', title: '本地歌', audio_url: '/media/loc-1' };

test.beforeEach(() => {
  resetSourceAvailabilityStore();
});

test('cached available songs grey out immediately on live source disable and revive on re-enable', () => {
  assert.equal(isPlayableSong(ytSong), true);

  assert.equal(applySourceStatus('youtube', { enabled: false, status: 'disabled', epoch: 3 }), true);
  assert.equal(effectiveAvailability(ytSong).status, 'source_disabled');
  assert.equal(effectiveAvailability(ytSong).reason, 'SOURCE_DISABLED');
  assert.equal(isPlayableSong(ytSong), false, 'stale cached availability:available must not override disabled source');
  assert.equal(isPlayableSong(localSong), true, 'local songs are unaffected by external source disable');

  // Same status/epoch is idempotent (no redundant revision bumps).
  const revision = sourceAvailabilityStore.getState().revision;
  assert.equal(applySourceStatus('youtube', { enabled: false, status: 'disabled', epoch: 3 }), false);
  assert.equal(sourceAvailabilityStore.getState().revision, revision);

  assert.equal(applySourceStatus('youtube', { enabled: true, status: 'ready', epoch: 4 }), true);
  assert.equal(effectiveAvailability(ytSong).status, 'available');
  assert.equal(isPlayableSong(ytSong), true);
});

test('member-readable /api/sources snapshot treats omitted external sources as disabled and ignores stale reads', () => {
  const changes = [];
  const unsubscribe = subscribeSourceAvailabilityChanges(state => changes.push(state.revision));
  try {
    assert.equal(applyEnabledSourcesSnapshot([{ id: 'local', status: 'ready' }, { id: 'kugou', status: 'ready' }]), true);
    assert.equal(getSourceRuntimeStatus('youtube'), 'source_disabled');
    assert.equal(isPlayableSong(ytSong), false);
    assert.equal(isPlayableSong({ ...ytSong, id: 'trk_kugou_9', source: 'kugou' }), true);

    // A newer local toggle invalidates an older in-flight snapshot started at an earlier revision.
    const staleRevision = sourceAvailabilityStore.getState().revision;
    applySourceStatus('kugou', { enabled: false, status: 'disabled' });
    assert.equal(applyEnabledSourcesSnapshot(
      [{ id: 'local', status: 'ready' }, { id: 'kugou', status: 'ready' }, { id: 'youtube', status: 'ready' }],
      { startedRevision: staleRevision },
    ), false, 'late snapshot started before local disable is discarded');
    assert.equal(isPlayableSong({ ...ytSong, id: 'trk_kugou_9', source: 'kugou' }), false);
    assert.ok(changes.length >= 2);
  } finally {
    unsubscribe();
  }
});

test('re-enabling a source never revives an individually removed track, and trackToSong keeps stream reference', () => {
  applySourceStatus('youtube', { enabled: false });
  applySourceStatus('youtube', { enabled: true });
  const removed = { ...ytSong, availability: { status: 'removed' } };
  assert.equal(isPlayableSong(removed), false);

  // Cached source_disabled is a source-derived status: live enabled source revives it
  // without waiting for per-track cache refetch, while stream reference stays intact.
  const serverDisabled = trackToSong({
    id: 'trk_youtube_srv1', source: 'youtube', title: 'Y', mediaUrl: '/media/srv1',
    availability: { status: 'source_disabled' }, capabilities: { stream: true },
  });
  assert.equal(serverDisabled.audio_url, '/media/srv1', 'stream reference kept for queue structure checks');
  assert.equal(isPlayableSong(serverDisabled), true);

  applySourceStatus('youtube', { enabled: false });
  assert.equal(isPlayableSong(serverDisabled), false);
  applySourceStatus('youtube', { enabled: true });
  assert.equal(isPlayableSong(serverDisabled), true);

  assert.equal(trackToSong({ id: 'trk_loc_no', source: 'local', mediaUrl: '/x', capabilities: { stream: false } }).audio_url, '');
});

test('playlistSongView keeps grey songs in visible list for management while excluding them from playable', () => {
  applySourceStatus('youtube', { enabled: false });
  const view = playlistSongView([localSong, ytSong], {});
  assert.deepEqual(view.visible.map(song => song.id), [localSong.id, ytSong.id]);
  assert.deepEqual(view.playable.map(song => song.id), [localSong.id]);
});
