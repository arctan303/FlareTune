import assert from 'node:assert/strict';
import test from 'node:test';
import { beginPlayerLyricAction, loadPlayerLyricAction } from './playerLyricActions.js';
import { createNativeLyricsWorkspaceApi } from './workspaceApi.js';

const session = { user: { accountId: 'member-fixture' } };

test('player menu instances share one live lyric action and retired actions cannot clear a new one', () => {
  let current = true;
  const finishRetired = beginPlayerLyricAction(() => current);
  assert.equal(beginPlayerLyricAction(() => true), null);
  current = false;
  const finishCurrent = beginPlayerLyricAction(() => true);
  assert.equal(typeof finishCurrent, 'function');
  finishRetired();
  assert.equal(beginPlayerLyricAction(() => true), null);
  finishCurrent();
  beginPlayerLyricAction(() => true)();
});

test('player refresh only reads the published workspace', async () => {
  const calls = [];
  const responses = [{ status: 'missing' }, { status: 'instrumental' }, { status: 'ready', lyrics: { resultRef: '4.song' } }];
  const api = createNativeLyricsWorkspaceApi({ session, isCurrent: () => true, fetchImpl: async (url, request) => {
    calls.push([url, request.method]);
    return Response.json({ ok: true, data: responses.shift() });
  } });
  assert.deepEqual(await loadPlayerLyricAction(api, 'song'), { status: 'not_found' });
  assert.deepEqual(await loadPlayerLyricAction(api, 'song'), { status: 'not_needed' });
  assert.deepEqual(await loadPlayerLyricAction(api, 'song'), { resultRef: '4.song' });
  assert.deepEqual(calls, Array(3).fill(['/api/tracks/song/lyrics/workspace', 'GET']));
});

test('player rescrape writes once against the displayed recording and revision', async () => {
  const calls = [];
  const workspace = { revision: 4, recordingVersion: 'rec0', etag: 'song', lyrics: { resultRef: '4.song' } };
  const api = createNativeLyricsWorkspaceApi({ session, isCurrent: () => true, fetchImpl: async (url, request) => {
    calls.push({ url, request });
    return Response.json({ ok: true, data: request.method === 'GET' ? workspace : { resultRef: '5.replacement' } });
  } });
  await assert.rejects(loadPlayerLyricAction(api, 'song', { replace: true, resultRef: '3.old' }), { code: 'LYRIC_RESULT_CHANGED' });
  assert.equal(calls.length, 1);
  assert.deepEqual(await loadPlayerLyricAction(api, 'song', { replace: true, resultRef: '4.song' }), { resultRef: '5.replacement' });
  assert.deepEqual(calls.map(({ request }) => request.method), ['GET', 'GET', 'POST']);
  const { url, request } = calls[2];
  assert.equal(url, '/api/tracks/song/lyrics/rescrape');
  assert.deepEqual(JSON.parse(request.body), { expectedRevision: 4, recordingVersion: 'rec0', etag: 'song' });
  assert.equal(request.headers['X-FlareTune-Expected-Account'], session.user.accountId);
  assert.equal(request.headers['X-Requested-With'], 'FlareTune');
  assert.equal(request.headers['X-CSRF-Token'], undefined);
});

test('retiring the player scope during the baseline read prevents a rescrape POST', async () => {
  const calls = [];
  let current = true;
  const api = createNativeLyricsWorkspaceApi({ session, isCurrent: () => current, fetchImpl: async (url, request) => {
    calls.push(request.method);
    current = false;
    return Response.json({ ok: true, data: { revision: 0, recordingVersion: 'rec0', etag: null } });
  } });
  await assert.rejects(loadPlayerLyricAction(api, 'song', { replace: true }), { name: 'AbortError' });
  assert.deepEqual(calls, ['GET']);
});

test('native lyrics drafts use preview endpoints and one revision-bound shared write', async () => {
  const calls = [];
  const api = createNativeLyricsWorkspaceApi({ session, isCurrent: () => true, fetchImpl: async (url, request) => {
    calls.push({ url, request, body: request.body && JSON.parse(request.body) });
    return Response.json({ ok: true, data: { revision: 0 } });
  } });
  const id = 'trk_loc_fixture';
  const prefix = `/api/tracks/${id}/lyrics`;
  const baseline = { etag: null, expectedRevision: 0, recordingVersion: 'rec0' };
  const lines = [{ time: 2, text: 'Fixture' }];
  const interludes = [{ time: 0, endTime: 2 }];
  assert.equal((await api.getLyrics(id)).data.revision, 0);
  await api.getSources(id);
  await api.getLyricsCandidates(id, { title: 'Song + 器', source: 'all' });
  await api.inspectLyricsCandidates(id, [{ source: 'lrclib', providerLyricId: '1' }], { artist: 'Artist' });
  await api.prepareLyricsDraft(id, { lrc: '[00:02]Fixture' });
  await api.completeDraftLyrics(id, { lines, ...baseline, translationLanguage: 'ja', cleanDirtyLyrics: false });
  await api.saveLyricsDocument(id, { lines, interludes, ...baseline, offsetMs: 50 });
  await api.saveLyricsTimeline(id, { deltaMs: 150, etag: 'etag-1' });

  assert.deepEqual(calls.map(({ url, request }) => [url, request.method]), [
    [`${prefix}/workspace`, 'GET'], [`/api/lyrics/sources?trackId=${id}`, 'GET'],
    [`${prefix}/candidates?title=Song+%2B+%E5%99%A8`, 'GET'], [`${prefix}/candidates/inspect`, 'POST'],
    [`${prefix}/preview`, 'POST'], [`${prefix}/translate`, 'POST'], [prefix, 'PUT'], [prefix, 'PUT'],
  ]);
  for (const { request } of calls) assert.equal(request.headers['X-FlareTune-Expected-Account'], session.user.accountId);
  for (const { request } of calls.slice(3)) {
    assert.equal(request.headers['X-Requested-With'], 'FlareTune');
    assert.equal(request.headers['X-CSRF-Token'], undefined);
  }
  assert.deepEqual(calls[5].body, { lines, ...baseline, cleanDirtyLyrics: false });
  assert.deepEqual(calls[6].body, { lines, interludes, ...baseline, offsetMs: 50 });
  assert.deepEqual(calls[7].body, { deltaMs: 150, etag: 'etag-1' });
});

test('native lyrics preserves conflict codes and ignores replies for retired workspace owners', async () => {
  let current = true;
  let response = Response.json({ ok: false, error: 'LYRIC_RESULT_CHANGED' }, { status: 409 });
  const calls = [];
  const api = createNativeLyricsWorkspaceApi({ session, isCurrent: () => current, async fetchImpl(url, request) {
    calls.push({ url, method: request.method, body: request.body && JSON.parse(request.body) });
    return response;
  } });
  const trackId = 'trk_loc_fixture';
  const baseline = { etag: 'asset-fixture', expectedRevision: 4, recordingVersion: 'rec0' };
  await assert.rejects(api.saveLyricsDocument(trackId, {
    ...baseline, reset: true, lines: [{ time: 2, text: 'Stale fixture' }],
  }), { status: 409, code: 'LYRIC_RESULT_CHANGED' });
  assert.deepEqual(calls, [{ url: `/api/tracks/${trackId}/lyrics`, method: 'PUT', body: { ...baseline, reset: true } }]);

  response = new Promise(resolve => queueMicrotask(() => {
    current = false;
    resolve(Response.json({ ok: true, data: { revision: 2 } }));
  }));
  await assert.rejects(api.getLyrics(trackId), { name: 'AbortError' });
});
