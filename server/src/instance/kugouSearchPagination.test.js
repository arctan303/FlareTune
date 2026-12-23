import assert from 'node:assert/strict';
import test from 'node:test';
import { setupTwoAccounts } from '../../../tooling/verify/fresh-api-fixture.mjs';
import { startKugouQrLogin, pollKugouQrLogin } from '../sources/kugou/admin.js';
import { createKugouSource } from '../sources/kugou/index.js';
import { SourceRegistry } from '../sources/registry.js';
import { createLocalSourceProvider } from '../sources/local/index.js';
import { searchCatalog } from './catalogSearch.js';

const TEST_SECRET = 'kugou-search-pagination-secret-at-least-32-bytes-long';

test('searchCatalog follows KuGou offset cursors without gaps or duplicates as page limits change', async (t) => {
  const { db, env, alice } = await setupTwoAccounts(t);
  env.SETUP_SECRET = TEST_SECRET;
  const total = 60;
  const pagesRequested = [];
  const makeSong = (index) => ({
    album_audio_id: 100 + index,
    SongName: `Paging ${index}`,
    Singers: [{ id: 900 + index, name: 'Paging Artist' }],
    AlbumID: 7000 + index,
    AlbumName: 'Paging Album',
    Duration: 180,
    FileHash: String(index % 10).repeat(32),
    Privilege: 8,
    PayType: 0,
  });
  const mockFetch = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname.includes('/risk/v3/r_register_dev')) return Response.json({ status: 1, data: { dfid: 'df-page' } });
    if (parsed.pathname.includes('/v2/qrcode')) return Response.json({ status: 1, data: { qrcode: 'qr-page' } });
    if (parsed.pathname.includes('/v2/get_userinfo_qrcode')) {
      return Response.json({ status: 1, data: { status: 4, userid: 77, token: 'tok-page', nickname: 'P', vip_type: 6 } });
    }
    if (parsed.pathname === '/v2/search/song') {
      const page = Number(parsed.searchParams.get('page') || 1);
      const pagesize = Number(parsed.searchParams.get('pagesize') || 20);
      pagesRequested.push([page, pagesize]);
      const start = (page - 1) * pagesize;
      const lists = Array.from({ length: Math.max(0, Math.min(pagesize, total - start)) }, (_, i) => makeSong(start + i));
      return Response.json({ status: 1, errcode: 0, data: { total, lists } });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
  const ctx = { db, env, accountId: alice.accountId, services: { kugouFetch: mockFetch } };
  await startKugouQrLogin(ctx);
  await pollKugouQrLogin(ctx, { key: 'qr-page' });
  const provider = createKugouSource({ fetcher: mockFetch });
  const registry = new SourceRegistry().register(createLocalSourceProvider()).register(provider);

  const collected = [];
  let cursor = null;
  for (const limit of [17, 9, 30, 10]) {
    const { data } = await searchCatalog(ctx, registry, {
      query: 'Paging', type: 'tracks', source: 'kugou', limit, cursor,
    });
    collected.push(...data.tracks);
    cursor = data.nextCursor;
    if (cursor === null) break;
  }
  assert.deepEqual(collected.map(track => track.id), Array.from({ length: total }, (_, i) => `trk_kugou_${100 + i}`));
  assert.equal(new Set(collected.map(track => track.id)).size, total);
  assert.equal(cursor, null);
  assert.ok(pagesRequested.length > 0);
  for (const [, pagesize] of pagesRequested) assert.equal(pagesize, 50, 'upstream page size stays locked');
  // Offset 26..56 must have crossed the 50-item upstream page boundary.
  assert.ok(pagesRequested.some(([page]) => page === 2));
});
