import assert from 'node:assert/strict';
import test from 'node:test';
import { serveMediaObject, resolveMediaObjectKey } from './media.js';

test('media route maps deployment-local URLs into the configured R2 prefix', () => {
  assert.equal(resolveMediaObjectKey('/media/audio/song.mp3', { MEDIA_PREFIX: 'media' }), 'media/audio/song.mp3');
  assert.equal(resolveMediaObjectKey('/media/%E6%AD%8C%E6%9B%B2/cover.jpg', { MEDIA_PREFIX: 'library' }), 'library/歌曲/cover.jpg');
  assert.equal(resolveMediaObjectKey('/media/account-A/avatars/private.webp', { MEDIA_PREFIX: 'users' }), null);
  assert.equal(resolveMediaObjectKey('/media/avatars/private.webp', { MEDIA_PREFIX: 'users/account-A' }), null);
  for (const path of ['/media/', '/media//song.mp3', '/media/../secret', '/media/%2e%2e/secret', '/media/audio%2Fsong.mp3']) {
    assert.equal(resolveMediaObjectKey(path, { MEDIA_PREFIX: 'media' }), null, path);
  }
});

test('media route streams GET and HEAD from the bound bucket without exposing writes', async () => {
  const calls = [];
  const object = {
    body: 'audio',
    size: 5,
    httpEtag: '"etag"',
    writeHttpMetadata(headers) {
      headers.set('Content-Type', 'audio/mpeg');
      headers.set('Cache-Control', 'public, max-age=86400');
    },
  };
  const env = { MEDIA_PREFIX: 'media', MEDIA_BUCKET: {
    async get(key, options) { calls.push(['get', key, options.range.get('Range')]); return object; },
    async head(key) { calls.push(['head', key]); return object; },
  } };

  const get = await serveMediaObject(new Request('https://flaretune.example.test/media/audio/song.mp3', {
    headers: { Range: 'bytes=0-4' },
  }), '/media/audio/song.mp3', env);
  assert.equal(get.status, 200);
  assert.equal(get.headers.get('Content-Type'), 'audio/mpeg');
  assert.equal(get.headers.get('ETag'), '"etag"');
  assert.equal(get.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(await get.text(), 'audio');

  const head = await serveMediaObject(new Request('https://flaretune.example.test/media/audio/song.mp3', {
    method: 'HEAD',
  }), '/media/audio/song.mp3', env);
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.deepEqual(calls, [
    ['get', 'media/audio/song.mp3', 'bytes=0-4'],
    ['head', 'media/audio/song.mp3'],
  ]);

  const write = await serveMediaObject(new Request('https://flaretune.example.test/media/audio/song.mp3', {
    method: 'PUT', body: 'x',
  }), '/media/audio/song.mp3', env);
  assert.equal(write.status, 405);
});

test('media route reports missing storage and objects without falling back externally', async () => {
  assert.equal((await serveMediaObject(new Request('https://flaretune.example.test/media/a'), '/media/a', {})).status, 503);
  const env = { MEDIA_PREFIX: 'media', MEDIA_BUCKET: { get: async () => null } };
  assert.equal((await serveMediaObject(new Request('https://flaretune.example.test/media/missing.mp3'), '/media/missing.mp3', env)).status, 404);
});

test('matching a strong ETag pins a byte-range response to the requested recording', async () => {
  const path = '/media/audio/song.mp3';
  const version = '"new-version"';
  const object = { size: 100, httpEtag: version, range: { offset: 2, length: 3 } };
  const env = { MEDIA_BUCKET: {
    async get(_key, { onlyIf }) {
      return onlyIf?.get('If-Match') === version ? { ...object, body: 'new' } : object;
    },
    async head() { return object; },
  } };
  const read = (method, match) => serveMediaObject(new Request(`https://example.test${path}`, {
    method, headers: { 'If-Match': match, Range: 'bytes=2-4' },
  }), path, env);
  const range = await read('GET', version);
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('ETag'), version);
  assert.equal(range.headers.get('Content-Range'), 'bytes 2-4/100');
  assert.equal(await range.text(), 'new');
  const stale = await read('GET', '"old-version"');
  assert.equal(stale.status, 412);
  assert.equal(await stale.text(), '');
  assert.equal((await read('HEAD', 'W/' + version)).status, 412);
  assert.equal((await read('HEAD', version)).headers.get('Content-Length'), '100');
});

test('reserved device mailboxes are never exposed by generic media readers', async () => {
  for (const prefix of ['media', 'tenant/music']) {
    const env = { MEDIA_PREFIX: prefix, MEDIA_BUCKET: {
      get() { assert.fail('mailbox GET reached the bucket'); },
      head() { assert.fail('mailbox HEAD reached the bucket'); },
    } };
    for (const path of ['/media/ingest-devices/v1/id/manifest.json',
      '/media/%69ngest-devices/v1/registry.json', '/media/ingest-devices/v2/id/results/job.json',
      '/media/ingest-devices/v1/id/pending/job.json']) {
      assert.equal(resolveMediaObjectKey(path, env), null);
      for (const method of ['GET', 'HEAD']) {
        const response = await serveMediaObject(new Request(`https://example.test${path}`, {
          method, headers: { Range: 'bytes=0-4' },
        }), path, env);
        assert.equal(response.status, 404);
      }
    }
    for (const path of ['audio/song.mp3', 'cover/song.webp', 'lyrics/song.json']) {
      assert.equal(resolveMediaObjectKey(`/media/${path}`, env), `${prefix}/${path}`);
    }
  }
});
