import assert from 'node:assert/strict';
import test from 'node:test';
import { setupTwoAccounts } from '../../../tooling/verify/fresh-api-fixture.mjs';
import { searchCatalog } from './catalogSearch.js';

async function seedArchivedTracks(db, count, { source = 'mocksrc', title = 'Starlight' } = {}) {
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT INTO tracks (
       id, source, source_id, media_type, title, title_norm, artist_display, album_display,
       availability, created_at, updated_at, cataloged_at, source_verified_at, metadata_json
     ) VALUES (?, ?, ?, 'audio', ?, ?, 'Singer', '', 'available', ?, ?, ?, ?, '{}')`,
  );
  for (let i = 0; i < count; i += 1) {
    const suffix = `${source}${i}`;
    await stmt.bind(
      `trk_${source}_${suffix}`, source, suffix, `${title} ${i}`, title.toLowerCase(),
      now, now, now, now,
    ).run();
  }
}

function createFakeRegistry() {
  const calls = [];
  return {
    calls,
    async searchAll(ctx, opts) {
      calls.push(opts);
      const tracks = Array.from({ length: opts.limit }, (_, i) => ({
        id: `trk_mocksrc_live${calls.length}_${i}`,
        source: 'mocksrc',
        sourceId: `live${calls.length}_${i}`,
        title: `Live ${i}`,
        availability: { status: 'available', reason: null },
      }));
      return { tracks, artists: [], albums: [], nextCursor: null, sourceWarnings: [] };
    },
  };
}

test('single-source search fills the whole page: stored matches leave the remaining quota to that source', async (t) => {
  const { db } = await setupTwoAccounts(t);
  await seedArchivedTracks(db, 3);
  const registry = createFakeRegistry();
  const { data } = await searchCatalog({ db }, registry, {
    query: 'Starlight', type: 'tracks', source: 'mocksrc', limit: 20,
  });
  assert.equal(registry.calls.length, 1);
  assert.equal(registry.calls[0].limit, 17);
  assert.equal(data.tracks.length, 20);
  assert.equal(data.tracks.slice(0, 3).every(track => track.source === 'mocksrc'), true);
});

test('single-source search with no stored match still requests the full online page quota', async (t) => {
  const { db } = await setupTwoAccounts(t);
  const registry = createFakeRegistry();
  const { data } = await searchCatalog({ db }, registry, {
    query: 'Nomatch', type: 'tracks', source: 'mocksrc', limit: 20,
  });
  assert.equal(registry.calls[0].limit, 20);
  assert.equal(data.tracks.length, 20);
});

test('all-source search caps stored matches to a fair quarter-page share and gives the rest to online sources', async (t) => {
  const { db } = await setupTwoAccounts(t);
  await seedArchivedTracks(db, 9);
  const registry = createFakeRegistry();
  const { data } = await searchCatalog({ db }, registry, {
    query: 'Starlight', type: 'tracks', source: 'all', limit: 20,
  });
  assert.equal(registry.calls[0].source, null);
  assert.equal(registry.calls[0].limit, 15);
  assert.equal(data.tracks.length, 20);
  assert.equal(data.tracks.slice(0, 5).length, 5, 'D1 snapshot does not hard-slice half the page');
});

test('single-source search keeps the online quota even when stored matches exceed the page size', async (t) => {
  const { db } = await setupTwoAccounts(t);
  await seedArchivedTracks(db, 30);
  const registry = createFakeRegistry();
  const { data } = await searchCatalog({ db }, registry, {
    query: 'Starlight', type: 'tracks', source: 'mocksrc', limit: 20,
  });
  assert.equal(registry.calls.length, 1);
  assert.equal(registry.calls[0].limit, 15);
  assert.equal(data.tracks.length, 20);
  assert.equal(data.tracks.some(track => track.id.startsWith('trk_mocksrc_live')), true,
    'online source must still receive its slice');
});

test('under-filled stored results return the unused page quota to live providers', async (t) => {
  const { db } = await setupTwoAccounts(t);
  await seedArchivedTracks(db, 1);
  const registry = createFakeRegistry();
  const { data } = await searchCatalog({ db }, registry, {
    query: 'Starlight', type: 'tracks', limit: 20,
  });
  assert.equal(registry.calls[0].limit, 19);
  assert.equal(data.tracks.length, 20);
});

test('all-source search refills the page from stored rows when live providers under-deliver', async (t) => {
  const { db } = await setupTwoAccounts(t);
  await seedArchivedTracks(db, 20);
  const calls = [];
  const registry = {
    async searchAll(ctx, opts) {
      calls.push(opts);
      return {
        tracks: [{
          id: `trk_mocksrc_live_${calls.length}`,
          source: 'mocksrc',
          sourceId: `live_${calls.length}`,
          title: 'Live',
          availability: { status: 'available', reason: null },
        }],
        artists: [], albums: [], nextCursor: null, sourceWarnings: [],
      };
    },
  };
  const { data } = await searchCatalog({ db }, registry, {
    query: 'Starlight', type: 'tracks', limit: 20,
  });
  assert.equal(calls[0].limit, 15);
  assert.equal(data.tracks.length, 20);
  assert.equal(data.tracks.filter(track => track.id.startsWith('trk_mocksrc_live_')).length, 1);
});
