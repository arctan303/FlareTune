import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { buildTrackSearchFields, normalizeSearchText } from '../../server/src/sources/normalize.js';
import { parseArtistNames } from '../../server/src/utils/artistParser.js';

function localArtistIdForNorm(norm) {
  const hash = createHash('sha256').update(`local:artist:${norm}`).digest('hex').slice(0, 24);
  return `art_loc_${hash}`;
}

function dedupeIds(ids, limit = 32) {
  const seen = new Set();
  const result = [];
  for (const id of ids) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    if (result.length >= limit) break;
  }
  return result;
}

/**
 * Inspect and optionally repair dirty compound local artists and orphan duet tracks
 * in a FlareTune SQLite/D1 database.
 *
 * Defaults to dry-run (`apply: false`). Pass `apply: true` to execute writes inside
 * a single atomic transaction.
 *
 * @param {import('node:sqlite').DatabaseSync} sqlite
 * @param {{ apply?: boolean, now?: string }} [options]
 */
export function repairSplitArtists(sqlite, { apply = false, now = new Date().toISOString() } = {}) {
  const localArtists = sqlite.prepare(`
    SELECT id, source_id, name, name_norm, cover_ref, metadata_json
    FROM artists
    WHERE source = 'local'
    ORDER BY id ASC
  `).all();

  const dirtyArtists = new Map();
  const cleanByNorm = new Map();

  for (const row of localArtists) {
    const parts = parseArtistNames(row.name);
    if (parts.length >= 2) {
      dirtyArtists.set(row.id, { ...row, parts });
    } else {
      const norm = row.name_norm || normalizeSearchText(row.name);
      if (!cleanByNorm.has(norm)) cleanByNorm.set(norm, []);
      cleanByNorm.get(norm).push({ id: row.id, name: row.name, norm });
    }
  }

  const defaultRows = sqlite.prepare('SELECT name_norm, artist_id FROM local_artist_defaults').all();
  const defaultsByNorm = new Map(defaultRows.map((row) => [row.name_norm, row.artist_id]));

  const plannedNewArtists = new Map();
  const cleanArtistNames = new Map(localArtists.filter((a) => !dirtyArtists.has(a.id)).map((a) => [a.id, a.name]));

  function resolveCleanArtist(name) {
    const fields = buildTrackSearchFields({ title: name });
    const norm = fields.title_norm;
    if (!norm) return null;

    const existing = cleanByNorm.get(norm) ?? [];
    if (existing.length === 1) return existing[0];
    if (existing.length > 1) {
      const defaultId = defaultsByNorm.get(norm);
      const preferred = existing.find((item) => item.id === defaultId);
      if (preferred) return preferred;
      return null;
    }

    if (plannedNewArtists.has(norm)) return plannedNewArtists.get(norm);

    const id = localArtistIdForNorm(norm);
    const created = {
      id,
      name,
      norm,
      romanized_norm: fields.romanized_norm,
      search_grams: fields.search_grams,
    };
    plannedNewArtists.set(norm, created);
    cleanArtistNames.set(id, name);
    return created;
  }

  // Pre-resolve every dirty artist's split parts so we know its primary replacement ID.
  const dirtyArtistPlan = [];
  const dirtyPrimaryMap = new Map();
  for (const dirty of dirtyArtists.values()) {
    const resolvedParts = [];
    for (const part of dirty.parts.slice(0, 32)) {
      const target = resolveCleanArtist(part);
      if (target) resolvedParts.push(target);
    }
    const targetIds = dedupeIds(resolvedParts.map((item) => item.id));
    if (targetIds.length) {
      dirtyPrimaryMap.set(dirty.id, {
        id: targetIds[0],
        name: cleanArtistNames.get(targetIds[0]) ?? dirty.parts[0],
        allIds: targetIds,
      });
    }
    dirtyArtistPlan.push({
      id: dirty.id,
      name: dirty.name,
      splitNames: dirty.parts,
      targetArtistIds: targetIds,
    });
  }

  // Gather tracks referencing any dirty artist (via artist_id or track_contributors)
  // plus local orphan tracks (artist_id IS NULL AND artist_display <> '').
  const contributorRows = sqlite.prepare(`
    SELECT track_id, position, artist_id
    FROM track_contributors
    ORDER BY track_id ASC, position ASC
  `).all();
  const contributorsByTrack = new Map();
  for (const row of contributorRows) {
    if (!contributorsByTrack.has(row.track_id)) contributorsByTrack.set(row.track_id, []);
    contributorsByTrack.get(row.track_id).push(row.artist_id);
  }

  const localTracks = sqlite.prepare(`
    SELECT id, title, artist_id, artist_display
    FROM tracks
    WHERE source = 'local' AND availability <> 'deleted'
    ORDER BY id ASC
  `).all();

  const trackUpdates = [];
  for (const track of localTracks) {
    const existingContributors = contributorsByTrack.get(track.id) ?? [];
    const referencesDirty =
      (track.artist_id && dirtyArtists.has(track.artist_id)) ||
      existingContributors.some((id) => dirtyArtists.has(id));
    const isOrphan = track.artist_id === null && Boolean(track.artist_display?.trim());

    if (!referencesDirty && !isOrphan) continue;

    let nextIds = [];
    if (referencesDirty) {
      const currentOrdered = dedupeIds([track.artist_id, ...existingContributors]);
      for (const id of currentOrdered) {
        if (dirtyArtists.has(id)) {
          const replacement = dirtyPrimaryMap.get(id);
          if (replacement) nextIds.push(...replacement.allIds);
        } else {
          nextIds.push(id);
        }
      }
      nextIds = dedupeIds(nextIds);
    } else if (isOrphan) {
      const names = parseArtistNames(track.artist_display);
      const resolved = [];
      for (const name of names.slice(0, 32)) {
        const target = resolveCleanArtist(name);
        if (target) resolved.push(target.id);
      }
      nextIds = dedupeIds(resolved);
    }

    if (!nextIds.length) continue;
    const nextPrimaryId = nextIds[0];
    const nextContributorIds = nextIds.slice(1);
    const samePrimary = track.artist_id === nextPrimaryId;
    const sameContributors =
      existingContributors.length === nextContributorIds.length &&
      existingContributors.every((id, index) => id === nextContributorIds[index]);
    if (samePrimary && sameContributors) continue;

    trackUpdates.push({
      trackId: track.id,
      title: track.title,
      artistDisplay: track.artist_display,
      reason: referencesDirty ? 'dirty_artist' : 'orphan_track',
      previousArtistId: track.artist_id,
      previousContributors: existingContributors,
      nextArtistId: nextPrimaryId,
      nextContributors: nextContributorIds,
    });
  }

  // Plan album artist migrations
  const localAlbums = sqlite.prepare(`
    SELECT id, title, artist_id, artist_display
    FROM albums
    WHERE source = 'local' AND artist_id IS NOT NULL
    ORDER BY id ASC
  `).all();
  const albumUpdates = [];
  for (const album of localAlbums) {
    if (!dirtyArtists.has(album.artist_id)) continue;
    const replacement = dirtyPrimaryMap.get(album.artist_id);
    if (!replacement) continue;
    albumUpdates.push({
      albumId: album.id,
      title: album.title,
      previousArtistId: album.artist_id,
      nextArtistId: replacement.id,
      nextArtistDisplay: replacement.name,
    });
  }

  // Plan member_library_refs migrations (pinned artists in personal library layouts)
  const libraryRows = sqlite.prepare(`
    SELECT account_id, ref_type, ref_id, sort_order, metadata_json
    FROM member_library_refs
    WHERE ref_type = 'layout' AND ref_id = 'personal'
  `).all();
  const libraryUpdates = [];
  for (const row of libraryRows) {
    let items;
    try {
      items = JSON.parse(row.metadata_json);
    } catch {
      continue;
    }
    if (!Array.isArray(items)) continue;
    let changed = false;
    const seenKeys = new Set();
    const nextItems = [];
    for (const item of items) {
      let current = item;
      if (item?.kind === 'artist' && dirtyArtists.has(item.id)) {
        const replacement = dirtyPrimaryMap.get(item.id);
        if (replacement) {
          current = { ...item, id: replacement.id, title: replacement.name };
          changed = true;
        }
      }
      const dedupeKey = `${current?.kind ?? ''}:${current?.id ?? ''}`;
      if (seenKeys.has(dedupeKey)) {
        changed = true;
        continue;
      }
      seenKeys.add(dedupeKey);
      nextItems.push(current);
    }
    if (changed) {
      libraryUpdates.push({
        accountId: row.account_id,
        nextMetadataJson: JSON.stringify(nextItems),
      });
    }
  }

  // Plan instance_settings (catalog.artistLinks) migrations
  const linksRow = sqlite
    .prepare("SELECT value_json, revision FROM instance_settings WHERE key = 'catalog.artistLinks'")
    .get();
  let artistLinksUpdate = null;
  if (linksRow?.value_json) {
    try {
      const currentLinks = JSON.parse(linksRow.value_json);
      if (currentLinks && typeof currentLinks === 'object' && !Array.isArray(currentLinks)) {
        const nextLinks = {};
        let changed = false;
        for (const [aliasId, canonicalId] of Object.entries(currentLinks)) {
          if (dirtyArtists.has(aliasId)) {
            changed = true;
            continue;
          }
          const targetCanonical = dirtyArtists.has(canonicalId)
            ? dirtyPrimaryMap.get(canonicalId)?.id ?? null
            : canonicalId;
          if (!targetCanonical || targetCanonical === aliasId) {
            changed = true;
            continue;
          }
          if (targetCanonical !== canonicalId) changed = true;
          nextLinks[aliasId] = targetCanonical;
        }
        if (changed) {
          artistLinksUpdate = {
            previousRevision: linksRow.revision,
            nextValueJson: JSON.stringify(nextLinks),
          };
        }
      }
    } catch {
      // Ignore malformed settings JSON.
    }
  }

  // Count catalog_aliases and local_artist_defaults pointing to dirty artists
  const dirtyIds = [...dirtyArtists.keys()];
  const dirtyAliasesCount = dirtyIds.length
    ? sqlite.prepare(`
        SELECT COUNT(*) AS count FROM catalog_aliases
        WHERE kind = 'artist' AND entity_id IN (SELECT value FROM json_each(?))
      `).get(JSON.stringify(dirtyIds)).count
    : 0;
  const dirtyDefaultsCount = dirtyIds.length
    ? sqlite.prepare(`
        SELECT COUNT(*) AS count FROM local_artist_defaults
        WHERE artist_id IN (SELECT value FROM json_each(?))
      `).get(JSON.stringify(dirtyIds)).count
    : 0;

  const catalogSyncBefore =
    sqlite.prepare('SELECT revision FROM catalog_sync WHERE id = 1').get()?.revision ?? null;

  const summary = {
    mode: apply ? 'apply' : 'dry-run',
    dirtyArtistsFound: dirtyArtistPlan.length,
    newArtistsToCreate: [...plannedNewArtists.values()].map(({ id, name }) => ({ id, name })),
    dirtyArtists: dirtyArtistPlan,
    trackUpdates,
    albumUpdates,
    libraryUpdatesCount: libraryUpdates.length,
    artistLinksUpdated: Boolean(artistLinksUpdate),
    dirtyAliasesCount,
    dirtyDefaultsCount,
    deletedDirtyArtistIds: [],
    skippedDirtyArtistIds: [],
    catalogSyncRevisionBefore: catalogSyncBefore,
    catalogSyncRevisionAfter: catalogSyncBefore,
  };

  if (!apply) {
    // In dry-run mode, predict which dirty artists will have zero remaining references
    const updatedTrackIds = new Set(trackUpdates.map((item) => item.trackId));
    const updatedAlbumIds = new Set(albumUpdates.map((item) => item.albumId));
    for (const dirtyId of dirtyIds) {
      const stillOnTrack = localTracks.some(
        (t) =>
          !updatedTrackIds.has(t.id) &&
          (t.artist_id === dirtyId || (contributorsByTrack.get(t.id) ?? []).includes(dirtyId)),
      );
      const stillOnAlbum = localAlbums.some((a) => !updatedAlbumIds.has(a.id) && a.artist_id === dirtyId);
      if (!stillOnTrack && !stillOnAlbum) summary.deletedDirtyArtistIds.push(dirtyId);
      else summary.skippedDirtyArtistIds.push(dirtyId);
    }
    return summary;
  }

  const hasAnyWrite =
    plannedNewArtists.size > 0 ||
    trackUpdates.length > 0 ||
    albumUpdates.length > 0 ||
    libraryUpdates.length > 0 ||
    Boolean(artistLinksUpdate) ||
    dirtyIds.length > 0;

  if (!hasAnyWrite) return summary;

  sqlite.exec('BEGIN');
  try {
    const insertArtist = sqlite.prepare(`
      INSERT INTO artists (id, source, source_id, name, name_norm, romanized_norm, search_grams,
        cover_ref, metadata_json, created_at, updated_at)
      VALUES (?, 'local', ?, ?, ?, ?, ?, NULL, '{}', ?, ?)
      ON CONFLICT(source, source_id) DO NOTHING
    `);
    for (const created of plannedNewArtists.values()) {
      insertArtist.run(
        created.id,
        created.norm,
        created.name,
        created.norm,
        created.romanized_norm,
        created.search_grams,
        now,
        now,
      );
    }

    const updateTrackStmt = sqlite.prepare('UPDATE tracks SET artist_id = ?, updated_at = ? WHERE id = ?');
    const deleteContribStmt = sqlite.prepare('DELETE FROM track_contributors WHERE track_id = ?');
    const insertContribStmt = sqlite.prepare(
      'INSERT INTO track_contributors (track_id, position, artist_id) VALUES (?, ?, ?)',
    );
    for (const item of trackUpdates) {
      updateTrackStmt.run(item.nextArtistId, now, item.trackId);
      deleteContribStmt.run(item.trackId);
      item.nextContributors.forEach((artistId, index) => {
        insertContribStmt.run(item.trackId, index + 1, artistId);
      });
    }

    const updateAlbumStmt = sqlite.prepare(
      'UPDATE albums SET artist_id = ?, artist_display = ?, updated_at = ? WHERE id = ?',
    );
    for (const item of albumUpdates) {
      updateAlbumStmt.run(item.nextArtistId, item.nextArtistDisplay, now, item.albumId);
    }

    const updateLibraryStmt = sqlite.prepare(`
      UPDATE member_library_refs
      SET metadata_json = ?, sort_order = sort_order + 1
      WHERE account_id = ? AND ref_type = 'layout' AND ref_id = 'personal'
    `);
    for (const item of libraryUpdates) {
      updateLibraryStmt.run(item.nextMetadataJson, item.accountId);
    }

    if (artistLinksUpdate) {
      sqlite
        .prepare(`
          UPDATE instance_settings
          SET value_json = ?, revision = revision + 1, updated_at = ?
          WHERE key = 'catalog.artistLinks'
        `)
        .run(artistLinksUpdate.nextValueJson, now);
    }

    const deleteAliasStmt = sqlite.prepare("DELETE FROM catalog_aliases WHERE kind = 'artist' AND entity_id = ?");
    const deleteDefaultStmt = sqlite.prepare('DELETE FROM local_artist_defaults WHERE artist_id = ?');
    const checkTrackRef = sqlite.prepare(`
      SELECT 1 FROM tracks WHERE artist_id = ?
      UNION ALL
      SELECT 1 FROM track_contributors WHERE artist_id = ?
      UNION ALL
      SELECT 1 FROM albums WHERE artist_id = ?
      LIMIT 1
    `);
    const deleteArtistStmt = sqlite.prepare("DELETE FROM artists WHERE id = ? AND source = 'local'");

    for (const dirtyId of dirtyIds) {
      const stillReferenced = Boolean(checkTrackRef.get(dirtyId, dirtyId, dirtyId));
      if (stillReferenced) {
        summary.skippedDirtyArtistIds.push(dirtyId);
        continue;
      }
      deleteAliasStmt.run(dirtyId);
      deleteDefaultStmt.run(dirtyId);
      deleteArtistStmt.run(dirtyId);
      summary.deletedDirtyArtistIds.push(dirtyId);
    }

    // Ensure catalog_sync.revision advances at least once if any mutation occurred
    const currentRev = sqlite.prepare('SELECT revision FROM catalog_sync WHERE id = 1').get()?.revision ?? null;
    if (catalogSyncBefore !== null && currentRev !== null && currentRev === catalogSyncBefore) {
      sqlite.prepare('UPDATE catalog_sync SET revision = revision + 1 WHERE id = 1').run();
    }

    const fkErrors = sqlite.prepare('PRAGMA foreign_key_check').all();
    if (fkErrors.length > 0) {
      throw new Error(`Foreign key check failed: ${JSON.stringify(fkErrors)}`);
    }

    sqlite.exec('COMMIT');
    summary.catalogSyncRevisionAfter =
      sqlite.prepare('SELECT revision FROM catalog_sync WHERE id = 1').get()?.revision ?? null;
  } catch (error) {
    sqlite.exec('ROLLBACK');
    throw error;
  }

  return summary;
}

function parseCliArgs(argv) {
  const args = { db: '', apply: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--apply') args.apply = true;
    else if (token === '--dry-run') args.apply = false;
    else if (token === '--json') args.json = true;
    else if (token === '--db' && argv[i + 1]) {
      args.db = argv[i + 1];
      i += 1;
    } else if (token.startsWith('--db=')) {
      args.db = token.slice('--db='.length);
    }
  }
  return args;
}

function formatSummary(summary) {
  const lines = [
    `Mode: ${summary.mode}`,
    `Dirty compound local artists found: ${summary.dirtyArtistsFound}`,
    `New independent local artists to create: ${summary.newArtistsToCreate.length}`,
    `Track updates: ${summary.trackUpdates.length} (${summary.trackUpdates.filter((t) => t.reason === 'dirty_artist').length} dirty_artist, ${summary.trackUpdates.filter((t) => t.reason === 'orphan_track').length} orphan_track)`,
    `Album updates: ${summary.albumUpdates.length}`,
    `Personal library layouts migrated: ${summary.libraryUpdatesCount}`,
    `Artist links setting updated: ${summary.artistLinksUpdated}`,
    `Dirty artists deleted: ${summary.deletedDirtyArtistIds.length} (skipped: ${summary.skippedDirtyArtistIds.length})`,
    `catalog_sync.revision: ${summary.catalogSyncRevisionBefore} -> ${summary.catalogSyncRevisionAfter}`,
  ];
  if (summary.dirtyArtists.length) {
    lines.push('', 'Planned dirty artist splits:');
    for (const item of summary.dirtyArtists) {
      lines.push(`  - [${item.id}] "${item.name}" => ${item.splitNames.join(' / ')}`);
    }
  }
  return lines.join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseCliArgs(process.argv.slice(2));
  if (!args.db) {
    console.error('Usage: node tooling/diagnostics/repair-split-artists.mjs --db <path-to-sqlite.db> [--dry-run | --apply] [--json]');
    process.exitCode = 1;
  } else {
    const sqlite = new DatabaseSync(args.db, { readOnly: !args.apply });
    try {
      sqlite.exec('PRAGMA foreign_keys = ON');
      const summary = repairSplitArtists(sqlite, { apply: args.apply });
      console.log(args.json ? JSON.stringify(summary, null, 2) : formatSummary(summary));
    } finally {
      sqlite.close();
    }
  }
}
