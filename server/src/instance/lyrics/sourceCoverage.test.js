import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeKrc } from '../../test/lyricSourceConfigFixtures.js';
import { initialLyricInspections, sortLyricsCandidates } from '../../../../shared/extensions/web/lyrics-workbench/client/candidates.js';
import { rescrapeTrackLyrics } from '../freshLyrics.js';
import { findTrackLyricDocument, inspectTrackLyricCandidates, listTrackLyricCandidates } from './candidates.js';
import { fixture, newRevision, stamp, trackId } from './nativeLyrics.fixture.js';

const song = { id: trackId, title: 'Song (feat. Guest)', artist: 'Artist / Singer', duration: 200.6, source: 'local' };
const word = encodeKrc('[1000,2000]<0,1000,0>Best <1000,1000,0>lyrics');
const line = Buffer.from('[00:01.000]Line lyrics').toString('base64');
const hit = (id, seconds = song.duration) => ({
  id, accesskey: 'fixture-private-key', song: song.title, singer: song.artist, duration: seconds * 1000,
});

function sources(t, count, respond) {
  const { first, sqlite, files, current } = fixture(t);
  const configs = Array.from({ length: count }, (_, i) => ({
    id: 'lyric_' + String(i + 1).repeat(32), name: 'Provider ' + i, note: '', protocol: 'custom_krc',
    enabled: true, translationLanguage: 'en', searchUrl: 'https://source' + i + '.example.com/search',
    downloadUrl: 'https://source' + i + '.example.com/download',
  }));
  sqlite.prepare('UPDATE tracks SET title = ?, artist_display = ?, duration_sec = ? WHERE id = ?')
    .run(song.title, song.artist, song.duration, trackId);
  sqlite.prepare("UPDATE instance_settings SET value_json = ? WHERE key = 'lyrics.ai'").run('{"onlineEnabled":true}');
  sqlite.prepare("INSERT INTO instance_settings (key, value_json, revision, updated_at) VALUES ('lyrics.sources', ?, 1, ?)")
    .run(JSON.stringify({ version: 2, sources: configs }), stamp);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const { hostname, pathname, searchParams } = new URL(url);
    const index = configs.findIndex(source => new URL(source.searchUrl).hostname === hostname);
    const call = { index, path: pathname, id: searchParams.get('id'), format: searchParams.get('fmt') };
    calls.push(call);
    if (hostname === 'lrclib.net') return pathname === '/api/get' ? new Response(null, { status: 404 }) : Response.json([]);
    return respond(call, init.signal);
  });
  return { context: first, files, current, ids: configs.map(source => source.id), calls };
}

test('search protects three distinct summaries per source and fills the rest by rank without exposing download keys', async t => {
  const { context, files, ids } = sources(t, 3, ({ index }) => {
    const candidates = index === 0 ? Array.from({ length: 86 }, (_, i) => hit(String(100 + i)))
      : index === 1 ? [hit('101', 210), hit('102', 203), hit('102', 204), hit('103', 205), hit('104', 206)]
        : [hit('101', 208)];
    return Response.json({ candidates });
  });
  const result = await listTrackLyricCandidates(context, trackId);
  assert.equal(result.truncated, true);
  assert.equal(result.candidates.length, 60);
  const included = id => result.candidates.filter(candidate => candidate.source === id)
    .map(candidate => candidate.providerLyricId);
  assert.deepEqual(included(ids[1]), ['102', '103', '104']);
  assert.deepEqual(included(ids[2]), ['101']);
  assert.deepEqual(included(ids[0]), Array.from({ length: 56 }, (_, i) => String(i + 100)));
  assert.doesNotMatch(JSON.stringify(result), /fixture-private-key/);
  const single = await listTrackLyricCandidates(context, trackId, { source: ids[0] });
  assert.equal(single.candidates.length, 60);
  assert.ok(single.candidates.every(row => row.source === ids[0]));
  assert.equal(files.size, 0);
});

test('empty multi-keyword providers cannot spend the eighth configuration’s first search', async t => {
  const { context, calls, ids, files } = sources(t, 8, ({ index }) =>
    Response.json({ candidates: index === 7 ? [hit('only')] : [] }));
  const result = await listTrackLyricCandidates(context, trackId);
  assert.deepEqual(result.candidates.map(c => c.source), [ids[7]]);
  assert.equal(new Set(calls.filter(c => c.index >= 0).slice(0, 8).map(c => c.index)).size, 8);
  assert.ok(calls.length <= 32);
  assert.ok(result.warnings.some(warning => warning.code === 'request_budget_exceeded'));
  assert.equal(files.size, 0);
});

test('automatic selection protects a slow source’s first eligible body against other sources and format fallbacks', async t => {
  const { context, ids, calls, files } = sources(t, 8, async ({ index, path, format }) => {
    if (path === '/search') {
      if (index === 7) await new Promise(resolve => setImmediate(resolve));
      return Response.json({ candidates: index === 7 ? [hit('winner', 202)]
        : Array.from({ length: 8 }, (_, i) => hit('fast-' + i)) });
    }
    return Response.json({ content: index === 7 ? word : format === 'krc' ? 'invalid' : line });
  });
  const best = await findTrackLyricDocument(context, song, { targetLanguage: 'zh' });
  assert.equal(best?.source, ids[7]);
  assert.equal(best.syncMode, 'word');
  assert.equal(best.providerMeta.providerLyricId, 'winner');
  assert.ok(calls.some(c => c.format === 'lrc'));
  assert.ok(calls.filter(c => c.index >= 0).length <= 30);
  assert.ok(calls.length <= 32);
  assert.equal(files.size, 0);
});

test('repeated provider IDs count once in automatic comparison and use the highest-ranked preview metadata', async t => {
  const { context, ids, calls } = sources(t, 1, ({ path, id, format }) => {
    if (path === '/search') return Response.json({ candidates: [
      ...Array.from({ length: 5 }, (_, i) => hit('repeat', song.duration + i * 0.1)),
      hit('winner', 202), hit('repeat', 216),
    ] });
    return Response.json({ content: id === 'winner' ? word : format === 'krc' ? 'invalid' : line });
  });
  const best = await findTrackLyricDocument(context, song, { targetLanguage: 'zh' });
  assert.equal(best?.providerMeta.providerLyricId, 'winner');
  assert.equal(calls.filter(c => c.id === 'repeat' && c.format === 'krc').length, 1);
  const preview = await inspectTrackLyricCandidates(context, trackId,
    { candidates: [{ source: ids[0], providerLyricId: 'repeat' }] });
  assert.equal(preview.results[0].ranking.durationDelta, 0);
});

test('a sole word-synced recording survives 86 higher summaries and wins both preview and explicit rescrape', async t => {
  const { context, ids, calls, files, current } = sources(t, 2, ({ index, path, format }) => {
    if (path === '/search') return Response.json({ candidates: index === 0
      ? Array.from({ length: 86 }, (_, i) => hit(String(i + 100))) : [hit('winner', 202)] });
    return Response.json({ content: index === 1 ? word : format === 'krc' ? 'invalid' : line });
  });
  const start = performance.now();
  const { candidates } = await listTrackLyricCandidates(context, trackId);
  const batch = initialLyricInspections(candidates, 4).map(({ source, providerLyricId }) => ({ source, providerLyricId }));
  const { results, targetLanguage } = await inspectTrackLyricCandidates(context, trackId, { candidates: batch });
  const elapsed = performance.now() - start;
  const checked = Object.fromEntries(results.map(item => [item.source + ':' + item.providerLyricId, item]));
  const sorted = sortLyricsCandidates(candidates, checked, { targetLanguage });
  assert.equal(sorted[0].source, ids[1]);
  assert.equal(sorted[0].providerLyricId, 'winner');
  assert.ok(results[1].ranking.score > results[0].ranking.score);
  assert.equal(files.size, 0);
  assert.equal(current(), undefined);
  const bySource = () => [0, 1, -1].map(index => calls.filter(c => c.index === index).length);
  t.diagnostic(JSON.stringify({ firstPreviewMs: Math.round(elapsed), calls: bySource(), scores: results.map(item => item.ranking.score) }));
  calls.length = 0;
  const saved = await rescrapeTrackLyrics(context, trackId, newRevision);
  assert.equal(saved.syncMode, 'word');
  assert.equal(saved.revision, 1);
  assert.equal(files.size, 1);
  assert.ok(calls.length <= 32);
  t.diagnostic(JSON.stringify({ rescrapeCalls: bySource(), winner: saved.syncMode }));
});

function operationDeadline(t) {
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', ms => ms === 12_000 ? deadline.signal : timeout(ms));
  return () => deadline.abort(new DOMException('Fixture deadline', 'TimeoutError'));
}

test('a search deadline warns for only the slow source and preserves earlier summaries', async t => {
  const expire = operationDeadline(t);
  const { context, ids } = sources(t, 2, async ({ index }, signal) => {
    if (!index) return Response.json({ candidates: [hit('ready')] });
    await new Promise(resolve => setImmediate(resolve));
    expire();
    signal.throwIfAborted();
  });
  const result = await listTrackLyricCandidates(context, trackId);
  assert.deepEqual(result.candidates.map(item => item.source), [ids[0]]);
  assert.ok(result.warnings.some(warning => warning.source === ids[1] && warning.code === 'timeout'));
});

test('an operation deadline on an extra body retains completed eligible lyrics from the same source', async t => {
  const expire = operationDeadline(t);
  const { context } = sources(t, 1, ({ path, id, format }, signal) => {
    if (path === '/search') return Response.json({ candidates: [hit('ready'), hit('slow', 202)] });
    if (id === 'slow') {
      expire();
      signal.throwIfAborted();
    }
    return Response.json({ content: format === 'krc' ? 'invalid' : line });
  });
  const best = await findTrackLyricDocument(context, song, { targetLanguage: 'zh' });
  assert.equal(best?.providerMeta.providerLyricId, 'ready');
});

test('explicit cancellation still rejects after an eligible body has completed', async t => {
  const caller = new AbortController();
  const { context, files } = sources(t, 1, ({ path, id, format }, signal) => {
    if (path === '/search') return Response.json({ candidates: [hit('ready'), hit('slow', 202)] });
    if (id === 'slow') {
      caller.abort();
      signal.throwIfAborted();
    }
    return Response.json({ content: format === 'krc' ? 'invalid' : line });
  });
  await assert.rejects(findTrackLyricDocument(context, song, { signal: caller.signal, targetLanguage: 'zh' }), { name: 'AbortError' });
  assert.equal(files.size, 0);
});
