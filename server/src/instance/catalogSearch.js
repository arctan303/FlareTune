import { encodeCursor, decodeCursor } from '../sources/cursor.js';
import { buildFtsMatchQuery, normalizeSearchText } from '../sources/normalize.js';
import { browseLanguageFilter } from '../sources/local/index.js';
import { formatUnifiedAlbum, formatUnifiedArtist, formatUnifiedTrack } from '../sources/registry.js';
import { resolveUnavailableStates } from './sourceContext.js';
import { InstanceRequestError } from './freshAuth.js';
import { artistGroupRevisionStatement, artistGroupRowsStatement, buildArtistGroupState } from './artistGroups.js';
import { joinedTrackColumns, readSourceRows } from '../sources/catalogRows.js';
import { withLinkedArtistCards } from './freshArtistCatalog.js';

// Only probe for existence here. The result pages and provider exclusions
// use the same indexed sets in SQLite, so no set of names can displace another.
export async function lookupCatalog(db, { query, type, source }) {
  const norm = normalizeSearchText(query);
  const ftsQuery = buildFtsMatchQuery(query);
  const groupFtsHit = ftsQuery
    ? ` OR EXISTS (
        SELECT 1 FROM artist_groups g
        WHERE g.rowid IN (SELECT rowid FROM artist_groups_fts WHERE artist_groups_fts MATCH ?)
          AND NOT EXISTS (
            SELECT 1 FROM artist_group_members gm
            JOIN artists a ON a.id = gm.artist_id
            WHERE gm.group_id = g.id
              AND a.source = 'local'
              AND (? IS NULL OR ? = 'local')
              AND a.rowid IN (SELECT rowid FROM artists_fts WHERE artists_fts MATCH ?)))` : '';
  // A corrected title may have no upstream matches. The source/title index
  // bounds this prefix probe even if local providers have a large library.
  const searchTitles = source !== 'local' && (type === 'all' || type === 'tracks');
  const scopedExternal = Boolean(source && source !== 'all' && source !== 'local');
  const titleSql = searchTitles
    ? `SELECT id FROM tracks WHERE ${scopedExternal ? 'source = ?' : "source <> 'local'"} AND title_norm >= ? AND title_norm < ?
        AND availability = 'available' AND cataloged_at IS NOT NULL AND source_verified_at IS NOT NULL`
    : 'SELECT NULL WHERE 0';
  const titleArgs = searchTitles ? [...(scopedExternal ? [source] : []), norm, norm + '\u{10ffff}'] : [];
  const { groupRows = [], revisionRows = [], hits } = await readSourceRows(db, {
    groupRows: artistGroupRowsStatement(db),
    revisionRows: artistGroupRevisionStatement(db),
    hits: norm && db.prepare(`SELECT
      (EXISTS (SELECT 1 FROM artists WHERE name_norm = ?) OR
       EXISTS (SELECT 1 FROM artist_groups WHERE name_norm = ?) OR
       EXISTS (SELECT 1 FROM catalog_aliases WHERE kind = 'artist' AND normalized = ?)${groupFtsHit}) AS artists,
      (EXISTS (SELECT 1 FROM albums WHERE title_norm = ?) OR
       EXISTS (SELECT 1 FROM catalog_aliases WHERE kind = 'album' AND normalized = ?)) AS albums,
       EXISTS (${titleSql}) AS titles`)
      .bind(norm, norm, norm, ...(ftsQuery ? [ftsQuery, source ?? null, source ?? null, ftsQuery] : []), norm, norm, ...titleArgs),
  });
  const groupState = buildArtistGroupState(groupRows, revisionRows[0]?.revision ?? 0);
  const decoded = { revision: groupState.revision, links: groupState.links, groups: groupState.groups };
  const artists = type !== 'albums' && hits?.[0].artists;
  const albums = type !== 'artists' && hits?.[0].albums;
  const titles = hits?.[0].titles;
  if (!artists && !albums && !titles) return { ...decoded, matches: null };
  const bindings = [];
  const sets = [];
  if (artists) {
    const groupFts = ftsQuery
      ? ` UNION SELECT g.id FROM artist_groups g WHERE g.rowid IN
          (SELECT rowid FROM artist_groups_fts WHERE artist_groups_fts MATCH ?)` : '';
    sets.push(`named_artists(id) AS (
      SELECT id FROM artists WHERE name_norm = ?
      UNION SELECT id FROM artist_groups WHERE name_norm = ?
      UNION SELECT entity_id FROM catalog_aliases WHERE kind = 'artist' AND normalized = ?${groupFts})`);
    bindings.push(norm, norm, norm, ...(ftsQuery ? [ftsQuery] : []));
    if (Object.keys(decoded.links).length) {
      sets.push(`pairs(id, owner) AS MATERIALIZED (SELECT key, value FROM json_each(?)),
        roots(id) AS MATERIALIZED (
          SELECT DISTINCT COALESCE(p.owner, n.id) FROM named_artists n LEFT JOIN pairs p ON p.id = n.id),
        artist_matches(id, owner) AS MATERIALIZED (
          SELECT id, id FROM roots UNION ALL SELECT id, owner FROM pairs WHERE owner IN (SELECT id FROM roots))`);
      bindings.push(JSON.stringify(decoded.links));
    } else {
      sets.push('artist_matches(id, owner) AS MATERIALIZED (SELECT id, id FROM named_artists)');
    }
  } else {
    sets.push('artist_matches(id, owner) AS (SELECT NULL, NULL WHERE 0)');
  }
  if (albums) {
    sets.push(`album_matches(id) AS (
      SELECT id FROM albums WHERE title_norm = ?
      UNION SELECT entity_id FROM catalog_aliases WHERE kind = 'album' AND normalized = ?)`);
    bindings.push(norm, norm);
  } else {
    sets.push('album_matches(id) AS (SELECT NULL WHERE 0)');
  }
  sets.push(`title_matches(id) AS (${titles ? titleSql : 'SELECT NULL WHERE 0'})`);
  if (titles) bindings.push(...titleArgs);
  return { ...decoded, matches: { artists, albums, sql: 'WITH ' + sets.join(', '), bindings } };
}
export const matchedTrackIds = `SELECT id FROM tracks WHERE artist_id IN (SELECT id FROM artist_matches)
  UNION SELECT track_id FROM track_contributors WHERE artist_id IN (SELECT id FROM artist_matches)
  UNION SELECT id FROM tracks WHERE album_id IN (SELECT id FROM album_matches)
  UNION SELECT id FROM title_matches`;
const empty = () => ({ tracks: [], artists: [], albums: [], sourceWarnings: [], nextCursor: null });
const allowed = (type, resource) => type === 'all' || type === resource;

async function matchingPage(context, opts, matches, offset, size) {
  const data = empty();
  if (offset === null || !size) return data;
  const { db } = context;
  const { source, type, language } = opts;
  const scoped = source ? ' AND t.source = ?' : '';
  const args = source ? [source] : [];
  const { sql, bindings } = matches;
  const queries = {};
  if (allowed(type, 'tracks')) {
    const filter = browseLanguageFilter(language, 't.language');
    // Start from the indexed matches. With an IN subquery and ORDER BY
    // SQLite otherwise walks the entire catalog for a rare alias.
    const tracksSql = `${sql}, matched(id) AS MATERIALIZED (${matchedTrackIds})
      SELECT ${joinedTrackColumns}, e.enabled AS ext_enabled, e.status AS ext_status
      FROM matched CROSS JOIN tracks t ON t.id = matched.id
      LEFT JOIN extensions e ON e.kind = 'source' AND e.id = t.source
      WHERE t.availability = 'available'
        AND (t.source = 'local' OR (t.cataloged_at IS NOT NULL AND t.source_verified_at IS NOT NULL))
        ${scoped} ${filter.sql ? 'AND ' + filter.sql : ''}
      ORDER BY t.id LIMIT ? OFFSET ?`;
    queries.tracks = db.prepare(tracksSql).bind(...bindings, ...args, ...filter.bindings, size + 1, offset);
  }
  if (matches.artists && allowed(type, 'artists')) {
    // Prefer the owner when it belongs to the selected source. Otherwise
    // retain one navigable member of that source. Page after grouping.
    const cards = source ? `SELECT COALESCE(MIN(CASE WHEN m.id = m.owner THEN m.id END), MIN(m.id)) AS id
      FROM artist_matches m CROSS JOIN artists t ON t.id = m.id
      WHERE t.source = ? GROUP BY m.owner`
      : `SELECT MIN(m.id) AS id FROM artist_matches m
        CROSS JOIN artists t ON t.id = m.id GROUP BY m.owner`;
    queries.artists = db.prepare(`${sql}, cards AS (${cards})
      SELECT t.* FROM cards CROSS JOIN artists t ON t.id = cards.id
      ORDER BY t.name_norm ASC, t.id ASC LIMIT ? OFFSET ?`).bind(...bindings, ...args, size + 1, offset);
  }
  if (matches.albums && allowed(type, 'albums')) {
    queries.albums = db.prepare(`${sql}
      SELECT t.* FROM album_matches m CROSS JOIN albums t ON t.id = m.id
      WHERE 1 = 1${scoped} ORDER BY t.id LIMIT ? OFFSET ?`).bind(...bindings, ...args, size + 1, offset);
  }
  const { tracks = [], artists = [], albums = [] } = await readSourceRows(db, queries);
  const externalSources = [...new Set(tracks.filter(t => t.source !== 'local').map(t => t.source))];
  const unavailableMap = externalSources.length ? await resolveUnavailableStates(context, externalSources) : new Map();
  data.tracks = tracks.map(t => formatUnifiedTrack(t, t.source === 'local' ? undefined
    : unavailableMap.get(t.source) || { enabled: t.ext_enabled === 1, status: t.ext_status }));
  data.artists = artists.map(formatUnifiedArtist);
  data.albums = albums.map(formatUnifiedAlbum);
  if (['tracks', 'artists', 'albums'].some(key => data[key].length > size)) data.nextCursor = offset + size;
  for (const key of ['tracks', 'artists', 'albums']) data[key] = data[key].slice(0, size);
  return data;
}

async function omitArchivedDuplicates(db, live, matches) {
  // The local provider already excludes exact matches before its own LIMIT.
  // Only compare the current external page, never a full list of identities.
  const queries = [];
  const ids = [];
  for (const key of ['artists', 'albums', 'tracks']) {
    if (key !== 'tracks' && !matches[key]) continue;
    const external = live[key].filter(item => item.source !== 'local').map(item => item.id);
    if (!external.length) continue;
    ids.push(JSON.stringify(external));
    const candidates = 'SELECT value FROM json_each(?)';
    if (key === 'tracks') {
      queries.push(`SELECT id FROM tracks t WHERE id IN (${candidates})
        AND source_verified_at IS NOT NULL AND cataloged_at IS NOT NULL AND availability = 'available'
        AND (id IN (SELECT id FROM title_matches)
          OR artist_id IN (SELECT id FROM artist_matches) OR album_id IN (SELECT id FROM album_matches)
          OR EXISTS (SELECT 1 FROM track_contributors c WHERE c.track_id = t.id
            AND c.artist_id IN (SELECT id FROM artist_matches)))`);
    } else {
      const table = key === 'artists' ? 'artist_matches' : 'album_matches';
      queries.push(`SELECT id FROM ${table} WHERE id IN (${candidates})`);
    }
  }
  if (!queries.length) return;
  const { results } = await db.prepare(matches.sql + ' ' + queries.join(' UNION ALL '))
    .bind(...matches.bindings, ...ids).all();
  const skip = new Set(results.map(row => row.id));
  for (const key of ['tracks', 'artists', 'albums']) live[key] = live[key].filter(item => !skip.has(item.id));
}

const badCursor = () => new InstanceRequestError('INVALID_REQUEST', 400, 'Invalid catalog cursor');

// Only merged groups need a cross-page marker. One bit per group keeps the
// cursor under 350 extra characters for 2,048 groups, even for long IDs.
function artistPages(links, revision, page) {
  const groups = [...new Set(Object.values(links))].sort();
  const positions = new Map(groups.map((id, i) => [id, i]));
  const flags = new Uint8Array(Math.ceil(groups.length / 8));
  let changed = false;
  if (page?.seen !== undefined) {
    if (page.revision !== revision) throw new InstanceRequestError('REVISION_CONFLICT', 409, 'Artist links changed');
    if (typeof page.seen !== 'string' || !/^[A-Za-z0-9+/]+=*$/u.test(page.seen)) throw badCursor();
    let bits;
    try { bits = atob(page.seen); } catch { throw badCursor(); }
    if (bits.length !== flags.length) throw badCursor();
    flags.set(Array.from(bits, c => c.charCodeAt(0)));
    changed = true;
  }
  const accept = artist => {
    const i = positions.get(artist.canonicalArtistId ?? artist.id);
    if (i === undefined) return true;
    const bit = 1 << (i % 8);
    const pos = i >> 3;
    if (flags[pos] & bit) return false;
    flags[pos] |= bit;
    changed = true;
    return true;
  };
  return { accept, state: () => changed ? { revision, seen: btoa(String.fromCharCode(...flags)) } : null };
}

export async function searchCatalog(context, registry, opts) {
  const normalizedSource = opts.source === 'all' ? null : opts.source;
  const normalizedOpts = normalizedSource === opts.source ? opts : { ...opts, source: normalizedSource };
  const { links, revision, groups: groupState, matches } = await lookupCatalog(context.db, normalizedOpts);
  const { cursor, source } = normalizedOpts;
  const page = cursor?.startsWith('ident_') ? decodeCursor(cursor.slice(6)) : null;
  if (cursor?.startsWith('ident_') && (!page || (page.offset !== null && (!Number.isSafeInteger(page.offset)
    || page.offset < 0 || page.offset > 1_000_000)) || page.provider !== null && typeof page.provider !== 'string'
    || page.provider === null && page.offset === null)) throw badCursor();
  const groups = artistPages(links, revision, page);
  const searchContext = Object.keys(links).length && allowed(normalizedOpts.type, 'artists')
    ? { ...context, catalogArtistLinks: links } : context;
  const size = Math.min(100, Math.max(1, Number.parseInt(opts.limit, 10) || 20));
  const registered = matches && (!cursor || page);
  // Give every live provider a fair first-screen slice, including external
  // single-source searches, so online results are never starved by a full D1
  // page. D1 only takes the whole page once the provider stream is exhausted;
  // any remaining online budget shortfall is refilled from the next D1 slice.
  const snapshotCap = Math.max(1, Math.ceil(size / 4));
  let offset = registered ? page ? page.offset : 0 : null;
  let provider = page ? page.provider : cursor || '';
  // Skip pages containing only previously returned identities, with a hard
  // bound on provider calls even for a pathological continuation stream.
  for (let attempt = 0; ; attempt++) {
    const storedLimit = offset === null ? 0
      : provider === null ? size : Math.min(size, snapshotCap);
    let stored = offset === null
      ? empty()
      : await matchingPage(context, normalizedOpts, matches, offset, storedLimit);
    const storedCount = Math.max(stored.tracks.length, stored.artists.length, stored.albums.length);
    const remaining = Math.max(0, size - storedCount);
    // Query the provider budget only after knowing how many stored rows filled
    // this page, so an under-filled D1 bucket never wastes online quota.
    const live = provider !== null && remaining > 0
      ? await registry.searchAll(registered ? { ...searchContext, catalogMatches: matches } : searchContext,
        { ...normalizedOpts, cursor: provider || null, limit: remaining })
      : { ...empty(), nextCursor: provider };
    if (registered) await omitArchivedDuplicates(context.db, live, matches);
    // Live providers already received their priority share. If they still
    // return fewer rows than the remaining budget, fill the page from the next
    // stored slice instead of showing a short first screen.
    const liveCount = Math.max(live.tracks.length, live.artists.length, live.albums.length);
    if (offset !== null && liveCount < remaining && stored.nextCursor !== null) {
      const extra = await matchingPage(context, normalizedOpts, matches, stored.nextCursor, remaining - liveCount);
      stored = {
        ...empty(),
        tracks: [...stored.tracks, ...extra.tracks],
        artists: [...stored.artists, ...extra.artists],
        albums: [...stored.albums, ...extra.albums],
        nextCursor: extra.nextCursor,
      };
    }
    const data = { ...live };
    for (const key of ['tracks', 'artists', 'albums']) data[key] = [...stored[key], ...live[key]];
    // Reuse only cards hydrated from this request's D1 rows. A live remote
    // card can be stale or untranslated and must still consult the catalog.
    const known = key => new Map([...stored[key], ...live[key].filter(item => item.source === 'local')]
      .map(item => [item.id, item]));
    const cards = { artists: known('artists'), albums: known('albums') };
    const result = await withLinkedArtistCards(context, data, source, { links, groups: groupState }, cards.artists);
    result.artists = result.artists.filter(groups.accept);
    offset = stored.nextCursor;
    provider = live.nextCursor;
    const state = groups.state();
    result.nextCursor = provider === null && offset === null ? null
      : registered || state ? 'ident_' + encodeCursor({ offset, provider, ...state }) : provider;
    if (!result.nextCursor || result.artists.length || result.tracks.length || result.albums.length
      || result.sourceWarnings.length || attempt >= 2 || !data.artists.length) return { data: result, links, groups: groupState, cards };
  }
}
