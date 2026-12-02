import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { BASELINE_STATEMENTS } from '../baseline.generated.js';
import { isLyricSourceId } from '../../../../shared/lyricSources.js';
import { previewTrackLyrics, readLyricWorkspace, readTrackLyrics, saveTrackLyrics, translateTrackLyrics } from '../freshLyrics.js';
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
      return { async first() { return statement.get(...params); }, async all() { return { results: statement.all(...params) }; } };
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

test('native YouTube candidate is opted in, scoped to a registered recording and preserves reported translation language', async t => {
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
  sqlite.prepare(`INSERT INTO tracks (id, source, source_id, recording_version, title, artist_display, duration_sec, language, created_at, updated_at)
    VALUES (?, 'youtube', ?, 'yt-version', 'Fixture', 'Artist', 40, 'en', ?, ?)`).run(ytTrack, videoId, stamp, stamp);
  sqlite.prepare(`INSERT INTO account_track_registrations(account_id,track_id,registered_via,created_at) VALUES ('reader',?,'fixture',?)`).run(ytTrack, stamp);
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
  await assert.rejects(readTrackLyricsSources({ ...ctx, ...second }, ytTrack), { code: 'TRACK_NOT_FOUND' });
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
  assert.deepEqual(result.ranking, { score: 45, version: 40, sync: 4, translation: 1, eligible: true, durationDelta: null });
  assert.deepEqual({ providerReads, policyReads }, { providerReads: 1, policyReads: 1 });
  assert.equal((await inspect(ytTrack)).results[0].state, 'error');
  sqlite.prepare("UPDATE extensions SET config_json=? WHERE id='youtube'").run('{"lyricsEnabled":true}');
  actual = 'ko';
  result = (await inspect(ytTrack)).results[0];
  assert.equal(result.translation.language, 'ko');
  assert.equal(result.targetTranslationAvailable, false);
  assert.deepEqual(result.ranking, { score: 44, version: 40, sync: 4, translation: 0, eligible: true, durationDelta: null });
  actual = null;
  result = (await inspect(ytTrack)).results[0];
  assert.deepEqual(result.translation, { lines: ['日本語の歌詞'] });
  assert.equal(result.targetTranslationAvailable, false);
  assert.equal(result.ranking.score, 44);
  assert.equal(files.size, 0);

  actual = 'ja';
  const originalFetch = globalThis.fetch;
  let genericRequests = 0;
  globalThis.fetch = async () => { genericRequests++; return Response.json([]); };
  t.after(() => { globalThis.fetch = originalFetch; });
  const ready = await readTrackLyrics(ctx, ytTrack);
  assert.equal(ready.source, 'youtube');
  assert.equal(ready.translation.language, 'ja');
  assert.equal(files.size, 1);
  assert.equal(genericRequests, 0);
  assert.equal(modelReads, 0);
  const requests = argumentsSeen.length;
  sqlite.prepare("UPDATE extensions SET enabled=0, epoch=NULL, status='disabled' WHERE id='youtube'").run();
  first.db.beforeQuery = sql => assert.doesNotMatch(sql, /FROM extensions|lyrics\.ai/u);
  assert.equal((await readTrackLyrics(ctx, ytTrack)).translation.language, 'ja');
  assert.equal(argumentsSeen.length, requests);

  first.db.beforeQuery = null;
  sqlite.prepare("UPDATE extensions SET enabled=1, epoch='fresh', status='ready' WHERE id='youtube'").run();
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
  const fallback = findTrackLyricDocument(ctx, { id: ytTrack, source: 'youtube', sourceId: videoId, title: 'Fixture', artist: 'Artist',
    media_type: 'audio', availability: 'available', duration: 40 }, { targetLanguage: 'ja' });
  await start.promise;
  nativeTimeout.abort(new DOMException('Fixture native deadline', 'TimeoutError'));
  try { assert.equal((await fallback).lines[0].text, 'Generic fallback'); }
  finally { release.resolve(); }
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
    { score: 34, version: 30, sync: 4, translation: 0, eligible: true, durationDelta: 3 },
    { score: 14, version: 10, sync: 4, translation: 0, eligible: true, durationDelta: 11 },
    { score: null, version: 0, sync: 0, translation: 0, eligible: false, durationDelta: 3 },
    undefined,
  ]);
  assert.equal(results[2].state, 'ready');
  assert.ok(results[2].warnings.includes('version_mismatch'));
  assert.equal(results[3].state, 'error');
  assert.equal(results[0].rankingUsesSearch, undefined);
  const customSearch = await inspectTrackLyricCandidates(first, trackId, { searchTitle: 'Fixture Live',
    candidates: [{ source: 'lrclib', providerLyricId: '73' }] });
  assert.equal(customSearch.results[0].ranking.score, 34);
  assert.equal(customSearch.results[0].rankingUsesSearch, true);
  assert.equal(files.size, 0);
});

test('first available original ranks exact recording, precision, and only then complete target translation', () => {
  const song = { id: 'trk_youtube_dQw4w9WgXcQ', source: 'youtube' };
  const options = { song, targetLanguage: 'ja' };
  const doc = (source, syncMode, translated, language, meta = {}) => ({ source, syncMode,
    providerMeta: { ...meta, translationLanguage: language },
    lines: ['Fixture one', 'Fixture two'].map((text, i) => ({ text, tlyric: translated[i] })) });
  const word = doc('lrclib', 'word', [], null);
  const exact = doc('youtube', 'none', [], null, { providerLyricId: song.id });
  const exactWrong = doc('youtube', 'none', [], null, { providerLyricId: 'another-recording' });
  const differentVersion = doc('lrclib', 'word', ['一番', '二番'], 'ja', { versionMismatch: true });
  const close = doc('lrclib', 'line', [], null, { durationDelta: 1 });
  const distant = doc('lrclib', 'word', ['一番', '二番'], 'ja', { durationDelta: 14 });
  const veryDistant = doc('lrclib', 'word', [], null, { durationDelta: 16 });
  const translated = doc('lrclib', 'line', ['一番', '二番'], 'ja');
  const incomplete = doc('lrclib', 'line', ['一番'], 'ja');
  const wrongTarget = doc('lrclib', 'line', ['둘', '하나'], 'ko');
  const incompatibleScript = doc('lrclib', 'line', ['둘', '하나'], 'ja');
  assert.ok(preferredAutomaticDocument(exact, word, options));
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

test('AI translates repeated text once while retaining the full lyric order and timestamps', async t => {
  const { first } = fixture(t);
  const lines = [{ time: 1, text: 'I hear the rain' }, { time: 5, text: 'I see the sun' },
    { time: 9, text: 'I hear the rain' }];
  const received = [];
  const draft = await translateTrackLyrics(first, trackId, { ...newRevision, lines }, { complete: async (_context, messages) => {
    received.push(JSON.parse(messages.at(-1).content));
    return '{"lines":["我听见雨声","我看见太阳"]}';
  } });
  assert.deepEqual(received, [['I hear the rain', 'I see the sun']]);
  assert.deepEqual(draft.lines, lines.map((line, index) => ({ ...line, tlyric: index === 1 ? '我看见太阳' : '我听见雨声' })));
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
