import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalSourceProvider } from '../sources/local/index.js';
import { SourceRegistry } from '../sources/registry.js';
import { youtubeSourceProvider } from '../sources/youtube/index.js';
import { lyricSourceLabel } from '../../../shared/lyricSources.js';
import { createMemoryD1, headersFor, origin, setupTwoAccounts } from '../../../tooling/verify/fresh-api-fixture.mjs';
import { routeFreshRequest } from './freshRouter.js';

const MOCK_SOURCE = 'mocksrc';
const MOCK_EPOCH = 'mock-epoch-1';
const MOCK_ARTIST_ID = 'art_mocksrc_singer1';
const MOCK_GUEST_ARTIST_ID = 'art_mocksrc_guest2';
const MOCK_ALBUM_ID = 'alb_mocksrc_album1';
const MOCK_TRACK_ID = 'trk_mocksrc_song1';
const MOCK_TRACK_2_ID = 'trk_mocksrc_song2';

const PNG_1X1 = new Uint8Array(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+bD1sAAAAASUVORK5CYII=',
  'base64',
));

function createMemoryBucket() {
  const objects = new Map();
  return {
    objects,
    async head(key) { return objects.get(key) ?? null; },
    async put(key, bytes, options = {}) {
      if (options.onlyIf?.get?.('If-None-Match') === '*' && objects.has(key)) return null;
      const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(await new Response(bytes).arrayBuffer());
      const value = { ...options, bytes: buf, size: buf.byteLength, etag: `etag-${objects.size + 1}` };
      objects.set(key, value);
      return value;
    },
    async get(key) {
      const obj = objects.get(key);
      return obj ? { ...obj, body: new Response(obj.bytes).body } : null;
    },
    async delete(key) { objects.delete(key); },
  };
}

function createMockExternalProvider() {
  let nativeLyricLoaderCalls = 0;
  const tracks = new Map([
    [MOCK_TRACK_ID, {
      id: MOCK_TRACK_ID,
      source: MOCK_SOURCE,
      sourceId: 'song1',
      mediaType: 'audio',
      recordingVersion: 'v1',
      title: 'Starlight Echo',
      artist: 'Nova Singer',
      album: 'Aurora Nights',
      artistId: MOCK_ARTIST_ID,
      albumId: MOCK_ALBUM_ID,
      artists: [
        { id: MOCK_ARTIST_ID, sourceId: 'singer1', name: 'Nova Singer' },
        { id: MOCK_GUEST_ARTIST_ID, sourceId: 'guest2', name: 'Guest Vocal' },
      ],
      duration: 214,
      language: 'en',
      coverUrl: '/media/covers/mocksrc?id=album1',
      mediaUrl: `/media/tracks/${MOCK_TRACK_ID}`,
      capabilities: { stream: true, seek: true, cacheable: false, offline: false },
      availability: { status: 'available', reason: null },
    }],
    [MOCK_TRACK_2_ID, {
      id: MOCK_TRACK_2_ID,
      source: MOCK_SOURCE,
      sourceId: 'song2',
      mediaType: 'audio',
      recordingVersion: 'v1',
      title: 'Midnight Drift',
      artist: 'Nova Singer',
      album: 'Aurora Nights',
      artistId: MOCK_ARTIST_ID,
      albumId: MOCK_ALBUM_ID,
      artists: [
        { id: MOCK_ARTIST_ID, sourceId: 'singer1', name: 'Nova Singer' },
        { id: MOCK_GUEST_ARTIST_ID, sourceId: 'guest2', name: 'Guest Vocal' },
      ],
      duration: 185,
      language: 'en',
      coverUrl: '/media/covers/mocksrc?id=album1',
      mediaUrl: `/media/tracks/${MOCK_TRACK_2_ID}`,
      capabilities: { stream: true, seek: true, cacheable: false, offline: false },
      availability: { status: 'available', reason: null },
    }],
  ]);

  const artistObj = {
    id: MOCK_ARTIST_ID,
    source: MOCK_SOURCE,
    sourceId: 'singer1',
    name: 'Nova Singer',
    coverUrl: '/media/covers/mocksrc?id=artist1',
    tracks: [tracks.get(MOCK_TRACK_ID)],
    albums: [{
      id: MOCK_ALBUM_ID,
      source: MOCK_SOURCE,
      sourceId: 'album1',
      title: 'Aurora Nights',
      artist: 'Nova Singer',
      artistId: MOCK_ARTIST_ID,
      year: 2026,
      coverUrl: '/media/covers/mocksrc?id=album1',
    }],
    total: 1,
    nextCursor: null,
  };

  const albumObj = {
    id: MOCK_ALBUM_ID,
    source: MOCK_SOURCE,
    sourceId: 'album1',
    title: 'Aurora Nights',
    artist: 'Nova Singer',
    artistId: MOCK_ARTIST_ID,
    year: 2026,
    coverUrl: '/media/covers/mocksrc?id=album1',
    tracks: [tracks.get(MOCK_TRACK_ID), tracks.get(MOCK_TRACK_2_ID)],
  };

  async function readState(ctx) {
    const row = await ctx.db.prepare("SELECT enabled, status, epoch, revision, config_json FROM extensions WHERE id = ? AND kind = 'source'")
      .bind(MOCK_SOURCE).first();
    if (!row) {
      return { id: MOCK_SOURCE, kind: 'source', enabled: false, status: 'disabled', epoch: null, revision: 0, config: {}, connected: false };
    }
    return {
      id: MOCK_SOURCE,
      kind: 'source',
      enabled: Boolean(row.enabled),
      status: row.status,
      epoch: row.epoch,
      revision: row.revision,
      config: JSON.parse(row.config_json || '{}'),
      connected: Boolean(row.enabled) && row.status === 'ready',
    };
  }

  return Object.freeze({
    id: MOCK_SOURCE,
    displayName: 'Mock Music',
    isExternal: true,
    alwaysEnabled: false,
    manageArchivedTracks: true,
    idPrefixes: Object.freeze({
      track: 'trk_mocksrc_',
      artist: 'art_mocksrc_',
      album: 'alb_mocksrc_',
    }),
    coverProxyPrefix: '/media/covers/mocksrc',

    parseId(id, kind = 'track') {
      if (typeof id !== 'string') return null;
      const prefix = this.idPrefixes[kind];
      if (!prefix || !id.startsWith(prefix)) return null;
      const rest = id.slice(prefix.length);
      return /^[A-Za-z0-9_-]{1,64}$/u.test(rest) ? rest : null;
    },

    async getStatus(ctx) {
      return readState(ctx);
    },

    async assertReadyForRegistration(ctx) {
      const state = await readState(ctx);
      if (!state.enabled || state.status !== 'ready' || !state.epoch) {
        const err = new Error('Mock source is disabled');
        err.code = 'SOURCE_DISABLED';
        throw err;
      }
      return state;
    },

    async verifyTrackForRegistration(_ctx, sourceId) {
      if (!tracks.has(`trk_mocksrc_${sourceId}`)) {
        const err = new Error('Not found');
        err.status = 404;
        throw err;
      }
      return true;
    },

    async getUnavailableTrackState(ctx) {
      const state = await readState(ctx);
      if (!state.enabled || state.status === 'disabled') {
        return { status: 'source_disabled', reason: 'Mock Music is disabled' };
      }
      if (state.status === 'auth_expired') {
        return { status: 'auth_expired', reason: 'Mock Music auth expired' };
      }
      if (state.status !== 'ready') {
        return { status: 'temporarily_unavailable', reason: 'Mock Music is unavailable' };
      }
      return null;
    },

    async search(_ctx, { query = '', type = 'all' } = {}) {
      const q = query.trim().toLowerCase();
      const matchedTracks = (type === 'all' || type === 'tracks')
        ? [...tracks.values()].filter(t => t.title.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q))
        : [];
      const matchedArtists = (type === 'all' || type === 'artists') && artistObj.name.toLowerCase().includes(q)
        ? [{ id: artistObj.id, source: MOCK_SOURCE, sourceId: artistObj.sourceId, name: artistObj.name, coverUrl: artistObj.coverUrl }]
        : [];
      const matchedAlbums = (type === 'all' || type === 'albums') && albumObj.title.toLowerCase().includes(q)
        ? [{ id: albumObj.id, source: MOCK_SOURCE, sourceId: albumObj.sourceId, title: albumObj.title, artist: albumObj.artist, artistId: albumObj.artistId, year: albumObj.year, coverUrl: albumObj.coverUrl }]
        : [];
      return { tracks: matchedTracks, artists: matchedArtists, albums: matchedAlbums, nextCursor: null };
    },

    async getTrack(_ctx, id) {
      return tracks.get(id) ?? null;
    },

    async getArtist(_ctx, id) {
      return id === MOCK_ARTIST_ID ? { ...artistObj } : null;
    },

    async getAlbum(_ctx, id) {
      return id === MOCK_ALBUM_ID ? { ...albumObj } : null;
    },

    async streamMedia(_ctx, id, request) {
      if (!tracks.has(id)) return new Response('Not found', { status: 404 });
      return new Response(request.method === 'HEAD' ? null : new Uint8Array([0x49, 0x44, 0x33, 0x03]), {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': '4' },
      });
    },

    async proxyCoverImage(_ctx, request) {
      return new Response(request.method === 'HEAD' ? null : PNG_1X1, {
        status: 200,
        headers: { 'Content-Type': 'image/png', 'Content-Length': String(PNG_1X1.byteLength) },
      });
    },

    async fetchArtworkResponse(_ctx, coverUrl) {
      if (typeof coverUrl !== 'string' || !coverUrl.startsWith('/media/covers/mocksrc?')) return null;
      return new Response(PNG_1X1, {
        status: 200,
        headers: { 'Content-Type': 'image/png', 'Content-Length': String(PNG_1X1.byteLength) },
      });
    },

    async handleAdminRoute(request, actionPath, ctx, { success }) {
      if (actionPath === '' && request.method === 'GET') {
        return success(await readState(ctx));
      }
      return null;
    },

    getNativeLyricLoaderCalls() { return nativeLyricLoaderCalls; },

    async prepareTrackLyrics(ctx, track) {
      if (track?.source !== MOCK_SOURCE || track.availability !== 'available') return null;
      const state = await readState(ctx);
      if (!state.enabled || state.status !== 'ready') return null;
      return async () => {
        nativeLyricLoaderCalls++;
        return {
          source: MOCK_SOURCE,
          format: 'lrc',
          syncMode: 'line',
          lrc: '[00:01.00]Under starlight we echo\n[00:05.00]Across the mock sky',
          lines: [
            { time: 1, text: 'Under starlight we echo' },
            { time: 5, text: 'Across the mock sky' },
          ],
          providerMeta: { providerLyricId: track.id },
        };
      };
    },
  });
}

test('second external source (mocksrc) works end-to-end across search, details, cold registration, triggers, history, library, admin edits, media hotpath, and native lyrics without modifying shared modules', async (t) => {
  const { db, env, alice, bob } = await setupTwoAccounts(t);
  const bucket = createMemoryBucket();
  env.MEDIA_BUCKET = bucket;
  env.MEDIA_PREFIX = 'test-e2e';

  const now = '2026-12-22T00:00:00.000Z';
  db.sqlite.prepare(`
    INSERT INTO extensions (id, kind, enabled, epoch, status, config_json, revision, updated_at, updated_by)
    VALUES (?, 'source', 1, ?, 'ready', '{}', 1, ?, ?)
  `).run(MOCK_SOURCE, MOCK_EPOCH, now, alice.accountId);

  // Also seed one local track to verify merged search & catalog browsing
  db.sqlite.prepare(`
    INSERT INTO tracks (id, source, source_id, title, artist_display, album_display,
      title_norm, artist_norm, album_norm, availability, created_at, updated_at)
    VALUES ('trk_loc_star1', 'local', 'star1', 'Starlight Local', 'Local Band', 'Local LP',
      'starlight local', 'local band', 'local lp', 'available', ?, ?)
  `).run(now, now);

  const mockProvider = createMockExternalProvider();
  const registry = new SourceRegistry()
    .register(createLocalSourceProvider())
    .register(youtubeSourceProvider)
    .register(mockProvider);

  const call = async (path, { method = 'GET', body, extraHeaders } = {}) => {
    const headers = headersFor(alice, extraHeaders);
    const request = new Request(origin + path, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const response = await routeFreshRequest(request, env, null, { registry });
    assert.ok(response, `Expected response for ${method} ${path}`);
    const contentType = response.headers.get('Content-Type') || '';
    const json = contentType.includes('application/json') ? await response.json() : null;
    return { status: response.status, response, json };
  };

  // 1. Extension admin route delegation & member-readable GET /api/sources
  const extAdmin = await call('/api/admin/extensions/mocksrc');
  assert.equal(extAdmin.status, 200);
  assert.equal(extAdmin.json.data.id, MOCK_SOURCE);
  assert.equal(extAdmin.json.data.enabled, true);

  // Unauthenticated GET /api/sources returns 401
  const unauthSources = await routeFreshRequest(new Request(`${origin}/api/sources`), env, null, { registry });
  assert.equal(unauthSources.status, 401);

  // Non-admin member (bob) can read GET /api/sources: local first, enabled external included, disabled youtube excluded
  const bobSourcesRes = await routeFreshRequest(
    new Request(`${origin}/api/sources`, { headers: headersFor(bob) }),
    env,
    null,
    { registry },
  );
  assert.equal(bobSourcesRes.status, 200);
  const bobSourcesJson = await bobSourcesRes.json();
  assert.deepEqual(bobSourcesJson.data.sources, [
    { id: 'local', displayName: 'local', isExternal: false, status: 'ready', connected: true },
    { id: MOCK_SOURCE, displayName: 'Mock Music', isExternal: true, status: 'ready', connected: true },
  ]);

  // 2. Merged search (local + mocksrc) and source-scoped search
  const searchAll = await call('/api/tracks/search?q=Starlight&type=all');
  assert.equal(searchAll.status, 200);
  const searchTrackIds = searchAll.json.data.tracks.map(tr => tr.id);
  assert.ok(searchTrackIds.includes('trk_loc_star1'), 'should include local search hit');
  assert.ok(searchTrackIds.includes(MOCK_TRACK_ID), 'should include mocksrc search hit');

  const searchScoped = await call('/api/tracks/search?q=Nova&type=artists&source=mocksrc');
  assert.equal(searchScoped.status, 200);
  assert.equal(searchScoped.json.data.artists.length, 1);
  assert.equal(searchScoped.json.data.artists[0].id, MOCK_ARTIST_ID);

  // 3. Detail reads: track, artist (plain view is read-only), album, resolve
  const trackDetail = await call(`/api/tracks/${MOCK_TRACK_ID}`);
  assert.equal(trackDetail.status, 200);
  assert.equal(trackDetail.json.data.id, MOCK_TRACK_ID);
  assert.equal(trackDetail.json.data.source, MOCK_SOURCE);

  const artistDetail = await call(`/api/artists/${MOCK_ARTIST_ID}?visit=1`, {
    extraHeaders: { 'Sec-Fetch-Site': 'same-origin' },
  });
  assert.equal(artistDetail.status, 200);
  assert.equal(artistDetail.json.data.id, MOCK_ARTIST_ID);
  assert.equal(db.sqlite.prepare('SELECT 1 AS found FROM artists WHERE id = ?').get(MOCK_ARTIST_ID), undefined,
    'browsing an unadmitted external artist must not write the catalog');
  assert.equal(db.sqlite.prepare('SELECT 1 AS found FROM tracks WHERE id = ?').get(MOCK_TRACK_ID), undefined,
    'browsing an unadmitted external track must not write the catalog');

  const albumDetail = await call(`/api/albums/${MOCK_ALBUM_ID}`);
  assert.equal(albumDetail.status, 200);
  assert.equal(albumDetail.json.data.tracks.length, 2);

  const resolveRes = await call('/api/tracks/resolve', {
    method: 'POST',
    body: { trackIds: ['trk_loc_star1', MOCK_TRACK_ID] },
  });
  assert.equal(resolveRes.status, 200);
  assert.deepEqual(resolveRes.json.data.tracks.map(tr => tr.id), ['trk_loc_star1', MOCK_TRACK_ID]);

  // 4. Media hotpath: ZERO D1 writes on /media/tracks/:id and cover proxy on /media/covers/mocksrc
  const writeCountBefore = db.queries.filter(q => /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/iu.test(q.sql)).length;
  const mediaRes = await call(`/media/tracks/${MOCK_TRACK_ID}`);
  assert.equal(mediaRes.status, 200);
  assert.equal(mediaRes.response.headers.get('Content-Type'), 'audio/mpeg');
  const writeCountAfter = db.queries.filter(q => /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/iu.test(q.sql)).length;
  assert.equal(writeCountAfter, writeCountBefore, '/media/tracks/:id hotpath must perform ZERO D1 writes');

  const coverProxyRes = await call('/media/covers/mocksrc?id=album1');
  assert.equal(coverProxyRes.status, 200);
  assert.equal(coverProxyRes.response.headers.get('Content-Type'), 'image/png');

  // 5. Explicit admission (10s playback / favorite / playlist pipeline) is
  // independent from the 30-second qualified listening event statistics.
  const playRes = await call('/api/account/play-events', {
    method: 'POST',
    body: {
      events: [{
        eventId: 'evt_mock_1',
        trackId: MOCK_TRACK_ID,
        playedAt: Date.parse('2026-12-22T01:00:00.000Z'),
        mode: 'manual',
        originKind: 'album',
        originId: MOCK_ALBUM_ID,
      }],
    },
  });
  assert.equal(playRes.status, 200);
  assert.deepEqual(playRes.json.data.acceptedEventIds, []);
  assert.deepEqual(playRes.json.data.deferredEventIds, ['evt_mock_1']);
  assert.equal(db.sqlite.prepare('SELECT 1 AS found FROM tracks WHERE id = ?').get(MOCK_TRACK_ID), undefined,
    'play events alone do not admit tracks');

  const admitRes = await call('/api/tracks/admit', { method: 'POST', body: { trackId: MOCK_TRACK_ID } });
  assert.equal(admitRes.status, 200);
  assert.deepEqual(admitRes.json.data, { trackIds: [MOCK_TRACK_ID], admitted: [MOCK_TRACK_ID], alreadyAdmitted: [] });
  const admitAgain = await call('/api/tracks/admit', { method: 'POST', body: { trackId: MOCK_TRACK_ID } });
  assert.equal(admitAgain.status, 200);
  assert.deepEqual(admitAgain.json.data, { trackIds: [MOCK_TRACK_ID], admitted: [], alreadyAdmitted: [MOCK_TRACK_ID] });

  const missingLocal = await call('/api/tracks/admit', { method: 'POST', body: { trackId: 'trk_loc_missing00000' } });
  assert.equal(missingLocal.status, 404);
  assert.equal(missingLocal.json.error, 'TRACK_NOT_FOUND', 'an unknown local ID is not a silent no-op');

  const admittedTrack = db.sqlite.prepare('SELECT id, source, artist_id, album_id, metadata_json, cataloged_at, source_verified_at FROM tracks WHERE id = ?').get(MOCK_TRACK_ID);
  assert.equal(admittedTrack.source, MOCK_SOURCE);
  assert.ok(admittedTrack.cataloged_at, 'track should be cataloged by explicit admission');
  assert.ok(admittedTrack.source_verified_at, 'track should be source-verified');
  assert.equal(admittedTrack.artist_id, MOCK_ARTIST_ID, 'admission should populate artist_id');
  assert.equal(admittedTrack.album_id, MOCK_ALBUM_ID, 'admission should link album_id');
  const admittedMeta = JSON.parse(admittedTrack.metadata_json);
  assert.equal(admittedMeta.providerAlbumId, MOCK_ALBUM_ID);
  assert.equal(admittedMeta.youtubeAlbumId, undefined, 'new writes should use generic providerAlbumId');

  const contributor = db.sqlite.prepare('SELECT artist_id FROM track_contributors WHERE track_id = ?').get(MOCK_TRACK_ID);
  assert.equal(contributor?.artist_id, MOCK_GUEST_ARTIST_ID, 'admission should populate track_contributors for secondary artists');

  const playAfterAdmit = await call('/api/account/play-events', {
    method: 'POST',
    body: {
      events: [{
        eventId: 'evt_mock_1',
        trackId: MOCK_TRACK_ID,
        playedAt: Date.parse('2026-12-22T01:00:00.000Z'),
        mode: 'manual',
        originKind: 'album',
        originId: MOCK_ALBUM_ID,
      }],
    },
  });
  assert.equal(playAfterAdmit.status, 200);
  assert.deepEqual(playAfterAdmit.json.data.acceptedEventIds, ['evt_mock_1']);

  const historyRes = await call('/api/account/history');
  assert.equal(historyRes.status, 200);
  assert.equal(historyRes.json.data.tracks[0].id, MOCK_TRACK_ID);
  assert.equal(historyRes.json.data.tracks[0].source, MOCK_SOURCE);

  // 6. Random tracks includes ready external source (mocksrc)
  const randomRes = await call('/api/tracks/random?limit=10');
  assert.equal(randomRes.status, 200);
  assert.ok(randomRes.json.data.tracks.some(tr => tr.id === MOCK_TRACK_ID));

  // 7. Personal library pinning for mocksrc artist and album; pinning the
  // artist materializes only that one artist metadata row (no songs/albums).
  const pinArtist = await call('/api/account/library', {
    method: 'PUT',
    body: { action: 'add', item: { kind: 'artist', id: MOCK_ARTIST_ID, source: MOCK_SOURCE } },
  });
  assert.equal(pinArtist.status, 200);
  assert.ok(pinArtist.json.data.items.some(item => item.kind === 'artist' && item.id === MOCK_ARTIST_ID));
  const pinnedArtistRow = db.sqlite.prepare('SELECT id, source, cover_ref FROM artists WHERE id = ?').get(MOCK_ARTIST_ID);
  assert.equal(pinnedArtistRow?.source, MOCK_SOURCE);
  assert.equal(pinnedArtistRow?.cover_ref, null, 'explicit pin stores metadata only without cover caching');

  const pinAlbum = await call('/api/account/library', {
    method: 'PUT',
    body: { action: 'add', item: { kind: 'album', id: MOCK_ALBUM_ID, source: MOCK_SOURCE } },
  });
  assert.equal(pinAlbum.status, 200);
  assert.ok(pinAlbum.json.data.items.some(item => item.kind === 'album' && item.id === MOCK_ALBUM_ID));

  // 8. Playback checkpoint resolves mocksrc track (both stored and uncached)
  const cpPut = await call('/api/account/playback-checkpoint', {
    method: 'PUT',
    body: { trackId: MOCK_TRACK_ID, positionSec: 42, queueTrackIds: [MOCK_TRACK_ID, MOCK_TRACK_2_ID], queueIndex: 0 },
  });
  assert.equal(cpPut.status, 200);
  const cpGet = await call('/api/account/playback-checkpoint');
  assert.equal(cpGet.status, 200);
  assert.equal(cpGet.json.data.checkpoint.track.id, MOCK_TRACK_ID);
  assert.deepEqual(cpGet.json.data.checkpoint.queueTracks.map(tr => tr.id), [MOCK_TRACK_ID, MOCK_TRACK_2_ID]);

  // 9. Catalog management: list by source=mocksrc, edit & clear album (anti-resurrection), withdraw
  const adminList = await call('/api/admin/catalog/tracks?source=mocksrc');
  assert.equal(adminList.status, 200);
  assert.equal(adminList.json.data.tracks.length, 1);
  const currentUpdatedAt = adminList.json.data.tracks[0].updatedAt;

  const adminArtists = await call('/api/admin/catalog/artists?source=mocksrc');
  assert.equal(adminArtists.status, 200);
  assert.deepEqual(adminArtists.json.data.artists.map(a => a.id).sort(), [MOCK_GUEST_ARTIST_ID, MOCK_ARTIST_ID].sort());

  // Inject a legacy youtubeAlbumId too to prove edit clears BOTH providerAlbumId and youtubeAlbumId
  db.sqlite.prepare("UPDATE tracks SET metadata_json = json_set(metadata_json, '$.youtubeAlbumId', ?) WHERE id = ?")
    .run(MOCK_ALBUM_ID, MOCK_TRACK_ID);

  const editRes = await call(`/api/admin/catalog/tracks/${MOCK_TRACK_ID}`, {
    method: 'PUT',
    body: { expectedUpdatedAt: currentUpdatedAt, title: 'Starlight Edited', albumId: null },
  });
  assert.equal(editRes.status, 200);
  assert.equal(editRes.json.data.title, 'Starlight Edited');
  assert.equal(editRes.json.data.albumId, null, 'cleared album must not be resurrected by admission trigger');
  const editedMeta = JSON.parse(db.sqlite.prepare('SELECT metadata_json FROM tracks WHERE id = ?').get(MOCK_TRACK_ID).metadata_json);
  assert.equal(editedMeta.providerAlbumId, undefined);
  assert.equal(editedMeta.youtubeAlbumId, undefined);

  const withdrawRes = await call(`/api/admin/catalog/tracks/${MOCK_TRACK_ID}`, {
    method: 'DELETE',
    body: { expectedUpdatedAt: editRes.json.data.updatedAt, confirmDelete: true },
  });
  assert.equal(withdrawRes.status, 200);
  assert.equal(withdrawRes.json.data.removed, true);
  const withdrawnRow = db.sqlite.prepare('SELECT title, cataloged_at, album_id FROM tracks WHERE id = ?').get(MOCK_TRACK_ID);
  assert.equal(withdrawnRow.title, 'Starlight Echo');
  assert.equal(withdrawnRow.cataloged_at, null);
  assert.equal(withdrawnRow.album_id, MOCK_ALBUM_ID);

  // 10. Native lyric candidates & workbench for mocksrc (including cold track MOCK_TRACK_2_ID)
  const lyricSources = await call(`/api/lyrics/sources?trackId=${MOCK_TRACK_2_ID}`);
  assert.equal(lyricSources.status, 200);
  assert.ok(lyricSources.json.data.sources.includes(MOCK_SOURCE));
  assert.ok(lyricSources.json.data.details.some(d => d.id === MOCK_SOURCE && d.name === 'Mock Music'));

  const lyricCandidates = await call(`/api/tracks/${MOCK_TRACK_2_ID}/lyrics/candidates?source=${MOCK_SOURCE}`);
  assert.equal(lyricCandidates.status, 200);
  assert.equal(lyricCandidates.json.data.candidates.length, 1);
  assert.equal(lyricCandidates.json.data.candidates[0].source, MOCK_SOURCE);
  assert.equal(lyricCandidates.json.data.candidates[0].providerLyricId, MOCK_TRACK_2_ID);

  const inspectRes = await call(`/api/tracks/${MOCK_TRACK_2_ID}/lyrics/candidates/inspect`, {
    method: 'POST',
    body: { candidates: [{ source: MOCK_SOURCE, providerLyricId: MOCK_TRACK_2_ID }] },
  });
  assert.equal(inspectRes.status, 200);
  assert.equal(mockProvider.getNativeLyricLoaderCalls(), 1, 'inspect should dynamically invoke mocksrc prepareTrackLyrics loader');

  // Verify shared/lyricSources.js dynamic label + native kugou label
  assert.equal(lyricSourceLabel('mocksrc', { mocksrc: 'Mock Music' }), 'Mock Music');
  assert.equal(lyricSourceLabel('kugou'), '酷狗音乐');
  assert.equal(lyricSourceLabel('youtube'), 'YouTube Music');
});
