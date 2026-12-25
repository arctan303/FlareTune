import test from 'node:test';
import assert from 'node:assert/strict';
import { createImageLoadRegistry } from './imageLoadRegistry.js';
import { visibleImageSource } from './privateImageVisibility.js';

test('visibleImageSource returns fallback and direct URLs cleanly with simplified registry', () => {
  const registry = createImageLoadRegistry({ origin: () => 'https://app.test' });
  assert.equal(visibleImageSource('/public.jpg', '/public.jpg', '/fallback.svg', registry), '/public.jpg');
  assert.equal(visibleImageSource('/media/cover/a.webp', '/fallback.svg', '/fallback.svg', registry), '/fallback.svg');
  assert.equal(visibleImageSource('/media/cover/a.webp', '/media/cover/a.webp', '/fallback.svg', registry), '/media/cover/a.webp');
  registry.markReady('/media/cover/a.webp');
  assert.equal(visibleImageSource('/media/cover/a.webp', null, '/fallback.svg', registry), null);
});
