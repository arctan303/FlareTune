import test from 'node:test';
import assert from 'node:assert/strict';
import { freshApi } from '../verify/fresh-api-fixture.mjs';
import { repairSplitArtists } from './repair-split-artists.mjs';

test('repairSplitArtists dry-run previews without mutating, and apply repairs dirty artists, orphans and references atomically', async (t) => {
  const { db } = await freshApi(t);
  const sqlite = db.sqlite;
  const now = '2026-01-01T00:00:00.000Z';

  // Seed:
  // 1. Clean artist "周杰伦"
  // 2. Dirty compound artists: "周杰伦, 费玉清", "A&B", "Taylor Swift (feat. Ice Spice)"
  // 3. Clean middle-dot artist "迈克尔·杰克逊" & whitelisted "AC/DC" (must NOT be touched)
  // 4. Orphan duet track (artist_id IS NULL, artist_display = "周杰伦 / 温岚")
  // 5. Album owned by dirty artist "周杰伦, 费玉清"
  // 6. Personal library pin referencing dirty artist "周杰伦, 费玉清"
  // 7. catalog.artistLinks referencing dirty artist "A&B"
  // 8. catalog_aliases & local_artist_defaults referencing dirty artist
  sqlite.exec(`
    INSERT INTO accounts (account_id, username, display_name, role, status, created_at, updated_at)
    VALUES ('acc_test', 'tester', 'Tester', 'member', 'active', '${now}', '${now}');

    INSERT INTO artists (id, source, source_id, name, name_norm, created_at, updated_at) VALUES
      ('art_loc_jay', 'local', '周杰伦', '周杰伦', '周杰伦', '${now}', '${now}'),
      ('art_loc_dirty_duet', 'local', '周杰伦, 费玉清', '周杰伦, 费玉清', '周杰伦, 费玉清', '${now}', '${now}'),
      ('art_loc_dirty_amp', 'local', 'a&b', 'A&B', 'a&b', '${now}', '${now}'),
      ('art_loc_dirty_feat', 'local', 'taylor swift (feat. ice spice)', 'Taylor Swift (feat. Ice Spice)', 'taylor swift (feat. ice spice)', '${now}', '${now}'),
      ('art_loc_mj', 'local', '迈克尔·杰克逊', '迈克尔·杰克逊', '迈克尔·杰克逊', '${now}', '${now}'),
      ('art_loc_acdc', 'local', 'ac/dc', 'AC/DC', 'ac/dc', '${now}', '${now}'),
      ('art_youtube_UC123', 'youtube', 'UC123', 'YouTube Channel', 'youtube channel', '${now}', '${now}');

    INSERT INTO albums (id, source, source_id, title, title_norm, artist_display, artist_id, created_at, updated_at) VALUES
      ('alb_loc_1', 'local', 'release:1', '依然范特西', '依然范特西', '周杰伦, 费玉清', 'art_loc_dirty_duet', '${now}', '${now}');

    INSERT INTO tracks (id, source, source_id, title, title_norm, artist_display, artist_id, album_id, created_at, updated_at) VALUES
      ('trk_loc_1', 'local', 'trk_loc_1', '千里之外', '千里之外', '周杰伦, 费玉清', 'art_loc_dirty_duet', 'alb_loc_1', '${now}', '${now}'),
      ('trk_loc_2', 'local', 'trk_loc_2', 'Collab AB', 'collab ab', 'A&B', 'art_loc_dirty_amp', NULL, '${now}', '${now}'),
      ('trk_loc_3', 'local', 'trk_loc_3', 'Karma', 'karma', 'Taylor Swift (feat. Ice Spice)', 'art_loc_dirty_feat', NULL, '${now}', '${now}'),
      ('trk_loc_orphan', 'local', 'trk_loc_orphan', '屋顶', '屋顶', '周杰伦 / 温岚', NULL, NULL, '${now}', '${now}'),
      ('trk_loc_mj', 'local', 'trk_loc_mj', 'Beat It', 'beat it', '迈克尔·杰克逊', 'art_loc_mj', NULL, '${now}', '${now}'),
      ('trk_loc_acdc', 'local', 'trk_loc_acdc', 'TNT', 'tnt', 'AC/DC', 'art_loc_acdc', NULL, '${now}', '${now}');

    INSERT INTO member_library_refs (account_id, ref_type, ref_id, sort_order, metadata_json, created_at) VALUES
      ('acc_test', 'layout', 'personal', 1, '[{"kind":"artist","source":"local","id":"art_loc_dirty_duet","title":"周杰伦, 费玉清"}]', '${now}');

    INSERT INTO instance_settings (key, value_json, revision, updated_at, updated_by) VALUES
      ('catalog.artistLinks', '{"art_youtube_UC123":"art_loc_dirty_duet","art_loc_dirty_amp":"art_loc_jay"}', 1, '${now}', 'acc_test');

    INSERT INTO catalog_aliases (kind, entity_id, name, normalized) VALUES
      ('artist', 'art_loc_dirty_duet', '周费', '周费');

    INSERT INTO local_artist_defaults (name_norm, artist_id) VALUES
      ('周杰伦, 费玉清', 'art_loc_dirty_duet');
  `);

  const revBefore = sqlite.prepare('SELECT revision FROM catalog_sync WHERE id = 1').get().revision;

  // 1. Dry-run must not mutate anything
  const preview = repairSplitArtists(sqlite, { apply: false });
  assert.equal(preview.mode, 'dry-run');
  assert.equal(preview.dirtyArtistsFound, 3);
  assert.equal(preview.trackUpdates.length, 4);
  assert.equal(preview.albumUpdates.length, 1);
  assert.equal(preview.libraryUpdatesCount, 1);
  assert.equal(preview.artistLinksUpdated, true);
  assert.equal(preview.deletedDirtyArtistIds.length, 3);
  assert.equal(sqlite.prepare('SELECT revision FROM catalog_sync WHERE id = 1').get().revision, revBefore);
  assert.ok(sqlite.prepare("SELECT id FROM artists WHERE id = 'art_loc_dirty_duet'").get());

  // 2. Apply repairs atomically
  const applied = repairSplitArtists(sqlite, { apply: true, now: '2026-01-02T00:00:00.000Z' });
  assert.equal(applied.mode, 'apply');
  assert.equal(applied.deletedDirtyArtistIds.length, 3);
  assert.equal(applied.skippedDirtyArtistIds.length, 0);
  assert.ok(applied.catalogSyncRevisionAfter > revBefore);

  // Dirty artists are deleted; clean MJ and AC/DC remain untouched
  assert.equal(sqlite.prepare("SELECT id FROM artists WHERE id = 'art_loc_dirty_duet'").get(), undefined);
  assert.equal(sqlite.prepare("SELECT id FROM artists WHERE id = 'art_loc_dirty_amp'").get(), undefined);
  assert.equal(sqlite.prepare("SELECT id FROM artists WHERE id = 'art_loc_dirty_feat'").get(), undefined);
  assert.ok(sqlite.prepare("SELECT id FROM artists WHERE id = 'art_loc_mj'").get());
  assert.ok(sqlite.prepare("SELECT id FROM artists WHERE id = 'art_loc_acdc'").get());

  // 千里之外 -> primary = art_loc_jay (existing 周杰伦), contributor = 费玉清
  const trk1 = sqlite.prepare("SELECT artist_id FROM tracks WHERE id = 'trk_loc_1'").get();
  assert.equal(trk1.artist_id, 'art_loc_jay');
  const trk1Contribs = sqlite
    .prepare("SELECT a.name FROM track_contributors c JOIN artists a ON a.id = c.artist_id WHERE c.track_id = 'trk_loc_1' ORDER BY c.position")
    .all()
    .map((r) => r.name);
  assert.deepEqual(trk1Contribs, ['费玉清']);

  // Orphan 屋顶 -> primary = art_loc_jay, contributor = 温岚
  const orphan = sqlite.prepare("SELECT artist_id FROM tracks WHERE id = 'trk_loc_orphan'").get();
  assert.equal(orphan.artist_id, 'art_loc_jay');
  const orphanContribs = sqlite
    .prepare("SELECT a.name FROM track_contributors c JOIN artists a ON a.id = c.artist_id WHERE c.track_id = 'trk_loc_orphan' ORDER BY c.position")
    .all()
    .map((r) => r.name);
  assert.deepEqual(orphanContribs, ['温岚']);

  // Album migrated to art_loc_jay
  const album = sqlite.prepare("SELECT artist_id, artist_display FROM albums WHERE id = 'alb_loc_1'").get();
  assert.equal(album.artist_id, 'art_loc_jay');
  assert.equal(album.artist_display, '周杰伦');

  // Personal library pin migrated to art_loc_jay
  const layout = JSON.parse(
    sqlite
      .prepare("SELECT metadata_json FROM member_library_refs WHERE account_id = 'acc_test' AND ref_type = 'layout'")
      .get().metadata_json,
  );
  assert.deepEqual(layout, [{ kind: 'artist', source: 'local', id: 'art_loc_jay', title: '周杰伦' }]);

  // catalog.artistLinks remapped art_youtube_UC123 -> art_loc_jay and dropped dirty key
  const links = JSON.parse(
    sqlite.prepare("SELECT value_json FROM instance_settings WHERE key = 'catalog.artistLinks'").get().value_json,
  );
  assert.deepEqual(links, { art_youtube_UC123: 'art_loc_jay' });

  // Aliases and defaults for dirty artists cleaned
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM catalog_aliases WHERE entity_id = 'art_loc_dirty_duet'").get().n, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM local_artist_defaults WHERE artist_id = 'art_loc_dirty_duet'").get().n, 0);
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);

  // 3. Second run is completely idempotent
  const second = repairSplitArtists(sqlite, { apply: true });
  assert.equal(second.dirtyArtistsFound, 0);
  assert.equal(second.trackUpdates.length, 0);
  assert.equal(second.albumUpdates.length, 0);
});
