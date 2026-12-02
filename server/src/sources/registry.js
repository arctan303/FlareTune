import { buildTrackSearchFields } from './normalize.js';
import { decodeCursor, encodeCursor } from './cursor.js';
import { artistPhotoPath } from '../utils/artistPhotoPath.js';

const DEFAULT_TIMEOUT_MS = 4000;
const VALID_AVAILABILITY = new Set([
  'available',
  'source_disabled',
  'auth_expired',
  'temporarily_unavailable',
  'deleted',
]);
const VALID_EXT_STATUSES = new Set(['disabled', 'ready', 'auth_expired', 'error']);

export class SourceError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message);
    this.name = 'SourceError';
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}

function safeJsonParse(raw, fallback) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function formatCoverUrl(coverRef) {
  if (!coverRef || typeof coverRef !== 'string') return null;
  const trimmed = coverRef.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/media/') || trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return trimmed;
  }
  const key = trimmed.replace(/^(?:\/)*(?:covers?\/)?/u, '');
  return `/media/covers/${encodeURIComponent(key)}`;
}

function defaultAvailabilityReason(status) {
  switch (status) {
    case 'source_disabled':
      return 'Source extension is disabled';
    case 'auth_expired':
      return 'Source authentication has expired';
    case 'temporarily_unavailable':
      return 'Source is temporarily unavailable';
    case 'deleted':
      return 'Track has been deleted';
    default:
      return null;
  }
}

/**
 * Resolve effective availability for a track row given an optional extension state or explicit availability.
 * @param {Record<string, any>} row
 * @param {string | { status?: string, reason?: string | null, enabled?: boolean } | null | undefined} availabilityOrExtState
 * @returns {{ status: string, reason: string | null }}
 */
export function resolveTrackAvailability(row, availabilityOrExtState) {
  const rowStatus = VALID_AVAILABILITY.has(row?.availability) ? row.availability : 'available';
  if (rowStatus === 'deleted') {
    return { status: 'deleted', reason: row?.availability_reason ?? defaultAvailabilityReason('deleted') };
  }

  if (typeof availabilityOrExtState === 'string') {
    const status = VALID_AVAILABILITY.has(availabilityOrExtState) ? availabilityOrExtState : rowStatus;
    return { status, reason: status === 'available' ? null : defaultAvailabilityReason(status) };
  }

  if (availabilityOrExtState && typeof availabilityOrExtState === 'object') {
    // Extension state object shape: { enabled, status: 'disabled'|'ready'|'auth_expired'|'error' }
    if ('enabled' in availabilityOrExtState) {
      if (!availabilityOrExtState.enabled || availabilityOrExtState.status === 'disabled') {
        return { status: 'source_disabled', reason: defaultAvailabilityReason('source_disabled') };
      }
      if (availabilityOrExtState.status === 'auth_expired') {
        return { status: 'auth_expired', reason: defaultAvailabilityReason('auth_expired') };
      }
      if (availabilityOrExtState.status === 'error') {
        return { status: 'temporarily_unavailable', reason: defaultAvailabilityReason('temporarily_unavailable') };
      }
    } else if (availabilityOrExtState.status) {
      const status = VALID_AVAILABILITY.has(availabilityOrExtState.status)
        ? availabilityOrExtState.status
        : rowStatus;
      return {
        status,
        reason: availabilityOrExtState.reason !== undefined
          ? availabilityOrExtState.reason
          : defaultAvailabilityReason(status),
      };
    }
  }

  return {
    status: rowStatus,
    reason: row?.availability_reason ?? defaultAvailabilityReason(rowStatus),
  };
}

/**
 * Format a tracks DB row or provider track object into the canonical UnifiedTrackDTO.
 * @param {Record<string, any>} row
 * @param {string | { status?: string, reason?: string | null, enabled?: boolean } | null} [availability]
 */
export function formatUnifiedTrack(row, availability = undefined) {
  const source = String(row.source ?? 'local');
  const isLocal = source === 'local';
  const rawCaps = row.capabilities && typeof row.capabilities === 'object'
    ? row.capabilities
    : safeJsonParse(row.capabilities_json, {});

  const capabilities = {
    stream: rawCaps.stream !== undefined ? Boolean(rawCaps.stream) : true,
    seek: rawCaps.seek !== undefined ? Boolean(rawCaps.seek) : isLocal,
    cacheable: rawCaps.cacheable !== undefined ? Boolean(rawCaps.cacheable) : isLocal,
    offline: rawCaps.offline !== undefined ? Boolean(rawCaps.offline) : isLocal,
  };

  const coverUrl = row.coverUrl !== undefined
    ? row.coverUrl
    : formatCoverUrl(row.cover_url ?? row.cover_ref ?? null);

  return {
    id: row.id,
    mediaType: row.media_type ?? row.mediaType ?? 'audio',
    source,
    recordingVersion: row.recording_version ?? row.recordingVersion ?? '',
    title: row.title ?? '',
    artist: row.artist_display ?? row.artist ?? '',
    album: row.album_display ?? row.album ?? '',
    artistId: row.artist_id ?? row.artistId ?? null,
    albumId: row.album_id ?? row.albumId ?? null,
    trackNumber: row.track_number ?? row.trackNumber ?? null,
    discNumber: row.disc_number ?? row.discNumber ?? null,
    duration: row.duration_sec ?? row.duration ?? null,
    ...((row.mime_type ?? row.mimeType) && { mimeType: row.mime_type ?? row.mimeType }),
    fileSize: row.file_size ?? row.fileSize ?? null,
    updatedAt: row.updated_at ?? row.updatedAt ?? null,
    language: row.language ?? null,
    coverUrl,
    mediaUrl: `/media/tracks/${encodeURIComponent(row.id)}`,
    capabilities,
    availability: resolveTrackAvailability(row, availability),
  };
}

export function formatUnifiedArtist(row) {
  const savedMetadata = row.metadata ?? safeJsonParse(row.metadata_json, {});
  const { artistPhotos, ...metadata } = savedMetadata || {};
  const picture = artistPhotos?.photo;
  const photo = artistPhotoPath(row.id, picture?.ref);
  const thumbnailUrl = formatCoverUrl(row.thumbnail_ref);
  if (photo && ['commons', 'kugou'].includes(picture.source)) {
    const { source, credit, license, licenseUrl, pageUrl } = picture;
    metadata.artistPhotos = { photo: { source, credit, license, licenseUrl, pageUrl } };
  }
  return {
    id: row.id,
    source: row.source ?? 'local',
    sourceId: row.source_id ?? row.sourceId ?? row.id,
    name: row.name ?? '',
    coverUrl: photo ?? (row.coverUrl !== undefined ? row.coverUrl : formatCoverUrl(row.cover_ref ?? null)),
    ...(thumbnailUrl && { thumbnailUrl }),
    metadata,
  };
}

export function formatUnifiedAlbum(row) {
  return {
    id: row.id,
    source: row.source ?? 'local',
    sourceId: row.source_id ?? row.sourceId ?? row.id,
    title: row.title ?? '',
    artist: row.artist_display ?? row.artist ?? '',
    artistId: row.artist_id ?? row.artistId ?? null,
    year: row.year ?? null,
    coverUrl: row.coverUrl !== undefined ? row.coverUrl : formatCoverUrl(row.cover_ref ?? null),
    metadata: row.metadata ?? safeJsonParse(row.metadata_json, {}),
  };
}

async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Derive a deterministic, collision-free track ID for an external source track.
 * @param {string} source
 * @param {string} sourceId
 * @returns {Promise<string>}
 */
export async function buildExternalTrackId(source, sourceId) {
  const src = String(source || '').trim().toLowerCase();
  const sid = String(sourceId || '').trim();
  if (!src || !sid) {
    throw new SourceError('INVALID_REQUEST', 'source and sourceId are required', 400);
  }
  if (/^[a-z0-9-]+$/u.test(src) && /^[A-Za-z0-9-]{1,64}$/u.test(sid)) {
    return `trk_${src}_${sid}`;
  }
  const safeSrc = src.replace(/[^a-z0-9-]/gu, '') || 'ext';
  const digest = await sha256Hex(`${src}:${sid}`);
  return `trk_${safeSrc}_${digest.slice(0, 24)}`;
}

/**
 * Atomically persist an external track snapshot into `tracks` and `account_track_registrations`.
 * @param {any} db
 * @param {string} accountId
 * @param {Record<string, any>} trackSnapshot
 * @param {string} via
 */
export async function registerExternalTrackTx(db, accountId, trackSnapshot, via = 'play') {
  if (!db?.prepare || !db?.batch) {
    throw new SourceError('INTERNAL_ERROR', 'Database binding with batch() is required', 500);
  }
  if (!accountId || typeof accountId !== 'string') {
    throw new SourceError('INVALID_REQUEST', 'accountId is required', 400);
  }
  const source = String(trackSnapshot?.source || '').trim().toLowerCase();
  const sourceId = String(trackSnapshot?.sourceId ?? trackSnapshot?.source_id ?? '').trim();
  const title = String(trackSnapshot?.title || '').trim();
  if (!source || source === 'local' || !sourceId || !title) {
    throw new SourceError('INVALID_REQUEST', 'External trackSnapshot requires non-local source, sourceId, and title', 400);
  }

  const trackId = trackSnapshot.id ? String(trackSnapshot.id) : await buildExternalTrackId(source, sourceId);
  const artist = String(trackSnapshot.artist ?? trackSnapshot.artist_display ?? '').trim();
  const album = String(trackSnapshot.album ?? trackSnapshot.album_display ?? '').trim();
  const mediaType = trackSnapshot.mediaType === 'video' || trackSnapshot.media_type === 'video' ? 'video' : 'audio';
  const recordingVersion = String(trackSnapshot.recordingVersion ?? trackSnapshot.recording_version ?? '');
  const durationSec = Number.isFinite(Number(trackSnapshot.duration ?? trackSnapshot.duration_sec))
    ? Number(trackSnapshot.duration ?? trackSnapshot.duration_sec)
    : null;
  const coverRef = trackSnapshot.coverRef ?? trackSnapshot.cover_ref ?? trackSnapshot.coverUrl ?? null;
  const mediaRef = trackSnapshot.mediaRef ?? trackSnapshot.media_ref ?? sourceId;
  const language = trackSnapshot.language ?? null;
  const capabilitiesJson = JSON.stringify(
    trackSnapshot.capabilities && typeof trackSnapshot.capabilities === 'object'
      ? trackSnapshot.capabilities
      : { stream: true, seek: false, cacheable: false, offline: false },
  );
  const metadataJson = JSON.stringify(
    trackSnapshot.metadata && typeof trackSnapshot.metadata === 'object'
      ? trackSnapshot.metadata
      : {},
  );
  const ftsFields = buildTrackSearchFields({ title, artist, album });
  const now = new Date().toISOString();

  const upsertTrackStmt = db.prepare(`
    INSERT INTO tracks (
      id, media_type, source, source_id, recording_version,
      title, artist_display, album_display, artist_id, album_id,
      track_number, disc_number, duration_sec, language,
      mime_type, file_size, media_ref, cover_ref,
      capabilities_json, availability, metadata_json,
      title_norm, artist_norm, album_norm, romanized_norm, search_grams,
      created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, 'available', ?,
      ?, ?, ?, ?, ?,
      ?, ?
    )
    ON CONFLICT(source, source_id) DO UPDATE SET
      media_type = excluded.media_type,
      recording_version = CASE
        WHEN excluded.recording_version <> '' THEN excluded.recording_version
        ELSE tracks.recording_version
      END,
      title = excluded.title,
      artist_display = excluded.artist_display,
      album_display = excluded.album_display,
      duration_sec = COALESCE(excluded.duration_sec, tracks.duration_sec),
      language = COALESCE(excluded.language, tracks.language),
      media_ref = COALESCE(excluded.media_ref, tracks.media_ref),
      cover_ref = COALESCE(excluded.cover_ref, tracks.cover_ref),
      capabilities_json = excluded.capabilities_json,
      metadata_json = excluded.metadata_json,
      title_norm = excluded.title_norm,
      artist_norm = excluded.artist_norm,
      album_norm = excluded.album_norm,
      romanized_norm = excluded.romanized_norm,
      search_grams = excluded.search_grams,
      updated_at = excluded.updated_at
  `).bind(
    trackId,
    mediaType,
    source,
    sourceId,
    recordingVersion,
    title,
    artist,
    album,
    trackSnapshot.artistId ?? trackSnapshot.artist_id ?? null,
    trackSnapshot.albumId ?? trackSnapshot.album_id ?? null,
    trackSnapshot.trackNumber ?? trackSnapshot.track_number ?? null,
    trackSnapshot.discNumber ?? trackSnapshot.disc_number ?? null,
    durationSec,
    language,
    trackSnapshot.mimeType ?? trackSnapshot.mime_type ?? null,
    trackSnapshot.fileSize ?? trackSnapshot.file_size ?? null,
    mediaRef,
    coverRef,
    capabilitiesJson,
    metadataJson,
    ftsFields.title_norm,
    ftsFields.artist_norm,
    ftsFields.album_norm,
    ftsFields.romanized_norm,
    ftsFields.search_grams,
    now,
    now,
  );

  const registerStmt = db.prepare(`
    INSERT INTO account_track_registrations (account_id, track_id, registered_via, created_at)
    SELECT ?, id, ?, ?
    FROM tracks
    WHERE source = ? AND source_id = ?
    ON CONFLICT(account_id, track_id) DO NOTHING
  `).bind(accountId, String(via || 'play'), now, source, sourceId);

  await db.batch([upsertTrackStmt, registerStmt]);

  const row = await db.prepare('SELECT * FROM tracks WHERE source = ? AND source_id = ?')
    .bind(source, sourceId)
    .first();

  return {
    trackId: row.id,
    registeredVia: String(via || 'play'),
    track: formatUnifiedTrack(row),
  };
}

function pendingSourcePages(providers, cursor, sourceFilter) {
  if (sourceFilter || !cursor) return providers.map(provider => ({ provider, cursor: cursor ?? null }));
  const state = decodeCursor(cursor);
  if (!Array.isArray(state?.pending)) {
    throw new SourceError('INVALID_REQUEST', 'Invalid search cursor');
  }
  const available = new Map(providers.map(provider => [provider.id, provider]));
  return state.pending.flatMap(entry => {
    if (!Array.isArray(entry) || (entry[1] !== null && typeof entry[1] !== 'string')) {
      throw new SourceError('INVALID_REQUEST', 'Invalid search cursor');
    }
    const provider = available.get(entry[0]);
    if (!provider) return [];
    available.delete(provider.id);
    return [{ provider, cursor: entry[1] }];
  });
}

function formatExtensionRow(row, provider) {
  const alwaysEnabled = Boolean(provider?.alwaysEnabled);
  return {
    id: row.id,
    kind: row.kind,
    enabled: alwaysEnabled ? true : Boolean(row.enabled),
    epoch: row.epoch ?? '0',
    status: alwaysEnabled ? 'ready' : row.status,
    config: safeJsonParse(row.config_json, {}),
    revision: row.revision,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by ?? null,
    alwaysEnabled,
  };
}

function withPerSourceBudget(promiseFactory, timeoutMs, parentSignal) {
  const controller = new AbortController();
  let timer = null;
  let onParentAbort = null;

  const cleanup = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (parentSignal && onParentAbort) {
      parentSignal.removeEventListener('abort', onParentAbort);
      onParentAbort = null;
    }
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason ?? new Error('Aborted'));
    } else {
      onParentAbort = () => controller.abort(parentSignal.reason ?? new Error('Aborted'));
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const timeoutError = new SourceError('SOURCE_TIMEOUT', `Source timed out after ${timeoutMs}ms`, 504);
      controller.abort(timeoutError);
      reject(timeoutError);
    }, timeoutMs);
  });

  return Promise.race([
    Promise.resolve().then(() => promiseFactory(controller.signal)),
    timeoutPromise,
  ]).finally(cleanup);
}

export class SourceRegistry {
  constructor() {
    /** @type {Map<string, any>} */
    this.providers = new Map();
  }

  register(provider) {
    if (!provider || typeof provider.id !== 'string' || !provider.id.trim()) {
      throw new TypeError('SourceProvider must have a non-empty string id');
    }
    for (const fn of ['getStatus', 'search', 'getTrack', 'streamMedia']) {
      if (typeof provider[fn] !== 'function') {
        throw new TypeError(`SourceProvider '${provider.id}' must implement ${fn}()`);
      }
    }
    this.providers.set(provider.id, provider);
    return this;
  }

  get(id) {
    return this.providers.get(id) ?? null;
  }

  has(id) {
    return this.providers.has(id);
  }

  list() {
    return Array.from(this.providers.values());
  }

  async getExtensionState(db, id) {
    if (!db?.prepare) throw new SourceError('INTERNAL_ERROR', 'Database binding is required', 500);
    const row = await db.prepare(`
      SELECT id, kind, enabled, epoch, status, config_json, revision, updated_at, updated_by
      FROM extensions
      WHERE id = ?
    `).bind(id).first();
    const provider = this.get(id);
    if (!row) {
      if (provider?.alwaysEnabled) {
        return {
          id,
          kind: 'source',
          enabled: true,
          epoch: '1',
          status: 'ready',
          config: {},
          revision: 1,
          updatedAt: null,
          updatedBy: 'system',
          alwaysEnabled: true,
        };
      }
      return null;
    }
    return formatExtensionRow(row, provider);
  }

  async listExtensionStates(db, { kind = null } = {}) {
    if (!db?.prepare) throw new SourceError('INTERNAL_ERROR', 'Database binding is required', 500);
    const sql = kind
      ? 'SELECT id, kind, enabled, epoch, status, config_json, revision, updated_at, updated_by FROM extensions WHERE kind = ? ORDER BY id ASC'
      : 'SELECT id, kind, enabled, epoch, status, config_json, revision, updated_at, updated_by FROM extensions ORDER BY id ASC';
    const stmt = kind ? db.prepare(sql).bind(kind) : db.prepare(sql);
    const { results = [] } = await stmt.all();
    return results.map((row) => formatExtensionRow(row, this.get(row.id)));
  }

  async setExtensionState(db, id, patch = {}) {
    if (!db?.prepare) throw new SourceError('INTERNAL_ERROR', 'Database binding is required', 500);
    const provider = this.get(id);
    if (provider?.alwaysEnabled && patch.enabled === false) {
      throw new SourceError('CONFLICT', `Extension '${id}' is built-in and cannot be disabled`, 409);
    }

    const current = await db.prepare(`
      SELECT id, kind, enabled, epoch, status, config_json, revision, updated_at, updated_by
      FROM extensions
      WHERE id = ?
    `).bind(id).first();

    if (!current && !provider) {
      throw new SourceError('NOT_FOUND', `Extension '${id}' not found`, 404);
    }

    const now = new Date().toISOString();
    const prevEnabled = current ? Boolean(current.enabled) : Boolean(provider?.alwaysEnabled);
    const nextEnabled = provider?.alwaysEnabled
      ? true
      : (patch.enabled !== undefined ? Boolean(patch.enabled) : prevEnabled);

    let nextStatus = patch.status ?? (current ? current.status : 'disabled');
    if (patch.status !== undefined && !VALID_EXT_STATUSES.has(patch.status)) {
      throw new SourceError('INVALID_REQUEST', `Invalid extension status '${patch.status}'`, 400);
    }
    if (!nextEnabled && patch.status === undefined) {
      nextStatus = 'disabled';
    } else if (nextEnabled && patch.status === undefined && nextStatus === 'disabled') {
      nextStatus = 'ready';
    }
    if (provider?.alwaysEnabled) {
      nextStatus = 'ready';
    }

    const nextConfig = patch.config !== undefined
      ? JSON.stringify(patch.config ?? {})
      : (current?.config_json ?? '{}');

    const stateChanged = !current
      || prevEnabled !== nextEnabled
      || current.status !== nextStatus
      || Boolean(patch.bumpEpoch);
    const currentEpochNum = Number.parseInt(current?.epoch ?? '0', 10);
    const nextEpoch = patch.epoch !== undefined
      ? String(patch.epoch)
      : stateChanged
        ? String((Number.isFinite(currentEpochNum) ? currentEpochNum : 0) + 1)
        : (current?.epoch ?? '0');

    const updatedBy = patch.updatedBy ?? null;

    if (!current) {
      await db.prepare(`
        INSERT INTO extensions (id, kind, enabled, epoch, status, config_json, revision, updated_at, updated_by)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
      `).bind(id, patch.kind || 'source', nextEnabled ? 1 : 0, nextEpoch, nextStatus, nextConfig, now, updatedBy).run();
    } else {
      await db.prepare(`
        UPDATE extensions
        SET enabled = ?, epoch = ?, status = ?, config_json = ?, revision = revision + 1, updated_at = ?, updated_by = ?
        WHERE id = ?
      `).bind(nextEnabled ? 1 : 0, nextEpoch, nextStatus, nextConfig, now, updatedBy, id).run();
    }

    return this.getExtensionState(db, id);
  }

  /**
   * Fan out search concurrently across enabled SourceProviders with independent per-source timeouts.
   * Partial provider failures emit `sourceWarnings` without failing other sources.
   */
  async searchAll(ctx, opts = {}) {
    const query = String(opts.query ?? '');
    const type = opts.type || 'all';
    const sourceFilter = opts.source ? String(opts.source).trim() : null;
    const limit = Math.min(100, Math.max(1, Number.parseInt(String(opts.limit ?? 20), 10) || 20));
    const timeoutMs = Math.max(50, Number.parseInt(String(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS), 10) || DEFAULT_TIMEOUT_MS);
    const parentSignal = opts.signal ?? null;

    const statesList = ctx?.db ? await this.listExtensionStates(ctx.db, { kind: 'source' }) : [];
    const stateMap = new Map(statesList.map((s) => [s.id, s]));

    const sourceWarnings = [];
    const activeProviders = [];

    if (sourceFilter) {
      const provider = this.get(sourceFilter);
      if (!provider) {
        sourceWarnings.push({
          source: sourceFilter,
          code: 'SOURCE_NOT_FOUND',
          message: `Unknown source '${sourceFilter}'`,
        });
      } else {
        const ext = stateMap.get(provider.id);
        if (!provider.alwaysEnabled && (!ext || !ext.enabled || ext.status === 'disabled')) {
          sourceWarnings.push({
            source: provider.id,
            code: 'SOURCE_DISABLED',
            message: `Source '${provider.id}' is disabled`,
          });
        } else if (!provider.alwaysEnabled && ext?.status === 'auth_expired') {
          sourceWarnings.push({
            source: provider.id,
            code: 'SOURCE_AUTH_EXPIRED',
            message: `Source '${provider.id}' authentication expired`,
          });
        } else if (!provider.alwaysEnabled && ext?.status === 'error') {
          sourceWarnings.push({
            source: provider.id,
            code: 'SOURCE_UNAVAILABLE',
            message: `Source '${provider.id}' is currently unavailable`,
          });
        } else {
          activeProviders.push(provider);
        }
      }
    } else {
      for (const provider of this.providers.values()) {
        const ext = stateMap.get(provider.id);
        if (provider.alwaysEnabled) {
          activeProviders.push(provider);
          continue;
        }
        if (!ext || !ext.enabled || ext.status === 'disabled') {
          continue;
        }
        if (ext.status === 'auth_expired') {
          sourceWarnings.push({
            source: provider.id,
            code: 'SOURCE_AUTH_EXPIRED',
            message: `Source '${provider.id}' authentication expired`,
          });
          continue;
        }
        if (ext.status === 'error') {
          sourceWarnings.push({
            source: provider.id,
            code: 'SOURCE_UNAVAILABLE',
            message: `Source '${provider.id}' is currently unavailable`,
          });
          continue;
        }
        activeProviders.push(provider);
      }
    }

    const pending = pendingSourcePages(activeProviders, opts.cursor, sourceFilter);
    if (pending.length === 0) {
      return { tracks: [], artists: [], albums: [], nextCursor: null, sourceWarnings };
    }

    const selected = pending.slice(0, limit);
    const nextPages = pending.slice(limit).map(({ provider, cursor }) => [provider.id, cursor]);
    const perSourceLimit = Math.floor(limit / selected.length);
    const remainder = limit % selected.length;

    const settled = await Promise.all(
      selected.map(async ({ provider, cursor }, index) => {
        try {
          const res = await withPerSourceBudget(
            (signal) => provider.search(ctx, {
              query,
              type,
              language: opts.language,
              limit: perSourceLimit + Number(index < remainder),
              cursor,
              signal,
            }),
            timeoutMs,
            parentSignal,
          );
          return { providerId: provider.id, cursor, ok: true, data: res || {} };
        } catch (err) {
          return {
            providerId: provider.id,
            ok: false,
            warning: {
              source: provider.id,
              code: err?.code || (err?.name === 'AbortError' ? 'SOURCE_TIMEOUT' : 'SOURCE_UNAVAILABLE'),
              message: err?.message || `Source '${provider.id}' search failed`,
            },
          };
        }
      }),
    );

    const tracks = [];
    const artists = [];
    const albums = [];
    const seenTrackIds = new Set();
    const seenArtistIds = new Set();
    const seenAlbumIds = new Set();

    for (const item of settled) {
      if (!item.ok) {
        sourceWarnings.push(item.warning);
        continue;
      }
      const data = item.data;
      if (data.warning) {
        sourceWarnings.push({ source: item.providerId, ...data.warning });
      }
      if (Array.isArray(data.tracks)) {
        for (const t of data.tracks) {
          if (t && !seenTrackIds.has(t.id)) {
            seenTrackIds.add(t.id);
            tracks.push(t);
          }
        }
      }
      if (Array.isArray(data.artists)) {
        for (const a of data.artists) {
          if (a && !seenArtistIds.has(a.id)) {
            seenArtistIds.add(a.id);
            artists.push(a);
          }
        }
      }
      if (Array.isArray(data.albums)) {
        for (const al of data.albums) {
          if (al && !seenAlbumIds.has(al.id)) {
            seenAlbumIds.add(al.id);
            albums.push(al);
          }
        }
      }
      if (data.nextCursor && data.nextCursor !== item.cursor) {
        nextPages.push([item.providerId, data.nextCursor]);
      }
    }

    const nextCursor = nextPages.length === 0 ? null
      : sourceFilter ? nextPages[0][1] : encodeCursor({ pending: nextPages });

    return {
      tracks,
      artists,
      albums,
      nextCursor,
      sourceWarnings,
    };
  }
}
