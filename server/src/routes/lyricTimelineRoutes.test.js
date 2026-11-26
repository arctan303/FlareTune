import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../flaretune.js';
import { handleLyricTimelineRoute } from './lyricTimelineRoutes.js';
import { createRequestEnvironment, authorizeRequestEnvironment } from '../services/requestAuthorization.js';
import { fixture } from '../subsonic/test-support.js';
import { createMemoryR2Bucket, makeReadyArtifact } from '../test/lyricAssetFixtures.js';

const song = 's1';
const route = `lyrics/${song}/timeline`;
const key = `media/lyrics/${song}.json`;

function ready(overrides = {}) {
  const artifact = makeReadyArtifact({ songId: song, ...overrides });
  artifact.original.lines[0] = { time: 1.00025, endTime: 2.00075, text: 'Hello',
    words: [{ text: 'Hello', startTime: 1.00025, endTime: 2.00075 }] };
  return artifact;
}

async function setup(t, initial, bucketOptions = {}) {
  const f = await fixture();
  t.after(f.close);
  f.sqlite.prepare('UPDATE Songs SET language = ? WHERE id = ?').run('en', song);
  const bucket = createMemoryR2Bucket({ initialObjects: initial ? { [key]: initial } : {}, ...bucketOptions });
  f.env.MEDIA_BUCKET = bucket;
  return { ...f, bucket };
}

test('a member calibrates the shared file without a plugin and ordinary reads consume the new timeline', async t => {
  const artifact = ready({ offsetMs: 125, aiCompletion: { status: 'pending', updatedAt: new Date().toISOString() } });
  artifact.translation = { source: 'manual', originalTextHash: artifact.textHash, lines: ['你好'],
    updatedAt: artifact.updatedAt, language: 'zh' };
  const f = await setup(t, artifact);
  const member = await f.signIn('member');
  t.mock.method(globalThis, 'fetch', () => assert.fail('Calibration cannot call an online lyric provider'));
  const get = await f.api(route, 'GET', undefined, member);
  assert.equal(get.status, 200);
  assert.equal(get.headers.get('Cache-Control'), 'private, no-store');
  const { data: base } = await get.json();
  assert.equal(base.syncMode, 'word');
  assert.equal(base.lines[0].time, artifact.original.lines[0].time + .125);
  assert.equal(base.lines[0].tlyric, '你好');
  assert.equal(base.translationLanguage, 'zh');
  assert.equal(f.bucket.calls.put.length, 0);

  const noChange = await f.api(route, 'PATCH', { deltaMs: 0, etag: base.etag }, member);
  assert.deepEqual((await noChange.json()).data, base);
  assert.equal(f.bucket.calls.put.length, 0);

  const changed = await f.api(route, 'PATCH', { deltaMs: -300, etag: base.etag }, member);
  assert.equal(changed.status, 200);
  const { data } = await changed.json();
  assert.notEqual(data.etag, base.etag);
  assert.equal(data.lines[0].time, base.lines[0].time - .3);
  assert.equal(data.lines[0].endTime, base.lines[0].endTime - .3);
  assert.deepEqual(data.lines[0].words, [{ text: 'Hello', startTime: data.lines[0].time, endTime: data.lines[0].endTime }]);
  assert.equal(data.lines[0].tlyric, '你好');
  assert.equal(f.bucket.calls.put[0].options.onlyIf.etagMatches, base.etag);
  const saved = f.bucket.json(key);
  assert.equal(saved.offsetMs, 0);
  assert.deepEqual(saved.translation, artifact.translation);
  assert.deepEqual(saved.aiCompletion, artifact.aiCompletion);
  assert.equal(saved.textHash, artifact.textHash);
  assert.equal(saved.original.source, artifact.original.source);
  assert.deepEqual(saved.provenance, { ...artifact.provenance, evaluation: 'manual' });

  const playback = await f.api(`lyrics?songId=${song}`);
  assert.equal(playback.status, 200, JSON.stringify(await playback.clone().json()));
  const live = (await playback.json()).data;
  assert.deepEqual(live.lines, saved.original.lines);
  assert.deepEqual(live.translation.lines, ['你好']);
  const stale = await f.api(route, 'PATCH', { deltaMs: 50, etag: base.etag });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).error, 'lyric_timeline_conflict');
  assert.equal(f.bucket.calls.put.length, 1);
});

test('host identity and CSRF checks, and invalid shifts, prevent shared writes', async t => {
  const f = await setup(t, ready());
  const body = { deltaMs: 50, etag: 'etag-0' };
  const anon = await worker.fetch(new Request(`https://test.example/api/${route}`), f.env);
  assert.equal(anon.status, 401);
  assert.equal((await f.api(route, 'PATCH', body, f.signed, { Origin: 'https://invalid.example' })).status, 403);
  assert.equal((await f.api(route, 'PATCH', body, f.signed, { 'X-CSRF-Token': 'invalid' })).status, 403);
  assert.equal((await f.api(route, 'PATCH', body, f.signed, { 'X-FlareTune-Expected-Account': 'member' })).status, 409);
  for (const invalid of [5001, 1.5, '50']) {
    assert.equal((await f.api(route, 'PATCH', { ...body, deltaMs: invalid })).status, 400);
  }
  assert.equal((await f.api(route, 'PATCH', { ...body, songId: 's2' })).status, 400);
  assert.equal((await f.api(route, 'PATCH', { ...body, etag: 'x'.repeat(1200) })).status, 400);
  assert.equal((await f.api('lyrics/%2F/timeline')).status, 400);
  const outOfRange = await f.api(route, 'PATCH', { deltaMs: -1500, etag: body.etag });
  assert.equal(outOfRange.status, 422);
  assert.equal((await outOfRange.json()).error, 'lyric_timeline_out_of_range');
  assert.equal(f.bucket.calls.put.length, 0);
});

test('timeline calibration accepts arithmetic at either bound and rejects timestamps genuinely outside it', async t => {
  for (const [start, end, offsetMs, deltaMs, boundary, boundaryKey] of [
    [0.300, 0.40025, -100, -200, 0, 'time'],
    [86_399.89975, 86_399.998, 1, 1, 86_400, 'endTime'],
  ]) {
    const artifact = ready({ offsetMs });
    artifact.original.lines[0] = { time: start, endTime: end, text: 'Hello',
      words: [{ text: 'Hello', startTime: start, endTime: end }] };
    const f = await setup(t, artifact);
    const { data: base } = await (await f.api(route)).json();
    const over = await f.api(route, 'PATCH', { deltaMs: deltaMs + Math.sign(deltaMs), etag: base.etag });
    assert.equal(over.status, 422);
    assert.equal((await over.json()).error, 'lyric_timeline_out_of_range');
    assert.equal(f.bucket.calls.put.length, 0);

    const exact = await f.api(route, 'PATCH', { deltaMs, etag: base.etag });
    assert.equal(exact.status, 200);
    const { data } = await exact.json();
    const [line] = data.lines;
    assert.equal(line[boundaryKey], boundary);
    assert.deepEqual(line.words, [{ text: 'Hello', startTime: line.time, endTime: line.endTime }]);
    const preciseKey = boundaryKey === 'time' ? 'endTime' : 'time';
    assert.equal(line[preciseKey], base.lines[0][preciseKey] + deltaMs / 1000);
    assert.deepEqual(f.bucket.json(key).original.lines, data.lines);
  }
});

test('missing, plain and legacy files remain unchanged on attempted calibration', async t => {
  const legacy = { success: true, data: { source: 'LRCLib', type: 'synced', lyrics: '[00:01.00]Hello', translated_lyrics: '' } };
  const plain = ready();
  plain.original = { source: 'manual', format: 'plain', syncMode: 'none', lines: [{ text: 'Hello' }] };
  for (const [initial, status] of [[null, 404], [legacy, 422], [plain, 422]]) {
    const f = await setup(t, initial);
    assert.equal((await f.api(route)).status, status);
    assert.equal((await f.api(route, 'PATCH', { deltaMs: 50, etag: 'etag-0' })).status, status);
    assert.equal(f.bucket.calls.put.length, 0);
    assert.deepEqual(f.bucket.json(key), initial);
  }
});

test('a parallel file write wins the R2 compare-and-set', async t => {
  const winner = ready({ offsetMs: 450 });
  const f = await setup(t, ready(), { onPut(name, _value, _options, bucket) {
    bucket.objects.set(name, { text: JSON.stringify(winner), etag: 'competing-write' });
  } });
  const reply = await f.api(route, 'PATCH', { deltaMs: 50, etag: 'etag-0' });
  assert.equal(reply.status, 409);
  assert.deepEqual(f.bucket.json(key), winner);
});

test('the write gate rejects a song removed after reading its existing lyric file', async t => {
  const f = await setup(t, ready(), { onGet() { f.sqlite.prepare('DELETE FROM Songs WHERE id = ?').run(song); } });
  const reply = await f.api(route, 'PATCH', { deltaMs: 50, etag: 'etag-0' });
  assert.equal(reply.status, 404);
  assert.equal((await reply.json()).error, 'song_not_found');
  assert.equal(f.bucket.calls.put.length, 0);
});

test('an external timeline requires both an account-owned song reference and current source access', async t => {
  const f = await setup(t, null);
  const id = 'yt:abcdefghijk';
  const externalKey = `media/lyrics/${id}.json`;
  const externalAsset = ready({ songId: id });
  await f.bucket.put(externalKey, JSON.stringify(externalAsset));
  const metadata = { id, source: 'youtube', sourceId: id.slice(3), title: 'Example', language: 'en' };
  f.sqlite.prepare(`INSERT INTO Member_External_Songs (account_id,song_id,source,source_id,metadata_json,updated_at)
    VALUES (?,?,'youtube',?,?,?)`).run(f.owner, id, metadata.sourceId, JSON.stringify(metadata), Date.now());
  const request = new Request(`https://test.example/api/lyrics/${encodeURIComponent(id)}/timeline`);
  const call = (session, access) => {
    const env = createRequestEnvironment(f.env, request);
    authorizeRequestEnvironment(env, session);
    return handleLyricTimelineRoute(request, new URL(request.url), env, session, {
      songStillExists: async () => access,
      resolveSong: () => assert.fail('Calibration must not fetch a missing external reference'),
    });
  };
  const member = await f.signIn('member');
  assert.equal((await call(member.session, true)).status, 404);
  assert.equal((await call(f.signed.session, false)).status, 404);
  assert.equal((await call(f.signed.session, true)).status, 200);
  assert.deepEqual(f.bucket.calls.get, [externalKey]);
});
