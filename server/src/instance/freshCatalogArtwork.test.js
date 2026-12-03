import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { streamLocalMedia } from '../sources/local/mediaStream.js';
import { storeYouTubeCatalogArtwork } from './freshCatalogArtwork.js';

const png = new Uint8Array(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+bD1sAAAAASUVORK5CYII=', 'base64',
));
const imageUrl = 'https://lh3.googleusercontent.com/example=w120-h60';
const cover = (source = imageUrl) => '/media/covers/youtube?url=' + encodeURIComponent(source) + '&size=1200';
const pngResponse = () => new Response(png, { headers: { 'Content-Type': 'image/png' } });
const digest = createHash('sha256').update(png).digest('hex');
const expectedRef = `cover/${digest.slice(0, 16)}.png`;

function storage() {
  const objects = new Map();
  const bucket = {
    async head(key) { return objects.get(key); },
    async put(key, bytes, options) {
      assert.equal(options.onlyIf.get('If-None-Match'), '*');
      if (objects.has(key)) return null;
      const value = { ...options, bytes, size: bytes.byteLength };
      objects.set(key, value);
      return value;
    },
    async get(key) {
      const object = objects.get(key);
      return object && { ...object, body: new Response(object.bytes).body };
    },
  };
  return { objects, context: { env: { MEDIA_BUCKET: bucket, MEDIA_PREFIX: 'example/assets' } } };
}

test('concurrent writes reuse one digest address served by the existing cover reader', async () => {
  const { context, objects } = storage();
  const calls = [];
  const fetcher = async (target, options) => {
    calls.push(target);
    assert.equal(options.redirect, 'manual');
    return pngResponse();
  };
  const refs = await Promise.all([
    storeYouTubeCatalogArtwork(context, cover(), { fetcher }),
    storeYouTubeCatalogArtwork(context, cover(), { fetcher }),
  ]);
  assert.deepEqual(refs, [expectedRef, expectedRef]);
  assert.deepEqual(calls, Array(2).fill(imageUrl.replace('w120-h60', 'w1200-h600')));
  assert.deepEqual([...objects.keys()], ['example/assets/' + expectedRef]);
  const request = new Request('https://instance.example/media/covers/' + expectedRef.split('/').at(-1));
  const received = await streamLocalMedia(context, { media_ref: expectedRef }, request);
  assert.equal(received.status, 200);
  assert.equal(received.headers.get('Content-Type'), 'image/png');
  assert.deepEqual(new Uint8Array(await received.arrayBuffer()), png);
});

test('ignores unsafe source URLs and rejects malformed or excessive bytes before writing', async () => {
  const { context, objects } = storage();
  const unexpectedFetch = async () => assert.fail('Invalid image URL reached the network');
  for (const url of [cover('https://images.example/one.png'), cover('https://name@lh3.googleusercontent.com/x'),
    cover() + '&url=' + encodeURIComponent(imageUrl), cover() + '&unexpected=1', 'https://instance.example' + cover()]) {
    assert.equal(await storeYouTubeCatalogArtwork(context, url, { fetcher: unexpectedFetch }), null);
  }
  const responses = [
    new Response('<svg />', { headers: { 'Content-Type': 'image/svg+xml' } }),
    new Response('<html/>', { headers: { 'Content-Type': 'image/png' } }),
    new Response(png.subarray(0, 33), { headers: { 'Content-Type': 'image/png' } }),
    new Response(png, { headers: { 'Content-Type': 'image/png', 'Content-Length': '10000000' } }),
    new Response(new ReadableStream({ start(controller) {
      controller.enqueue(png);
      for (let i = 0; i < 8; i++) controller.enqueue(new Uint8Array(1024 * 1024));
      controller.close();
    } }), { headers: { 'Content-Type': 'image/png' } }),
  ];
  for (const response of responses) {
    assert.equal(await storeYouTubeCatalogArtwork(context, cover(), { fetcher: async () => response }), null);
  }
  assert.equal(objects.size, 0);
});

test('preserves occupied addresses and keeps temporary upstream failures retryable', async () => {
  const { context, objects } = storage();
  const key = 'example/assets/' + expectedRef;
  const occupant = { customMetadata: { sha256: 'unrelated' } };
  objects.set(key, occupant);
  await assert.rejects(storeYouTubeCatalogArtwork(context, cover(), { fetcher: async () => pngResponse() }), /content address/);
  assert.equal(objects.get(key), occupant);

  const redirect = new URL('https://images.example/untrusted');
  const calls = [];
  await assert.rejects(storeYouTubeCatalogArtwork(context, cover(), {
    fetcher: async target => {
      calls.push(target);
      return Response.redirect(redirect);
    },
  }), { code: 'SOURCE_UNAVAILABLE' });
  assert.deepEqual(calls, [imageUrl.replace('w120-h60', 'w1200-h600'), imageUrl]);
  const signal = AbortSignal.abort();
  await assert.rejects(storeYouTubeCatalogArtwork(context, cover(), { signal, fetcher: () => assert.fail() }),
    { name: 'AbortError' });
});
