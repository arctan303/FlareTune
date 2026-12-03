import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { csrfTokenForSession, tokenDigest } from '../../auth/local/crypto.js';
import { BASELINE_STATEMENTS } from '../baseline.generated.js';
import { FRESH_SCHEMA_VERSION } from '../freshAuth.js';
import { routeFreshRequest } from '../freshRouter.js';

const origin = 'https://tune.example.com';
const adminPath = '/api/admin/lyrics/sources';
const trackPath = '/api/tracks/trk_lyric_source_fixture/lyrics';
const song = { title: 'Example Song', artist: 'Example Artist', duration: 180 };
const source = { id: 'lyric_1234567890abcdef1234567890abcdef', name: 'Test KRC', note: 'Private note',
  enabled: true, protocol: 'auto', searchUrl: 'https://lyrics.example.com/search',
  downloadUrl: 'https://lyrics.example.com/download', translationLanguage: 'zh' };
const settings = (sources, expectedRevision) => ({ value: { version: 2, sources }, expectedRevision });
const probe = { song, source: Object.fromEntries(['protocol', 'searchUrl', 'downloadUrl', 'translationLanguage'].map(key => [key, source[key]])) };
const searchCandidate = { id: 'candidate-44', accesskey: 'private-upstream-candidate-key', song: song.title,
  singer: song.artist, duration: song.duration * 1000 };

function krcContent() {
  const translations = Buffer.from(JSON.stringify({ version: 1, content: [{ type: 1, language: 0,
    lyricContent: [['第一句'], ['第二句']] }] })).toString('base64');
  const compressed = deflateSync(`[language:${translations}]\n[1000,1000]<0,1000,0>First line\n[2200,1000]<0,1000,0>Second line`);
  const key = [64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105];
  return Buffer.concat([Buffer.from('krc1'), compressed.map((byte, index) => byte ^ key[index % key.length])]).toString('base64');
}

async function service(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys = ON');
  for (const statement of BASELINE_STATEMENTS) db.exec(statement);
  const stamp = '2026-01-01T00:00:00.000Z';
  db.prepare('UPDATE ft_instance SET initialized_at = ?, schema_version = ? WHERE id = 1').run(stamp, FRESH_SCHEMA_VERSION);
  db.prepare(`INSERT INTO tracks (id, source, source_id, recording_version, title, artist_display, duration_sec, language, created_at, updated_at)
    VALUES ('trk_lyric_source_fixture', 'local', 'source-fixture', 'audio-1', ?, ?, ?, 'en', ?, ?)`)
    .run(song.title, song.artist, song.duration, stamp, stamp);
  db.prepare(`INSERT INTO instance_settings (key, value_json, revision, updated_at) VALUES ('lyrics.ai', ?, 1, ?)`)
    .run(JSON.stringify({ onlineEnabled: true, completionEnabled: false, targetLanguage: 'zh' }), stamp);
  const credentials = {};
  for (const [actor, byte] of [['admin', 9], ['member', 11]]) {
    db.prepare('INSERT INTO accounts (account_id, username, display_name, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(actor, actor, actor, actor, stamp, stamp);
    db.prepare(`INSERT INTO account_credentials (account_id, kdf, kdf_iterations, salt, password_hash, updated_at)
      VALUES (?, 'pbkdf2-sha256-chain', 100000, ?, ?, ?)`)
      .run(actor, Buffer.alloc(16, byte).toString('base64url'), Buffer.alloc(32, byte).toString('base64url'), stamp);
    const token = Buffer.alloc(32, byte + 1).toString('base64url');
    const csrf = await csrfTokenForSession(token);
    db.prepare(`INSERT INTO account_sessions (token_hash, account_id, csrf_token, mode, created_at, expires_at)
      VALUES (?, ?, ?, 'normal', ?, '2099-01-01T00:00:00.000Z')`).run(await tokenDigest(token), actor, csrf, stamp);
    credentials[actor] = { Cookie: `__Host-ft_session=${token}`, 'X-CSRF-Token': csrf };
  }
  const objects = new Map();
  const env = { MEDIA_PREFIX: 'media', DB: { batch() {}, prepare(sql) {
    const statement = db.prepare(sql);
    let args = [];
    return { bind(...values) { args = values; return this; }, async first() { return statement.get(...args) ?? null; },
      async all() { return { results: statement.all(...args) }; },
      async run() { return { meta: { changes: statement.run(...args).changes } }; } };
  } }, MEDIA_BUCKET: {
    async put(key, value) {
      const etag = String(objects.size + 1);
      objects.set(key, { etag, size: Buffer.byteLength(value), text: async () => value });
      return { etag };
    },
    async get(key) { return objects.get(key) ?? null; },
    async delete(key) { objects.delete(key); },
  } };
  const call = async (path, { actor = 'admin', body, method = 'GET', status = 200 } = {}) => {
    const headers = { ...credentials[actor], Origin: origin, 'X-Requested-With': 'FlareTune',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) };
    const response = await routeFreshRequest(new Request(origin + path, { method, headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env, { waitUntil() {} });
    const json = await response.json();
    assert.equal(response.status, status, JSON.stringify(json));
    return json.data ?? json;
  };
  return { call, db, objects };
}

test('source settings authorize writes once, protect URLs and revisions, and serve configured KRC to a normal member', async t => {
  const { call, db, objects } = await service(t);
  const requests = [];
  let beforeSearch;
  let providesKrc = true;
  const content = krcContent();
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    requests.push(url);
    assert.equal(options.redirect, 'manual');
    assert.equal(new Headers(options.headers).has('Cookie'), false);
    assert.equal(new Headers(options.headers).has('Authorization'), false);
    if (url.host === 'lrclib.net') return url.pathname === '/api/get' ? new Response(null, { status: 404 }) : Response.json([]);
    assert.equal(url.host, 'lyrics.example.com');
    if (url.pathname === '/search') {
      assert.equal(url.searchParams.get('keyword'), `${song.artist}-${song.title}`);
      await beforeSearch?.();
      return Response.json({ candidates: [searchCandidate] });
    }
    assert.equal(url.pathname, '/download');
    assert.equal(url.searchParams.get('accesskey'), searchCandidate.accesskey);
    return url.searchParams.get('fmt') === 'krc'
      ? providesKrc ? Response.json({ content }) : new Response(null, { status: 404 })
      : Response.json({ content: Buffer.from('[00:01.000]First line\n[00:02.200]Second line').toString('base64') });
  });
  const write = (sources, expectedRevision, options) => call(adminPath, { method: 'PUT', body: settings(sources, expectedRevision), ...options });
  await call(adminPath, { actor: null, status: 401 });
  await call(adminPath, { actor: 'member', status: 403 });
  await call(`${adminPath}/test`, { actor: 'member', method: 'POST', body: probe, status: 403 });
  await write([source], 0, { actor: 'member', status: 403 });
  assert.equal(requests.length, 0);
  assert.equal((await call(adminPath)).setting.revision, 0);
  await write([{ ...source, searchUrl: 'https://127.0.0.1/search' }], 0, { status: 400 });
  assert.equal((await write([source], 0)).setting.revision, 1);
  await write([source], 0, { status: 409 });
  assert.deepEqual((await call(adminPath)).setting, { value: settings([source]).value, revision: 1 });

  const visible = await call('/api/lyrics/sources', { actor: 'member' });
  assert.deepEqual(visible.details, [{ id: source.id, name: source.name }, { id: 'lrclib', name: 'LRCLIB' }]);
  assert.doesNotMatch(JSON.stringify(visible), /https?:|Private note|searchUrl/u);
  const candidate = (await call(`${trackPath}/candidates?source=${source.id}`, { actor: 'member' })).candidates[0];
  assert.equal(candidate.source, source.id);
  assert.equal(candidate.providerLyricId, searchCandidate.id);
  assert.doesNotMatch(JSON.stringify(candidate), /accesskey|private-upstream/u);
  const preview = await call(`${trackPath}/candidates/inspect`, { actor: 'member', method: 'POST',
    body: { candidates: [{ source: source.id, providerLyricId: candidate.providerLyricId }] } });
  assert.equal(preview.results[0].lyrics.syncMode, 'word');
  assert.equal(preview.results[0].translation.language, 'zh');
  assert.deepEqual(preview.results[0].translation.lines, ['第一句', '第二句']);
  const formatsSince = requests.length;
  providesKrc = false;
  const lineVersion = await call(`${trackPath}/candidates/inspect`, { actor: 'member', method: 'POST',
    body: { candidates: [{ source: source.id, providerLyricId: candidate.providerLyricId }] } });
  assert.equal(lineVersion.results[0].lyrics.syncMode, 'line');
  assert.deepEqual(requests.slice(formatsSince).filter(url => url.pathname === '/download')
    .map(url => [url.searchParams.get('id'), url.searchParams.get('fmt')]), [[searchCandidate.id, 'krc'], [searchCandidate.id, 'lrc']]);
  providesKrc = true;

  const results = await call(`${adminPath}/test`, { method: 'POST', body: probe });
  assert.deepEqual({ ...results, elapsedMs: 0 }, { status: 'ready', stage: 'parse', syncMode: 'word',
    candidateCount: 1, lineCount: 2, hasTranslation: true, elapsedMs: 0 });
  assert.equal(objects.size, 0);
  assert.equal((await call(adminPath)).setting.revision, 1);
  assert.deepEqual(db.prepare('SELECT * FROM lyric_records').all(), []);

  beforeSearch = async () => {
    beforeSearch = undefined;
    assert.equal((await write([{ ...source, enabled: false }], 1)).setting.revision, 2);
  };
  const firstPlay = await call(trackPath, { actor: 'member' });
  assert.equal(firstPlay.source, source.id);
  assert.equal(firstPlay.syncMode, 'word');
  assert.equal(firstPlay.translation.language, 'zh');
  assert.equal(objects.size, 1);
  assert.deepEqual((await call('/api/lyrics/sources', { actor: 'member' })).sources, ['lrclib']);
  await call(`${trackPath}/candidates?source=${source.id}`, { actor: 'member', status: 400 });
  const previousRequests = requests.length;
  await write([], 2);
  assert.deepEqual(await call(trackPath, { actor: 'member' }), firstPlay);
  assert.equal(requests.length, previousRequests);
});

test('automatic protocol selection accepts a legacy source and chooses its valid word timing, while explicit legacy settings keep their route', async t => {
  const { call } = await service(t);
  const trips = [];
  let strictLegacy = false;
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.pathname === '/search') {
      trips.push(url.searchParams.has('s') ? 'legacy search' : 'token search');
      return url.searchParams.has('s') ? Response.json({ code: 200, result: { songs: [
        { id: 55, name: song.title, artists: [{ name: song.artist }], duration: song.duration * 1_000 },
      ] } }) : Response.json({ code: 400, msg: 'keywords required' });
    }
    assert.equal(url.searchParams.get('id'), '55');
    const enhanced = url.searchParams.has('yv');
    trips.push(enhanced ? 'word and line download' : 'line-compatible download');
    if (strictLegacy && enhanced) return Response.json({ message: 'unknown parameter' }, { status: 422 });
    return Response.json({ code: 200,
      lrc: { lyric: '[00:01.000]First line\n[00:02.200]Second line' },
      tlyric: { lyric: '[00:01.000]第一句\n[00:02.200]第二句' },
      ...(enhanced && { yrc: { lyric: '[1000,1000](1000,500,0)First (1500,500,0)line\n[2200,1000](2200,1000,0)Second line' } }),
    });
  });
  await call(adminPath, { method: 'PUT', body: settings([source], 0) });
  const automated = await call(`${adminPath}/test`, { method: 'POST', body: probe });
  assert.equal(automated.status, 'ready');
  assert.equal(automated.syncMode, 'word');
  assert.deepEqual(trips.splice(0), ['token search', 'legacy search', 'word and line download']);
  const inspect = () => call(`${trackPath}/candidates/inspect`, { actor: 'member', method: 'POST',
    body: { candidates: [{ source: source.id, providerLyricId: '55' }] } });
  const preferred = (await inspect()).results[0];
  assert.equal(preferred.lyrics.syncMode, 'word');
  assert.deepEqual(preferred.lyrics.lines[0].words, [{ text: 'First ', startTime: 1, endTime: 1.5 },
    { text: 'line', startTime: 1.5, endTime: 2 }]);
  assert.deepEqual(preferred.translation.lines, ['第一句', '第二句']);
  assert.deepEqual(trips.splice(0), ['token search', 'legacy search', 'word and line download']);

  const existing = { ...source, protocol: 'custom_lrc' };
  await call(adminPath, { method: 'PUT', body: settings([existing], 1) });
  strictLegacy = true;
  const fallback = (await inspect()).results[0];
  assert.equal(fallback.lyrics.syncMode, 'line');
  assert.deepEqual(trips, ['legacy search', 'word and line download', 'line-compatible download']);
  assert.deepEqual((await call(adminPath)).setting.value.sources, [existing]);
});

test('only an explicit alternate search shape yields a second protocol for an unrecognized endpoint', async t => {
  const { call } = await service(t);
  const requests = [];
  let payload = { candidates: [] };
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    requests.push(url);
    if (url.searchParams.has('s')) return Response.json({ code: 200, result: { songs: [] } });
    return Response.json(payload);
  });
  assert.equal((await call(`${adminPath}/test`, { method: 'POST', body: probe })).status, 'no_matches');
  assert.ok(requests.length > 0 && requests.length <= 16);
  assert.ok(requests.every(url => url.pathname === '/search' && !url.searchParams.has('s')));
  for (const malformed of [{ code: 429 }, { code: 400, msg: '参数错误' }, { code: 422, message: 'duration is required' },
    { code: 422, message: 'keyword is too long' }, { code: 200, result: { error: 'other protocol' } }]) {
    requests.length = 0;
    payload = malformed;
    const failure = await call(`${adminPath}/test`, { method: 'POST', body: probe });
    assert.equal(failure.status, 'failed');
    assert.equal(failure.stage, 'search');
    assert.equal(requests.length, 1);
    assert.ok(!requests[0].searchParams.has('s'));
  }
  for (const recognized of [{ code: 400, message: "Missing required query parameter: 's'" }, { code: 200, result: { songs: [] } }]) {
    requests.length = 0;
    payload = recognized;
    assert.equal((await call(`${adminPath}/test`, { method: 'POST', body: probe })).status, 'no_matches');
    assert.ok(!requests[0].searchParams.has('s'));
    assert.ok(requests.slice(1).length > 0 && requests.slice(1).every(url => url.searchParams.has('s')));
  }
});

test('verified official legacy search paths use their known query shape directly', async t => {
  const { call } = await service(t);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    requests.push(url);
    return url.searchParams.has('s') ? Response.json({ code: 200, result: { songs: [] } })
      : Response.json({ code: 400, msg: '参数错误' });
  });
  for (const path of ['/api/search/get', '/api/search/get/web']) {
    requests.length = 0;
    const value = { ...probe, source: { ...probe.source, searchUrl: `https://music.163.com${path}` } };
    assert.equal((await call(`${adminPath}/test`, { method: 'POST', body: value })).status, 'no_matches');
    assert.ok(requests.length > 0 && requests.every(url => url.searchParams.has('s') && !url.searchParams.has('keyword')));
  }
  for (const searchUrl of ['https://music.163.com.example.net/api/search/get/web', 'https://music.163.com/api/search/suggest/web']) {
    requests.length = 0;
    assert.equal((await call(`${adminPath}/test`, { method: 'POST',
      body: { ...probe, source: { ...probe.source, searchUrl } } })).status, 'failed');
    assert.equal(requests.length, 1);
    assert.ok(requests[0].searchParams.has('keyword'));
  }
});

test('draft probes return bounded summaries, suppress redirects and respect disabled online lookup', async t => {
  const { call, db } = await service(t);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    requests.push(url.pathname);
    assert.equal(options.redirect, 'manual');
    if (url.pathname === '/search') return Response.json({ candidates: [1, 2, 3, 4].map(id => ({ ...searchCandidate, id })) });
    return new Response(null, { status: 302, headers: { Location: 'https://different.example.com/' } });
  });
  const result = await call(`${adminPath}/test`, { method: 'POST', body: probe });
  assert.deepEqual({ ...result, elapsedMs: 0 }, { status: 'failed', stage: 'download', kind: 'invalid', candidateCount: 4, elapsedMs: 0 });
  assert.deepEqual(requests, ['/search', '/download', '/download', '/download', '/download', '/download', '/download']);
  assert.doesNotMatch(JSON.stringify(result), /https?:|private-upstream|Example Song/u);
  db.prepare("UPDATE instance_settings SET value_json = '{\"onlineEnabled\":false}' WHERE key = 'lyrics.ai'").run();
  const blocked = await call(`${adminPath}/test`, { method: 'POST', body: probe, status: 409 });
  assert.equal(blocked.error, 'LYRIC_ONLINE_DISABLED');
  assert.equal(requests.length, 7);
  assert.equal((await call(adminPath)).setting.revision, 0);
});
