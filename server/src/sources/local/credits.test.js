import test from 'node:test';
import assert from 'node:assert/strict';
import { freshApi } from '../../../../tooling/verify/fresh-api-fixture.mjs';
import { LocalSourceProvider } from './index.js';

test('resolveCatalogCredits splits multi-artist free-text into independent artists and track_contributors', async (t) => {
  const { db, member } = await freshApi(t);
  const local = new LocalSourceProvider();

  const cases = [
    { title: '千里之外', artist: '周杰伦, 费玉清', expected: ['周杰伦', '费玉清'] },
    { title: '屋顶', artist: '周杰伦&温岚', expected: ['周杰伦', '温岚'] },
    { title: '珊瑚海', artist: '周杰伦 (feat. 梁心颐)', expected: ['周杰伦', '梁心颐'] },
    { title: '灰色と青', artist: '米津玄師×菅田将暉', expected: ['米津玄師', '菅田将暉'] },
    { title: 'Bad Blood', artist: 'Taylor Swift feat. Kendrick Lamar', expected: ['Taylor Swift', 'Kendrick Lamar'] },
    { title: '大鱼合唱', artist: '周深 / 毛不易', expected: ['周深', '毛不易'] },
  ];

  for (const item of cases) {
    const { track } = await local.createTrackIdempotent({ db }, { title: item.title, artist: item.artist });
    assert.ok(track.artistId, `${item.title} should have a primary artistId`);

    const contribs = db.sqlite
      .prepare('SELECT artist_id FROM track_contributors WHERE track_id = ? ORDER BY position')
      .all(track.id)
      .map((row) => row.artist_id);
    assert.equal(contribs.length, item.expected.length - 1, `${item.title} contributor count`);

    const allIds = [track.artistId, ...contribs];
    const names = allIds.map(
      (id) => db.sqlite.prepare('SELECT name FROM artists WHERE id = ?').get(id).name,
    );
    assert.deepEqual(names, item.expected, `${item.title} split artist names`);

    // Both primary and secondary artist pages must list the duet track
    for (const id of allIds) {
      const page = await member(`artists/${id}`);
      assert.equal(
        page.tracks.some((entry) => entry.id === track.id),
        true,
        `${item.title} should appear on artist ${id}`,
      );
    }
  }

  // No dirty compound artist row should have been created
  const artistNames = db.sqlite
    .prepare("SELECT name FROM artists WHERE source = 'local'")
    .all()
    .map((row) => row.name);
  assert.equal(artistNames.includes('周杰伦, 费玉清'), false);
  assert.equal(artistNames.includes('周杰伦&温岚'), false);
  assert.equal(artistNames.includes('周杰伦 (feat. 梁心颐)'), false);
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('resolveCatalogCredits respects DB exact matches, aliases, whitelisted bands, and middle-dot names', async (t) => {
  const { db, admin } = await freshApi(t);
  const local = new LocalSourceProvider();

  // Admin explicitly creates a custom band containing '&' and an alias containing ','
  const customBand = await admin('admin/catalog/artists', 'POST', { name: 'Alpha & Beta', aliases: ['One, Two'] }, 201);

  const byExact = (await local.createTrackIdempotent({ db }, { title: 'Exact', artist: 'Alpha & Beta' })).track;
  assert.equal(byExact.artistId, customBand.id);
  assert.equal(
    db.sqlite.prepare('SELECT COUNT(*) AS n FROM track_contributors WHERE track_id = ?').get(byExact.id).n,
    0,
  );

  const byAlias = (await local.createTrackIdempotent({ db }, { title: 'Alias', artist: 'One, Two' })).track;
  assert.equal(byAlias.artistId, customBand.id);

  // Whitelisted band & middle-dot transliterated name remain single artists
  const acdc = (await local.createTrackIdempotent({ db }, { title: 'Back in Black', artist: 'AC/DC' })).track;
  assert.equal(db.sqlite.prepare('SELECT name FROM artists WHERE id = ?').get(acdc.artistId).name, 'AC/DC');
  assert.equal(
    db.sqlite.prepare('SELECT COUNT(*) AS n FROM track_contributors WHERE track_id = ?').get(acdc.id).n,
    0,
  );

  const mj = (await local.createTrackIdempotent({ db }, { title: 'Billie Jean', artist: '迈克尔·杰克逊' })).track;
  assert.equal(db.sqlite.prepare('SELECT name FROM artists WHERE id = ?').get(mj.artistId).name, '迈克尔·杰克逊');
  assert.equal(
    db.sqlite.prepare('SELECT COUNT(*) AS n FROM track_contributors WHERE track_id = ?').get(mj.id).n,
    0,
  );
});

test('album tags fall back to the primary artist and reuse one matching local album', async (t) => {
  const { db, admin } = await freshApi(t);
  const local = new LocalSourceProvider();

  // A whitespace-only album artist tag falls back to the primary performer.
  const fallback = (await local.createTrackIdempotent({ db },
    { title: 'Fallback', artist: '周杰伦', album: '范特西', albumArtist: '   ', year: 2001 })).track;
  const album = db.sqlite.prepare('SELECT artist_id, artist_display, year FROM albums WHERE id = ?')
    .get(fallback.albumId);
  assert.equal(album.artist_id, fallback.artistId);
  assert.equal(album.artist_display, '周杰伦');
  assert.equal(album.year, 2001);

  // A single pre-existing manual album is reused instead of split in two.
  const manual = await admin('admin/catalog/albums', 'POST', { title: '七里香', artistId: fallback.artistId }, 201);
  const reused = (await local.createTrackIdempotent({ db },
    { title: 'Reused', artist: '周杰伦', album: '七里香' })).track;
  assert.equal(reused.albumId, manual.id);
  assert.equal(db.sqlite.prepare(`SELECT COUNT(*) AS n FROM albums WHERE source = 'local'
    AND title_norm = (SELECT title_norm FROM albums WHERE id = ?)`).get(manual.id).n, 1);

  // With two same-named local albums under one artist, the deterministic
  // identity still applies instead of silently picking either manual entry.
  await admin('admin/catalog/albums', 'POST', { title: '七里香', artistId: fallback.artistId }, 201);
  const ambiguous = (await local.createTrackIdempotent({ db },
    { title: 'Ambiguous', artist: '周杰伦', album: '七里香' })).track;
  assert.notEqual(ambiguous.albumId, manual.id);
  assert.match(ambiguous.albumId, /^alb_loc_/);
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});
