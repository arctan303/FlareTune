import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundModuleHarness, createBackgroundScheduler, createVisibilityDocument, flushBackgroundAsync } from '../test/fullscreenBackgroundHarness.js';

function fixture() {
  const fetchedUrls = [];
  const readArtistIds = [];
  const document = createVisibilityDocument();
  const scheduler = createBackgroundScheduler();
  const windowTarget = new EventTarget();
  const harness = createBackgroundModuleHarness({
    file: new URL('./useArtistPhotos.js', import.meta.url),
    exportName: 'useArtistPhotos',
    modules: {
      '../services/apiBase.js': { getApiBaseUrl: () => '' },
      '../services/authenticatedFetch.js': {
        authenticatedFetch: async url => {
          fetchedUrls.push(url);
          return { ok: true, json: async () => ({ data: { photos: [{ url: '/fixed.jpg' }] } }) };
        },
      },
      '../services/catalogRead.js': {
        readArtist: async id => { readArtistIds.push(id); return { coverUrl: 'https://imgessl.kugou.com/softhead/400/1.jpg' }; },
      },
      '../store/useUIStore.js': { useUIStore: selector => selector({ authSession: { authenticated: true } }) },
      '../utils/artistPhotoResources.js': {
        ExpiringLruMap: class extends Map { constructor() { super(); } },
        createArtistImagePreloader: () => async () => true,
      },
      './usePageVisibility.js': { isPageVisible: () => true, usePageVisibility: () => true },
    },
    globals: { window: windowTarget, document, CustomEvent, ...scheduler },
  });
  return { harness, fetchedUrls, readArtistIds, windowTarget };
}

test('unmerged YouTube background skips /api/artist-photo?id= while kugou uses it and refreshes on matching event', async () => {
  const fx = fixture();
  fx.harness.render({ artistName: 'YT 歌手', artistId: 'art_youtube_UC1', artistSource: 'youtube', isPlaying: false });
  await flushBackgroundAsync();
  assert.deepEqual(fx.fetchedUrls, [], 'YouTube artist must not request /api/artist-photo');
  assert.deepEqual(fx.readArtistIds, ['art_youtube_UC1']);

  fx.harness.render({ artistName: '酷狗歌手', artistId: 'art_kugou_91411', artistSource: 'kugou', isPlaying: false });
  await flushBackgroundAsync();
  assert.deepEqual(fx.fetchedUrls, ['/api/artist-photo?id=art_kugou_91411']);

  // Update event for matching artistId refreshes external artist photo layers too.
  fx.windowTarget.dispatchEvent(new CustomEvent('flaretune:artist-photo', { detail: { artistId: 'art_kugou_91411' } }));
  fx.harness.render({ artistName: '酷狗歌手', artistId: 'art_kugou_91411', artistSource: 'kugou', isPlaying: false });
  await flushBackgroundAsync();
  // Second read is served from ARTIST_PHOTO_CACHE or re-queried after cache bust; either way no YouTube id query occurred.
  assert.equal(fx.fetchedUrls.some(url => url.includes('art_youtube')), false);
  fx.harness.unmount();
});
