import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { MIGRATION_BUNDLE } from '../instance/migrationBundle.generated.js';
import { inspectAudioObject, withAudioProperties } from '../services/songAudioProperties.js';
import { handleLocalAudioAnalysisRoute } from './localAudioAnalysis.js';
import { pluginRegistry } from '../plugins/registry.js';
import { fixture as workerFixture } from '../subsonic/test-support.js';

const path = '/media/audio/object.mp3';
const key = 'media/audio/object.mp3';
const prefix = '/api/admin/catalog/audio-analysis';

function fixture(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  for (const migration of MIGRATION_BUNDLE) for (const statement of migration.statements) sqlite.exec(statement);
  const DB = { prepare(sql) {
    const make = args => ({
      bind: (...next) => make(next),
      first: async () => sqlite.prepare(sql).get(...args) ?? null,
      all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
      run: async () => ({ meta: { changes: sqlite.prepare(sql).run(...args).changes } }),
    });
    return make([]);
  } };
  const objects = new Map([[key, { httpEtag: '"first"', size: 120 }]]);
  const env = { DB, MEDIA_BUCKET: { head: async key => objects.get(key) } };
  async function api(suffix, method = 'GET', body, role = 'admin') {
    const url = new URL('https://tune.example' + prefix + suffix);
    const request = new Request(url, { method, headers: { 'X-Requested-With': 'FlareTune', 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    const response = await handleLocalAudioAnalysisRoute(request, url, DB, { mode: 'normal', account: { role } }, env);
    return { status: response.status, ...await response.json() };
  }
  async function song(audio_url, source) {
    const decorated = await withAudioProperties(Response.json({ data: { id: 'song-id', audio_url, source } }), env);
    return (await decorated.json()).data;
  }
  return { sqlite, env, objects, api, song };
}

test('audio analysis binds to exact object version and song replacements omit old gain', async t => {
  const { env, objects, api, song } = fixture(t);
  const first = { path, audioVersion: '"first"', audioSizeBytes: 120 };
  assert.equal((await api('/pending', 'GET', undefined, 'member')).status, 403);
  await inspectAudioObject(env.DB, env.MEDIA_BUCKET, key);
  const { leaseToken, ...pending } = (await api('/pending')).data.item;
  assert.match(leaseToken, /^[a-f0-9-]{36}$/);
  assert.deepEqual(pending, { ...first, state: 'pending' });
  assert.equal((await api('', 'PUT', { ...first, leaseToken, trackGainDb: 6, trackPeak: 1.08 })).status, 200);
  assert.equal((await song(path)).trackPeak, 1.08);
  assert.equal((await song('/media/audio/replacement.mp3')).trackGainDb, undefined);
  assert.equal((await song(path, 'youtube')).audioVersion, undefined);
  assert.equal((await api('', 'PUT', { ...first, failureReason: 'invalid_audio' })).data.item.state, 'complete');
  objects.set(key, { httpEtag: '"second"', size: 150 });
  assert.equal((await api('', 'PUT', { ...first, trackGainDb: 6, trackPeak: 1.08 })).status, 409);
  const replacement = await song(path);
  assert.equal(replacement.audioVersion, '"second"');
  assert.equal(replacement.audioSizeBytes, 150);
  assert.equal(replacement.trackGainDb, undefined);
  assert.equal((await api('', 'PUT', { path, audioVersion: '"second"', audioSizeBytes: 150, failureReason: 'no_loudness' })).data.item.state, 'failed');
  assert.equal((await api('/pending')).data.item, null);
  assert.equal((await song(path)).trackPeak, undefined);
});

test('the Worker includes the same local audio properties in detail, plugin search and mixed resolution', async t => {
  const f = await workerFixture();
  t.after(f.close);
  await pluginRegistry.setInstalled(f.env, f.signed.session, 'youtube-music', { installed: true, revision: 0 });
  const objectKey = 'media/audio/one.mp3';
  await inspectAudioObject(f.db, f.env.MEDIA_BUCKET, objectKey);
  f.sqlite.prepare(`UPDATE Song_Audio_Properties SET analysis_state = 'complete', track_gain_db = 4, track_peak = 0.8
    WHERE object_key = ?`).run(objectKey);
  const external = { id: 'yt:abcdefghijk', source: 'youtube', sourceId: 'abcdefghijk', title: 'YouTube track' };
  f.sqlite.prepare(`INSERT INTO Member_External_Songs (account_id, song_id, source, source_id, metadata_json, updated_at)
    VALUES (?, ?, 'youtube', ?, ?, ?)`).run(f.owner, external.id, external.sourceId, JSON.stringify(external), Date.now());

  const read = async (...args) => {
    const response = await f.api(...args);
    assert.equal(response.status, 200);
    return (await response.json()).data;
  };
  const properties = ({ trackGainDb, trackPeak, audioVersion, audioSizeBytes }) => ({ trackGainDb, trackPeak, audioVersion, audioSizeBytes });
  const detail = await read('songs/s1');
  const search = await read('songs/search?q=One');
  const mixed = await read('songs/resolve', 'POST', { song_ids: [external.id, detail.id] });
  assert.deepEqual(mixed.songs.map(song => song.id), [external.id, detail.id]);
  assert.equal(mixed.songs[0].sourceUnavailable, true);
  assert.deepEqual(mixed.songs[0].trackGainDb, undefined);
  assert.deepEqual(mixed.songs[0].audioVersion, undefined);
  const expected = { trackGainDb: 4, trackPeak: 0.8, audioVersion: '"test-etag"', audioSizeBytes: 5 };
  assert.deepEqual(properties(detail), expected);
  assert.deepEqual(properties(search.songs.find(song => song.id === detail.id)), expected);
  assert.deepEqual(properties(mixed.songs[1]), expected);
});

test('bad head and transient body failures let later eligible rows run, with one claim per key', async t => {
  const { sqlite, env, objects, api } = fixture(t);
  const seed = sqlite.prepare('INSERT INTO Song_Audio_Properties(object_key,audio_version,size_bytes,updated_at) VALUES (?,?,?,?)');
  for (let index = 0; index < 12; index += 1) seed.run(`media/audio/old${index}.xyz`, '"unsupported"', 1, 0);
  seed.run('media/audio/unavailable.mp3', '"head"', 12, 1);
  await inspectAudioObject(env.DB, env.MEDIA_BUCKET, key);
  const nextKey = 'media/audio/next.mp3';
  objects.set(nextKey, { httpEtag: '"next"', size: 100 });
  await inspectAudioObject(env.DB, env.MEDIA_BUCKET, nextKey);
  const ordinaryHead = env.MEDIA_BUCKET.head;
  env.MEDIA_BUCKET.head = async requested => {
    if (requested.endsWith('unavailable.mp3')) throw new Error('temporary storage outage');
    return ordinaryHead(requested);
  };
  const claims = await Promise.all([api('/pending', 'POST'), api('/pending', 'POST')]);
  const claimed = claims.map(result => result.data.item);
  assert.deepEqual(claimed.map(item => item.path).sort(), ['/media/audio/next.mp3', path]);
  assert.equal((await api('/pending', 'POST')).data.item, null);
  const failed = claimed.find(item => item.path === path);
  const { audioVersion, audioSizeBytes, leaseToken } = failed;
  assert.equal((await api('', 'PUT', { path, audioVersion, audioSizeBytes, leaseToken, retryLater: true })).status, 200);
  assert.equal((await api('/pending', 'POST')).data.item, null);
  sqlite.prepare('UPDATE Song_Audio_Properties SET lease_until = 0 WHERE object_key = ?').run(key);
  const retry = (await api('/pending', 'POST')).data.item;
  assert.equal(retry.path, path);
  assert.notEqual(retry.leaseToken, leaseToken);
  assert.equal((await api('', 'PUT', { path, audioVersion, audioSizeBytes, leaseToken, trackGainDb: 2, trackPeak: 1 })).status, 409);
  assert.equal((await api('', 'PUT', { path, audioVersion, audioSizeBytes, leaseToken: retry.leaseToken, trackGainDb: 3, trackPeak: 1 })).status, 200);
});

test('late positive and negative HEAD responses cannot overwrite a replacement or resurrect a deletion', async t => {
  const { env, objects, api, song } = fixture(t);
  const read = () => inspectAudioObject(env.DB, env.MEDIA_BUCKET, key, { recordMissing: true });
  await read();
  let gate;
  env.MEDIA_BUCKET.head = async requested => {
    const observed = objects.get(requested);
    const pause = gate;
    if (pause) {
      gate = null;
      pause.started();
      await pause.release;
    }
    return observed;
  };
  function delayNextHead(operation) {
    const start = Promise.withResolvers();
    const release = Promise.withResolvers();
    gate = { started: start.resolve, release: release.promise };
    return { inFlight: operation(), started: start.promise, release: release.resolve };
  }
  const measure = () => api('', 'PUT', { path, audioVersion: '"first"', audioSizeBytes: 120, trackGainDb: 8, trackPeak: 1 });
  const old = delayNextHead(measure);
  await old.started;
  objects.set(key, { httpEtag: '"replacement"', size: 300 });
  await read();
  old.release();
  assert.equal((await old.inFlight).status, 409);
  assert.equal((await song(path)).audioVersion, '"replacement"');
  assert.equal((await song(path)).trackGainDb, undefined);

  const beforeDelete = delayNextHead(read);
  await beforeDelete.started;
  objects.delete(key);
  assert.equal(await read(), null);
  beforeDelete.release();
  assert.equal(await beforeDelete.inFlight, null);
  assert.equal((await song(path)).audioVersion, undefined);

  const absent = delayNextHead(read);
  await absent.started;
  objects.set(key, { httpEtag: '"resumed"', size: 103 });
  await read();
  absent.release();
  assert.equal((await absent.inFlight).audio_version, '"resumed"');
  assert.equal((await song(path)).audioVersion, '"resumed"');
});
