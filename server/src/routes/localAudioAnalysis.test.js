import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { MIGRATION_BUNDLE } from '../instance/migrationBundle.generated.js';
import { registerAudioObject, withAudioProperties } from '../services/songAudioProperties.js';
import { handleLocalAudioAnalysisRoute } from './localAudioAnalysis.js';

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
    const request = new Request(url, { method, ...(body ? { body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' } } : {}) });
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
  await registerAudioObject(env.DB, key, objects.get(key));
  assert.deepEqual((await api('/pending')).data.item, { ...first, state: 'pending' });
  assert.equal((await api('', 'PUT', { ...first, trackGainDb: 6, trackPeak: 1.08 })).status, 200);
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
