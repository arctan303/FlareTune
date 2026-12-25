import test from 'node:test';
import assert from 'node:assert/strict';
import { selectPlaybackFavicon, updateFavicon } from './usePlaybackPresentation.js';

test('private favicon supports validated Blob and native same-origin media URLs while falling back on errors', () => {
  const cover = '/media/cover/a.png';
  const blobRegistry = {
    isPrivateMediaUrl: (url) => url === cover,
    getReadySource: () => 'blob:validated',
  };
  assert.equal(selectPlaybackFavicon(cover, null, true, blobRegistry), '/favicon.svg');
  assert.equal(selectPlaybackFavicon(cover, cover, true, blobRegistry), '/favicon.svg');
  assert.equal(selectPlaybackFavicon(cover, 'blob:other', true, blobRegistry), '/favicon.svg');
  assert.equal(selectPlaybackFavicon(cover, 'blob:validated', true, blobRegistry), 'blob:validated');
  assert.equal(selectPlaybackFavicon(cover, 'blob:validated', false, blobRegistry), '/favicon.svg');
  assert.equal(selectPlaybackFavicon('https://images.example/a.png', null, true, blobRegistry), 'https://images.example/a.png');

  const directRegistry = {
    shouldLoadPrivately: () => false,
    isPrivateMediaUrl: (url) => url === cover,
    getReadySource: () => cover,
  };
  assert.equal(selectPlaybackFavicon(cover, cover, true, directRegistry), cover);
  assert.equal(selectPlaybackFavicon(cover, cover, false, directRegistry), '/favicon.svg');

  const pendingDirectRegistry = {
    shouldLoadPrivately: () => false,
    isPrivateMediaUrl: (url) => url === cover,
    getReadySource: () => null,
  };
  assert.equal(selectPlaybackFavicon(cover, cover, true, pendingDirectRegistry), cover);

  const failingDirectRegistry = {
    shouldLoadPrivately: () => false,
    isPrivateMediaUrl: (url) => url === cover,
    getReadySource: (_url, fallback = null) => fallback || null,
  };
  assert.equal(selectPlaybackFavicon(cover, cover, true, failingDirectRegistry), '/favicon.svg');
});

test('stopping playback restores the versioned site icons (href, type, sizes) after several song covers', () => {
  function icon(href, type = null, sizes = null) {
    const attributes = new Map([
      ['href', href],
      ...(type ? [['type', type]] : []),
      ...(sizes ? [['sizes', sizes]] : []),
    ]);
    return {
      dataset: {},
      getAttribute: name => attributes.get(name) ?? null,
      setAttribute: (name, value) => attributes.set(name, value),
      removeAttribute: name => attributes.delete(name),
    };
  }
  const initial = [
    ['/favicon.svg?v=new-build', 'image/svg+xml', null],
    ['/favicon.png?v=new-build', 'image/png', '512x512'],
    ['/favicon.ico?v=new-build', null, '48x48'],
  ];
  const links = initial.map(([href, type, sizes]) => icon(href, type, sizes));
  const root = { querySelectorAll: () => links };
  updateFavicon('/favicon.svg', root);
  assert.deepEqual(links.map(link => link.getAttribute('href')), initial.map(entry => entry[0]));
  updateFavicon('blob:cover-one', root);
  updateFavicon('/media/cover/two.jpg', root);
  assert.ok(links.every(link => link.getAttribute('href') === '/media/cover/two.jpg' && link.getAttribute('type') === null && link.getAttribute('sizes') === null));
  updateFavicon('/favicon.svg', root);
  assert.deepEqual(links.map(link => [link.getAttribute('href'), link.getAttribute('type'), link.getAttribute('sizes')]), initial);
});
