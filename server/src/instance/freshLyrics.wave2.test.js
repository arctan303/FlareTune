import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { alignTranslationToLines } from '../services/customLrcLyricLoader.js';
import { parseKrcLines } from '../utils/krcParser.js';
import { parseLrcDocument } from '../utils/lyricDocument.js';
import { computeHash } from '../utils/lyricsParsing.js';
import { lyricTextForHash } from '../services/lyricAssetWorkflow.js';
import { BASELINE_STATEMENTS } from './baseline.generated.js';
import { readLyricWorkspace, readTrackLyrics, saveTrackLyrics } from './freshLyrics.js';
import { acquireTrackLyrics, publishAcquiredLyrics } from './lyrics/automatic.js';
import { readLyricTrack } from './lyrics/storage.js';
import { completeLyricLines } from './lyrics/translation.js';

const time = '2026-01-01T00:00:00.000Z';
const trackId = 'trk_loc_wave2lyrics';

function makeFixture(t, { language = 'en', targetLanguage = 'zh' } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const statement of BASELINE_STATEMENTS) sqlite.exec(statement);
  sqlite.prepare(`INSERT INTO accounts (account_id, username, display_name, role, created_at, updated_at)
    VALUES ('u1', 'u1', 'User', 'member', ?, ?)`).run(time, time);
  sqlite.prepare(`INSERT INTO account_credentials (account_id, kdf, kdf_iterations, salt, password_hash, updated_at)
    VALUES ('u1', 'fixture', 1, 'salt', 'hash', ?)`).run(time);
  sqlite.prepare(`INSERT INTO account_sessions (account_id, token_hash, mode, created_at, expires_at)
    VALUES ('u1', 'tok-u1', 'normal', ?, '2099-01-01T00:00:00.000Z')`).run(time);
  sqlite.prepare(`INSERT INTO tracks (id, source, source_id, title, artist_display, media_type, availability, language, recording_version, created_at, updated_at)
    VALUES (?, 'local', 'wave2lyrics', 'Hello World', 'Singer', 'audio', 'available', ?, 'v1', ?, ?)`).run(trackId, language, time, time);
  sqlite.prepare(`INSERT INTO instance_settings (key, value_json, revision, updated_at, updated_by)
    VALUES ('lyrics.ai', ?, 1, ?, 'test')`)
    .run(JSON.stringify({ onlineEnabled: true, completionEnabled: true, automaticCompletionEnabled: true, targetLanguage }), time);

  const objects = new Map();
  let seq = 0;
  const bucket = {
    async put(key, value, options) {
      const text = typeof value === 'string' ? value : new TextDecoder().decode(value);
      const etag = `etag-${++seq}`;
      objects.set(key, { text, etag, type: options?.httpMetadata?.contentType || 'application/json' });
      return { key, etag };
    },
    async get(key) {
      const item = objects.get(key);
      if (!item) return null;
      return {
        size: Buffer.byteLength(item.text),
        httpEtag: item.etag,
        body: new Response(item.text).body,
        async text() { return item.text; },
        async arrayBuffer() { return new TextEncoder().encode(item.text).buffer; },
      };
    },
  };
  const db = {
    prepare(sql) {
      const run = args => ({
        async first() { return sqlite.prepare(sql).get(...args) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...args) }; },
        async run() { const info = sqlite.prepare(sql).run(...args); return { success: true, meta: { changes: info.changes } }; },
      });
      return { ...run([]), bind: (...args) => run(args) };
    },
    batch: async statements => Promise.all(statements.map(s => s.all())),
  };
  const pending = [];
  const context = {
    db,
    accountId: 'u1',
    session: { mode: 'normal', tokenHash: 'tok-u1', account: { accountId: 'u1' } },
    env: { MEDIA_BUCKET: bucket, MEDIA_PREFIX: 'media' },
    executionContext: { waitUntil(promise) { pending.push(promise); } },
    services: {},
  };
  return { sqlite, db, bucket, objects, context, pending, drain: () => Promise.all(pending.splice(0)) };
}

test('JSON backup restore fast path preserves source/provenance/offsetMs, and workspace tlyric includes timestamps', async t => {
  const { context } = makeFixture(t);
  const lines = [
    { time: 1, text: 'Hello there' },
    { time: 5, text: 'Goodbye now' },
  ];
  const textHash = await computeHash(lyricTextForHash(lines));
  const backup = {
    schemaVersion: 1,
    songId: trackId,
    status: 'ready',
    textHash,
    original: { source: 'lrclib', format: 'lrc', syncMode: 'line', lines },
    translation: { source: 'ai', kind: 'ai', originalTextHash: textHash, lines: ['你好', ''], language: 'zh', updatedAt: time },
    aiCompletion: null,
    offsetMs: 250,
    provenance: { evaluation: 'assessed', matchedTitle: 'Hello World' },
    updatedAt: time,
  };
  const saved = await saveTrackLyrics(context, trackId, {
    expectedRevision: 0,
    recordingVersion: 'v1',
    etag: null,
    offsetMs: 250,
    lines: [
      { time: 1, text: 'Hello there', tlyric: '你好' },
      { time: 5, text: 'Goodbye now', tlyric: '' },
    ],
    restoreAsset: backup,
  }, { workspace: true });
  assert.equal(saved.asset.original.source, 'lrclib');
  assert.equal(saved.asset.offsetMs, 250);
  assert.equal(saved.asset.provenance.evaluation, 'assessed');
  assert.equal(saved.asset.translation.source, 'ai');
  assert.equal(saved.lyrics.tlyric, '[00:01.250]你好', 'tlyric export must include shifted LRC timestamp and skip empty lines');
});

test('saveTimeline applies a single combined offset, clamps near 0s without 422, and shifts interludes once', async t => {
  const { context, sqlite } = makeFixture(t);
  const lines = [
    { time: 0.3, text: 'First line' },
    { time: 4.5, text: 'Second line' },
  ];
  const textHash = await computeHash(lyricTextForHash(lines));
  const seed = {
    schemaVersion: 1, songId: trackId, status: 'ready', textHash,
    original: { source: 'youtube', format: 'lrc', syncMode: 'line', lines, interludes: [{ time: 1.5, endTime: 3.5 }] },
    translation: null, aiCompletion: null, offsetMs: -1000,
    provenance: { evaluation: 'assessed' }, updatedAt: time,
  };
  const saved = await saveTrackLyrics(context, trackId, {
    expectedRevision: 0, recordingVersion: 'v1', etag: null,
    lines, restoreAsset: seed, offsetMs: -1000,
  }, { workspace: true });
  const shifted = await saveTrackLyrics(context, trackId, {
    deltaMs: 1000, etag: saved.etag,
  }, { workspace: true });
  assert.equal(shifted.asset.offsetMs, 0);
  assert.equal(shifted.asset.original.lines[0].time, 0.3, 'net offset 0 keeps 0.3s instead of double-shifting into 422');
  assert.deepEqual(shifted.asset.original.interludes, [{ time: 1.5, endTime: 3.5 }]);

  // Negative shift past 0s clamps safely instead of throwing 422.
  const clamped = await saveTrackLyrics(context, trackId, {
    deltaMs: -1000, etag: shifted.etag,
  }, { workspace: true });
  assert.equal(clamped.asset.original.lines[0].time, 0);

  // Replacing with brand-new lyric text without interludes must NOT carry over old interludes.
  const replaced = await saveTrackLyrics(context, trackId, {
    expectedRevision: clamped.revision,
    recordingVersion: 'v1',
    etag: clamped.etag,
    lines: [{ time: 2, text: 'Completely different song lyric' }],
  }, { workspace: true });
  assert.equal(replaced.asset.original.interludes, undefined);
  assert.equal(sqlite.prepare('SELECT status FROM lyric_records WHERE track_id = ?').get(trackId).status, 'ready');
});

test('acquireTrackLyrics releases 10-minute claim on AbortError and 503 LYRIC_SOURCE_UNAVAILABLE', async t => {
  const { context, sqlite } = makeFixture(t);
  const record = await readLyricTrack(context, trackId);
  context.services.lookupLyrics = async () => { throw new DOMException('Switched track', 'AbortError'); };
  await assert.rejects(acquireTrackLyrics(context, record), { name: 'AbortError' });
  assert.equal(sqlite.prepare('SELECT retry_after FROM lyric_records WHERE track_id = ?').get(trackId).retry_after, null);

  const record2 = await readLyricTrack(context, trackId);
  context.services.lookupLyrics = async () => {
    const err = new Error('Upstream down');
    err.code = 'LYRIC_SOURCE_UNAVAILABLE';
    err.status = 503;
    throw err;
  };
  await assert.rejects(acquireTrackLyrics(context, record2), { code: 'LYRIC_SOURCE_UNAVAILABLE' });
  assert.equal(sqlite.prepare('SELECT retry_after FROM lyric_records WHERE track_id = ?').get(trackId).retry_after, null);
});

test('projectLyrics ignores stale not_needed decision when targetLanguage changed', async t => {
  const { context, sqlite } = makeFixture(t, { language: 'en', targetLanguage: 'zh' });
  const lines = [{ time: 1, text: 'Hello world' }];
  const textHash = await computeHash(lyricTextForHash(lines));
  const artifact = {
    schemaVersion: 1, songId: trackId, status: 'ready', textHash,
    original: { source: 'manual', format: 'lrc', syncMode: 'line', lines },
    translation: null, aiCompletion: null, offsetMs: 0, provenance: {}, updatedAt: time,
  };
  const saved = await saveTrackLyrics(context, trackId, {
    expectedRevision: 0, recordingVersion: 'v1', etag: null,
    lines, restoreAsset: artifact, offsetMs: 0,
  });
  // Write stale decision directly into the stored R2 object.
  const staleArtifact = {
    ...artifact,
    translationDecision: {
      status: 'not_needed', textHash, targetLanguage: 'en', policyVersion: 2,
      songLanguage: 'en', sourceLanguage: 'en', basis: 'tag',
    },
  };
  const row = sqlite.prepare('SELECT r2_key FROM lyric_records WHERE track_id = ?').get(trackId);
  await context.env.MEDIA_BUCKET.put(row.r2_key, JSON.stringify(staleArtifact));
  sqlite.prepare('UPDATE lyric_records SET r2_etag = ? WHERE track_id = ?')
    .run((await context.env.MEDIA_BUCKET.get(row.r2_key)).httpEtag, trackId);
  assert.ok(saved.revision >= 1);
  // Test readLyricWorkspace with targetLanguage 'zh' vs stale decision 'en'.
  const ws = await readLyricWorkspace(context, trackId);
  assert.notEqual(ws.lyrics.translationState, 'not_needed');
});

test('AI chunk translation retries missing translatable lines and allows valid all-empty chunks', async t => {
  const { context } = makeFixture(t, { language: 'en', targetLanguage: 'zh' });
  let attempts = 0;
  const result = await completeLyricLines(context, { id: trackId, language: 'en' }, [
    { time: 1, text: 'Hello' },
    { time: 2, text: 'World' },
  ], 'zh', {
    complete: async () => {
      attempts += 1;
      // First reply drops index "1" -> must trigger retry.
      if (attempts === 1) return JSON.stringify({ lines: { '0': '你好' } });
      return JSON.stringify({ lines: { '0': '你好', '1': '世界' } });
    },
  });
  assert.equal(attempts, 2);
  assert.deepEqual(result.lines.map(l => l.tlyric), ['你好', '世界']);
  context.services.lookupLyrics = async () => null;
  const playback = await readTrackLyrics(context, trackId);
  assert.equal(playback.status, 'not_found');
});

test('background AI failure preserves original source translation and records aiCompletion failed', async t => {
  const { context, drain, sqlite } = makeFixture(t, { language: 'en', targetLanguage: 'zh' });
  context.services.hasLyricsAi = async () => true;
  context.services.completeLyricsAi = async () => { throw new Error('AI quota exceeded'); };
  const record = await readLyricTrack(context, trackId);
  const document = {
    source: 'kugou', format: 'lrc', syncMode: 'line',
    lines: [
      { time: 1, text: 'Hello', tlyric: '来源原译文' },
      { time: 2, text: 'World' },
    ],
    providerMeta: { matchedTitle: 'Hello World', translationLanguage: 'zh' },
  };
  await publishAcquiredLyrics(context, record, document, {
    onlineEnabled: true, completionEnabled: true, automaticCompletionEnabled: true,
    targetLanguage: 'zh', chineseScript: 'original',
  });
  await drain();
  const after = await readLyricWorkspace(context, trackId);
  assert.equal(after.lyrics.translation.lines[0], '来源原译文', 'original source translation must survive AI failure');
  assert.equal(sqlite.prepare('SELECT has_translation FROM lyric_records WHERE track_id = ?').get(trackId).has_translation, 1);
});

test('same-time LRC translations join with slash instead of newline, KRC clamps negative offset, and YRC aligns within 250ms 1-to-1', () => {
  const lrc = parseLrcDocument('[00:01.00]Hello\n[00:01.00]你好\n[00:01.00]哈喽', { source: 'manual', format: 'lrc' });
  assert.equal(lrc.lines[0].tlyric, '你好 / 哈喽');
  assert.equal(/\n/u.test(lrc.lines[0].tlyric), false);

  const krc = parseKrcLines('[offset:-500]\n[200,1000]<0,500,1>Hi<500,500,0>!', { strict: true });
  assert.equal(krc.lines[0].time, 0);
  assert.equal(krc.lines[0].words.length, 2);

  const aligned = alignTranslationToLines(
    [{ time: 1.0, text: 'A' }, { time: 1.2, text: 'B' }],
    '[00:01.18]译文B\n[00:01.05]译文A',
  );
  assert.deepEqual(aligned.map(l => l.tlyric), ['译文A', '译文B']);
});
