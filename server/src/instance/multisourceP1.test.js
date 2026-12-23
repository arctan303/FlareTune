import assert from 'node:assert/strict';
import test from 'node:test';
import { headersFor, origin, setupTwoAccounts } from '../../../tooling/verify/fresh-api-fixture.mjs';
import { createLocalSourceProvider } from '../sources/local/index.js';
import { SourceRegistry } from '../sources/registry.js';
import { youtubeSourceProvider } from '../sources/youtube/index.js';
import { kugouSourceProvider, resolveRegistry } from './sourceContext.js';
import { routeFreshRequest } from './freshRouter.js';

function createMockProvider({ connected = false } = {}) {
  const state = { connected, getTrackCalls: 0, options: [] };
  const provider = {
    id: 'mocksrc',
    displayName: 'Mock Source',
    isExternal: true,
    alwaysEnabled: false,
    manageArchivedTracks: true,
    idPrefixes: { track: 'trk_mocksrc_', artist: 'art_mocksrc_', album: 'alb_mocksrc_' },
    parseId(id, kind = 'track') {
      const prefix = this.idPrefixes[kind];
      return typeof id === 'string' && id.startsWith(prefix) ? id.slice(prefix.length) : null;
    },
    async getStatus() {
      return { id: 'mocksrc', kind: 'source', enabled: true, status: 'ready', epoch: 'mock-e1', connected: state.connected };
    },
    async search() {
      return { tracks: [], artists: [], albums: [], nextCursor: null };
    },
    async getTrack(ctx, id, options = {}) {
      state.getTrackCalls += 1;
      state.options.push(options);
      const sourceId = typeof id === 'string' ? id.replace(/^trk_mocksrc_/u, '') : '';
      return {
        id: `trk_mocksrc_${sourceId}`,
        mediaType: 'audio',
        source: 'mocksrc',
        sourceId,
        recordingVersion: 'v1',
        title: 'Fresh title',
        artist: 'Singer',
        artists: [{ id: 'art_mocksrc_one', sourceId: 'one', name: 'Singer' }],
        album: '',
        artistId: 'art_mocksrc_one',
        albumId: null,
        trackNumber: null,
        discNumber: null,
        duration: 120,
        language: 'en',
        coverUrl: null,
        mediaUrl: `/media/tracks/trk_mocksrc_${sourceId}`,
        capabilities: { stream: true, seek: true, cacheable: false, offline: false },
        availability: { status: 'available', reason: null },
      };
    },
    async streamMedia() {
      return new Response(null, { status: 404 });
    },
  };
  return { provider, state };
}

test('resolveRegistry keeps KuGou when a custom YouTube provider is injected', () => {
  const custom = { ...youtubeSourceProvider, displayName: 'Custom YouTube' };
  const registry = resolveRegistry({ youtube: custom });
  assert.equal(registry.get('kugou'), kugouSourceProvider);
  assert.equal(registry.get('local')?.id, 'local');
  assert.equal(registry.get('youtube')?.displayName, 'Custom YouTube');
});

test('GET /api/sources and POST /api/tracks/resolve surface connected=false and skip upstream requests', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO extensions (id, kind, enabled, epoch, status, config_json, revision, updated_at)
     VALUES ('mocksrc', 'source', 1, 'mock-e1', 'ready', '{}', 1, ?)`,
  ).bind(now).run();
  const { provider, state } = createMockProvider({ connected: false });
  const registry = new SourceRegistry()
    .register(createLocalSourceProvider())
    .register(provider);

  const call = async (path, { method = 'GET', body } = {}) => {
    const request = new Request(origin + path, {
      method,
      headers: headersFor(alice),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return routeFreshRequest(request, env, null, { registry });
  };

  const sourcesRes = await call('/api/sources');
  assert.equal(sourcesRes.status, 200);
  const sources = (await sourcesRes.json()).data.sources;
  assert.equal(sources.find((item) => item.id === 'local')?.connected, true);
  assert.equal(sources.find((item) => item.id === 'mocksrc')?.connected, false);

  const resolveRes = await call('/api/tracks/resolve', {
    method: 'POST',
    body: { trackIds: ['trk_mocksrc_song1'] },
  });
  assert.equal(resolveRes.status, 200);
  assert.equal(state.getTrackCalls, 0, 'disconnected external sources must not receive upstream getTrack calls');

  state.connected = true;
  const connectedResolve = await call('/api/tracks/resolve', {
    method: 'POST',
    body: { trackIds: ['trk_mocksrc_song1'] },
  });
  assert.equal(connectedResolve.status, 200);
  assert.equal(state.getTrackCalls, 1);
  const resolvedJson = await connectedResolve.json();
  assert.equal(resolvedJson.data.tracks[0].id, 'trk_mocksrc_song1');
});

test('catalog reconcile requests upstream repair with bypassStored on the source provider', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO extensions (id, kind, enabled, epoch, status, config_json, revision, updated_at)
     VALUES ('mocksrc', 'source', 1, 'mock-e1', 'ready', '{}', 1, ?)`,
  ).bind(now).run();
  await db.prepare(
    `INSERT INTO tracks (id, source, source_id, media_type, title, availability, recording_version,
       created_at, updated_at, cataloged_at, source_verified_at, metadata_json)
     VALUES ('trk_mocksrc_cold1', 'mocksrc', 'cold1', 'audio', 'Old title', 'available', 'v1',
       ?, ?, ?, ?, '{}')`,
  ).bind(now, now, now, now).run();
  const { provider, state } = createMockProvider({ connected: true });
  const registry = new SourceRegistry()
    .register(createLocalSourceProvider())
    .register(provider);

  const response = await routeFreshRequest(
    new Request(`${origin}/api/admin/catalog/reconcile`, {
      method: 'POST',
      headers: headersFor(alice),
      body: JSON.stringify({ recoverSource: true }),
    }),
    env,
    null,
    { registry },
  );
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.ok, true);
  assert.equal(state.getTrackCalls, 1);
  assert.equal(state.options[0].bypassStored, true);
  assert.equal(json.data.changed, 1);
});

test('GET /api/sources reads provider statuses concurrently while preserving order', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  const now = new Date().toISOString();
  for (const id of ['alpha', 'beta']) {
    await db.prepare(
      `INSERT INTO extensions (id, kind, enabled, epoch, status, config_json, revision, updated_at)
       VALUES (?, 'source', 1, ?, 'ready', '{}', 1, ?)`,
    ).bind(id, `${id}-1`, now).run();
  }
  const gates = {};
  const started = [];
  const makeProvider = (id) => {
    const base = createMockProvider({ connected: true }).provider;
    return {
      ...base,
      id,
      displayName: id,
      idPrefixes: { track: `trk_${id}_`, artist: `art_${id}_`, album: `alb_${id}_` },
      async getStatus() {
        started.push(id);
        await new Promise((resolve) => { gates[id] = resolve; });
        return { id, kind: 'source', enabled: true, status: 'ready', epoch: `${id}-1`, connected: true };
      },
    };
  };
  const registry = new SourceRegistry()
    .register(createLocalSourceProvider())
    .register(makeProvider('alpha'))
    .register(makeProvider('beta'));
  const responsePromise = routeFreshRequest(
    new Request(`${origin}/api/sources`, { headers: headersFor(alice) }),
    env,
    null,
    { registry },
  );
  for (let i = 0; i < 30 && started.length < 2; i += 1) await new Promise(resolve => setImmediate(resolve));
  try {
    assert.deepEqual([...started].sort(), ['alpha', 'beta'],
      'status probes must start together rather than sequentially');
  } finally {
    gates.alpha?.();
    gates.beta?.();
  }
  const response = await responsePromise;
  assert.equal(response.status, 200);
  const sources = (await response.json()).data.sources;
  assert.deepEqual(sources.filter(item => ['alpha', 'beta'].includes(item.id)).map(item => item.id), ['alpha', 'beta']);
  assert.ok(sources.every(item => item.connected === true));
});
