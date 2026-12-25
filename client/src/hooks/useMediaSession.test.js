import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MEDIA_SESSION_ACTIONS,
  buildMediaSessionMetadata,
  registerMediaSessionActionHandlers,
  selectMediaSessionArtwork,
  syncMediaSessionPositionState,
} from './useMediaSession.js';

test('selectMediaSessionArtwork protects unready private media URLs, supports native same-origin URLs, and falls back to favicon', () => {
  const registry = {
    isPrivateMediaUrl: (url) => Boolean(url && url.startsWith('/api/media/')),
    getReadySource: (url) => (url === '/api/media/ready' ? 'blob:ready-1' : null),
  };

  assert.equal(selectMediaSessionArtwork('https://cdn.example/cover.jpg', '', registry), 'https://cdn.example/cover.jpg');
  assert.equal(selectMediaSessionArtwork('', '', registry), '/favicon.png');
  assert.equal(selectMediaSessionArtwork('/api/media/pending', 'blob:stale', registry), '/favicon.png');
  assert.equal(selectMediaSessionArtwork('/api/media/ready', 'blob:ready-1', registry), 'blob:ready-1');

  const directRegistry = {
    shouldLoadPrivately: () => false,
    isPrivateMediaUrl: (url) => Boolean(url && url.startsWith('/media/')),
    getReadySource: (url, fallback = null) => (url === '/media/error' ? fallback : (url === '/media/ready' ? url : null)),
  };
  assert.equal(selectMediaSessionArtwork('/media/ready', '/media/ready', directRegistry), '/media/ready');
  assert.equal(selectMediaSessionArtwork('/media/pending', '/media/pending', directRegistry), '/media/pending');
  assert.equal(selectMediaSessionArtwork('/media/error', '/media/error', directRegistry), '/favicon.png');
});

test('buildMediaSessionMetadata populates title, artist, album, and artwork sizes', () => {
  class FakeMediaMetadata {
    constructor(init) { Object.assign(this, init); }
  }
  const meta = buildMediaSessionMetadata(
    { title: 'Starlight', artist: 'Muse', album: 'Black Holes', cover_url: 'https://cdn.example/art.png' },
    {
      MediaMetadataImpl: FakeMediaMetadata,
      registry: { isPrivateMediaUrl: () => false },
      translate: (s) => s,
      formatArtist: (a) => a,
    },
  );
  assert.equal(meta.title, 'Starlight');
  assert.equal(meta.artist, 'Muse');
  assert.equal(meta.album, 'Black Holes');
  assert.equal(meta.artwork.length, 6);
  assert.equal(meta.artwork[0].src, 'https://cdn.example/art.png');
  assert.equal('type' in meta.artwork[0], false);
});

test('syncMediaSessionPositionState clamps position to duration and ignores invalid durations', () => {
  const calls = [];
  const mediaSession = {
    setPositionState: (state) => calls.push(state),
  };
  assert.equal(syncMediaSessionPositionState(mediaSession, { duration: 0, position: 10 }), false);
  assert.equal(syncMediaSessionPositionState(mediaSession, { duration: NaN, position: 10 }), false);
  assert.equal(syncMediaSessionPositionState(mediaSession, { duration: 120, position: 150, playbackRate: 1.25 }), true);
  assert.deepEqual(calls[0], { duration: 120, position: 120, playbackRate: 1.25 });

  assert.equal(syncMediaSessionPositionState(mediaSession, { duration: 120, position: -5 }), true);
  assert.deepEqual(calls[1], { duration: 120, position: 0, playbackRate: 1 });
});

test('registerMediaSessionActionHandlers registers supported actions and clears them on cleanup', () => {
  const registered = new Map();
  const mediaSession = {
    setActionHandler: (action, handler) => {
      if (action === 'stop') throw new Error('unsupported');
      registered.set(action, handler);
    },
  };
  const actions = {};
  for (const name of MEDIA_SESSION_ACTIONS) actions[name] = () => name;

  const cleanup = registerMediaSessionActionHandlers(mediaSession, actions);
  assert.equal(typeof registered.get('play'), 'function');
  assert.equal(typeof registered.get('seekto'), 'function');
  assert.equal(registered.has('stop'), false);

  cleanup();
  assert.equal(registered.get('play'), null);
  assert.equal(registered.get('nexttrack'), null);
});
