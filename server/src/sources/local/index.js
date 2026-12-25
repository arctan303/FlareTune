import {
  buildFtsMatchQuery,
  buildTrackSearchFields,
  normalizeSearchText,
} from '../normalize.js';
import {
  SourceError,
  formatUnifiedAlbum,
  formatUnifiedArtist,
  formatUnifiedTrack,
} from '../registry.js';
import { normalizeStrongEtag, resolveLocalMediaKey, streamLocalMedia } from './mediaStream.js';
import {
  parseLoudnessPair,
  updateLocalTrackLoudness,
  upsertTrackAudioPropertiesStatement,
} from './loudness.js';
import { decodeCursor, encodeCursor } from '../cursor.js';
import { buildSongLanguageFilter, PRIMARY_SONG_LANGUAGES } from '../../utils/songLanguage.js';

import { resolveCatalogCredits, sha256Hex, writeContributors } from './credits.js';
import { joinedTrackColumns, readSourceRows, trackColumns } from '../catalogRows.js';

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

// Durable references that keep a local recording reachable from a member's
// playlists, playback data, resume queue, listening history or saved lyrics.
// The SQL is used both as a pre-check and inside the DELETE so a reference
// created between the two cannot be silently cascaded or left dangling.
const trackReference = id => `(EXISTS (SELECT 1 FROM member_playlist_items WHERE track_id = ${id})
  OR EXISTS (SELECT 1 FROM member_play_events WHERE track_id = ${id})
  OR EXISTS (SELECT 1 FROM member_track_plays WHERE track_id = ${id})
  OR EXISTS (SELECT 1 FROM member_history WHERE kind = 'track' AND item_id = ${id})
  OR EXISTS (SELECT 1 FROM member_playback_checkpoint WHERE track_id = ${id}
    OR EXISTS (SELECT 1 FROM json_each(queue_track_ids_json) WHERE value = ${id}))
  OR EXISTS (SELECT 1 FROM lyric_records WHERE track_id = ${id} AND status = 'ready'))`;
const trackInUse = () => new SourceError('TRACK_IN_USE',
  'This local track is still referenced by playlists, playback data, history, checkpoints or lyrics and cannot be deleted', 409);

function clampLimit(raw, fallback = DEFAULT_LIMIT) {
  const n = Number.parseInt(String(raw ?? fallback), 10);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(MAX_LIMIT, n);
}

const browseLanguages = [...PRIMARY_SONG_LANGUAGES, 'other'];
const browsePrimarySql = PRIMARY_SONG_LANGUAGES.map(value => `'${value}'`).join(', ');
const catalogMembership = "source = 'local' OR (cataloged_at IS NOT NULL AND source_verified_at IS NOT NULL)";
const catalogAddedAt = "CASE WHEN source = 'local' THEN created_at ELSE cataloged_at END";

export function browseLanguageFilter(language, field) {
  if (browseLanguages.includes(language)) {
    return {
      sql: `(CASE WHEN ${field} IN (${browsePrimarySql}) THEN ${field} ELSE 'other' END) = ?`,
      bindings: [language],
    };
  }
  return buildSongLanguageFilter(language === 'all' ? null : language, field) ?? { sql: '0', bindings: [] };
}

const recordingScope = includeExternal => includeExternal
  ? "(t.source = 'local' OR (t.cataloged_at IS NOT NULL AND t.source_verified_at IS NOT NULL))"
  : "t.source = 'local'";

const usableThumbnail = column => `NULLIF(NULLIF(TRIM(${column}), ''), '/placeholder-album.svg')`;
const thumbnailRef = `COALESCE(${usableThumbnail('t.cover_ref')}, ${usableThumbnail('l.cover_ref')})`;
const artistCardCover = alias => `(SELECT ${thumbnailRef}
  FROM tracks t LEFT JOIN albums l ON l.id = t.album_id AND l.source = 'local'
  WHERE t.artist_id = ${alias}.id AND t.source = 'local' AND t.availability = 'available'
    AND ${thumbnailRef} IS NOT NULL
  ORDER BY t.album_id, t.disc_number, t.track_number, t.id LIMIT 1) AS thumbnail_ref`;

function countCatalogMatches(db, table, where, params) {
  return db.prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE ${where.join(' AND ')}`).bind(...params).first();
}

function assertNotAborted(signal) {
  if (signal?.aborted) {
    const err = signal.reason instanceof Error ? signal.reason : new Error('Aborted');
    err.name = err.name || 'AbortError';
    throw err;
  }
}

async function readMediaProperties(ctx, mediaRef) {
  if (mediaRef == null) return { recordingVersion: '', fileSize: null, mimeType: null };
  const key = resolveLocalMediaKey(mediaRef, ctx);
  if (!key) throw new SourceError('INVALID_REQUEST', 'Invalid media reference');
  const bucket = ctx?.bucket || ctx?.env?.MEDIA_BUCKET;
  if (typeof bucket?.head !== 'function') throw new SourceError('INTERNAL_ERROR', 'Media binding is required', 500);
  const object = await bucket.head(key);
  if (!object) throw new SourceError('INVALID_REQUEST', 'Uploaded media does not exist');
  const recordingVersion = normalizeStrongEtag(object);
  if (!recordingVersion || !Number.isSafeInteger(object.size) || object.size < 1) {
    throw new SourceError('INVALID_REQUEST', 'Uploaded media cannot be verified');
  }
  return { recordingVersion, fileSize: object.size, mimeType: object.httpMetadata?.contentType ?? null };
}

async function readUploadReceipt(db, accountId, requestId, fingerprint) {
  if (!requestId) return null;
  const row = await db.prepare(`
    SELECT t.*, r.request_fingerprint FROM catalog_upload_receipts r
    JOIN tracks t ON t.id = r.track_id
    WHERE r.account_id = ? AND r.client_request_id = ?
  `).bind(accountId, requestId).first();
  if (!row) return null;
  if (row.request_fingerprint !== fingerprint) {
    throw new SourceError('CONFLICT', 'Upload request ID is already bound to different content', 409);
  }
  return { created: false, idempotentReplay: true, track: formatUnifiedTrack(row) };
}

function fisherYatesShuffle(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export class LocalSourceProvider {
  constructor() {
    this.id = 'local';
    this.alwaysEnabled = true;
  }

  async getStatus() {
    return {
      id: 'local',
      kind: 'source',
      enabled: true,
      status: 'ready',
      epoch: '1',
      alwaysEnabled: true,
    };
  }

  /**
   * Search local catalog strictly through `tracks_fts MATCH ?` and indexed artist/album lookups.
   * Zero full-table INSTR scans and zero runtime JS table scans.
   */
  async search(ctx, { query = '', type = 'tracks', language, limit = DEFAULT_LIMIT, cursor = null, signal, includeTotal = false } = {}) {
    assertNotAborted(signal);
    const db = ctx?.db;
    if (!db?.prepare) throw new SourceError('INTERNAL_ERROR', 'Database binding is required', 500);

    const safeLimit = clampLimit(limit, DEFAULT_LIMIT);
    const ftsQuery = buildFtsMatchQuery(query);
    if (!ftsQuery) {
      return { tracks: [], artists: [], albums: [], nextCursor: null, ...(includeTotal && { total: 0 }) };
    }

    const decoded = decodeCursor(cursor);
    const offset = Math.max(0, Number.parseInt(String(decoded?.offset ?? 0), 10) || 0);
    const { sql: exact = '', bindings = [] } = ctx.catalogMatches ?? {};
    const searchTracks = type === 'tracks' || type === 'all';
    const searchArtists = type === 'artists' || type === 'all';
    const searchAlbums = type === 'albums' || type === 'all';

    const queries = {};
    if (searchTracks) {
      const filter = browseLanguageFilter(language, 't.language');
      const from = `
        FROM tracks_fts
        CROSS JOIN tracks t ON t.rowid = tracks_fts.rowid
        WHERE tracks_fts MATCH ?
          AND t.source = 'local'
          AND t.availability = 'available'
          ${exact ? `AND COALESCE(t.artist_id, '') NOT IN (SELECT id FROM artist_matches)
            AND COALESCE(t.album_id, '') NOT IN (SELECT id FROM album_matches)
            AND NOT EXISTS (SELECT 1 FROM track_contributors c WHERE c.track_id = t.id
              AND c.artist_id IN (SELECT id FROM artist_matches))` : ''}
          ${filter.sql ? `AND ${filter.sql}` : ''}`;
      const params = [...bindings, ftsQuery, ...filter.bindings];
      queries.tracks = db.prepare(`${exact}
        SELECT ${joinedTrackColumns}, bm25(tracks_fts, 10.0, 6.0, 4.0, 5.0, 1.0) AS fts_rank ${from}
        ORDER BY fts_rank ASC, t.id ASC
        LIMIT ? OFFSET ?
      `).bind(...params, safeLimit + 1, offset);
      if (includeTotal) queries.count = db.prepare(`${exact} SELECT COUNT(*) AS total ${from}`).bind(...params);
    }

    if (searchArtists) {
      const links = ctx.catalogArtistLinks;
      const artistRows = `SELECT a.id, a.name_norm FROM artists_fts
        CROSS JOIN artists a ON a.rowid = artists_fts.rowid
        WHERE artists_fts MATCH ? AND a.source = 'local'
          ${exact ? 'AND a.id NOT IN (SELECT id FROM artist_matches)' : ''}`;
      // Group custom names live in artist_groups_fts; surface one local member
      // row per matched group so the existing link collapse turns it into a card.
      const groupRows = links ? ` UNION SELECT a.id, a.name_norm
        FROM artist_groups_fts
        CROSS JOIN artist_groups g ON g.rowid = artist_groups_fts.rowid
        CROSS JOIN artist_group_members m ON m.group_id = g.id
        CROSS JOIN artists a ON a.id = m.artist_id
        WHERE artist_groups_fts MATCH ? AND a.source = 'local'
          ${exact ? 'AND a.id NOT IN (SELECT id FROM artist_matches)' : ''}` : '';
      // Collapse local hits before LIMIT. A run of aliases no longer creates
      // empty pages. The outer cursor still handles later external channels.
      queries.artists = links ? db.prepare(`
        ${exact ? exact + ',' : 'WITH'} ranked AS (
          SELECT id, name_norm, ROW_NUMBER() OVER (
            PARTITION BY COALESCE(json_extract(?, '$."' || id || '"'), id)
            ORDER BY name_norm, id) AS ordinal
          FROM (${artistRows}${groupRows}))
        SELECT a.*, ${artistCardCover('a')}
        FROM (SELECT id FROM ranked WHERE ordinal = 1 ORDER BY name_norm, id LIMIT ? OFFSET ?) hits
        CROSS JOIN artists a ON a.id = hits.id
        ORDER BY a.name_norm, a.id`).bind(...bindings, JSON.stringify(links),
          ftsQuery, ...(groupRows ? [ftsQuery] : []), safeLimit + 1, offset)
        : db.prepare(`${exact} SELECT a.*, ${artistCardCover('a')}
          FROM artists_fts
          CROSS JOIN artists a ON a.rowid = artists_fts.rowid
          WHERE artists_fts MATCH ? AND a.source = 'local'
            ${exact ? 'AND a.id NOT IN (SELECT id FROM artist_matches)' : ''}
          ORDER BY a.name_norm ASC, a.id ASC LIMIT ? OFFSET ?`).bind(...bindings, ftsQuery, safeLimit + 1, offset);
    }

    if (searchAlbums) {
      queries.albums = db.prepare(`${exact}
        SELECT a.*
        FROM albums_fts
        CROSS JOIN albums a ON a.rowid = albums_fts.rowid
        WHERE albums_fts MATCH ? AND a.source = 'local'
          ${exact ? 'AND a.id NOT IN (SELECT id FROM album_matches)' : ''}
        ORDER BY a.title_norm ASC, a.id ASC
        LIMIT ? OFFSET ?
      `).bind(...bindings, ftsQuery, safeLimit + 1, offset);
    }

    const { tracks = [], artists = [], albums = [], count } = await readSourceRows(db, queries);
    assertNotAborted(signal);
    const more = tracks.length > safeLimit || artists.length > safeLimit || albums.length > safeLimit;
    const result = {
      tracks: tracks.slice(0, safeLimit).map(row => formatUnifiedTrack(row)),
      artists: artists.slice(0, safeLimit).map(formatUnifiedArtist),
      albums: albums.slice(0, safeLimit).map(formatUnifiedAlbum),
      nextCursor: more ? encodeCursor({ offset: offset + safeLimit }) : null,
      ...(count && { total: count[0].total }),
    };
    return result;
  }

  async getTrackRow(ctx, idOrSourceId, { signal } = {}) {
    assertNotAborted(signal);
    const db = ctx?.db;
    if (!db?.prepare) throw new SourceError('INTERNAL_ERROR', 'Database binding is required', 500);
    const key = String(idOrSourceId || '').trim();
    if (!key) return null;

    let row = await db.prepare('SELECT * FROM tracks WHERE id = ? AND source = \'local\'').bind(key).first();
    if (!row) {
      row = await db.prepare('SELECT * FROM tracks WHERE source = \'local\' AND source_id = ?').bind(key).first();
    }
    assertNotAborted(signal);
    return row ?? null;
  }

  async getTrack(ctx, idOrSourceId, opts = {}) {
    const row = await this.getTrackRow(ctx, idOrSourceId, opts);
    return row ? formatUnifiedTrack(row) : null;
  }

  async getArtist(ctx, idOrSourceId, { signal, localArtistIds } = {}) {
    assertNotAborted(signal);
    const db = ctx?.db;
    if (!db?.prepare) throw new SourceError('INTERNAL_ERROR', 'Database binding is required', 500);
    const key = String(idOrSourceId || '').trim();
    if (!key) return null;

    let artist = await db.prepare('SELECT * FROM artists WHERE id = ? AND source = \'local\'').bind(key).first();
    if (!artist) {
      artist = await db.prepare('SELECT * FROM artists WHERE source = \'local\' AND source_id = ?').bind(key).first();
    }
    if (!artist) return null;

    const owner = localArtistIds ? 'IN (SELECT value FROM json_each(?))' : '= ?';
    const value = localArtistIds ? JSON.stringify(localArtistIds) : artist.id;
    const [{ results: albums = [] }, { results: tracks = [] }] = await Promise.all([
      db.prepare(`
        SELECT * FROM albums
        WHERE artist_id ${owner} AND source = 'local'
        ORDER BY year DESC, title_norm ASC, id ASC
      `).bind(value).all(),
      db.prepare(`
        SELECT * FROM tracks
        WHERE (artist_id ${owner} OR id IN (SELECT track_id FROM track_contributors WHERE artist_id ${owner})) AND source = 'local' AND availability = 'available'
        ORDER BY album_id ASC, disc_number ASC, track_number ASC, id ASC
      `).bind(value, value).all(),
    ]);
    assertNotAborted(signal);

    return {
      ...formatUnifiedArtist(artist),
      albums: albums.map(formatUnifiedAlbum),
      tracks: tracks.map((row) => formatUnifiedTrack(row)),
    };
  }

  async getAlbum(ctx, idOrSourceId, { signal } = {}) {
    assertNotAborted(signal);
    const db = ctx?.db;
    if (!db?.prepare) throw new SourceError('INTERNAL_ERROR', 'Database binding is required', 500);
    const key = String(idOrSourceId || '').trim();
    if (!key) return null;

    let album = await db.prepare('SELECT * FROM albums WHERE id = ? AND source = \'local\'').bind(key).first();
    if (!album) {
      album = await db.prepare('SELECT * FROM albums WHERE source = \'local\' AND source_id = ?').bind(key).first();
    }
    if (!album) return null;

    const { results: tracks = [] } = await db.prepare(`
      SELECT * FROM tracks
      WHERE album_id = ? AND source = 'local' AND availability = 'available'
      ORDER BY disc_number ASC, track_number ASC, id ASC
    `).bind(album.id).all();
    assertNotAborted(signal);

    return {
      ...formatUnifiedAlbum(album),
      tracks: tracks.map((row) => formatUnifiedTrack(row)),
    };
  }

  async listTracks(ctx, {
    limit = 50, cursor = null, artistId = null, albumId = null, includeUnavailable = false, language = null, sort = 'desc',
    includeExternal = false, source = null, includeTotal = false, missingLoudness = false,
  } = {}) {
    const db = ctx?.db;
    if (!db?.prepare) throw new SourceError('INTERNAL_ERROR', 'Database binding is required', 500);

    const safeLimit = clampLimit(limit, 50);
    const decoded = decodeCursor(cursor);
    const where = [];
    const params = [];
    const direction = sort === 'asc' ? 'ASC' : 'DESC';
    const comparison = sort === 'asc' ? '>' : '<';
    const sortColumn = sort === 'recently_added' ? `(${catalogAddedAt})` : 'created_at';
    if (!includeExternal) {
      where.push("source = 'local'");
    } else if (source && source !== 'all') {
      if (source === 'local') where.push("source = 'local'");
      else {
        where.push("(source = ? AND cataloged_at IS NOT NULL AND source_verified_at IS NOT NULL)");
        params.push(source);
      }
    } else where.push(`(${catalogMembership})`);

    if (!includeUnavailable) {
      where.push('availability = \'available\'');
    } else {
      where.push('availability <> \'deleted\'');
    }
    if (missingLoudness) {
      where.push('(replaygain_track_db IS NULL OR replaygain_track_peak IS NULL)');
    }
    if (artistId) {
      where.push('(artist_id = ? OR id IN (SELECT track_id FROM track_contributors WHERE artist_id = ?))');
      params.push(artistId, artistId);
    }
    if (albumId) {
      where.push('album_id = ?');
      params.push(albumId);
    }
    const filter = browseLanguageFilter(language, 'language');
    if (filter.sql) {
      where.push(filter.sql);
      params.push(...filter.bindings);
    }
    const total = includeTotal ? countCatalogMatches(db, 'tracks', where, params) : null;
    const readRows = async (limit, bounds = '', bindings = []) => (await db.prepare(`
      SELECT ${trackColumns}, ${sortColumn} AS browse_sort_time FROM tracks
      WHERE ${where.join(' AND ')} ${bounds}
      ORDER BY ${sortColumn} ${direction}, id ASC
      LIMIT ?
    `).bind(...params, ...bindings, limit).all()).results ?? [];
    const readPage = async () => {
      const capacity = safeLimit + 1;
      if (!decoded?.createdAt || !decoded?.id) return readRows(capacity);
      const atCursor = await readRows(capacity, `AND ${sortColumn} = ? AND id > ?`, [decoded.createdAt, decoded.id]);
      const remaining = capacity - atCursor.length;
      if (remaining === 0) return atCursor;
      const beyondCursor = await readRows(remaining, `AND ${sortColumn} ${comparison} ?`, [decoded.createdAt]);
      return [...atCursor, ...beyondCursor];
    };
    const [results, count] = await Promise.all([readPage(), total]);

    const hasMore = results.length > safeLimit;
    const rows = results.slice(0, safeLimit);
    const last = rows[rows.length - 1];
    return {
      tracks: rows.map((row) => formatUnifiedTrack(row)),
      ...(count && { total: count.total }),
      nextCursor: hasMore && last ? encodeCursor({ createdAt: last.browse_sort_time, id: last.id }) : null,
    };
  }

  async listArtists(ctx, { limit = 50, cursor = null, language = null, includeExternal = false, source = null } = {}) {
    const db = ctx?.db;
    if (!db?.prepare) throw new SourceError('INTERNAL_ERROR', 'Database binding is required', 500);

    const safeLimit = clampLimit(limit, 50);
    const decoded = decodeCursor(cursor);
    const filter = browseLanguageFilter(language, 't.language');
    const scope = recordingScope(includeExternal);
    const memberWhere = [];
    const memberParams = [];
    if (!includeExternal) memberWhere.push("a.source = 'local'");
    else if (source && source !== 'all') {
      memberWhere.push('a.source = ?');
      memberParams.push(source);
    }
    if (filter.sql) {
      memberWhere.push(`(EXISTS (SELECT 1 FROM tracks t WHERE t.artist_id = a.id
        AND ${scope} AND t.availability = 'available' AND ${filter.sql})
        OR EXISTS (SELECT 1 FROM track_contributors c JOIN tracks t ON t.id = c.track_id
          WHERE c.artist_id = a.id AND ${scope} AND t.availability = 'available' AND ${filter.sql}))`);
      memberParams.push(...filter.bindings, ...filter.bindings);
    }
    const artistClause = memberWhere.length ? `AND ${memberWhere.join(' AND ')}` : '';
    const groupMemberClause = memberWhere.length ? `AND ${memberWhere.join(' AND ')}` : '';
    const cursorClause = decoded?.nameNorm !== undefined && decoded?.id
      ? 'WHERE name_norm >= ? AND (name_norm > ? OR (name_norm = ? AND id > ?))'
      : '';
    const cursorParams = cursorClause ? [decoded.nameNorm, decoded.nameNorm, decoded.nameNorm, decoded.id] : [];
    // Fold artist groups in SQL before ordering and cursor pagination so merged artists
    // sort under their custom group name and never duplicate across page boundaries.
    const { results = [] } = await db.prepare(`
      WITH entries(id, name_norm, kind, member_id) AS (
        SELECT a.id, a.name_norm, 'artist', a.id
        FROM artists a
        WHERE NOT EXISTS (SELECT 1 FROM artist_group_members gm WHERE gm.artist_id = a.id)
          ${artistClause}
        UNION ALL
        SELECT g.id, g.name_norm, 'group',
          (SELECT a.id FROM artist_group_members gm JOIN artists a ON a.id = gm.artist_id
            WHERE gm.group_id = g.id ${groupMemberClause}
            ORDER BY gm.position, a.id LIMIT 1) AS member_id
        FROM artist_groups g
        WHERE EXISTS (SELECT 1 FROM artist_group_members gm JOIN artists a ON a.id = gm.artist_id
          WHERE gm.group_id = g.id ${groupMemberClause})
      )
      SELECT id, name_norm, kind, member_id FROM entries
      ${cursorClause}
      ORDER BY name_norm ASC, id ASC
      LIMIT ?
    `).bind(...memberParams, ...memberParams, ...memberParams, ...cursorParams, safeLimit + 1).all();

    const hasMore = results.length > safeLimit;
    const pageRows = results.slice(0, safeLimit);
    const last = pageRows[pageRows.length - 1];
    const artistIds = pageRows.filter(row => row.kind === 'artist').map(row => row.id);
    const groupMemberIds = pageRows.filter(row => row.kind === 'group').map(row => row.member_id).filter(Boolean);
    const fetchIds = [...new Set([...artistIds, ...groupMemberIds])];
    const byId = new Map();
    if (fetchIds.length) {
      const { results: artistRows = [] } = await db.prepare(`
        SELECT artists.*, ${artistCardCover('artists')} FROM artists
        WHERE id IN (SELECT value FROM json_each(?))
      `).bind(JSON.stringify(fetchIds)).all();
      for (const row of artistRows) byId.set(row.id, formatUnifiedArtist(row));
    }
    const artists = pageRows.map(row => {
      if (row.kind === 'artist') return byId.get(row.id) ?? null;
      return byId.get(row.member_id) ?? null;
    }).filter(Boolean);
    return {
      artists,
      nextCursor: hasMore && last ? encodeCursor({ nameNorm: last.name_norm, id: last.id }) : null,
    };
  }

  async listAlbums(ctx, { limit = 50, cursor = null, artistId = null, language = null, includeExternal = false, source = null } = {}) {
    const db = ctx?.db;
    if (!db?.prepare) throw new SourceError('INTERNAL_ERROR', 'Database binding is required', 500);

    const safeLimit = clampLimit(limit, 50);
    const decoded = decodeCursor(cursor);
    const params = [];
    const filter = browseLanguageFilter(language, 't.language');
    const scope = recordingScope(includeExternal);
    const where = [];
    if (!includeExternal) where.push("source = 'local'");
    else if (source && source !== 'all') {
      where.push('source = ?');
      params.push(source);
    }
    if (artistId) {
      where.push('artist_id = ?');
      params.push(artistId);
    }
    if (filter.sql) {
      where.push(`EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = albums.id
        AND ${scope} AND t.availability = 'available' AND ${filter.sql})`);
      params.push(...filter.bindings);
    }
    if (decoded?.titleNorm !== undefined && decoded?.id) {
      where.push('title_norm >= ?');
      where.push('(title_norm > ? OR (title_norm = ? AND id > ?))');
      params.push(decoded.titleNorm, decoded.titleNorm, decoded.titleNorm, decoded.id);
    }

    const { results = [] } = await db.prepare(`
      SELECT albums.* FROM albums
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY title_norm ASC, id ASC
      LIMIT ?
    `).bind(...params, safeLimit + 1).all();

    const hasMore = results.length > safeLimit;
    const rows = results.slice(0, safeLimit);
    const last = rows[rows.length - 1];
    return {
      albums: rows.map(formatUnifiedAlbum),
      nextCursor: hasMore && last ? encodeCursor({ titleNorm: last.title_norm, id: last.id }) : null,
    };
  }

  /**
   * Idempotently create a local track, auto-upserting artists & albums and precomputing FTS columns.
   */
  async createTrackIdempotent(ctx, payload = {}) {
    const db = ctx?.db;
    if (!db?.prepare || !db?.batch) {
      throw new SourceError('INTERNAL_ERROR', 'Database binding with batch() is required', 500);
    }

    const clientRequestId = payload.clientRequestId ? String(payload.clientRequestId).trim() : null;
    const title = String(payload.title ?? '').trim();
    if (!title) {
      throw new SourceError('INVALID_REQUEST', 'Track title is required', 400);
    }

    const rawArtist = String(payload.artist ?? payload.artistDisplay ?? '').trim();
    const rawAlbum = String(payload.album ?? payload.albumDisplay ?? '').trim();
    const mediaRef = payload.mediaRef ?? payload.media_ref ?? null;
    const coverRef = payload.coverRef ?? payload.cover_ref ?? null;
    const accountId = String(ctx?.session?.account?.accountId || ctx?.accountId || 'system');
    const fingerprint = clientRequestId ? await sha256Hex(JSON.stringify([
      title, rawArtist, rawAlbum, mediaRef, coverRef, payload.mediaType ?? 'audio',
      payload.duration ?? payload.durationSec ?? null, payload.language ?? null,
      payload.artistId ?? null, payload.albumId ?? null, payload.trackNumber ?? null, payload.discNumber ?? null,
      ...(payload.artistIds !== undefined || payload.albumArtistId !== undefined
        || payload.albumArtist !== undefined || payload.year !== undefined || payload.albumId === null
        ? [payload.artistIds, payload.albumArtistId, payload.albumArtist, payload.year, payload.albumId === null] : []),
    ])) : null;
    const replay = await readUploadReceipt(db, accountId, clientRequestId, fingerprint);
    if (replay) return replay;
    const trackId = payload.id
      ? String(payload.id).trim()
      : `trk_loc_${crypto.randomUUID().replace(/-/gu, '')}`;
    const sourceId = payload.sourceId ? String(payload.sourceId).trim() : trackId;
    const now = new Date().toISOString();

    const statements = [];

    const { artistId, artistDisplay, album, albumDisplay, contributors } =
      await resolveCatalogCredits(db, statements, payload, now);

    const mediaType = payload.mediaType === 'video' ? 'video' : 'audio';
    const loudness = parseLoudnessPair(payload);
    const { recordingVersion, fileSize, mimeType } = await readMediaProperties(ctx, mediaRef);
    const durationSec = Number.isFinite(Number(payload.duration ?? payload.durationSec))
      ? Number(payload.duration ?? payload.durationSec)
      : null;
    const trackNumber = Number.isInteger(payload.trackNumber) ? payload.trackNumber : null;
    const discNumber = Number.isInteger(payload.discNumber) ? payload.discNumber : null;
    const capabilitiesJson = JSON.stringify(
      payload.capabilities && typeof payload.capabilities === 'object'
        ? payload.capabilities
        : { stream: true, seek: true, cacheable: true, offline: true },
    );
    const metadataJson = JSON.stringify(
      payload.metadata && typeof payload.metadata === 'object' ? payload.metadata : {},
    );
    const ftsFields = buildTrackSearchFields({ title, artist: artistDisplay, album: albumDisplay });

    statements.push(db.prepare(`
      INSERT INTO tracks (
        id, media_type, source, source_id, recording_version,
        title, artist_display, album_display, artist_id, album_id,
        track_number, disc_number, duration_sec, language,
        mime_type, file_size, media_ref, cover_ref,
        replaygain_track_db, replaygain_track_peak,
        capabilities_json, availability, metadata_json,
        title_norm, artist_norm, album_norm, romanized_norm, search_grams,
        created_at, updated_at
      ) VALUES (
        ?, ?, 'local', ?, ?,
        ?, ?, ?, ?, ${album.sql},
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?,
        ?, 'available', ?,
        ?, ?, ?, ?, ?,
        ?, ?
      )
    `).bind(
      trackId,
      mediaType,
      sourceId,
      recordingVersion,
      title,
      artistDisplay,
      albumDisplay,
      artistId,
      ...album.bindings,
      trackNumber,
      discNumber,
      durationSec,
      payload.language ?? null,
      mimeType,
      fileSize,
      mediaRef,
      coverRef,
      loudness.trackGainDb,
      loudness.trackPeak,
      capabilitiesJson,
      metadataJson,
      ftsFields.title_norm,
      ftsFields.artist_norm,
      ftsFields.album_norm,
      ftsFields.romanized_norm,
      ftsFields.search_grams,
      now,
      now,
    ));

    writeContributors(db, statements, trackId, contributors);

    if (loudness.provided && !loudness.clear) {
      statements.push(upsertTrackAudioPropertiesStatement(
        db,
        trackId,
        loudness.trackGainDb,
        loudness.trackPeak,
        recordingVersion,
        now,
      ));
    }

    if (clientRequestId) {
      statements.push(db.prepare(`
        INSERT INTO catalog_upload_receipts (client_request_id, track_id, account_id, request_fingerprint, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).bind(clientRequestId, trackId, accountId, fingerprint, now));
    }

    try {
      await db.batch(statements);
    } catch (err) {
      const raced = await readUploadReceipt(db, accountId, clientRequestId, fingerprint);
      if (raced) return raced;
      if (/UNIQUE constraint failed/iu.test(err?.message || '')) {
        throw new SourceError('CONFLICT', `Track '${trackId}' already exists`, 409);
      }
      throw err;
    }

    // Resolve final artist/album IDs in case ON CONFLICT kept an existing artist/album id.
    const persisted = await db.prepare('SELECT * FROM tracks WHERE id = ?').bind(trackId).first();
    return {
      created: true,
      idempotentReplay: false,
      track: formatUnifiedTrack(persisted),
    };
  }

  async updateTrack(ctx, id, patch = {}) {
    const db = ctx?.db;
    if (!db?.prepare || !db?.batch) throw new SourceError('INTERNAL_ERROR', 'Database binding with batch() is required', 500);

    const existing = await db.prepare('SELECT * FROM tracks WHERE id = ? AND source = \'local\'')
      .bind(id)
      .first();
    if (!existing) return null;

    if (patch.expectedUpdatedAt !== undefined && patch.expectedUpdatedAt !== existing.updated_at) {
      throw new SourceError('CONFLICT', 'The catalog track changed', 409);
    }
    const now = new Date(Math.max(Date.now(), Date.parse(existing.updated_at) + 1)).toISOString();
    const title = patch.title !== undefined ? String(patch.title).trim() : existing.title;
    if (!title) {
      throw new SourceError('INVALID_REQUEST', 'Track title cannot be empty', 400);
    }
    const statements = [db.prepare(`INSERT INTO audit_events (actor_account_id, action, target_type, target_id, created_at)
      VALUES (?, CASE WHEN EXISTS (SELECT 1 FROM tracks WHERE id = ? AND source = 'local' AND updated_at = ?)
        THEN 'catalog.track.update' END, 'track', ?, ?)`)
      .bind(ctx?.session?.account?.accountId ?? ctx?.accountId ?? null, id, existing.updated_at, id, now)];
    const { artistId, artistDisplay, album, albumDisplay, contributors } =
      await resolveCatalogCredits(db, statements, patch, now, existing);
    writeContributors(db, statements, id, contributors, true);

    const ftsFields = buildTrackSearchFields({ title, artist: artistDisplay, album: albumDisplay });
    const mediaRef = patch.mediaRef !== undefined ? patch.mediaRef : existing.media_ref;
    const mediaChanged = patch.mediaRef !== undefined && patch.mediaRef !== existing.media_ref;
    const loudness = parseLoudnessPair(patch);
    const media = patch.mediaRef !== undefined
      ? await readMediaProperties(ctx, mediaRef)
      : { recordingVersion: existing.recording_version, fileSize: existing.file_size, mimeType: existing.mime_type };
    const nextTrackGainDb = loudness.provided
      ? loudness.trackGainDb
      : (mediaChanged ? null : existing.replaygain_track_db ?? null);
    const nextTrackPeak = loudness.provided
      ? loudness.trackPeak
      : (mediaChanged ? null : existing.replaygain_track_peak ?? null);
    const capabilitiesJson = patch.capabilities !== undefined
      ? JSON.stringify(patch.capabilities)
      : existing.capabilities_json;
    const metadata = patch.metadata !== undefined ? patch.metadata : JSON.parse(existing.metadata_json);
    if (patch.language !== undefined && patch.language !== existing.language) metadata.languageSource = 'manual';
    const metadataJson = JSON.stringify(metadata);

    if (loudness.provided && !loudness.clear) {
      statements.push(upsertTrackAudioPropertiesStatement(
        db,
        id,
        nextTrackGainDb,
        nextTrackPeak,
        media.recordingVersion,
        now,
      ));
    } else if (loudness.clear || mediaChanged) {
      statements.push(db.prepare('DELETE FROM track_audio_properties WHERE track_id = ?').bind(id));
    }

    statements.push(db.prepare(`
      UPDATE tracks SET
        media_type = ?,
        recording_version = ?,
        title = ?,
        artist_display = ?,
        album_display = ?,
        artist_id = ?,
        album_id = ${album.sql},
        track_number = ?,
        disc_number = ?,
        duration_sec = ?,
        language = ?,
        mime_type = ?,
        file_size = ?,
        media_ref = ?,
        cover_ref = ?,
        replaygain_track_db = ?,
        replaygain_track_peak = ?,
        capabilities_json = ?,
        availability = ?,
        metadata_json = ?,
        title_norm = ?,
        artist_norm = ?,
        album_norm = ?,
        romanized_norm = ?,
        search_grams = ?,
        updated_at = ?
      WHERE id = ? AND source = 'local' AND updated_at = ?
      RETURNING id
    `).bind(
      patch.mediaType ?? existing.media_type,
      media.recordingVersion,
      title,
      artistDisplay,
      albumDisplay,
      artistId,
      ...album.bindings,
      patch.trackNumber !== undefined ? patch.trackNumber : existing.track_number,
      patch.discNumber !== undefined ? patch.discNumber : existing.disc_number,
      patch.duration !== undefined
        ? patch.duration
        : (patch.durationSec !== undefined ? patch.durationSec : existing.duration_sec),
      patch.language !== undefined ? patch.language : existing.language,
      media.mimeType,
      media.fileSize,
      mediaRef,
      patch.coverRef !== undefined ? patch.coverRef : existing.cover_ref,
      nextTrackGainDb,
      nextTrackPeak,
      capabilitiesJson,
      patch.availability ?? existing.availability,
      metadataJson,
      ftsFields.title_norm,
      ftsFields.artist_norm,
      ftsFields.album_norm,
      ftsFields.romanized_norm,
      ftsFields.search_grams,
      now,
      id,
      existing.updated_at,
    ));

    try {
      const results = await db.batch(statements);
      if (!results.at(-1)?.results?.[0]) throw new SourceError('CONFLICT', 'The catalog track changed', 409);
    } catch (error) {
      if (/NOT NULL constraint failed: audit_events\.action/iu.test(error?.message ?? '')) {
        throw new SourceError('CONFLICT', 'The catalog track changed', 409);
      }
      throw error;
    }

    const updated = await db.prepare('SELECT * FROM tracks WHERE id = ?').bind(id).first();
    return formatUnifiedTrack(updated);
  }

  async updateTrackLoudness(ctx, id, payload = {}) {
    return updateLocalTrackLoudness(ctx, id, payload);
  }

  async deleteTrack(ctx, id, { expectedUpdatedAt } = {}) {
    const db = ctx?.db;
    if (!db?.prepare) throw new SourceError('INTERNAL_ERROR', 'Database binding is required', 500);

    const existing = await db.prepare('SELECT id, updated_at FROM tracks WHERE id = ? AND source = \'local\'')
      .bind(id)
      .first();
    if (!existing) return { deleted: false, id };
    if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== existing.updated_at) {
      throw new SourceError('CONFLICT', 'The catalog track changed', 409);
    }

    // Only the track row and its own dependent rows (credits, loudness,
    // upload receipt, non-ready lyric lookup state) may go away. Anything a
    // member can still reach through playlists, playback, resume, history or
    // saved lyrics keeps the recording metadata in place. The media object is
    // never deleted here, whether the row is removed or the delete is refused.
    const bindings = [id, id, id, id, id, id, id];
    const inUse = async () => Boolean((await db.prepare(`SELECT ${trackReference('?')} AS used`)
      .bind(...bindings).first())?.used);
    if (await inUse()) throw trackInUse();

    try {
      const results = await db.batch([
        db.prepare(`DELETE FROM lyric_records WHERE track_id = ?
          AND EXISTS (SELECT 1 FROM tracks WHERE id = ? AND source = 'local' AND updated_at = ?
            AND NOT ${trackReference('tracks.id')})`).bind(id, id, existing.updated_at),
        db.prepare(`DELETE FROM tracks WHERE id = ? AND source = 'local' AND updated_at = ?
          AND NOT ${trackReference('tracks.id')} RETURNING id`).bind(id, existing.updated_at),
      ]);
      if (results[1]?.results?.[0]) return { deleted: true, id };
      // The row survived the atomic guard: either a reference was added after
      // the read above, or the track changed/was removed. Report which one.
      if (await inUse()) throw trackInUse();
    } catch (err) {
      if (/FOREIGN KEY constraint failed/iu.test(err?.message || '')) throw trackInUse();
      throw err;
    }
    throw new SourceError('CONFLICT', 'The catalog track changed', 409);
  }

  async streamMedia(ctx, trackRow, request) {
    return streamLocalMedia(ctx, trackRow, request);
  }

  /**
   * Sample random playable tracks from the instance catalog.
   * Uses bounded rowid-pivot probes — NEVER uses full-table `ORDER BY RANDOM()`.
   */
  async sampleRandom(ctx, { limit = DEFAULT_LIMIT, excludeIds = [], externalSources = [] } = {}) {
    const db = ctx?.db;
    if (!db?.prepare) throw new SourceError('INTERNAL_ERROR', 'Database binding is required', 500);

    const safeLimit = clampLimit(limit, DEFAULT_LIMIT);
    const excluded = new Set(Array.isArray(excludeIds) ? excludeIds.filter(Boolean) : []);
    const candidateCap = Math.min(240, Math.max(40, safeLimit * 4 + excluded.size));

    const { results: extRows = [] } = externalSources.length ? await db.prepare(`
      SELECT id FROM extensions WHERE kind = 'source' AND id <> 'local' AND enabled = 1 AND status = 'ready'
    `).all() : {};
    const readyExternalSources = extRows.map(row => row.id).filter(id => externalSources.includes(id));

    const candidateMap = new Map();

    // 1. Bounded local candidates via O(1) rowid range probes (no ORDER BY RANDOM()).
    const bounds = await db.prepare('SELECT MIN(rowid) AS min_id, MAX(rowid) AS max_id FROM tracks').first();
    const minRowid = Number(bounds?.min_id ?? 0);
    const maxRowid = Number(bounds?.max_id ?? 0);

    if (maxRowid > 0 && minRowid <= maxRowid) {
      const span = maxRowid - minRowid + 1;
      const probeCount = span <= candidateCap ? 1 : 3;
      const perProbe = Math.ceil(candidateCap / probeCount);

      for (let i = 0; i < probeCount && candidateMap.size < candidateCap; i += 1) {
        const pivot = probeCount === 1
          ? minRowid
          : minRowid + Math.floor(Math.random() * span);

        const { results: forward = [] } = await db.prepare(`
          SELECT * FROM tracks
          WHERE rowid >= ? AND source = 'local' AND availability = 'available'
          ORDER BY rowid ASC
          LIMIT ?
        `).bind(pivot, perProbe).all();

        for (const row of forward) {
          if (!excluded.has(row.id) && !candidateMap.has(row.id)) {
            candidateMap.set(row.id, row);
          }
        }

        if (forward.length < perProbe && pivot > minRowid && candidateMap.size < candidateCap) {
          const remaining = perProbe - forward.length;
          const { results: wrapped = [] } = await db.prepare(`
            SELECT * FROM tracks
            WHERE rowid < ? AND source = 'local' AND availability = 'available'
            ORDER BY rowid ASC
            LIMIT ?
          `).bind(pivot, remaining).all();

          for (const row of wrapped) {
            if (!excluded.has(row.id) && !candidateMap.has(row.id)) {
              candidateMap.set(row.id, row);
            }
          }
        }
      }
    }

    // 2. Bounded instance catalog tracks from enabled, ready external sources.
    if (readyExternalSources.length > 0) {
      const placeholders = readyExternalSources.map(() => '?').join(', ');
      const { results: extTracks = [] } = await db.prepare(`
        SELECT t.*
        FROM tracks t
        WHERE t.source IN (${placeholders}) AND t.cataloged_at IS NOT NULL AND t.source_verified_at IS NOT NULL
          AND t.availability = 'available'
        ORDER BY t.cataloged_at DESC, t.id ASC
        LIMIT ?
      `).bind(...readyExternalSources, candidateCap).all();

      for (const row of extTracks) {
        if (!excluded.has(row.id) && !candidateMap.has(row.id)) {
          candidateMap.set(row.id, row);
        }
      }
    }

    const shuffled = fisherYatesShuffle(Array.from(candidateMap.values()));
    return shuffled
      .slice(0, safeLimit)
      .map((row) => formatUnifiedTrack(row, { status: 'available', reason: null }));
  }
}

export function createLocalSourceProvider() {
  return new LocalSourceProvider();
}
