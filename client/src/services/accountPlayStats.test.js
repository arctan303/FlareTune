import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AccountPlayStatsRequestError,
  fetchAccountPlayStats,
  submitAccountPlayStats,
  requestAccountHistory,
} from './accountPlayStats.js';
import { useUIStore } from '../store/useUIStore.js';

test('history reads and deletions keep the expected account, revision, CSRF and conflict status', async () => {
  useUIStore.setState((state) => ({ authSession: { ...state.authSession, csrfToken: 'verified' } }));
  assert.throws(() => requestAccountHistory({}), AccountPlayStatsRequestError);
  const mutation = { expectedRevision: 3, kind: 'artist', ids: ['a'] };
  const request = changes => requestAccountHistory({
    expectedSubject: 'owner', apiBase: 'https://custom.example/', mutation: changes,
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://custom.example/api/account/history');
      assert.equal(init.method, changes ? 'DELETE' : 'GET');
      assert.equal(init.cache, 'no-store');
      assert.equal(init.credentials, 'include');
      assert.equal(init.headers['X-FlareTune-Expected-Account'], 'owner');
      if (!changes) {
        assert.equal(init.body, undefined);
        return Response.json({ ok: true, data: { revision: 3 } });
      }
      assert.deepEqual(JSON.parse(init.body), mutation);
      assert.equal(init.headers['X-CSRF-Token'], 'verified');
      return Response.json({ ok: false, error: 'HISTORY_CHANGED' }, { status: 409 });
    },
  });
  assert.deepEqual(await request(), { revision: 3 });
  await assert.rejects(request(mutation), error =>
    error instanceof AccountPlayStatsRequestError && error.status === 409);
});

test('event wire format keeps valid modes without partial or invented entry points', async () => {
  const events = [
    { mode: 'repeat', originId: 'art_1', originKind: 'artist' },
    { mode: 'manual', originId: 'x', originKind: 'search' },
    { mode: 'auto', originId: '', originKind: 'playlist' },
    { originId: 'x', originKind: 'playlist' },
    { mode: 'manual', originKind: 'artist', originId: 'Jay' },
    { mode: 'auto', originKind: 'album', originId: 'yt:legacy' },
  ].map((row, i) => ({ ...row, event_id: String(i), song_id: 's', played_at: 123 }));
  await submitAccountPlayStats(events, { expectedSubject: 'owner', fetchImpl: async (_url, init) => {
    assert.deepEqual(JSON.parse(init.body).events.map(({ eventId, trackId, playedAt, ...row }) => row), [
      { mode: 'repeat', originId: 'art_1', originKind: 'artist' }, { mode: 'manual' }, { mode: 'auto' }, {},
      { mode: 'manual' }, { mode: 'auto' },
    ]);
    return Response.json({ ok: true, data: {} });
  } });
});

test('accountPlayStats client: summary keeps the same authenticated account boundary', async () => {
  const data = await fetchAccountPlayStats({
    summaryOnly: true, limit: 50, expectedSubject: 'account-a', apiBase: 'https://test-api.example.com',
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://test-api.example.com/api/account/play-events?limit=50&view=summary&includeHistoryRevision=1');
      assert.equal(init.credentials, 'include');
      assert.equal(init.headers['X-FlareTune-Expected-Account'], 'account-a');
      return Response.json({ ok: true, data: { tracks: [] } });
    },
  });
  assert.deepEqual(data.songs, []);
  assert.equal(data.playCounts, undefined);
});

test('accountPlayStats client: maps unified ranked tracks from the play-events endpoint', async () => {
  let requestedUrl = null;
  let requestedInit = null;
  const mockFetch = async (url, init) => {
    requestedUrl = url;
    requestedInit = init;
    return new Response(JSON.stringify({
      ok: true,
      data: {
        tracks: [{ id: 's1', title: 'Song 1', playCount: 5, lastPlayedAt: 987 }],
        totalPlays: 5,
        totalUniqueSongs: 1,
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const data = await fetchAccountPlayStats({
    limit: 10,
    expectedSubject: 'account-a',
    fetchImpl: mockFetch,
    apiBase: 'https://test-api.example.com',
  });

  assert.equal(requestedUrl, 'https://test-api.example.com/api/account/play-events?limit=10');
  assert.equal(requestedInit.credentials, 'include');
  assert.equal(requestedInit.headers['X-FlareTune-Expected-Account'], 'account-a');
  assert.equal(data.songs.length, 1);
  assert.equal(data.songs[0].play_count, 5);
  assert.equal(data.songs[0].last_played_at, 987);
  assert.equal(data.totalPlays, 5);
});

test('accountPlayStats client: submitAccountPlayStats sends idempotent events with CSRF and keepalive', async () => {
  useUIStore.setState((state) => ({ authSession: { ...state.authSession, csrfToken: 'local-csrf-test' } }));
  let requestedUrl = null;
  let requestedInit = null;
  const mockFetch = async (url, init) => {
    requestedUrl = url;
    requestedInit = init;
    return new Response(JSON.stringify({
      ok: true,
      data: { recorded: 2, acceptedEventIds: ['event_1', 'event_2'] },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const events = [
    { event_id: 'event_1', song_id: 's1', played_at: 1000 },
    { event_id: 'event_2', song_id: 's2', played_at: 2000 },
  ];

  const data = await submitAccountPlayStats(events, {
    expectedSubject: 'account-a',
    fetchImpl: mockFetch,
    apiBase: 'https://test-api.example.com',
    keepalive: true,
  });

  assert.equal(requestedUrl, 'https://test-api.example.com/api/account/play-events');
  assert.equal(requestedInit.method, 'POST');
  assert.equal(requestedInit.headers['X-Requested-With'], 'FlareTune');
  assert.equal(requestedInit.headers['X-CSRF-Token'], 'local-csrf-test');
  assert.equal(requestedInit.headers['X-FlareTune-Expected-Account'], 'account-a');
  assert.equal(requestedInit.keepalive, true);
  assert.deepEqual(JSON.parse(requestedInit.body), { events: [
    { eventId: 'event_1', trackId: 's1', playedAt: 1000 }, { eventId: 'event_2', trackId: 's2', playedAt: 2000 },
  ] });
  assert.equal(data.recorded, 2);
  assert.deepEqual(data.acceptedEventIds, ['event_1', 'event_2']);
});

test('accountPlayStats client: handles server error', async () => {
  const mockFetch = async () => new Response(JSON.stringify({
    ok: false,
    error: 'AUTH_REQUIRED',
    message: '请先登录。',
  }), { status: 401, headers: { 'Content-Type': 'application/json' } });

  await assert.rejects(
    () => fetchAccountPlayStats({
      fetchImpl: mockFetch,
      apiBase: 'https://test-api.example.com',
    }),
    (err) => {
      assert.ok(err instanceof AccountPlayStatsRequestError);
      assert.equal(err.code, 'AUTH_REQUIRED');
      assert.equal(err.status, 401);
      return true;
    },
  );
});
