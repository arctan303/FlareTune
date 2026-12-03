import test from 'node:test';
import assert from 'node:assert/strict';
import { selectPlaybackFavicon, updateFavicon } from './usePlaybackPresentation.js';

test('private favicon uses only a validated Blob or the static icon', () => {
  const cover = '/media/cover/a.png';
  const registry = {
    isPrivateMediaUrl: (url) => url === cover,
    getReadySource: () => 'blob:validated',
  };
  assert.equal(selectPlaybackFavicon(cover, null, true, registry), '/favicon.svg');
  assert.equal(selectPlaybackFavicon(cover, cover, true, registry), '/favicon.svg');
  assert.equal(selectPlaybackFavicon(cover, 'blob:other', true, registry), '/favicon.svg');
  assert.equal(selectPlaybackFavicon(cover, 'blob:validated', true, registry), 'blob:validated');
  assert.equal(selectPlaybackFavicon(cover, 'blob:validated', false, registry), '/favicon.svg');
  assert.equal(selectPlaybackFavicon('https://images.example/a.png', null, true, registry), 'https://images.example/a.png');
});

test('stopping playback restores the versioned site icons after several song covers', () => {
  function icon(href, type = null) {
    const attributes = new Map([['href', href], ...(type ? [['type', type]] : [])]);
    return {
      dataset: {},
      getAttribute: name => attributes.get(name) ?? null,
      setAttribute: (name, value) => attributes.set(name, value),
      removeAttribute: name => attributes.delete(name),
    };
  }
  const initial = [
    ['/favicon.svg?v=new-build', 'image/svg+xml'],
    ['/favicon.png?v=new-build', 'image/png'],
    ['/favicon.ico?v=new-build', null],
  ];
  const links = initial.map(([href, type]) => icon(href, type));
  const root = { querySelectorAll: () => links };
  updateFavicon('/favicon.svg', root);
  assert.deepEqual(links.map(link => link.getAttribute('href')), initial.map(entry => entry[0]));
  updateFavicon('blob:cover-one', root);
  updateFavicon('blob:cover-two', root);
  assert.ok(links.every(link => link.getAttribute('href') === 'blob:cover-two' && link.getAttribute('type') === null));
  updateFavicon('/favicon.svg', root);
  assert.deepEqual(links.map(link => [link.getAttribute('href'), link.getAttribute('type')]), initial);
});
