import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';

function fixture({ artist, inView = true, active = true }) {
  const queued = [];
  const fetches = [];
  const cache = new Map();
  const windowTarget = new EventTarget();
  const harness = createBackgroundModuleHarness({
    file: new URL('./useArtistCardPhoto.js', import.meta.url),
    exportName: 'useArtistCardPhoto',
    modules: {
      '../services/apiBase.js': { getApiBaseUrl: () => '' },
      '../services/authenticatedFetch.js': {
        authenticatedFetch: async (url, options) => {
          fetches.push({ url, options });
          return { ok: true, json: async () => ({ data: { primary: '/fallback.png' } }) };
        },
      },
      '../store/useUIStore.js': { useUIStore: selector => selector({ authSession: { authenticated: true, user: { accountId: 'acc1' } } }) },
      '../utils/artistPhotoResources.js': {
        createArtistCardPhotoQueue: () => (key, load, onSuccess) => {
          const item = { key, load, onSuccess, cancelled: false };
          queued.push(item);
          return () => { item.cancelled = true; };
        },
      },
      '../utils/musicSource.js': {
        parseEntitySource: value => {
          const raw = typeof value === 'object' ? value?.id : value;
          const source = typeof value === 'object' ? value?.source : null;
          const id = String(raw || '');
          if (source === 'youtube' || id.startsWith('yt:') || id.startsWith('art_youtube_')) return 'youtube';
          if (id.startsWith('art_grp_')) return null;
          const match = id.match(/^art_([a-z]+)_/u);
          return source || (match ? match[1] : null);
        },
      },
      './useArtistPhotos.js': { ARTIST_PHOTO_CACHE: cache },
      './useImageInView.js': { useImageInView: () => ({ containerRef: { current: null }, inView }) },
      './usePageActivity.js': { usePageActivity: () => active },
    },
    globals: { window: windowTarget, CustomEvent, AbortSignal },
  });
  const render = (nextArtist = artist) => harness.render(nextArtist);
  const dispatchPhoto = (artistId, photos) => {
    cache.set(artistId, photos);
    windowTarget.dispatchEvent(new CustomEvent('flaretune:artist-photo', { detail: { artistId } }));
  };
  return { harness, queued, fetches, render, dispatchPhoto };
}

test('fixed R2 portrait card registers no lookup but still updates immediately on photo event', async () => {
  const artist = { id: 'art_kugou_91411', source: 'kugou', name: 'BESTie', coverUrl: '/media/artist-photos/art_kugou_91411?v=1' };
  const fx = fixture({ artist });
  const first = fx.render();
  assert.equal(first.photoUrl, null, 'fixed photo renders via supplied coverUrl until update event');
  assert.equal(fx.queued.length, 0, 'no redundant lookup for fixed R2 photo');

  fx.dispatchPhoto('art_kugou_91411', [{ url: '/media/artist-photos/art_kugou_91411?v=2' }]);
  assert.equal(fx.render().photoUrl, '/media/artist-photos/art_kugou_91411?v=2');

  // Server prop later catches up with a newer fixed URL; stale state must not shadow it.
  const updated = fx.render({ ...artist, coverUrl: '/media/artist-photos/art_kugou_91411?v=3' });
  assert.equal(updated.photoUrl, null, 'updated suppliedPhoto takes over without being shadowed by stale state');
  fx.harness.unmount();
});

test('non-fixed registered card looks up once and responds to update events; YouTube cards skip lookup', async () => {
  const fx = fixture({ artist: { id: 'art_kugou_555', source: 'kugou', name: '临时入库', coverUrl: '/kg-cover.jpg' } });
  fx.render();
  assert.equal(fx.queued.length, 1);
  fx.queued[0].onSuccess('/media/artist-photos/art_kugou_555?v=1');
  assert.equal(fx.render().photoUrl, '/media/artist-photos/art_kugou_555?v=1');
  fx.dispatchPhoto('art_kugou_555', [{ url: '/media/artist-photos/art_kugou_555?v=2' }]);
  assert.equal(fx.render().photoUrl, '/media/artist-photos/art_kugou_555?v=2');
  fx.harness.unmount();

  const yt = fixture({ artist: { id: 'art_youtube_UC123', source: 'youtube', name: 'YT Artist', coverUrl: '/yt.jpg' } });
  assert.equal(yt.render().photoUrl, null);
  await flushBackgroundAsync();
  assert.equal(yt.queued.length, 0, 'YouTube artist card must not queue artist-photo lookup');
  assert.equal(yt.fetches.length, 0);
  yt.harness.unmount();

  const legacyYt = fixture({ artist: { id: 'yt:UC456', name: 'YT Legacy', coverUrl: '/yt2.jpg' } });
  assert.equal(legacyYt.render().photoUrl, null);
  assert.equal(legacyYt.queued.length, 0);
  legacyYt.harness.unmount();
});
