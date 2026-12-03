import assert from 'node:assert/strict';
import test from 'node:test';
import { createNativeLyricsWorkspaceApi } from './workspaceApi.js';

const session = { user: { accountId: 'member-fixture' }, csrfToken: 'csrf-fixture' };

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

  assert.deepEqual(calls.map(({ url, request }) => [url, request.method]), [
    [`${prefix}/workspace`, 'GET'], [`/api/lyrics/sources?trackId=${id}`, 'GET'],
    [`${prefix}/candidates?title=Song+%2B+%E5%99%A8`, 'GET'], [`${prefix}/candidates/inspect`, 'POST'],
    [`${prefix}/preview`, 'POST'], [`${prefix}/translate`, 'POST'], [prefix, 'PUT'],
  ]);
  for (const { request } of calls) assert.equal(request.headers['X-FlareTune-Expected-Account'], session.user.accountId);
  for (const { request } of calls.slice(3)) assert.equal(request.headers['X-CSRF-Token'], session.csrfToken);
  assert.deepEqual(calls[5].body, { lines, ...baseline, cleanDirtyLyrics: false });
  assert.deepEqual(calls[6].body, { lines, interludes, ...baseline, offsetMs: 50 });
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
