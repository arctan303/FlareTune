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

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

function clampLimit(raw, fallback = DEFAULT_LIMIT) {
  const n = Number.parseInt(String(raw ?? fallback), 10);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(MAX_LIMIT, n);
}

const browseLanguages = [...PRIMARY_SONG_LANGUAGES, 'other'];
const browsePrimarySql = PRIMARY_SONG_LANGUAGES.map(value => `'${value}'`).join(', ');
const catalogMembership = "source = 'local' OR (cataloged_at IS NOT NULL AND source_verified_at IS NOT NULL)";
const catalogAddedAt = "CASE WHEN source = 'local' THEN created_at ELSE cataloged_at END";

function browseLanguageFilter(language, field) {
  if (browseLanguages.includes(language)) {
    return {
      sql: `(CASE WHEN ${field} IN (${browsePrimarySql}) THEN ${field} ELSE 'other' END) = ?`,
      bindings: [language],
    };
  }
  return buildSongLanguageFilter(language === 'all' ? null : language, field) ?? { sql: '0', bindings: [] };
}

function browseEntitySource(table, relation, language, filter, params) {
  if (!browseLanguages.includes(language)) return table;
  // An empty bucket has no matching entity, so avoid scanning the parent list.
  params.push(...filter.bindings);
  return `(SELECT 1 FROM tracks t WHERE t.source = 'local' AND t.availability = 'available'
    AND t.${relation} IS NOT NULL AND ${filter.sql} LIMIT 1) AS matching_language CROSS JOIN ${table}`;
}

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

async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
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
    const searchTracks = type === 'tracks' || type === 'all';
    const searchArtists = type === 'artists' || type === 'all';
    const searchAlbums = type === 'albums' || type === 'all';

    const result = {
      tracks: [],
      artists: [],
      albums: [],
      nextCursor: null,
    };

    let hasMoreTracks = false;
    let hasMoreArtists = false;
    let hasMoreAlbums = false;

    if (searchTracks) {
      const filter = browseLanguageFilter(language, 't.language');
      const from = `
        FROM tracks_fts
        CROSS JOIN tracks t ON t.rowid = tracks_fts.rowid
        WHERE tracks_fts MATCH ?
          AND t.source = 'local'
          AND t.availability = 'available'
          ${filter.sql ? `AND ${filter.sql}` : ''}`;
      const params = [ftsQuery, ...filter.bindings];
      const { results = [] } = await db.prepare(`
        SELECT t.*, bm25(tracks_fts, 10.0, 6.0, 4.0, 5.0, 1.0) AS fts_rank ${from}
        ORDER BY fts_rank ASC, t.id ASC
        LIMIT ? OFFSET ?
      `).bind(...params, safeLimit + 1, offset).all();
      if (includeTotal) {
        result.total = (await db.prepare(`SELECT COUNT(*) AS total ${from}`).bind(...params).first()).total;
      }

      assertNotAborted(signal);
      hasMoreTracks = results.length > safeLimit;
      result.tracks = results.slice(0, safeLimit).map((row) => formatUnifiedTrack(row));
    }

    if (searchArtists) {
      const { results = [] } = await db.prepare(`
        SELECT a.*, ${artistCardCover('a')}
        FROM artists_fts
        CROSS JOIN artists a ON a.rowid = artists_fts.rowid
        WHERE artists_fts MATCH ? AND a.source = 'local'
        ORDER BY a.name_norm ASC, a.id ASC
        LIMIT ? OFFSET ?
      `).bind(ftsQuery, safeLimit + 1, offset).all();
      assertNotAborted(signal);
      hasMoreArtists = results.length > safeLimit;
      result.artists = results.slice(0, safeLimit).map(formatUnifiedArtist);
    }

    if (searchAlbums) {
      const { results = [] } = await db.prepare(`
        SELECT a.*
        FROM albums_fts
        CROSS JOIN albums a ON a.rowid = albums_fts.rowid
        WHERE albums_fts MATCH ? AND a.source = 'local'
        ORDER BY a.title_norm ASC, a.id ASC
        LIMIT ? OFFSET ?
      `).bind(ftsQuery, safeLimit + 1, offset).all();
      assertNotAborted(signal);
      hasMoreAlbums = results.length > safeLimit;
      result.albums = results.slice(0, safeLimit).map(formatUnifiedAlbum);
    }

    if (hasMoreTracks || hasMoreArtists || hasMoreAlbums) {
      result.nextCursor = encodeCursor({ offset: offset + safeLimit });
    }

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

  async getArtist(ctx, idOrSourceId, { signal } = {}) {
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

    const [{ results: albums = [] }, { results: tracks = [] }] = await Promise.all([
      db.prepare(`
        SELECT * FROM albums
        WHERE artist_id = ? AND source = 'local'
        ORDER BY year DESC, title_norm ASC, id ASC
      `).bind(artist.id).all(),
      db.prepare(`
        SELECT * FROM tracks
        WHERE artist_id = ? AND source = 'local' AND availability = 'available'
        ORDER BY album_id ASC, disc_number ASC, track_number ASC, id ASC
      `).bind(artist.id).all(),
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
    includeExternal = false, includeTotal = false, missingLoudness = false,
  } = {}) {
    const db = ctx?.db;
    if (!db?.prepare) throw new SourceError('INTERNAL_ERROR', 'Database binding is required', 500);

    const safeLimit = clampLimit(limit, 50);
    const decoded = decodeCursor(cursor);
    const where = [includeExternal ? `(${catalogMembership})` : "source = 'local'"];
    const params = [];
    const direction = sort === 'asc' ? 'ASC' : 'DESC';
    const comparison = sort === 'asc' ? '>' : '<';
    const sortColumn = sort === 'recently_added' ? `(${catalogAddedAt})` : 'created_at';

    if (!includeUnavailable) {
      where.push('availability = \'available\'');
    } else {
      where.push('availability <> \'deleted\'');
    }
    if (missingLoudness) {
      where.push('(replaygain_track_db IS NULL OR replaygain_track_peak IS NULL)');
    }
    if (artistId) {
      where.push('artist_id = ?');
      params.push(artistId);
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
      SELECT *, ${sortColumn} AS browse_sort_time FROM tracks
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

  async listArtists(ctx, { limit = 50, cursor = null, language = null } = {}) {
    const db = ctx?.db;
    if (!db?.prepare) throw new SourceError('INTERNAL_ERROR', 'Database binding is required', 500);

    const safeLimit = clampLimit(limit, 50);
    const decoded = decodeCursor(cursor);
    const where = ['source = \'local\''];
    const params = [];

    const filter = browseLanguageFilter(language, 't.language');
    const source = browseEntitySource('artists', 'artist_id', language, filter, params);
    if (filter.sql) {
      where.push(`EXISTS (SELECT 1 FROM tracks t WHERE t.artist_id = artists.id
        AND t.source = 'local' AND t.availability = 'available' AND ${filter.sql})`);
      params.push(...filter.bindings);
    }
    if (decoded?.nameNorm !== undefined && decoded?.id) {
      where.push('name_norm >= ?');
      where.push('(name_norm > ? OR (name_norm = ? AND id > ?))');
      params.push(decoded.nameNorm, decoded.nameNorm, decoded.nameNorm, decoded.id);
    }

    const { results = [] } = await db.prepare(`
      SELECT artists.*, ${artistCardCover('artists')} FROM ${source}
      WHERE ${where.join(' AND ')}
      ORDER BY name_norm ASC, id ASC
      LIMIT ?
    `).bind(...params, safeLimit + 1).all();

    const hasMore = results.length > safeLimit;
    const rows = results.slice(0, safeLimit);
    const last = rows[rows.length - 1];
    return {
      artists: rows.map(formatUnifiedArtist),
      nextCursor: hasMore && last ? encodeCursor({ nameNorm: last.name_norm, id: last.id }) : null,
    };
  }

  async listAlbums(ctx, { limit = 50, cursor = null, artistId = null, language = null } = {}) {
    const db = ctx?.db;
    if (!db?.prepare) throw new SourceError('INTERNAL_ERROR', 'Database binding is required', 500);

    const safeLimit = clampLimit(limit, 50);
    const decoded = decodeCursor(cursor);
    const where = ['source = \'local\''];
    const params = [];
    const filter = browseLanguageFilter(language, 't.language');
    const source = browseEntitySource('albums', 'album_id', language, filter, params);

    if (artistId) {
      where.push('artist_id = ?');
      params.push(artistId);
    }
    if (filter.sql) {
      where.push(`EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = albums.id
        AND t.source = 'local' AND t.availability = 'available' AND ${filter.sql})`);
      params.push(...filter.bindings);
    }
    if (decoded?.titleNorm !== undefined && decoded?.id) {
      where.push('title_norm >= ?');
      where.push('(title_norm > ? OR (title_norm = ? AND id > ?))');
      params.push(decoded.titleNorm, decoded.titleNorm, decoded.titleNorm, decoded.id);
    }

    const { results = [] } = await db.prepare(`
      SELECT albums.* FROM ${source}
      WHERE ${where.join(' AND ')}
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

    const artistDisplay = String(payload.artist ?? payload.artistDisplay ?? '').trim();
    const albumDisplay = String(payload.album ?? payload.albumDisplay ?? '').trim();
    const mediaRef = payload.mediaRef ?? payload.media_ref ?? null;
    const coverRef = payload.coverRef ?? payload.cover_ref ?? null;
    const accountId = String(ctx?.session?.account?.accountId || ctx?.accountId || 'system');
    const fingerprint = clientRequestId ? await sha256Hex(JSON.stringify([
      title, artistDisplay, albumDisplay, mediaRef, coverRef, payload.mediaType ?? 'audio',
      payload.duration ?? payload.durationSec ?? null, payload.language ?? null,
      payload.artistId ?? null, payload.albumId ?? null, payload.trackNumber ?? null, payload.discNumber ?? null,
    ])) : null;
    const replay = await readUploadReceipt(db, accountId, clientRequestId, fingerprint);
    if (replay) return replay;
    const trackId = payload.id
      ? String(payload.id).trim()
      : `trk_loc_${crypto.randomUUID().replace(/-/gu, '')}`;
    const sourceId = payload.sourceId ? String(payload.sourceId).trim() : trackId;
    const now = new Date().toISOString();

    const statements = [];

    let artistId = payload.artistId ? String(payload.artistId).trim() : null;
    if (!artistId && artistDisplay) {
      const { title_norm: artistNorm, romanized_norm: romanized, search_grams: grams } =
        buildTrackSearchFields({ title: artistDisplay });
      const artistHash = (await sha256Hex(`local:artist:${artistNorm}`)).slice(0, 24);
      artistId = `art_loc_${artistHash}`;
      statements.push(db.prepare(`
        INSERT INTO artists (id, source, source_id, name, name_norm, romanized_norm, search_grams, cover_ref, metadata_json, created_at, updated_at)
        VALUES (?, 'local', ?, ?, ?, ?, ?, ?, '{}', ?, ?)
        ON CONFLICT(source, source_id) DO UPDATE SET
          name = excluded.name,
          name_norm = excluded.name_norm,
          romanized_norm = excluded.romanized_norm,
          search_grams = excluded.search_grams,
          cover_ref = COALESCE(excluded.cover_ref, artists.cover_ref),
          updated_at = excluded.updated_at
      `).bind(
        artistId,
        artistNorm,
        artistDisplay,
        artistNorm,
        romanized,
        grams,
        payload.artistCoverRef ?? null,
        now,
        now,
      ));
    }

    let albumId = payload.albumId ? String(payload.albumId).trim() : null;
    if (!albumId && albumDisplay) {
      const { title_norm: albumNorm, romanized_norm: romanized, search_grams: grams } =
        buildTrackSearchFields({ title: albumDisplay });
      const albumSourceKey = `${albumNorm}:${artistId || ''}`;
      const albumHash = (await sha256Hex(`local:album:${albumSourceKey}`)).slice(0, 24);
      albumId = `alb_loc_${albumHash}`;
      statements.push(db.prepare(`
        INSERT INTO albums (id, source, source_id, title, title_norm, romanized_norm, search_grams, artist_display, artist_id, year, cover_ref, metadata_json, created_at, updated_at)
        VALUES (?, 'local', ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?)
        ON CONFLICT(source, source_id) DO UPDATE SET
          title = excluded.title,
          title_norm = excluded.title_norm,
          romanized_norm = excluded.romanized_norm,
          search_grams = excluded.search_grams,
          artist_display = CASE WHEN excluded.artist_display <> '' THEN excluded.artist_display ELSE albums.artist_display END,
          artist_id = COALESCE(excluded.artist_id, albums.artist_id),
          year = COALESCE(excluded.year, albums.year),
          cover_ref = COALESCE(excluded.cover_ref, albums.cover_ref),
          updated_at = excluded.updated_at
      `).bind(
        albumId,
        albumSourceKey,
        albumDisplay,
        albumNorm,
        romanized,
        grams,
        artistDisplay,
        artistId,
        Number.isInteger(payload.year) ? payload.year : null,
        payload.coverRef ?? payload.cover_ref ?? null,
        now,
        now,
      ));
    }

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
        ?, ?, ?, ?, ?,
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
      albumId,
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
    const artistDisplay = patch.artist !== undefined
      ? String(patch.artist ?? '').trim()
      : (patch.artistDisplay !== undefined ? String(patch.artistDisplay ?? '').trim() : existing.artist_display);
    const albumDisplay = patch.album !== undefined
      ? String(patch.album ?? '').trim()
      : (patch.albumDisplay !== undefined ? String(patch.albumDisplay ?? '').trim() : existing.album_display);

    let artistId = patch.artistId !== undefined ? patch.artistId : existing.artist_id;
    let albumId = patch.albumId !== undefined ? patch.albumId : existing.album_id;
    const statements = [db.prepare(`INSERT INTO audit_events (actor_account_id, action, target_type, target_id, created_at)
      VALUES (?, CASE WHEN EXISTS (SELECT 1 FROM tracks WHERE id = ? AND source = 'local' AND updated_at = ?)
        THEN 'catalog.track.update' END, 'track', ?, ?)`)
      .bind(ctx?.session?.account?.accountId ?? ctx?.accountId ?? null, id, existing.updated_at, id, now)];

    if ((patch.artist !== undefined || patch.artistDisplay !== undefined) && patch.artistId === undefined) {
      if (artistDisplay) {
        const { title_norm: artistNorm, romanized_norm: romanized, search_grams: grams } =
          buildTrackSearchFields({ title: artistDisplay });
        const artistHash = (await sha256Hex(`local:artist:${artistNorm}`)).slice(0, 24);
        artistId = `art_loc_${artistHash}`;
        statements.push(db.prepare(`
          INSERT INTO artists (id, source, source_id, name, name_norm, romanized_norm, search_grams, metadata_json, created_at, updated_at)
          VALUES (?, 'local', ?, ?, ?, ?, ?, '{}', ?, ?)
          ON CONFLICT(source, source_id) DO UPDATE SET
            name = excluded.name,
            name_norm = excluded.name_norm,
            romanized_norm = excluded.romanized_norm,
            search_grams = excluded.search_grams,
            updated_at = excluded.updated_at
        `).bind(artistId, artistNorm, artistDisplay, artistNorm, romanized, grams, now, now));
      } else {
        artistId = null;
      }
    }

    if ((patch.album !== undefined || patch.albumDisplay !== undefined) && patch.albumId === undefined) {
      if (albumDisplay) {
        const { title_norm: albumNorm, romanized_norm: romanized, search_grams: grams } =
          buildTrackSearchFields({ title: albumDisplay });
        const albumSourceKey = `${albumNorm}:${artistId || ''}`;
        const albumHash = (await sha256Hex(`local:album:${albumSourceKey}`)).slice(0, 24);
        albumId = `alb_loc_${albumHash}`;
        statements.push(db.prepare(`
          INSERT INTO albums (id, source, source_id, title, title_norm, romanized_norm, search_grams, artist_display, artist_id, metadata_json, created_at, updated_at)
          VALUES (?, 'local', ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?)
          ON CONFLICT(source, source_id) DO UPDATE SET
            title = excluded.title,
            title_norm = excluded.title_norm,
            romanized_norm = excluded.romanized_norm,
            search_grams = excluded.search_grams,
            artist_display = excluded.artist_display,
            artist_id = COALESCE(excluded.artist_id, albums.artist_id),
            updated_at = excluded.updated_at
        `).bind(albumId, albumSourceKey, albumDisplay, albumNorm, romanized, grams, artistDisplay, artistId, now, now));
      } else {
        albumId = null;
      }
    }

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
    const metadataJson = patch.metadata !== undefined
      ? JSON.stringify(patch.metadata)
      : existing.metadata_json;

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
        album_id = ?,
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
      albumId,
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

  async deleteTrack(ctx, id, { hard = false, expectedUpdatedAt } = {}) {
    const db = ctx?.db;
    if (!db?.prepare) throw new SourceError('INTERNAL_ERROR', 'Database binding is required', 500);

    const existing = await db.prepare('SELECT id, updated_at FROM tracks WHERE id = ? AND source = \'local\'')
      .bind(id)
      .first();
    if (!existing) {
      return { deleted: false, softDeleted: false, id };
    }
    if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== existing.updated_at) {
      throw new SourceError('CONFLICT', 'The catalog track changed', 409);
    }

    try {
      const res = await db.prepare("DELETE FROM tracks WHERE id = ? AND source = 'local' AND updated_at = ?")
        .bind(id, existing.updated_at).run();
      if ((res?.meta?.changes ?? 0) > 0) {
        return { deleted: true, softDeleted: false, id };
      }
    } catch (err) {
      if (hard || !/FOREIGN KEY constraint failed/iu.test(err?.message || '')) {
        throw err;
      }
    }

    const now = new Date(Math.max(Date.now(), Date.parse(existing.updated_at) + 1)).toISOString();
    const result = await db.prepare(`
      UPDATE tracks
      SET availability = 'deleted', updated_at = ?
      WHERE id = ? AND source = 'local' AND updated_at = ?
      RETURNING id
    `).bind(now, id, existing.updated_at).first();
    if (!result) throw new SourceError('CONFLICT', 'The catalog track changed', 409);

    return { deleted: true, softDeleted: true, id };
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
