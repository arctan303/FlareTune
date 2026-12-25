import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createImageLoadRegistry,
  IMAGE_READY_TTL_MS,
  IMAGE_REGISTRY_MAX_ENTRIES,
} from './imageLoadRegistry.js';

function createFakeImageFactory() {
  const images = [];
  return {
    images,
    createImage() {
      const image = { onload: null, onerror: null, _src: '' };
      Object.defineProperty(image, 'src', {
        get: () => image._src,
        set: value => { image._src = value; images.push(image); },
      });
      return image;
    },
  };
}

test('simplified imageLoadRegistry deduplicates inflight loads, caches ready URLs, and uses native HTTP caching', async () => {
  let time = 1000;
  const factory = createFakeImageFactory();
  const registry = createImageLoadRegistry({ now: () => time, createImage: factory.createImage, origin: () => 'https://app.test' });

  assert.equal(registry.isPrivateMediaUrl('/media/covers/a.webp'), true);
  assert.equal(registry.isPrivateMediaUrl('/api/account/images/img_1?v=1'), true);
  assert.equal(registry.isPrivateMediaUrl('https://cdn.example/a.jpg'), false);
  assert.equal(registry.shouldLoadPrivately('/media/covers/a.webp'), false, 'uses native <img> HTTP caching');

  const p1 = registry.load('/media/covers/a.webp');
  const p2 = registry.load('/media/covers/a.webp');
  assert.equal(factory.images.length, 1, 'inflight loads are deduplicated');
  factory.images[0].onload();
  assert.deepEqual(await p1, { url: '/media/covers/a.webp', fromCache: false });
  assert.deepEqual(await p2, { url: '/media/covers/a.webp', fromCache: false });
  assert.equal(registry.getReadySource('/media/covers/a.webp'), '/media/covers/a.webp');

  time += IMAGE_READY_TTL_MS + 1;
  assert.equal(registry.getReadySource('/media/covers/a.webp'), null, 'ready URLs expire after TTL');
});

test('simplified imageLoadRegistry clears state on session change and bounds cache size', () => {
  const registry = createImageLoadRegistry({ createImage: createFakeImageFactory().createImage });
  registry.setSessionScope({ authenticated: true, user: { accountId: 'a' }, csrfToken: 'c1' });
  for (let i = 0; i < IMAGE_REGISTRY_MAX_ENTRIES + 5; i += 1) {
    registry.markReady(`/img/${i}.webp`);
  }
  assert.equal(registry.size, IMAGE_REGISTRY_MAX_ENTRIES);

  registry.setSessionScope({ authenticated: true, user: { accountId: 'b' }, csrfToken: 'c2' });
  assert.equal(registry.size, 0, 'switching accounts clears cached readiness');

  registry.markError('/broken.webp');
  assert.equal(registry.getReadySource('/broken.webp', '/fallback.svg'), '/fallback.svg');
});
