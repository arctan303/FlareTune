import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { BASELINE_STATEMENTS } from '../baseline.generated.js';
import { csrfTokenForSession, hashPassword, randomSessionToken, tokenDigest } from '../../auth/local/crypto.js';
import { isLyricSourceId } from '../../../../shared/lyricSources.js';
import { applyTrackLyricCandidate, previewTrackLyrics, readLyricWorkspace, readTrackLyrics,
  rescrapeTrackLyrics, saveTrackLyrics, translateTrackLyrics } from '../freshLyrics.js';
import { routeFreshRequest } from '../freshRouter.js';
import { sealProviderKey } from '../ai/credentials.js';
import { completeTargetTranslation, preferredAutomaticDocument } from '../../services/lyricAutomaticSelection.js';
import { createYouTubeSourceProvider } from '../../sources/youtube/index.js';
import { sealExtensionSecrets } from '../../sources/youtube/crypto.js';
import { findTrackLyricDocument, inspectTrackLyricCandidates, listTrackLyricCandidates, readTrackLyricsSources } from './candidates.js';

const stamp = '2026-01-01T00:00:00.000Z';
const trackId = 'trk_loc_lyric_fixture';
const secret = 'fixture-only-native-lyrics-signing-secret';
const newRevision = { expectedRevision: 0, etag: null, recordingVersion: 'audio-1' };
const timed = [{ time: 1.123456, endTime: 2.345678, text: 'Hello',
  words: [{ text: 'Hello', startTime: 1.123456, endTime: 2.345678 }], tlyric: '你好' }];

function fixture(t, language = 'en') {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const statement of BASELINE_STATEMENTS) sqlite.exec(statement);
  for (const id of ['reader', 'listener']) {
    sqlite.prepare(`INSERT INTO accounts(account_id, username, display_name, role, created_at, updated_at)
      VALUES (?, ?, ?, 'member', ?, ?)`).run(id, id, id, stamp, stamp);
    sqlite.prepare(`INSERT INTO account_credentials(account_id, kdf, kdf_iterations, salt, password_hash, updated_at)
      VALUES (?, 'fixture', 1, 'salt', 'hash', ?)`).run(id, stamp);
    sqlite.prepare(`INSERT INTO account_sessions(token_hash, account_id, csrf_token, mode, created_at, expires_at)
      VALUES (?, ?, 'csrf', 'normal', ?, '2099-01-01T00:00:00.000Z')`).run(`${id}-key`, id, stamp);
  }
  sqlite.prepare(`INSERT INTO tracks (id, source, source_id, recording_version, title, language, created_at, updated_at)
    VALUES (?, 'local', 'fixture', 'audio-1', 'Fixture', ?, ?, ?)`).run(trackId, language, stamp, stamp);
  sqlite.prepare("INSERT INTO instance_settings (key, value_json, revision, updated_at) VALUES ('lyrics.ai', ?, 1, ?)")
    .run('{"onlineEnabled":false}', stamp);
  const db = { beforeQuery: null, prepare(sql) {
    db.beforeQuery?.(sql);
    const statement = sqlite.prepare(sql);
    return { async first() { return statement.get(); }, bind(...params) {
      return {
        async first() { return statement.get(...params); },
        async all() { return { results: statement.all(...params) }; },
        async run() { return { meta: { changes: Number(statement.run(...params).changes) } }; },
      };
    } };
  } };
  const files = new Map();
  const bucket = {
    beforePut: null,
    async get(key) {
      const file = files.get(key);
      return file ? { etag: file.etag, size: file.text.length, text: async () => file.text } : null;
    },
    async put(key, text, { onlyIf } = {}) {
      if (onlyIf?.etagDoesNotMatch === '*' && files.has(key)) return null;
      await bucket.beforePut?.();
      const etag = crypto.randomUUID();
      files.set(key, { text, etag });
      return { etag };
    },
    async delete(key) { files.delete(key); },
  };
  const content = id => ({ db, env: { MEDIA_BUCKET: bucket, SETUP_SECRET: secret }, accountId: id,
    session: { mode: 'normal', tokenHash: `${id}-key`, account: { accountId: id, role: 'member' } } });
  const current = () => sqlite.prepare('SELECT * FROM lyric_records WHERE track_id = ?').get(trackId);
  return { sqlite, files, bucket, current, first: content('reader'), second: content('listener') };
}

test('native YouTube candidate is opted in, scoped to its recording and preserves reported translation language', async t => {
  const { sqlite, first, second, files } = fixture(t);
  const videoId = 'dQw4w9WgXcQ';
  const ytTrack = `trk_youtube_${videoId}`;
  const argumentsSeen = [];
  let actual = 'ja';
  let onLoad = null;
  const youtubeLyricProvider = createYouTubeSourceProvider({ createService: () => ({ async lyrics(id, options) {
    argumentsSeen.push({ id, hl: options.hl, includeTranslation: options.includeTranslation });
    await onLoad?.();
    return { status: 'available', syncMode: 'line', text: 'Fixture lyric', lines: [{ text: 'Fixture lyric', time: 1 }],
      translation: { state: 'ready', language: actual, lines: [actual === 'ko' ? '노래 가사' : '日本語の歌詞'] } };
  } }) });
  let modelReads = 0;
  const ctx = { ...first, executionContext: { waitUntil() {} }, services: { youtubeLyricProvider,
    async hasLyricsAi() { modelReads++; return true; }, async completeLyricsAi() { throw new Error('AI must remain idle'); } } };
  const connection = await sealExtensionSecrets(first.env, { binding: { connectedAt: stamp,
    credentials: { clientId: 'fixture-client-id', clientSecret: 'fixture-client-secret', refreshToken: 'fixture-refresh-token' } } });
  sqlite.prepare(`UPDATE extensions SET enabled=1, epoch='youtube-epoch', status='ready', config_json='{}',
    secrets_enc=?, secrets_iv=?, revision=1, updated_at=? WHERE id='youtube'`).run(connection.secretsEnc, connection.secretsIv, stamp);
  sqlite.prepare(`INSERT INTO tracks (id, source, source_id, recording_version, title, artist_display, duration_sec, language, source_verified_at, created_at, updated_at)
    VALUES (?, 'youtube', ?, 'yt-version', 'Fixture', 'Artist', 40, 'en', ?, ?, ?)`).run(ytTrack, videoId, stamp, stamp, stamp);
  sqlite.prepare("UPDATE instance_settings SET value_json = ? WHERE key = 'lyrics.ai'")
    .run('{"onlineEnabled":true,"completionEnabled":true,"targetLanguage":"ja"}');
  assert.equal((await readTrackLyricsSources(ctx, ytTrack)).sources.includes('youtube'), false);
  sqlite.prepare("UPDATE extensions SET config_json = ? WHERE id = 'youtube'")
    .run('{"lyricsEnabled":true,"translationEnabled":false,"translationLanguage":"zh-CN"}');
  assert.equal((await readTrackLyricsSources(ctx, trackId)).sources.includes('youtube'), false);
  const sources = await readTrackLyricsSources(ctx, ytTrack);
  assert.equal(isLyricSourceId('youtube'), false);
  assert.deepEqual(sources.sources, ['lrclib', 'youtube']);
  assert.equal(sources.targetLanguage, 'ja');
  assert.deepEqual(await readTrackLyricsSources({ ...ctx, ...second }, ytTrack), sources);
  const candidate = { source: 'youtube', providerLyricId: ytTrack };
  const list = await listTrackLyricCandidates(ctx, ytTrack, { source: 'youtube', title: 'Unrelated text' });
  assert.equal(list.candidates[0].versionMatch, 'exact');
  assert.equal(list.candidates[0].matchedTitle, 'Fixture');
  assert.equal((await listTrackLyricCandidates(ctx, trackId, { source: 'youtube' })).candidates.length, 0);
  const inspect = (track, selected = candidate) => inspectTrackLyricCandidates(ctx, track, { candidates: [selected] });
  assert.equal((await inspect(trackId)).results[0].state, 'error');
  assert.equal((await inspect(ytTrack, { ...candidate, providerLyricId: 'trk_youtube_OtherVideo1' })).results[0].state, 'error');
  assert.equal(argumentsSeen.length, 0);

  let providerReads = 0;
  let policyReads = 0;
  first.db.beforeQuery = sql => {
    if (sql.includes('FROM extensions')) providerReads++;
    if (sql.includes("key = 'lyrics.ai'")) policyReads++;
  };
  onLoad = () => sqlite.prepare("UPDATE extensions SET epoch='other-epoch', config_json='{}' WHERE id='youtube'").run();
  let result = (await inspect(ytTrack)).results[0];
  onLoad = null;
  assert.deepEqual(argumentsSeen.at(-1), { id: videoId, hl: 'ja', includeTranslation: true });
  assert.equal(result.translation.language, 'ja');
  assert.equal(result.targetTranslationAvailable, true);
  assert.deepEqual(result.ranking, { score: 18, version: 12, sync: 5, translation: 1, eligible: true,
    durationDelta: null, versionEvidence: 'exact' });
  assert.deepEqual({ providerReads, policyReads }, { providerReads: 1, policyReads: 1 });
  assert.equal((await inspect(ytTrack)).results[0].state, 'error');
  sqlite.prepare("UPDATE extensions SET config_json=? WHERE id='youtube'").run('{"lyricsEnabled":true}');
  actual = 'ko';
  result = (await inspect(ytTrack)).results[0];
  assert.equal(result.translation.language, 'ko');
  assert.equal(result.targetTranslationAvailable, false);
  assert.deepEqual(result.ranking, { score: 17, version: 12, sync: 5, translation: 0, eligible: true,
    durationDelta: null, versionEvidence: 'exact' });
  actual = null;
  result = (await inspect(ytTrack)).results[0];
  assert.deepEqual(result.translation, { lines: ['日本語の歌詞'] });
  assert.equal(result.targetTranslationAvailable, false);
  assert.equal(result.ranking.score, 17);
  assert.equal(files.size, 0);

  actual = 'ja';
  const originalFetch = globalThis.fetch;
  let genericRequests = 0;
  globalThis.fetch = async uri => {
    genericRequests++;
    const entry = { id: 23, trackName: 'Fixture', artistName: 'Artist', duration: 40, syncedLyrics: '[00:01.00]Fixture lyric' };
    return Response.json(new URL(uri).pathname.endsWith('/get') ? entry : [entry]);
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  const ready = await readTrackLyrics(ctx, ytTrack);
  assert.equal(ready.source, 'youtube');
  assert.equal(ready.translation.language, 'ja');
  assert.equal(files.size, 1);
  assert.ok(genericRequests > 0);
  assert.equal(modelReads, 0);
  const requests = argumentsSeen.length;
  sqlite.prepare("UPDATE extensions SET enabled=0, epoch=NULL, status='disabled' WHERE id='youtube'").run();
  first.db.beforeQuery = sql => assert.doesNotMatch(sql, /FROM extensions|lyrics\.ai/u);
  assert.equal((await readTrackLyrics({ ...ctx, ...second }, ytTrack)).translation.language, 'ja');
  assert.equal(argumentsSeen.length, requests);

  first.db.beforeQuery = null;
  sqlite.prepare("UPDATE extensions SET enabled=1, epoch='fresh', status='ready' WHERE id='youtube'").run();
  const youtubeTrack = { id: ytTrack, source: 'youtube', sourceId: videoId, title: 'Fixture', artist: 'Artist',
    media_type: 'audio', availability: 'available', duration: 40 };
  globalThis.fetch = async uri => {
    const entry = { id: 24, trackName: 'Fixture', artistName: 'Artist', duration: 41,
      lyricsfile: `version: '1.0'\nlines:\n  - text: 'Fixture lyric'\n    start_ms: 1000\n    end_ms: 2000\n    words:\n      - { text: 'Fixture lyric', start_ms: 1000 }` };
    return Response.json(new URL(uri).pathname.endsWith('/get') ? entry : [entry]);
  };
  const best = await findTrackLyricDocument(ctx, youtubeTrack, { targetLanguage: 'ja' });
  assert.deepEqual({ source: best.source, mode: best.syncMode }, { source: 'lrclib', mode: 'word' });
  const start = Promise.withResolvers();
  const release = Promise.withResolvers();
  onLoad = () => { start.resolve(); return release.promise; };
  const nativeTimeout = new AbortController();
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', milliseconds => milliseconds === 6_000 ? nativeTimeout.signal : timeout(milliseconds));
  globalThis.fetch = async uri => {
    const entry = { id: 25, trackName: 'Fixture', artistName: 'Artist', duration: 40, syncedLyrics: '[00:01.00]Generic fallback' };
    return Response.json(new URL(uri).pathname.endsWith('/get') ? entry : [entry]);
  };
  const fallback = findTrackLyricDocument(ctx, youtubeTrack, { targetLanguage: 'ja' });
  await start.promise;
  nativeTimeout.abort(new DOMException('Fixture native deadline', 'TimeoutError'));
  try { assert.equal((await fallback).lines[0].text, 'Generic fallback'); }
  finally { release.resolve(); }
});

test('cold external lyrics resolve and save per recording for every member without catalog admission', async t => {
  const { sqlite, first, second, files } = fixture(t);
  const videoId = 'A1b2C3d4E5f';
  const workbenchVideo = 'G6h7I8j9K0l';
  const privateVideo = 'M1n2O3p4Q5r';
  const id = `trk_youtube_${videoId}`;
  const workbenchId = `trk_youtube_${workbenchVideo}`;
  const privateId = `trk_youtube_${privateVideo}`;
  const verification = [];
  const metadata = [];
  let searches = 0;
  const connection = await sealExtensionSecrets(first.env, { binding: { connectedAt: stamp,
    credentials: { clientId: 'fixture-client-id', clientSecret: 'fixture-client-secret', refreshToken: 'fixture-refresh-token' } } });
  sqlite.prepare(`UPDATE extensions SET enabled=1, epoch='cold-lyrics', status='ready', secrets_enc=?, secrets_iv=?
    WHERE id='youtube'`).run(connection.secretsEnc, connection.secretsIv);
  sqlite.prepare(`UPDATE instance_settings SET value_json = '{"onlineEnabled":true}' WHERE key = 'lyrics.ai'`).run();
  const services = {
    async lookupLyrics(_context, recording) {
      assert.equal(recording.id, id);
      assert.equal(recording.current_recording_version, 'yt-fixture-version');
      searches++;
      return { source: 'lrclib', format: 'lrc', syncMode: 'line', lines: [{ time: 2, text: 'Cold playback lyrics' }] };
    },
  };
  const source = {
    async assertPublicVideo(sourceId) {
      verification.push(sourceId);
      if (sourceId === privateVideo) throw Object.assign(new Error('Fixture video is private'), { status: 404 });
    },
    youtube: { async getTrack(_context, requestedId) {
      metadata.push(requestedId);
      return { id: requestedId, source: 'youtube', sourceId: requestedId.slice('trk_youtube_'.length),
        recordingVersion: 'yt-fixture-version', title: 'Fixture recording', artist: 'Fixture artist', duration: 40,
        mediaType: 'audio', availability: { status: 'available' } };
    } },
  };
  const catalogState = track => sqlite.prepare('SELECT cataloged_at, source_verified_at FROM tracks WHERE id=?').get(track);
  const listener = { ...first, ...source, services };
  const other = { ...second, ...source, services };
  assert.equal(catalogState(id), undefined);
  const playback = await readTrackLyrics(listener, id);
  assert.equal(playback.lines[0].text, 'Cold playback lyrics');
  assert.equal(catalogState(id).cataloged_at, null);
  assert.ok(catalogState(id).source_verified_at);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM member_play_events').get().count, 0);
  assert.equal((await readLyricWorkspace(other, id)).etag, playback.etag);
  assert.equal((await readTrackLyrics(other, id)).etag, playback.etag);
  assert.equal(searches, 1);

  const workspace = await readLyricWorkspace(other, workbenchId);
  assert.equal(workspace.status, 'missing');
  assert.equal(workspace.song.title, 'Fixture recording');
  assert.equal(workspace.song.artist, 'Fixture artist');
  assert.equal(catalogState(workbenchId).cataloged_at, null);
  assert.equal(files.size, 1);
  const saved = await saveTrackLyrics(other, workbenchId, {
    expectedRevision: workspace.revision, recordingVersion: workspace.recordingVersion, etag: workspace.etag,
    lines: [{ time: 1, text: 'Saved before catalog admission' }],
  });
  assert.equal((await readTrackLyrics(listener, workbenchId)).lines[0].text, 'Saved before catalog admission');
  assert.equal((await readLyricWorkspace(listener, workbenchId)).etag, saved.etag);
  assert.equal(catalogState(workbenchId).cataloged_at, null);
  sqlite.prepare("UPDATE tracks SET availability = 'deleted' WHERE id = ?").run(workbenchId);
  await assert.rejects(readLyricWorkspace(other, workbenchId), { code: 'TRACK_NOT_FOUND' });
  await assert.rejects(readLyricWorkspace(other, privateId), { status: 404 });
  assert.equal(catalogState(privateId), undefined);
  sqlite.prepare(`INSERT INTO tracks(id, source, source_id, title, created_at, updated_at, cataloged_at)
    VALUES (?, 'youtube', ?, 'Unverified import', ?, ?, ?)`).run(privateId, privateVideo, stamp, stamp, stamp);
  await assert.rejects(readLyricWorkspace(other, privateId), { status: 404 });
  assert.equal(catalogState(privateId).source_verified_at, null);
  assert.deepEqual(verification, [videoId, workbenchVideo, privateVideo, privateVideo]);
  assert.deepEqual(metadata, [id, workbenchId]);
  assert.equal(files.size, 2);
});

test('concurrent cold playback and Workbench share source verification after one reader cancels', { timeout: 5000 }, async t => {
  const { sqlite, first, second } = fixture(t);
  const videoId = 'S1t2U3v4W5x';
  const id = `trk_youtube_${videoId}`;
  const connection = await sealExtensionSecrets(first.env, { binding: { connectedAt: stamp,
    credentials: { clientId: 'fixture-client-id', clientSecret: 'fixture-client-secret', refreshToken: 'fixture-refresh-token' } } });
  sqlite.prepare(`UPDATE extensions SET enabled=1, epoch='shared-cold-lyrics', status='ready', secrets_enc=?, secrets_iv=?
    WHERE id='youtube'`).run(connection.secretsEnc, connection.secretsIv);

  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.after(release.resolve);
  const verification = [];
  const metadata = [];
  const source = {
    async assertPublicVideo(sourceId, signal) {
      verification.push(sourceId);
      started.resolve();
      await release.promise;
      signal.throwIfAborted();
    },
    youtube: { async getTrack(_context, requestedId) {
      metadata.push(requestedId);
      return { id: requestedId, source: 'youtube', sourceId: videoId, recordingVersion: 'shared-fixture-version',
        title: 'Shared cold recording', mediaType: 'audio', availability: { status: 'available' } };
    } },
  };
  const controller = new AbortController();
  const results = Promise.allSettled([
    readTrackLyrics({ ...first, ...source }, id, { signal: controller.signal }),
    readLyricWorkspace({ ...second, ...source }, id),
  ]);
  await started.promise;
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  release.resolve();

  const [cancelled, surviving] = await results;
  assert.deepEqual(verification, [videoId]);
  assert.deepEqual(metadata, [id]);
  assert.equal(cancelled.status, 'rejected');
  assert.equal(cancelled.reason.name, 'AbortError');
  assert.equal(surviving.status, 'fulfilled');
  assert.equal(surviving.value.song.id, id);
  assert.equal(surviving.value.revision, 0);
  const row = sqlite.prepare('SELECT cataloged_at, source_verified_at FROM tracks WHERE id = ?').get(id);
  assert.equal(row.cataloged_at, null);
  assert.ok(row.source_verified_at);
});

test('inspected external candidates expose recording evidence from the loaded document without writing lyrics', async t => {
  const { first, sqlite, files } = fixture(t);
  sqlite.prepare("UPDATE instance_settings SET value_json = ? WHERE key = 'lyrics.ai'").run('{"onlineEnabled":true}');
  sqlite.prepare("UPDATE tracks SET artist_display = 'Artist', duration_sec = 40 WHERE id = ?").run(trackId);
  const rows = [
    { id: 71, trackName: 'Fixture', duration: 43 },
    { id: 72, trackName: 'Fixture', duration: 51 },
    { id: 73, trackName: 'Fixture Live', duration: 43 },
  ].map(row => ({ ...row, artistName: 'Artist', syncedLyrics: '[00:01.00]Fixture lyric' }));
  t.mock.method(globalThis, 'fetch', async () => Response.json(rows));

  const { results } = await inspectTrackLyricCandidates(first, trackId, { candidates: [...rows, { id: 74 }]
    .map(({ id }) => ({ source: 'lrclib', providerLyricId: String(id) })) });
  assert.deepEqual(results.map(({ ranking }) => ranking), [
    { score: 15, version: 10, sync: 5, translation: 0, eligible: true, durationDelta: 3, versionEvidence: 'close' },
    { score: 7, version: 2, sync: 5, translation: 0, eligible: true, durationDelta: 11, versionEvidence: 'distant' },
    { score: null, version: 0, sync: 0, translation: 0, eligible: false, durationDelta: 3, versionEvidence: 'mismatch' },
    undefined,
  ]);
  assert.equal(results[2].state, 'ready');
  assert.ok(results[2].warnings.includes('version_mismatch'));
  assert.equal(results[3].state, 'error');
  assert.equal(results[0].rankingUsesSearch, undefined);
  const customSearch = await inspectTrackLyricCandidates(first, trackId, { searchTitle: 'Fixture Live',
    candidates: [{ source: 'lrclib', providerLyricId: '73' }] });
  assert.equal(customSearch.results[0].ranking.score, 15);
  assert.equal(customSearch.results[0].rankingUsesSearch, true);
  assert.equal(files.size, 0);
});

test('workbench compares recording evidence with sync precision and gives a small target translation bonus', () => {
  const song = { id: 'trk_youtube_dQw4w9WgXcQ', source: 'youtube' };
  const options = { song, targetLanguage: 'ja' };
  const doc = (source, syncMode, translated, language, meta = {}) => ({ source, syncMode,
    providerMeta: { ...meta, translationLanguage: language },
    lines: ['Fixture one', 'Fixture two'].map((text, i) => ({ text, tlyric: translated[i] })) });
  const word = doc('lrclib', 'word', [], null);
  const exact = doc('youtube', 'line', [], null, { providerLyricId: song.id });
  const closeWord = doc('lrclib', 'word', [], null, { durationDelta: 1 });
  const exactWrong = doc('youtube', 'none', [], null, { providerLyricId: 'another-recording' });
  const differentVersion = doc('lrclib', 'word', ['一番', '二番'], 'ja', { versionMismatch: true });
  const close = doc('lrclib', 'line', [], null, { durationDelta: 1 });
  const distant = doc('lrclib', 'word', ['一番', '二番'], 'ja', { durationDelta: 14 });
  const veryDistant = doc('lrclib', 'word', [], null, { durationDelta: 26 });
  const translated = doc('lrclib', 'line', ['一番', '二番'], 'ja');
  const incomplete = doc('lrclib', 'line', ['一番'], 'ja');
  const wrongTarget = doc('lrclib', 'line', ['둘', '하나'], 'ko');
  const incompatibleScript = doc('lrclib', 'line', ['둘', '하나'], 'ja');
  assert.ok(preferredAutomaticDocument(exact, word, options));
  assert.ok(preferredAutomaticDocument(exact, close, options));
  assert.ok(preferredAutomaticDocument(closeWord, exact, options));
  assert.ok(!preferredAutomaticDocument(exactWrong, null, options));
  assert.ok(!preferredAutomaticDocument(differentVersion, null, options));
  assert.ok(!preferredAutomaticDocument(veryDistant, null, options));
  assert.ok(preferredAutomaticDocument(close, word, options));
  assert.ok(preferredAutomaticDocument(word, distant, options));
  assert.ok(preferredAutomaticDocument(close, distant, options));
  assert.ok(preferredAutomaticDocument(word, translated, options));
  assert.ok(preferredAutomaticDocument(translated, incomplete, options));
  assert.ok(!completeTargetTranslation(wrongTarget, song, 'ja'));
  assert.ok(!completeTargetTranslation(incompatibleScript, song, 'ja'));
  assert.ok(!completeTargetTranslation(incomplete, song, 'ja'));
});

test('LRC preview has no side effect and a normal member can save and reset a shared private artifact', async t => {
  const { first, second, current, files } = fixture(t);
  assert.equal((await readTrackLyrics(first, trackId)).revision, 0);
  const preview = await previewTrackLyrics(first, trackId, { lrc: '[00:03.125]Untitled sample' });
  assert.equal(preview.lyrics.lines[0].time, 3.125);
  assert.equal(current(), undefined);
  assert.equal(files.size, 0);

  const saved = await saveTrackLyrics(first, trackId, { ...newRevision, lines: timed }, { workspace: true });
  assert.equal(saved.status, 'ready');
  assert.equal(saved.revision, 1);
  assert.equal(saved.recordingVersion, 'audio-1');
  assert.ok(saved.etag);
  assert.equal(files.size, 1);
  assert.equal(current().r2_etag, saved.etag);
  const fromAnotherMember = await readTrackLyrics(second, trackId);
  assert.deepEqual(fromAnotherMember.translation.lines, ['你好']);
  assert.deepEqual(fromAnotherMember.lines[0].words, timed[0].words);
  const backup = await previewTrackLyrics(second, trackId, { asset: saved.asset });
  assert.equal(backup.lyrics.lines[0].tlyric, '你好');
  const empty = await saveTrackLyrics(second, trackId, { ...newRevision, expectedRevision: 1, etag: saved.etag, reset: true });
  assert.equal(empty.status, 'not_found');
  assert.equal(empty.revision, 2);
  assert.equal((await readLyricWorkspace(first, trackId)).status, 'missing');
});

test('clearing shared lyrics stays empty across readers until an explicit rescrape', async t => {
  const { first, second, sqlite, current } = fixture(t);
  enableLookup(sqlite);
  let lookups = 0;
  const services = { async lookupLyrics() {
    lookups++;
    return { source: 'lrclib', format: 'lrc', lines: [{ time: 1, text: `Retrieved lyric ${lookups}` }] };
  } };
  const filled = await readTrackLyrics({ ...first, services }, trackId);
  assert.equal(filled.lines[0].text, 'Retrieved lyric 1');
  const cleared = await saveTrackLyrics(second, trackId, { expectedRevision: filled.revision,
    recordingVersion: filled.recordingVersion, etag: filled.etag, reset: true });
  assert.equal(cleared.status, 'not_found');
  assert.equal(current().r2_key, null);
  const independentReader = { ...first, db: { ...first.db }, services };
  assert.deepEqual((await readTrackLyrics(independentReader, trackId)).lines, []);
  assert.equal((await readTrackLyrics({ ...second, services }, trackId)).revision, cleared.revision);
  assert.equal(lookups, 1);
  const restored = await rescrapeTrackLyrics(independentReader, trackId, { expectedRevision: cleared.revision,
    recordingVersion: cleared.recordingVersion, etag: cleared.etag });
  assert.equal(restored.lines[0].text, 'Retrieved lyric 2');
  assert.equal((await readTrackLyrics(second, trackId)).etag, restored.etag);
  assert.equal(lookups, 2);
});

test('same-version saves publish once and a re-recording cannot be overwritten by stale lyrics', async t => {
  const { first, second, sqlite, bucket, current, files } = fixture(t);
  const writes = await Promise.allSettled([
    saveTrackLyrics(first, trackId, { ...newRevision, lines: timed }),
    saveTrackLyrics(second, trackId, { ...newRevision, lines: [{ time: 1, text: 'Alternative' }] }),
  ]);
  assert.equal(writes.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(writes.find(result => result.status === 'rejected').reason.code, 'LYRIC_RESULT_CHANGED');
  const saved = writes.find(result => result.status === 'fulfilled').value;
  assert.equal(files.size, 1);
  bucket.beforePut = () => sqlite.prepare("UPDATE tracks SET recording_version = 'audio-2' WHERE id = ?").run(trackId);
  await assert.rejects(() => saveTrackLyrics(first, trackId, { ...newRevision, lines: timed,
    expectedRevision: saved.revision, etag: saved.etag }), { code: 'LYRIC_RESULT_CHANGED' });
  assert.equal(current().r2_etag, saved.etag);
  assert.equal(files.size, 1);
  await assert.rejects(() => saveTrackLyrics(second, trackId, { ...newRevision, lines: timed,
    expectedRevision: saved.revision, etag: saved.etag }), { code: 'LYRIC_RESULT_CHANGED' });
  assert.equal((await readTrackLyrics(second, trackId)).status, 'not_found');
});

test('native calibration preserves word precision and wording and rejects stale or out-of-range shifts', async t => {
  const { first } = fixture(t);
  const firstSave = await saveTrackLyrics(first, trackId, { ...newRevision, lines: timed });
  const shifted = await saveTrackLyrics(first, trackId, { deltaMs: 125, etag: firstSave.etag });
  const phrase = shifted.lines[0];
  assert.equal(phrase.text, 'Hello');
  assert.equal(phrase.tlyric, '你好');
  assert.ok(Math.abs(phrase.words[0].startTime - 1.248456) < 1e-12);
  assert.ok(Math.abs(phrase.words[0].endTime - 2.470678) < 1e-12);
  await assert.rejects(() => saveTrackLyrics(first, trackId, { deltaMs: 100, etag: firstSave.etag }), { code: 'LYRIC_RESULT_CHANGED' });
  await assert.rejects(() => saveTrackLyrics(first, trackId, { deltaMs: -2000, etag: shifted.etag }), { code: 'LYRIC_TIMELINE_OUT_OF_RANGE' });
});

test('older YouTube files expose standardized intervals without publication, and manual edits preserve intervals', async t => {
  const { first, current, files } = fixture(t);
  const original = [{ time: 3, endTime: 6.59, text: 'First lyric', tlyric: '第一句' },
    { time: 6.59, endTime: 11.52, text: '♪' }, { time: 11.52, endTime: 15, text: 'Next lyric', tlyric: '下一句' }];
  const old = await saveTrackLyrics(first, trackId, { ...newRevision, lines: [{ time: 0, endTime: 2, text: '♫' }, ...original] });
  const file = files.get(current().r2_key);
  const legacy = JSON.parse(file.text);
  legacy.original.source = 'youtube';
  file.text = JSON.stringify(legacy);
  const sourceVersion = current().r2_etag;
  first.db.beforeQuery = sql => assert.doesNotMatch(sql, /FROM extensions|lyrics\.ai/u);
  const projected = await readTrackLyrics(first, trackId);
  assert.equal(projected.etag, sourceVersion);
  assert.deepEqual(projected.interludes, [{ time: 0, endTime: 2 }, { time: 6.59, endTime: 11.52 }]);
  assert.deepEqual(projected.lines.map(line => line.text), ['First lyric', 'Next lyric']);
  assert.deepEqual(projected.translation.lines, ['第一句', '下一句']);
  assert.equal(files.size, 1);
  assert.equal(JSON.parse(file.text).original.lines.length, 4);
  first.db.beforeQuery = null;
  const shiftedLegacy = await saveTrackLyrics(first, trackId, { deltaMs: -2500, etag: old.etag });
  assert.deepEqual(shiftedLegacy.interludes, [{ time: 4.09, endTime: 9.02 }]);
  const manual = await saveTrackLyrics(first, trackId, { expectedRevision: shiftedLegacy.revision, etag: shiftedLegacy.etag,
    recordingVersion: old.recordingVersion, lines: [original[0], original[2]], interludes: projected.interludes });
  assert.deepEqual(manual.interludes, projected.interludes);
  assert.deepEqual((await readTrackLyrics(first, trackId)).interludes, projected.interludes);
  const shifted = await saveTrackLyrics(first, trackId, { deltaMs: 500, etag: manual.etag });
  assert.deepEqual(shifted.interludes, [{ time: 0.5, endTime: 2.5 }, { time: 7.09, endTime: 12.02 }]);
});

test('draft AI uses separate detection and translation, repairs bad alignment once and signs only the final draft', async t => {
  const { first, current, files } = fixture(t, null);
  const requested = [];
  const complete = async (_context, messages) => {
    requested.push(messages[0].content);
    return ['{"language":"en"}', '{"lines":[]}', '{"lines":["你好"]}'][requested.length - 1];
  };
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines: [{ time: 1, text: 'Hello' }],
    translationLanguage: 'zh' }, { complete });
  assert.deepEqual(draft.lines, [{ time: 1, text: 'Hello', tlyric: '你好' }]);
  assert.equal(requested.length, 3);
  assert.match(requested[0], /Identify/u);
  assert.match(requested[1], /Translate/u);
  assert.ok(draft.receipt);
  assert.equal(current(), undefined);
  assert.equal(files.size, 0);
  const saved = await saveTrackLyrics(first, trackId, { ...newRevision, lines: draft.lines, translationLanguage: 'zh',
    aiReceipt: draft.receipt }, { workspace: true });
  assert.equal(saved.asset.translationDecision.sourceLanguage, 'en');
  assert.equal(saved.asset.translationDecision.status, 'translated');
  assert.equal(saved.song.language, null);
});

test('AI sees the full song in order and saves only corresponding translations without changing any timing', async t => {
  const { first, second, files } = fixture(t);
  const lines = [
    { time: 0, text: 'Fixture', tlyric: 'Old title translation' },
    { time: 1, text: 'Lyrics by Anna' },
    { time: 3, endTime: 4, text: 'Mmm, yeah (yeah)', tlyric: 'Old vocalization translation' },
    { time: 5, endTime: 7, text: 'Stay, Anna', words: [
      { text: 'Stay, ', startTime: 5, endTime: 6 }, { text: 'Anna', startTime: 6, endTime: 7 },
    ] },
    { time: 8, text: 'This town has no way out' },
    { time: 10, text: 'Stay, Anna' },
    { time: 32, text: 'Fixture' },
  ];
  const expected = ['', '', '', '留下吧，Anna', '这座小镇没有出路', 'Anna，别走', '固定点'];
  let calls = 0;
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines }, { complete: async (_context, messages) => {
    calls++;
    assert.deepEqual(JSON.parse(messages[1].content), { lines: lines.map(line => line.text), skipLines: [1, 2, 3] });
    assert.match(messages[0].content, /Simplified Chinese.*Read all original lines in order.*preserve original spellings.*__SKIP__/isu);
    return JSON.stringify({ lines: ['__SKIP__', '__SKIP__', '__SKIP__', ...expected.slice(3)] });
  } });
  assert.equal(calls, 1);
  assert.deepEqual(draft.lines, lines.map((line, index) => ({ ...line, tlyric: expected[index] })));
  assert.equal(files.size, 0);
  await saveTrackLyrics(first, trackId, { ...newRevision, lines: draft.lines, aiReceipt: draft.receipt });
  const read = await readTrackLyrics(second, trackId);
  assert.deepEqual(read.translation.lines, expected);
  assert.deepEqual(read.lines.map(({ tlyric, ...line }) => line), lines.map(({ tlyric, ...line }) => line));
  assert.ok([...files.values()].every(({ text }) => !text.includes('__SKIP__')));
});

test('language tagging samples the whole song with few short lines and skips metadata and vocalizations', async t => {
  const { first } = fixture(t, null);
  const verses = Array.from({ length: 92 }, (_, index) => ({ text: `第${index}段唱词${'清风'.repeat(100)}` }));
  const lines = [{ text: 'Fixture' }, { text: 'Lyrics by Artist' }, { text: 'Yeah, yeah, yeah' }, ...verses];
  let calls = 0;
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines }, { complete: async (_context, messages) => {
    calls++;
    const sample = JSON.parse(messages[1].content);
    assert.equal(sample.length, 12);
    assert.ok(sample.every(text => [...text].length <= 160 && text.startsWith('第')));
    assert.ok(sample[0].startsWith('第0段') && sample.at(-1).startsWith('第91段'));
    assert.ok(sample.some(text => /^第4[0-9]段/u.test(text)));
    return '{"language":"zh"}';
  } });
  assert.equal(calls, 1);
  assert.equal(draft.status, 'not_needed');
  assert.deepEqual(draft.lines, lines);
});

test('a lyric consisting only of credits and vocalizations needs no model request', async t => {
  const { first } = fixture(t, null);
  const lines = [{ text: 'Lyrics by Artist' }, { text: 'Yeah, yeah, yeah' }, { text: 'La-la-la' }];
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines },
    { complete: () => assert.fail('There is nothing to translate') });
  assert.equal(draft.status, 'not_needed');
  assert.deepEqual(draft.lines, lines);
});

test('AI cannot skip meaningful lyrics or label an obviously wrong Chinese script as the target', async t => {
  const { first } = fixture(t);
  const saved = await saveTrackLyrics(first, trackId, { ...newRevision, lines: [{ time: 1, text: 'I hear the wind' }] });
  const replies = ['{"lines":["__SKIP__"]}', '{"lines":["我聽見風聲"]}'];
  let calls = 0;
  await assert.rejects(() => translateTrackLyrics(first, trackId, { resultRef: saved.resultRef },
    { complete: async () => replies[calls++] }), { code: 'INVALID_LYRIC_AI_OUTPUT' });
  assert.equal(calls, 2);
  const read = await readTrackLyrics(first, trackId);
  assert.equal(read.etag, saved.etag);
  assert.equal(read.translationAvailable, false);
});

test('translated text may keep a name in its original writing system', async t => {
  const { first } = fixture(t, 'ja');
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines: [{ text: 'さくら、風の音が聞こえる' }] },
    { complete: async () => '{"lines":["さくら，我听见风声"]}' });
  assert.equal(draft.lines[0].tlyric, 'さくら，我听见风声');
});

test('an opening sung title and a short word in a cross-line phrase keep their translations', async t => {
  const { first, sqlite } = fixture(t, 'es');
  sqlite.prepare("UPDATE tracks SET title = 'Lo'").run();
  const lines = [
    { time: 1, text: 'Written by Anna' },
    { time: 12, endTime: 13, text: 'Lo', words: [{ text: 'Lo', startTime: 12, endTime: 13 }] },
    { time: 13, text: 'necesito' },
    { time: 17, text: 'La-la-la' },
  ];
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines }, {
    complete: async (_context, messages) => {
      assert.deepEqual(JSON.parse(messages[1].content), { lines: ['Written by Anna', 'Lo', 'necesito', 'La-la-la'], skipLines: [1, 4] });
      return '{"lines":["__SKIP__","我需要的","是它","__SKIP__"]}';
    },
  });
  assert.deepEqual(draft.lines, lines.map((line, index) => ({ ...line, tlyric: ['', '我需要的', '是它', ''][index] })));
});

test('a standalone performer name keeps its original row without failing the other translations', async t => {
  const { first, sqlite } = fixture(t);
  sqlite.prepare("UPDATE tracks SET artist_display = 'Anna Song'").run();
  const lines = [{ time: 42, text: 'Anna Song!' }, { time: 44, text: 'Will we meet again?' }];
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines }, {
    complete: async (_context, messages) => {
      assert.deepEqual(JSON.parse(messages[1].content), { lines: lines.map(line => line.text), skipLines: [1] });
      return '{"lines":["__SKIP__","我们还会再见吗"]}';
    },
  });
  assert.deepEqual(draft.lines, [{ ...lines[0], tlyric: '' }, { ...lines[1], tlyric: '我们还会再见吗' }]);
});

test('a valid second translation cannot hide a copied, untranslated or malformed first row', async t => {
  const { first } = fixture(t);
  const saved = await saveTrackLyrics(first, trackId, { ...newRevision,
    lines: [{ time: 1, text: 'I still need you', tlyric: '我仍然需要你' }, { time: 4, text: 'Until morning', tlyric: '直到天亮' }] });
  for (const invalidRow of ['I still need you', 'I still need you tonight', '__SKIP__ no translation']) {
    await assert.rejects(() => translateTrackLyrics(first, trackId, { resultRef: saved.resultRef },
      { complete: async () => JSON.stringify({ lines: [invalidRow, '直到清晨'] }) }), { code: 'INVALID_LYRIC_AI_OUTPUT' });
  }
  const read = await readTrackLyrics(first, trackId);
  assert.equal(read.etag, saved.etag);
  assert.deepEqual(read.translation.lines, ['我仍然需要你', '直到天亮']);
});

test('completed translation uses the latest authorized CAS and never overwrites a newer manual draft', async t => {
  const { first, second } = fixture(t);
  const firstSave = await saveTrackLyrics(first, trackId, { ...newRevision, lines: [{ time: 1, text: 'Hello' }] });
  const complete = async () => {
    await saveTrackLyrics(second, trackId, { ...newRevision, expectedRevision: firstSave.revision, etag: firstSave.etag,
      lines: [{ time: 1, text: 'The winning edit' }] });
    return '{"lines":["你好"]}';
  };
  await assert.rejects(() => translateTrackLyrics(first, trackId, { resultRef: firstSave.resultRef }, { complete }),
    { code: 'LYRIC_RESULT_CHANGED' });
  const winning = await readTrackLyrics(first, trackId);
  assert.equal(winning.lines[0].text, 'The winning edit');
  assert.equal(winning.translationAvailable, false);
});

function enableLookup(sqlite) {
  sqlite.prepare("UPDATE instance_settings SET value_json = '{}' WHERE key = 'lyrics.ai'").run();
}

test('rescrape keeps a usable old file while looking up, on a miss and on a concurrent edit', async t => {
  const { first, second, sqlite, bucket } = fixture(t);
  enableLookup(sqlite);
  const previous = await saveTrackLyrics(first, trackId, { ...newRevision, lines: timed });
  const baseline = { expectedRevision: previous.revision, recordingVersion: previous.recordingVersion, etag: previous.etag };
  const lookupStarted = Promise.withResolvers();
  const lookup = Promise.withResolvers();
  const context = { ...first, services: { lookupLyrics() { lookupStarted.resolve(); return lookup.promise; } } };
  const replacement = rescrapeTrackLyrics(context, trackId, baseline);
  await lookupStarted.promise;
  assert.equal((await readTrackLyrics(second, trackId)).etag, previous.etag);
  lookup.resolve(null);
  await assert.rejects(replacement, { code: 'LYRIC_RESCRAPE_NOT_FOUND' });
  const found = { source: 'lrclib', format: 'lrc', lines: [{ text: 'Replacement lyric', time: 2 }] };
  const available = { ...first, services: { lookupLyrics: async () => found } };
  bucket.beforePut = () => { throw new Error('fixture write failed'); };
  await assert.rejects(rescrapeTrackLyrics(available, trackId, baseline), /fixture write failed/);
  bucket.beforePut = null;
  assert.equal((await readTrackLyrics(second, trackId)).etag, previous.etag);
  const delayed = { ...first, services: { async lookupLyrics() {
    await saveTrackLyrics(second, trackId, { ...baseline, lines: [{ time: 3, text: 'Newer manual edit' }] });
    return found;
  } } };
  await assert.rejects(rescrapeTrackLyrics(delayed, trackId, baseline), { code: 'LYRIC_RESULT_CHANGED' });
  const edited = await readTrackLyrics(second, trackId);
  assert.equal(edited.lines[0].text, 'Newer manual edit');
  const published = await rescrapeTrackLyrics(available, trackId,
    { ...baseline, expectedRevision: edited.revision, etag: edited.etag });
  assert.equal(published.lines[0].text, 'Replacement lyric');
  assert.equal((await readTrackLyrics(second, trackId)).etag, published.etag);
});

test('member mutation routes protect the old file and apply the selected candidate rather than the top result', async t => {
  const { first, sqlite } = fixture(t);
  const credential = await hashPassword('local-fixture-password');
  const iterations = JSON.parse(credential.kdf_params_json).iterations;
  sqlite.prepare('UPDATE account_credentials SET kdf = ?, kdf_iterations = ?, salt = ?, password_hash = ?')
    .run(credential.kdf, iterations, credential.salt, credential.password_hash);
  sqlite.prepare("UPDATE accounts SET role = 'admin' WHERE account_id = 'listener'").run();
  sqlite.prepare('UPDATE ft_instance SET initialized_at = ? WHERE id = 1').run(stamp);
  sqlite.prepare("UPDATE instance_settings SET value_json = '{\"completionEnabled\":false}' WHERE key = 'lyrics.ai'").run();
  sqlite.prepare("UPDATE tracks SET artist_display = 'Artist', duration_sec = 40 WHERE id = ?").run(trackId);
  first.db.batch = () => { throw new Error('fixture does not use D1 batch writes'); };
  const token = randomSessionToken();
  const csrf = await csrfTokenForSession(token);
  const original = await saveTrackLyrics(first, trackId, { ...newRevision, lines: timed });
  sqlite.prepare("UPDATE account_sessions SET token_hash = ?, csrf_token = ? WHERE account_id = 'reader'").run(await tokenDigest(token), csrf);
  const baseline = { expectedRevision: original.revision, recordingVersion: original.recordingVersion, etag: original.etag };
  const candidates = [
    { id: 71, trackName: 'Fixture', artistName: 'Artist', duration: 40, syncedLyrics: '[00:01.00]Highest-ranked lyric' },
    { id: 72, trackName: 'Fixture', artistName: 'Artist', duration: 45, syncedLyrics: '[00:02.00]Member-selected lyric' },
  ];
  const editedSearch = { id: 73, trackName: 'Corrected Title', artistName: 'Corrected Artist', duration: 75,
    syncedLyrics: '[00:03.00]Lyric found by edited search' };
  t.mock.method(globalThis, 'fetch', async uri => Response.json(new URL(uri).pathname.endsWith('/get')
    ? candidates[0] : [...candidates, editedSearch]));
  const origin = 'https://workbench.test';
  function request(path, headers = {}, body) {
    return routeFreshRequest(new Request(origin + path, {
      method: body ? 'POST' : 'GET',
      headers: { Origin: origin, 'X-Requested-With': 'FlareTune', 'Content-Type': 'application/json', ...headers },
      ...(body && { body: JSON.stringify(body) }),
    }), { ...first.env, DB: first.db });
  }
  const post = (path, body, headers, id = trackId) => request(`/api/tracks/${id}/lyrics/${path}`, headers, body);
  const session = { Cookie: `__Host-ft_session=${token}`, 'X-CSRF-Token': csrf };
  const selection = { source: 'lrclib', providerLyricId: '72' };
  assert.equal((await post('rescrape', baseline)).status, 401);
  assert.equal((await post('candidates/apply', { ...baseline, ...selection }, { ...session, 'X-CSRF-Token': 'wrong' })).status, 403);
  const otherTrack = 'trk_youtube_dQw4w9WgXcQ';
  sqlite.prepare(`INSERT INTO tracks (id, source, source_id, recording_version, title, source_verified_at, created_at, updated_at)
    VALUES (?, 'youtube', 'dQw4w9WgXcQ', 'foreign-1', 'Other fixture', ?, ?, ?)` ).run(otherTrack, stamp, stamp, stamp);
  assert.equal((await request(`/api/tracks/${otherTrack}/lyrics/workspace`, session)).status, 200);
  assert.equal((await post('rescrape', newRevision, session, otherTrack)).status, 409);
  assert.equal((await post('candidates/apply', { ...newRevision, ...selection }, session, otherTrack)).status, 409);
  const inspected = await post('candidates/inspect', { candidates: [selection] }, session);
  assert.equal((await inspected.json()).data.results[0].state, 'ready');
  assert.equal((await readTrackLyrics(first, trackId)).etag, original.etag);
  const gone = await post('candidates/apply', { ...baseline, ...selection, providerLyricId: '99' }, session);
  assert.equal(gone.status, 404);
  assert.equal((await gone.json()).error, 'LYRIC_CANDIDATE_NOT_FOUND');
  const applied = await post('candidates/apply', { ...baseline, ...selection }, session);
  assert.equal(applied.status, 200);
  const saved = (await applied.json()).data;
  assert.equal(saved.lines[0].text, 'Member-selected lyric');
  assert.equal(saved.provenance.evaluation, 'manual');
  assert.equal((await post('rescrape', baseline, session)).status, 409);
  const rescraped = await post('rescrape', { ...baseline, expectedRevision: saved.revision, etag: saved.etag }, session);
  assert.equal(rescraped.status, 200);
  const current = (await rescraped.json()).data;
  assert.equal(current.lines[0].text, 'Highest-ranked lyric');

  const query = { title: editedSearch.trackName, artist: editedSearch.artistName };
  const searched = await request(`/api/tracks/${trackId}/lyrics/candidates?` + new URLSearchParams(query), session);
  assert.equal(searched.status, 200);
  const listed = (await searched.json()).data;
  assert.deepEqual(listed.candidates.map(candidate => candidate.providerLyricId), ['73']);
  const { source, providerLyricId } = listed.candidates[0];
  const search = { searchTitle: query.title, searchArtist: query.artist };
  const preview = await post('candidates/inspect', { ...search, candidates: [{ source, providerLyricId }] }, session);
  assert.equal(preview.status, 200);
  const lyric = (await preview.json()).data.results[0];
  assert.equal(lyric.lyrics.lines[0].text, 'Lyric found by edited search');
  assert.equal(lyric.rankingUsesSearch, true);
  assert.equal(lyric.ranking.eligible, false);
  assert.equal((await readTrackLyrics(first, trackId)).etag, current.etag);

  const next = { ...baseline, expectedRevision: current.revision, etag: current.etag };
  assert.equal((await post('candidates/apply', { ...next, source, providerLyricId }, session)).status, 404);
  assert.equal((await readTrackLyrics(first, trackId)).etag, current.etag);
  const bound = await post('candidates/apply', { ...next, ...search, source, providerLyricId }, session);
  assert.equal(bound.status, 200);
  const published = (await bound.json()).data;
  assert.equal(published.lines[0].text, 'Lyric found by edited search');
  assert.equal((await readTrackLyrics(first, trackId)).etag, published.etag);
});

test('a session revoked while replacement lyrics are staged cannot publish over the current lyrics', async t => {
  const { first, second, sqlite, bucket, files } = fixture(t);
  enableLookup(sqlite);
  const original = await saveTrackLyrics(first, trackId, { ...newRevision, lines: timed });
  const context = { ...first, services: { lookupLyrics: async () =>
    ({ source: 'lrclib', format: 'lrc', lines: [{ time: 3, text: 'Replacement lyric' }] }) } };
  bucket.beforePut = () => {
    sqlite.prepare("UPDATE account_sessions SET revoked_at = ? WHERE token_hash = 'reader-key'").run(stamp);
  };
  await assert.rejects(rescrapeTrackLyrics(context, trackId, {
    expectedRevision: original.revision, recordingVersion: original.recordingVersion, etag: original.etag,
  }), { code: 'LYRIC_RESULT_CHANGED' });
  const unchanged = await readTrackLyrics(second, trackId);
  assert.equal(unchanged.etag, original.etag);
  assert.equal(unchanged.lines[0].text, timed[0].text);
  assert.equal(files.size, 1);
});

test('selected original is readable during AI completion and a newer shared save wins', async t => {
  const { first, second, sqlite } = fixture(t);
  enableLookup(sqlite);
  sqlite.prepare("UPDATE tracks SET artist_display = 'Artist', duration_sec = 40 WHERE id = ?").run(trackId);
  const chosen = { id: 72, trackName: 'Fixture', artistName: 'Artist', duration: 40, syncedLyrics: '[00:02.00]Member-selected lyric' };
  t.mock.method(globalThis, 'fetch', async () => Response.json([chosen]));
  const completionStarted = Promise.withResolvers();
  const completion = Promise.withResolvers();
  const background = [];
  const context = { ...first, executionContext: { waitUntil(work) { background.push(work); } }, services: {
    async hasLyricsAi() { return true; },
    async completeLyricsAi() { completionStarted.resolve(); return completion.promise; },
  } };
  const saved = await applyTrackLyricCandidate(context, trackId,
    { ...newRevision, source: 'lrclib', providerLyricId: '72' });
  assert.equal(saved.translation.state, 'pending');
  assert.equal((await readTrackLyrics(second, trackId)).lines[0].text, 'Member-selected lyric');
  await completionStarted.promise;
  const corrected = await saveTrackLyrics(second, trackId, { ...newRevision, expectedRevision: saved.revision, etag: saved.etag,
    lines: [{ time: 3, text: 'Newer shared lyric' }] });
  completion.resolve('{"lines":["测试译文"]}');
  await Promise.all(background);
  assert.equal((await readTrackLyrics(first, trackId)).etag, corrected.etag);
});

test('one accepted lyric request shares its authenticated context and model across detection and translation', async t => {
  const { first, sqlite, files } = fixture(t, null);
  const provider = { id: 'provider', kind: 'deepseek', protocol: 'chat_completions', baseUrl: 'https://api.deepseek.com' };
  const key = await sealProviderKey(first.env, provider, 'fixture-ai-key');
  sqlite.prepare(`INSERT INTO ai_providers (id, name, kind, base_url, config_json, enabled, api_key_enc, api_key_iv, updated_at)
    VALUES (?, 'Fixture', ?, ?, ?, 1, ?, ?, ?)`).run(provider.id, provider.kind, provider.baseUrl,
    JSON.stringify({ protocol: provider.protocol }), key.cipher, key.iv, stamp);
  sqlite.prepare(`INSERT INTO ai_model_profiles (id, provider_id, model, purpose, config_json, is_default, updated_at)
    VALUES ('default', ?, 'deepseek-chat', 'lyrics_translation', '{}', 1, ?)`).run(provider.id, stamp);
  const queries = [];
  first.db.beforeQuery = sql => queries.push(sql);
  const returned = [{ language: 'en' }, { lines: [] }, { lines: ['你好'] }];
  let calls = 0;
  const result = await translateTrackLyrics({ ...first, services: { async fetchAi(_url, options) {
    assert.equal(JSON.parse(options.body).model, 'deepseek-chat');
    if (!calls) {
      sqlite.prepare(`UPDATE instance_settings SET value_json = '{"completionEnabled":false}', revision = 2 WHERE key = 'lyrics.ai'`).run();
      sqlite.prepare("UPDATE ai_providers SET enabled = 0 WHERE id = 'provider'").run();
      sqlite.prepare('UPDATE account_sessions SET revoked_at = ? WHERE account_id = ?').run(stamp, first.accountId);
    }
    return Response.json({ choices: [{ message: { content: JSON.stringify(returned[calls++]) } }] });
  } } }, trackId, { ...newRevision, lines: [{ time: 1, text: 'Hello' }], translationLanguage: 'zh' });
  assert.equal(result.lines[0].tlyric, '你好');
  assert.equal(calls, 3);
  assert.equal(queries.filter(sql => sql.includes('ai_model_profiles')).length, 1);
  assert.equal(queries.filter(sql => sql.includes("key = 'lyrics.ai'")).length, 1);
  assert.equal(queries.some(sql => /account_sessions|account_credentials|subsonic_credentials/.test(sql)), false);
  assert.equal(files.size, 0);
});

test('a request that starts with online lookup disabled never loads an external lyric source', async t => {
  const { first, sqlite, current } = fixture(t);
  sqlite.prepare("UPDATE tracks SET artist_display = 'Fixture artist', duration_sec = 180 WHERE id = ?").run(trackId);
  const queries = [];
  first.db.beforeQuery = sql => queries.push(sql);
  const outbound = t.mock.method(globalThis, 'fetch', async () => Response.json([], { status: 200 }));
  assert.equal((await readTrackLyrics(first, trackId)).status, 'not_found');
  assert.equal(outbound.mock.callCount(), 0);
  assert.equal(current(), undefined);
  assert.equal(queries.some(sql => /lyrics\.sources|account_sessions|account_credentials/.test(sql)), false);
});

test('an expired lookup cannot publish over the replacement claim held by another isolate', async t => {
  const { first, second, sqlite, current } = fixture(t);
  enableLookup(sqlite);
  const startOld = Promise.withResolvers();
  const finishOld = Promise.withResolvers();
  const startNew = Promise.withResolvers();
  const finishNew = Promise.withResolvers();
  const document = text => ({ source: 'lrclib', format: 'lrc', lines: [{ time: 1, text }] });
  const read = (context, start, finish) => readTrackLyrics({ ...context, services: { async lookupLyrics() {
    start.resolve();
    return finish.promise;
  } } }, trackId);
  const old = read(first, startOld, finishOld);
  await startOld.promise;
  const afterFirstExpiry = Date.parse(current().retry_after) + 1;
  t.mock.method(Date, 'now', () => afterFirstExpiry);
  const replacement = read({ ...second, db: { ...second.db } }, startNew, finishNew);
  await startNew.promise;
  finishOld.resolve(document('Expired result'));
  assert.equal((await old).status, 'not_found');
  assert.ok(Date.parse(current().retry_after) > Date.now());
  finishNew.resolve(document('Current result'));
  assert.equal((await replacement).lines[0].text, 'Current result');
});

test('initial Workbench lookup and background translation coalesce, then warm reads stay on R2', async t => {
  const { first, second, sqlite, current } = fixture(t);
  enableLookup(sqlite);
  const background = [];
  let lookupCalls = 0;
  let aiCalls = 0;
  let finishAi;
  const services = {
    async lookupLyrics() {
      lookupCalls++;
      return { source: 'lrclib', format: 'lrc', lines: [{ time: 1, text: 'Hello' }] };
    },
    async hasLyricsAi() { return true; },
    async completeLyricsAi() {
      aiCalls++;
      return new Promise(resolve => { finishAi = resolve; });
    },
  };
  const executionContext = { waitUntil(promise) { background.push(promise); } };
  const [opened, joined] = await Promise.all([readTrackLyrics({ ...first, services, executionContext }, trackId),
    readTrackLyrics({ ...second, services, executionContext }, trackId)]);
  assert.equal(lookupCalls, 1);
  assert.equal(aiCalls, 1);
  assert.equal(opened.translation.state, 'pending');
  assert.deepEqual(joined.lines, opened.lines);
  assert.equal(current().status, 'ready');
  finishAi('{"lines":["你好"]}');
  await Promise.all(background);
  const read = await readTrackLyrics({ ...second, services, executionContext }, trackId);
  assert.equal(read.translation.state, 'ready');
  assert.deepEqual(read.translation.lines, ['你好']);
  assert.equal(lookupCalls, 1);
  assert.equal(aiCalls, 1);
});

test('incomplete automatic provider translation remains pending until AI completes the whole winning original', async t => {
  const { first, sqlite } = fixture(t);
  enableLookup(sqlite);
  const completion = Promise.withResolvers();
  const background = [];
  const serviceContext = { ...first, executionContext: { waitUntil(work) { background.push(work); } }, services: {
    async lookupLyrics() {
      return { source: 'custom_lrc', format: 'lrc', providerMeta: { translationLanguage: 'zh' },
        lines: [{ time: 1, text: 'First sung line', tlyric: '第一行' }, { time: 2, text: 'Second sung line' }] };
    },
    async hasLyricsAi() { return true; },
    async completeLyricsAi() { return completion.promise; },
  } };
  const pending = await readTrackLyrics(serviceContext, trackId);
  assert.equal(pending.translation.state, 'pending');
  assert.equal(pending.translationAvailable, false);
  assert.deepEqual(pending.lines.map(line => line.text), ['First sung line', 'Second sung line']);
  assert.equal((await readTrackLyrics(first, trackId)).translation.state, 'pending');
  completion.resolve(JSON.stringify({ lines: ['第一行', '第二行'] }));
  await Promise.all(background);
  const ready = await readTrackLyrics(first, trackId);
  assert.equal(ready.translation.state, 'ready');
  assert.deepEqual(ready.translation.lines, ['第一行', '第二行']);
});

test('a durable miss lease bounds provider repeats across independent instances', async t => {
  const { first, second, sqlite, current } = fixture(t);
  enableLookup(sqlite);
  let calls = 0;
  const services = { async lookupLyrics() { calls++; return null; } };
  const initial = await readTrackLyrics({ ...first, services }, trackId);
  const fromAnotherIsolate = await readTrackLyrics({ ...second, services, db: { ...second.db } }, trackId);
  assert.equal(initial.status, 'not_found');
  assert.equal(fromAnotherIsolate.status, 'not_found');
  assert.equal(calls, 1);
  assert.ok(Date.parse(current().retry_after) > Date.now());
  sqlite.prepare('UPDATE lyric_records SET retry_after = ? WHERE track_id = ?').run(stamp, trackId);
  await readTrackLyrics({ ...second, services }, trackId);
  assert.equal(calls, 2);
});

test('an authenticated Subsonic request can finish its accepted automatic work without rereading credentials', async t => {
  const { first, sqlite, current } = fixture(t);
  enableLookup(sqlite);
  sqlite.prepare(`INSERT INTO subsonic_credentials (account_id, enabled, password_enc, password_iv, updated_at)
    VALUES (?, 1, 'fixture-cipher', 'fixture-iv', ?)`).run(first.accountId, stamp);
  const protocol = { ...first, session: null, subsonicLyrics: true };
  const queries = [];
  first.db.beforeQuery = sql => queries.push(sql);
  await assert.rejects(() => saveTrackLyrics(protocol, trackId, { ...newRevision, lines: timed }), { code: 'FORBIDDEN' });
  const background = [];
  const lookupLyrics = async () => ({ source: 'lrclib', format: 'lrc', lines: [{ time: 1, text: 'Hello' }] });
  const pending = await readTrackLyrics({ ...protocol, executionContext: { waitUntil(promise) { background.push(promise); } },
    services: { lookupLyrics, async hasLyricsAi() { return true; }, async completeLyricsAi() {
      sqlite.prepare('UPDATE subsonic_credentials SET enabled = 0 WHERE account_id = ?').run(first.accountId);
      return '{"lines":["你好"]}';
    } } }, trackId);
  assert.equal(pending.translation.state, 'pending');
  await Promise.all(background);
  assert.equal(current().revision, pending.revision + 1);
  const loaded = await readTrackLyrics(first, trackId);
  assert.equal(loaded.translationAvailable, true);
  assert.equal(loaded.lines[0].text, 'Hello');
  assert.equal(queries.some(sql => /account_sessions|account_credentials|subsonic_credentials/.test(sql)), false);
});
