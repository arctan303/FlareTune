import assert from 'node:assert/strict';
import test from 'node:test';
import { findKugouArtistPhotos } from './artistPhotoKugou.js';

test('automatic KuGou sampling gives wide and recent candidates room before the probe limit', async () => {
  const base = 'https://singerimg.kugou.com/v2/singer_portrait';
  const wideOlder = `${base}/20260401/native-wide.jpg`;
  const wideNewer = `${base}/20260501/native-wide.jpg`;
  const author = { base: { author_id: 123, author_name: 'Sample Artist' }, imgs: [
    ...Array.from({ length: 6 }, (_, index) => ({ type: 2, file: `${base}/20261101/square-${index}.jpg` })),
    { type: 3, file: wideOlder }, { type: 3, file: wideNewer },
  ] };
  const probed = [];
  const results = await findKugouArtistPhotos(async url => {
    if (url.hostname === 'openapicdnretry.kugou.com') return Response.json({ status: 1, data: [author] });
    probed.push(url.href);
    const width = url.pathname.includes('wide') ? 1920 : 1080;
    return new Response(new Uint8Array([255, 216, 255, 192, 0, 8, 8, 4, 56, width >> 8, width & 255, 0]),
      { headers: { 'Content-Type': 'image/jpeg' } });
  }, 'Sample Artist', { exactArtistId: 123, auto: true });
  assert.equal(probed.length, 6);
  assert.deepEqual(probed.slice(0, 2), [wideNewer, wideOlder]);
  assert.deepEqual(results.slice(0, 2).map(({ width, height }) => [width, height]), [[1920, 1080], [1920, 1080]]);
});
