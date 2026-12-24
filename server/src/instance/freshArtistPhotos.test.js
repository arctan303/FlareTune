import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import {
  acquireVisitedArtistPhoto, listArtistPhotoCandidates, readArtistPhotoWorkspace, selectArtistPhoto,
  serveArtistPhoto, uploadArtistPhoto,
} from './freshArtistPhotos.js';
import { isGroupArtistId } from './artistGroups.js';

const jpegBytes = (width, height) => new Uint8Array([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08,
  (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff,
  0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
]);

function createDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE artists (id TEXT PRIMARY KEY, source TEXT, source_id TEXT, name TEXT, cover_ref TEXT, metadata_json TEXT);
    CREATE TABLE artist_groups (id TEXT PRIMARY KEY, name TEXT, metadata_json TEXT);
    CREATE TABLE artist_group_members (group_id TEXT, artist_id TEXT, position INTEGER);
    CREATE TABLE tracks (id TEXT PRIMARY KEY, artist_id TEXT, title TEXT, album_display TEXT, availability TEXT, source TEXT);
  `);
  return db;
}

function fakeBucket() {
  const objects = new Map();
  const putKeys = [];
  return {
    objects, putKeys,
    async put(key, value, options) {
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
      objects.set(key, { bytes, type: options?.httpMetadata?.contentType || 'application/octet-stream', etag: `etag-${putKeys.length}` });
      putKeys.push(key);
      return { key, etag: `etag-${objects.size}` };
    },
    async get(key) {
      const item = objects.get(key);
      if (!item) return null;
      return {
        size: item.bytes.byteLength, httpMetadata: { contentType: item.type },
        httpEtag: `"${item.etag}"`, body: new Response(item.bytes).body,
      };
    },
    async head(key) {
      const item = objects.get(key);
      return item ? { size: item.bytes.byteLength, httpMetadata: { contentType: item.type }, httpEtag: `"${item.etag}"` } : null;
    },
    async delete(key) { objects.delete(key); },
  };
}

function insertArtist(db, { id, source, sourceId, name, coverRef = null, metadata = {} }) {
  db.prepare('INSERT INTO artists (id, source, source_id, name, cover_ref, metadata_json) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, source, sourceId, name, coverRef, JSON.stringify(metadata));
}

function makeContext({ db = createDb(), bucket = fakeBucket(), onFetch } = {}) {
  const calls = { authorExtend: 0, download: 0, commons: 0 };
  const provider = {
    id: 'kugou', isExternal: true,
    async getArtist() { throw new Error('profile unavailable'); },
  };
  const context = {
    env: { MEDIA_BUCKET: bucket, MEDIA_PREFIX: 'media', SETUP_SECRET: 'test-secret-key-at-least-32-chars-long' },
    registry: {
      resolveById(id) {
        if (!String(id).startsWith('art_kugou_')) return null;
        return { provider, sourceId: String(id).slice('art_kugou_'.length) };
      },
      get() { return null; },
    },
    db: {
      prepare(sql) {
        const stmt = db.prepare(sql);
        let params = [];
        return {
          bind(...args) { params = args; return this; },
          async first() { return stmt.get(...params) ?? null; },
          async all() { return { results: stmt.all(...params) }; },
          async run() { return stmt.run(...params); },
        };
      },
    },
    services: {
      async artistPhotoFetch(url, init) {
        if (url.hostname === 'openapicdnretry.kugou.com') { calls.authorExtend += 1; return onFetch(url, init); }
        if (url.hostname?.includes('wikimedia') || url.hostname?.includes('wikipedia')) {
          calls.commons += 1; throw new Error('no commons in test');
        }
        calls.download += 1; return onFetch(url, init);
      },
    },
  };
  return { context, calls, bucket, db };
}

test('unregistered external artist returns an unmanaged empty photo workspace without network or R2 writes', async () => {
  const id = 'art_kugou_644886';
  const { context, calls, bucket } = makeContext({
    onFetch: async () => { throw new Error('no network expected'); },
  });
  const result = await readArtistPhotoWorkspace(context, id);
  assert.deepEqual(result, { revision: 0, managed: false, photo: null, mode: null });
  assert.equal(calls.authorExtend + calls.download + calls.commons, 0);
  assert.equal(bucket.putKeys.length, 0);
});

test('registered KuGou artist auto-stores one landscape photo in fixed R2 key and serves it without re-scraping', async () => {
  const id = 'art_kugou_91411';
  const db = createDb();
  insertArtist(db, { id, source: 'kugou', sourceId: '91411', name: 'BESTie', coverRef: 'kugou/square.jpg' });
  const wideUrl = 'https://singerimg.kugou.com/v2/singer_portrait/20260502/wide.jpg';
  const { context, calls, bucket } = makeContext({
    db,
    onFetch: async url => {
      if (url.hostname === 'openapicdnretry.kugou.com') {
        return Response.json({ status: 1, data: [{ base: { author_id: 91411, author_name: 'BESTie' },
          imgs: [{ type: 3, file: wideUrl }] }] });
      }
      const bytes = jpegBytes(1920, 1080);
      return new Response(bytes, { headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(bytes.length) } });
    },
  });

  const acquired = await acquireVisitedArtistPhoto(context, id, AbortSignal.timeout(5000));
  assert.equal(acquired.url, `/media/artist-photos/${id}?v=1`);
  const first = await readArtistPhotoWorkspace(context, id);
  const fixedPath = `/media/artist-photos/${id}`;
  assert.equal(first.managed, true);
  assert.equal(first.revision, 1);
  assert.equal(first.photo.url, `${fixedPath}?v=1`);
  assert.equal(first.photo.source, 'kugou');
  assert.equal(first.photo.width, 1920);
  assert.equal('ref' in first.photo, false);
  assert.deepEqual([...bucket.objects.keys()], [`media/artist-photos/${id}`], 'stores under fixed key named by internal id');

  const firstDownloads = calls.download;
  const second = await readArtistPhotoWorkspace(context, id);
  assert.equal(second.photo.url, `${fixedPath}?v=1`);
  assert.equal(calls.authorExtend, 1, 'second read is served from DB metadata without network lookup');
  assert.equal(calls.download, firstDownloads, 'second read does not download again');

  const response = await serveArtistPhoto(context, new Request(`https://local${fixedPath}`), id);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'image/jpeg');
  assert.match(response.headers.get('Cache-Control'), /immutable/u);
  assert.equal((await response.arrayBuffer()).byteLength, jpegBytes(1920, 1080).byteLength);

  const etag = response.headers.get('ETag');
  const cached = await serveArtistPhoto(context, new Request(`https://local${fixedPath}`, { headers: { 'If-None-Match': etag } }), id);
  assert.equal(cached.status, 304);
});

test('manual candidates and upload overwrite the same fixed R2 file without orphan objects', async () => {
  const id = 'art_kugou_91411';
  const db = createDb();
  insertArtist(db, { id, source: 'kugou', sourceId: '91411', name: 'BESTie' });
  const wideUrl = 'https://singerimg.kugou.com/v2/singer_portrait/20260502/wide.jpg';
  const { context, bucket } = makeContext({
    db,
    onFetch: async url => {
      if (url.hostname === 'openapicdnretry.kugou.com') {
        return Response.json({ status: 1, data: [{ base: { author_id: 91411, author_name: 'BESTie' },
          imgs: [{ type: 3, file: wideUrl }] }] });
      }
      const bytes = jpegBytes(1920, 1080);
      return new Response(bytes, { headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(bytes.length) } });
    },
  });

  const workspace = await readArtistPhotoWorkspace(context, id);
  assert.deepEqual(workspace, { revision: 0, managed: true, photo: null, mode: null });

  const picked = await uploadArtistPhoto(context, id,
    new Request('https://local/upload', { method: 'PUT', body: jpegBytes(1200, 900), headers: { 'Content-Type': 'image/jpeg' } }),
    new URLSearchParams({ expectedRevision: '0' }));
  assert.equal(picked.photo.url, `/media/artist-photos/${id}?v=1`);

  const uploaded = await uploadArtistPhoto(context, id,
    new Request('https://local/upload', { method: 'PUT', body: jpegBytes(1280, 800), headers: { 'Content-Type': 'image/jpeg' } }),
    new URLSearchParams({ expectedRevision: '1' }));
  assert.equal(uploaded.photo.url, `/media/artist-photos/${id}?v=2`);
  assert.equal(bucket.objects.size, 1, 'same fixed R2 object overwritten in place');

  const candidates = await listArtistPhotoCandidates(context, id, {});
  assert.ok(candidates.candidates.length >= 1, 'manual scrape returns official portraits even for names with homonyms');
  const selected = await selectArtistPhoto(context, id, {
    candidateId: candidates.candidates[0].id, expectedRevision: 2,
  });
  assert.equal(selected.photo.url, `/media/artist-photos/${id}?v=3`);
  assert.equal(bucket.objects.size, 1);
  assert.deepEqual([...bucket.objects.keys()], [`media/artist-photos/${id}`]);
});

test('group fixed photo is stored on artist_groups metadata without disturbing aliases', async () => {
  const groupId = 'art_grp_00000000-0000-4000-8000-000000000001';
  const memberId = 'art_kugou_11111';
  const db = createDb();
  assert.equal(isGroupArtistId(groupId), true);
  db.prepare("INSERT INTO artist_groups (id, name, metadata_json) VALUES (?, '凤凰传奇', ?)")
    .run(groupId, JSON.stringify({ aliases: ['Phoenix Legend'] }));
  insertArtist(db, { id: memberId, source: 'kugou', sourceId: '11111', name: '凤凰传奇' });
  db.prepare('INSERT INTO artist_group_members (group_id, artist_id, position) VALUES (?, ?, 0)').run(groupId, memberId);

  const wideUrl = 'https://singerimg.kugou.com/v2/singer_portrait/20260502/group.jpg';
  const { context, bucket } = makeContext({
    db,
    onFetch: async url => {
      if (url.hostname === 'openapicdnretry.kugou.com') {
        return Response.json({ status: 1, data: [{ base: { author_id: 11111, author_name: '凤凰传奇' },
          imgs: [{ type: 3, file: wideUrl }] }] });
      }
      const bytes = jpegBytes(1920, 1080);
      return new Response(bytes, { headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(bytes.length) } });
    },
  });

  const result = await acquireVisitedArtistPhoto(context, groupId, AbortSignal.timeout(5000));
  assert.equal(result.url, `/media/artist-photos/${groupId}?v=1`);
  assert.equal((await readArtistPhotoWorkspace(context, groupId)).photo.url, `/media/artist-photos/${groupId}?v=1`);
  assert.ok(bucket.objects.has(`media/artist-photos/${groupId}`));

  const meta = JSON.parse(db.prepare('SELECT metadata_json FROM artist_groups WHERE id = ?').get(groupId).metadata_json);
  assert.deepEqual(meta.aliases, ['Phoenix Legend']);
  assert.equal(meta.artistPhotos.photo.ref, 'current');

  const image = await serveArtistPhoto(context, new Request('https://local/p'), groupId);
  assert.equal(image.status, 200);
});

test('concurrent uploads with same revision serialize so loser never overwrites R2 bytes', async () => {
  const id = 'art_kugou_62627';
  const db = createDb();
  insertArtist(db, { id, source: 'kugou', sourceId: '62627', name: '并发上传' });
  const { context, bucket } = makeContext({ db, onFetch: async () => { throw new Error('no network expected'); } });
  const originalPut = bucket.put.bind(bucket);
  bucket.put = async (...args) => {
    await new Promise(resolve => setTimeout(resolve, 30));
    return originalPut(...args);
  };
  const firstBytes = jpegBytes(1600, 900);
  const secondBytes = jpegBytes(1920, 1080);
  const put = bytes => uploadArtistPhoto(context, id,
    new Request('https://local/upload', { method: 'PUT', body: bytes, headers: { 'Content-Type': 'image/jpeg' } }),
    new URLSearchParams({ expectedRevision: '0' }));
  const [a, b] = await Promise.allSettled([put(firstBytes), put(secondBytes)]);
  const fulfilled = [a, b].filter(item => item.status === 'fulfilled');
  const rejected = [a, b].filter(item => item.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.status, 409);
  assert.equal(bucket.putKeys.length, 1, 'loser never called bucket.put');
  const winnerBytes = fulfilled[0].value.photo.width === 1600 ? firstBytes : secondBytes;
  assert.deepEqual(bucket.objects.get(`media/artist-photos/${id}`).bytes, winnerBytes);
  const served = await serveArtistPhoto(context, new Request('https://local/p'), id);
  assert.deepEqual(new Uint8Array(await served.arrayBuffer()), winnerBytes);
});

test('late background auto-match never overwrites a manual upload that finished during download', async () => {
  const id = 'art_kugou_62628';
  const db = createDb();
  insertArtist(db, { id, source: 'kugou', sourceId: '62628', name: '慢下载歌手' });
  const wideUrl = 'https://singerimg.kugou.com/v2/singer_portrait/20260601/slow.jpg';
  const { context, bucket } = makeContext({
    db,
    onFetch: async url => {
      if (url.hostname === 'openapicdnretry.kugou.com') {
        return Response.json({ status: 1, data: [{ base: { author_id: 62628, author_name: '慢下载歌手' },
          imgs: [{ type: 3, file: wideUrl }] }] });
      }
      await new Promise(resolve => setTimeout(resolve, 90));
      const bytes = jpegBytes(1920, 1080);
      return new Response(bytes, { headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(bytes.length) } });
    },
  });

  const autoPromise = acquireVisitedArtistPhoto(context, id, AbortSignal.timeout(5000));
  await new Promise(resolve => setTimeout(resolve, 25));
  const manualBytes = jpegBytes(1600, 900);
  const uploaded = await uploadArtistPhoto(context, id,
    new Request('https://local/upload', { method: 'PUT', body: manualBytes, headers: { 'Content-Type': 'image/jpeg' } }),
    new URLSearchParams({ expectedRevision: '0' }));
  assert.equal(uploaded.photo.url, `/media/artist-photos/${id}?v=1`);

  const autoResult = await autoPromise;
  assert.equal(autoResult.url, `/media/artist-photos/${id}?v=1`, 'auto lookup returns current manual photo without overwriting');
  const workspace = await readArtistPhotoWorkspace(context, id);
  assert.equal(workspace.revision, 1);
  assert.equal(workspace.photo.source, 'upload');
  assert.deepEqual(bucket.objects.get(`media/artist-photos/${id}`).bytes, manualBytes);
});
