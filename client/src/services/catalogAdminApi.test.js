import assert from 'node:assert/strict';
import test from 'node:test';
import { createCatalogEntity, listCatalogEntities, updateCatalogEntity, createCatalogSong, deleteCatalogSong, updateCatalogSong, listCatalogSongs, uploadCatalogMedia } from './catalogAdminApi.js';
import { useUIStore } from '../store/useUIStore.js';

const respond = (data, status = 200) => new Response(JSON.stringify({ ok: status < 400, data }), {
  status, headers: { 'Content-Type': 'application/json' },
});

test('catalog mutations use the new admin namespace and expected account header without CSRF token', async () => {
  useUIStore.setState({ authSession: { authenticated: true,
    user: { accountId: 'admin-1', role: 'admin' } } });
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return respond({}); };
  await createCatalogSong({ id: 's1', title: 'One', audio_url: 'audio/abc123.mp3' }, fetchImpl);
  await deleteCatalogSong('s1', 'v1', fetchImpl);
  assert.deepEqual(calls.map(({ url, init }) => [url, init.method]), [
    ['/api/admin/catalog/tracks', 'POST'], ['/api/admin/catalog/tracks/s1', 'DELETE'],
  ]);
  assert.equal(calls[0].init.headers['X-CSRF-Token'], undefined);
  assert.equal(calls[0].init.headers['X-Requested-With'], 'FlareTune');
  assert.equal(calls[0].init.headers['X-FlareTune-Expected-Account'], 'admin-1');
  assert.deepEqual(JSON.parse(calls[0].init.body), { clientRequestId: 's1', title: 'One', mediaRef: 'audio/abc123.mp3', coverRef: null });
  assert.deepEqual(JSON.parse(calls[1].init.body), { expectedUpdatedAt: 'v1', confirmDelete: true });
});

test('editing only a track album does not erase the track cover or other credits', async () => {
  useUIStore.setState({ authSession: { authenticated: true,
    user: { accountId: 'admin-1', role: 'admin' } } });
  const writes = [];
  const save = patch => updateCatalogSong('song', { ...patch, expectedVersion: 12 }, async (url, init) => {
    assert.equal(url, '/api/admin/catalog/tracks/song');
    assert.equal(init.method, 'PUT');
    writes.push(JSON.parse(init.body));
    return respond({});
  });
  await save({ album: '七里香' });
  await save({ albumId: 'release' });
  await save({ albumId: null, artistIds: [] });
  await save({ artistIds: ['other', 'lead'] });
  await save({ artistCredits: [{ keepIndex: 1 }, { id: 'lead' }] });
  await save({ cover_url: null });
  await save({ cover_url: '/media/covers/replacement.jpg' });
  assert.deepEqual(writes, [
    { album: '七里香', expectedUpdatedAt: 12 },
    { albumId: 'release', expectedUpdatedAt: 12 },
    { albumId: null, artistIds: [], expectedUpdatedAt: 12 },
    { artistIds: ['other', 'lead'], expectedUpdatedAt: 12 },
    { artistCredits: [{ keepIndex: 1 }, { id: 'lead' }], expectedUpdatedAt: 12 },
    { coverRef: null, expectedUpdatedAt: 12 },
    { coverRef: 'cover/replacement.jpg', expectedUpdatedAt: 12 },
  ]);
});

test('browser media upload declares file size and never uses a retired admin key', async () => {
  useUIStore.setState({ authSession: { authenticated: true,
    user: { accountId: 'admin-1', role: 'admin' } } });
  const file = new File([Uint8Array.of(0xff, 0xd8, 0xff, 0x00)], 'cover.jpg', { type: 'image/jpeg' });
  let seen;
  const result = await uploadCatalogMedia('cover', file, async (url, init) => {
    seen = { url, init };
    return respond({ url: '/media/cover/test.jpg' }, 201);
  });
  assert.equal(result.url, '/media/cover/test.jpg');
  assert.match(seen.url, /^\/api\/admin\/catalog\/media\/cover\/[0-9a-f]{16}\.jpg$/);
  assert.equal(seen.init.headers['X-FlareTune-Media-Size'], '4');
  assert.equal(seen.init.headers['X-Requested-With'], 'FlareTune');
  assert.equal(seen.init.headers['X-CSRF-Token'], undefined);
  assert.equal(seen.init.headers['x-admin-api-key'], undefined);
});

test('media upload reports actual transferred bytes through XMLHttpRequest', async () => {
  useUIStore.setState({ authSession: { authenticated: true,
    user: { accountId: 'admin-1', role: 'admin' } } });
  const original = globalThis.XMLHttpRequest;
  let request;
  class FakeUploadRequest {
    upload = {};
    headers = {};
    constructor() { request = this; }
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(name, value) { this.headers[name] = value; }
    send(body) {
      this.body = body;
      this.upload.onprogress({ lengthComputable: true, loaded: 2, total: 4 });
      this.status = 201;
      this.responseText = JSON.stringify({ ok: true, data: { url: '/media/audio/test.mp3' } });
      this.onload();
    }
  }
  globalThis.XMLHttpRequest = FakeUploadRequest;
  try {
    const file = new File([Uint8Array.of(1, 2, 3, 4)], 'test.mp3', { type: 'audio/mpeg' });
    const progress = [];
    const result = await uploadCatalogMedia('audio', file, undefined,
      (loaded, total) => progress.push([loaded, total]));
    assert.equal(result.url, '/media/audio/test.mp3');
    assert.deepEqual(progress, [[2, 4]]);
    assert.equal(request.withCredentials, true);
    assert.equal(request.headers['X-Requested-With'], 'FlareTune');
    assert.equal(request.headers['X-CSRF-Token'], undefined);
    assert.equal(request.headers['X-FlareTune-Media-Size'], '4');
    assert.equal(request.body, file);
  } finally {
    globalThis.XMLHttpRequest = original;
  }
});

test('progress upload keeps the server error when the Worker rejects media', async () => {
  useUIStore.setState({ authSession: { authenticated: true,
    user: { accountId: 'admin-1', role: 'admin' } } });
  const original = globalThis.XMLHttpRequest;
  class RejectedUploadRequest {
    upload = {};
    open() {}
    setRequestHeader() {}
    send() {
      this.status = 413;
      this.responseText = JSON.stringify({ ok: false, message: '文件过大', error: 'MEDIA_TOO_LARGE' });
      this.onload();
    }
  }
  globalThis.XMLHttpRequest = RejectedUploadRequest;
  try {
    const file = new File([Uint8Array.of(1)], 'test.mp3', { type: 'audio/mpeg' });
    await assert.rejects(uploadCatalogMedia('audio', file, undefined, () => {}),
      (error) => error.message === '文件过大' && error.status === 413 && error.code === 'MEDIA_TOO_LARGE');
  } finally {
    globalThis.XMLHttpRequest = original;
  }
});

test('song search is encoded in the admin request', async () => {
  useUIStore.setState({ authSession: { authenticated: true,
    user: { accountId: 'admin-1', role: 'admin' } } });
  let requestedUrl;
  const result = await listCatalogSongs({ cursor: 'cursor/2', q: 'Morning & jazz' }, async (url) => {
    requestedUrl = url;
    return respond({ tracks: [], nextCursor: 'cursor/3' });
  });
  assert.equal(requestedUrl, '/api/admin/catalog/tracks?limit=30&q=Morning+%26+jazz&cursor=cursor%2F2');
  assert.deepEqual(result, { songs: [], nextCursor: 'cursor/3' });
});

test('the admin list explicitly opts into the exact filtered count', async () => {
  let requestedUrl;
  const result = await listCatalogSongs({ q: 'morning', includeTotal: true }, async url => {
    requestedUrl = url;
    return respond({ tracks: [], nextCursor: null, total: 0 });
  });
  assert.equal(requestedUrl, '/api/admin/catalog/tracks?limit=30&q=morning&includeTotal=1');
  assert.deepEqual(result, { songs: [], nextCursor: null, total: 0 });
});

test('catalog identity edits use revision checks and only read the selected source', async () => {
  useUIStore.setState({ authSession: { authenticated: true, user: { accountId: 'admin-1', role: 'admin' } } });
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, ...init });
    return respond({ tracks: [] });
  };
  await listCatalogEntities('artists', { q: ' Jay Chou ', source: 'local', offset: 40 }, fetchImpl);
  await createCatalogEntity('artists', { name: '周杰伦', defaultForName: true }, fetchImpl);
  await updateCatalogEntity('albums', { id: 'alb_loc_1', updatedAt: 'rev' }, { displayName: '', artistId: null }, fetchImpl);
  await listCatalogSongs({ source: 'youtube' }, fetchImpl);
  assert.equal(calls[0].url, '/api/admin/catalog/artists?limit=40&offset=40&q=Jay+Chou&source=local');
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[2].url, '/api/admin/catalog/albums/alb_loc_1');
  assert.equal(calls[2].method, 'PATCH');
  assert.deepEqual(JSON.parse(calls[2].body), { displayName: '', artistId: null, expectedUpdatedAt: 'rev' });
  assert.equal(calls[2].headers['X-Requested-With'], 'FlareTune');
  assert.equal(calls[2].headers['X-CSRF-Token'], undefined);
  assert.equal(calls[3].url, '/api/admin/catalog/tracks?limit=30&source=youtube');
  assert.ok(calls.every(call => call.headers['X-FlareTune-Expected-Account'] === 'admin-1'));
});

test('mixed-source administration requests the selected scope and edits only the chosen external fields', async () => {
  useUIStore.setState({ authSession: { authenticated: true,
    user: { accountId: 'admin-1', role: 'admin' } } });
  const calls = [], track = { id: 'trk_youtube_1', source: 'youtube', cataloged: true, title: 'Song', updatedAt: 30,
    customCover: true, albumSource: 'local', coverUrl: 'https://example.org/song.jpg' };
  const fetch = async (path, init) => {
    calls.push({ path, body: init.body && JSON.parse(init.body) });
    return respond(path.includes('?') ? { tracks: [track], total: 1 } : track);
  };
  const { songs } = await listCatalogSongs({ source: 'all', q: 'Song', includeTotal: true }, fetch);
  assert.ok(calls[0].path.includes('source=all'));
  assert.equal(songs[0].cataloged, true);
  assert.equal(songs[0].customCover, true);
  assert.equal(songs[0].albumSource, 'local');
  await listCatalogSongs({ source: 'local', q: 'Alias' }, fetch);
  assert.ok(calls[1].path.includes('source=local'));
  await updateCatalogSong(track.id, { title:'Revised', expectedVersion:songs[0].version }, fetch);
  await updateCatalogSong(track.id, { cover_url: null, expectedVersion:30 }, fetch);
  await deleteCatalogSong(track.id, 30, fetch);
  assert.deepEqual(calls.slice(2).map(call => call.body), [
    { title: 'Revised', expectedUpdatedAt: 30 }, { coverRef: null, expectedUpdatedAt: 30 },
    { expectedUpdatedAt: 30, confirmDelete: true },
  ]);
});
