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

function finiteTrackGainDb(value) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) && num >= -60 && num <= 30 ? num : null;
}

function finiteTrackPeak(value) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 && num <= 16 ? num : null;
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
  const trackGainDb = finiteTrackGainDb(row.replaygain_track_db ?? row.trackGainDb);
  const trackPeak = finiteTrackPeak(row.replaygain_track_peak ?? row.trackPeak);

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
    trackGainDb,
    trackPeak,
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
  const photo = artistPhotoPath(row.id, picture?.ref, artistPhotos?.revision);
  const thumbnailUrl = formatCoverUrl(row.thumbnail_ref);
  if (photo && ['commons', 'kugou'].includes(picture.source)) {
    const { source, credit, license, licenseUrl, pageUrl } = picture;
    metadata.artistPhotos = { photo: { source, credit, license, licenseUrl, pageUrl } };
  }
  return {
    id: row.id,
    source: row.source ?? 'local',
    sourceId: row.source_id ?? row.sourceId ?? row.id,
    name: metadata.displayName || row.name || '',
    coverUrl: photo ?? (row.coverUrl !== undefined ? row.coverUrl : formatCoverUrl(row.cover_ref ?? null)),
    ...(thumbnailUrl && { thumbnailUrl }),
    metadata,
  };
}

export function formatUnifiedAlbum(row) {
  const metadata = row.metadata ?? safeJsonParse(row.metadata_json, {});
  return {
    id: row.id,
    source: row.source ?? 'local',
    sourceId: row.source_id ?? row.sourceId ?? row.id,
    title: metadata.displayName || row.title || '',
    artist: row.artist_display ?? row.artist ?? '',
    artistId: row.artist_id ?? row.artistId ?? null,
    year: row.year ?? null,
    coverUrl: row.coverUrl !== undefined ? row.coverUrl : formatCoverUrl(row.cover_ref ?? null),
    metadata,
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
    ...(row.kind === 'source' && { capabilities: {
      search: Boolean(provider?.search), details: Boolean(provider?.getTrack), stream: Boolean(provider?.streamMedia),
      lyrics: Boolean(provider?.getTrack), manageTracks: Boolean(provider?.createTrackIdempotent || provider?.manageArchivedTracks),
    } }),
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

const ENTITY_KIND_MAP = Object.freeze({
  track: 'track',
  tracks: 'track',
  artist: 'artist',
  artists: 'artist',
  album: 'album',
  albums: 'album',
});

function defaultIdPrefixes(id) {
  const short = id === 'local' ? 'loc' : id;
  return Object.freeze({
    track: `trk_${short}_`,
    artist: `art_${short}_`,
    album: `alb_${short}_`,
  });
}

function normalizeProviderMeta(provider) {
  const defaults = defaultIdPrefixes(provider.id);
  const idPrefixes = Object.freeze({
    track: provider.idPrefixes?.track ?? defaults.track,
    artist: provider.idPrefixes?.artist ?? defaults.artist,
    album: provider.idPrefixes?.album ?? defaults.album,
  });
  const isExternal = provider.isExternal !== undefined
    ? Boolean(provider.isExternal)
    : !provider.alwaysEnabled;
  const displayName = typeof provider.displayName === 'string' && provider.displayName.trim()
    ? provider.displayName.trim()
    : provider.id;

  if (Object.isExtensible(provider)) {
    if (provider.isExternal === undefined) provider.isExternal = isExternal;
    if (provider.displayName === undefined) provider.displayName = displayName;
    if (provider.idPrefixes === undefined) provider.idPrefixes = idPrefixes;
  }

  return Object.freeze({ isExternal, displayName, idPrefixes });
}

function matchProviderId(provider, meta, id, kind) {
  if (typeof provider.parseId === 'function') {
    const sourceId = provider.parseId(id, kind);
    return typeof sourceId === 'string' && sourceId.length > 0 ? { provider, sourceId } : null;
  }
  const prefix = meta?.idPrefixes?.[kind];
  if (prefix && id.startsWith(prefix)) {
    const sourceId = id.slice(prefix.length);
    if (sourceId.length > 0) return { provider, sourceId };
  }
  return null;
}

export class SourceRegistry {
  constructor() {
    /** @type {Map<string, any>} */
    this.providers = new Map();
    /** @type {Map<string, { isExternal: boolean, displayName: string, idPrefixes: { track: string, artist: string, album: string } }>} */
    this.providerMeta = new Map();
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
    const meta = normalizeProviderMeta(provider);
    this.providers.set(provider.id, provider);
    this.providerMeta.set(provider.id, meta);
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

  externalProviders() {
    return this.list().filter((provider) => Boolean(this.providerMeta.get(provider.id)?.isExternal));
  }

  validSourceIds() {
    return Array.from(this.providers.keys());
  }

  resolveById(id, kind = 'track') {
    if (typeof id !== 'string' || !id) return null;
    const normalizedKind = ENTITY_KIND_MAP[kind];
    if (!normalizedKind) return null;

    const builtIn = [];
    for (const provider of this.providers.values()) {
      const meta = this.providerMeta.get(provider.id);
      if (!meta?.isExternal) {
        builtIn.push([provider, meta]);
        continue;
      }
      const matched = matchProviderId(provider, meta, id, normalizedKind);
      if (matched) return matched;
    }

    for (const [provider, meta] of builtIn) {
      const matched = matchProviderId(provider, meta, id, normalizedKind);
      if (matched) return matched;
    }

    return null;
  }

  isColdExternalTrackId(id) {
    const resolved = this.resolveById(id, 'track');
    return Boolean(resolved && this.providerMeta.get(resolved.provider.id)?.isExternal);
  }

  async resolveUnavailableStates(ctx, sources) {
    const requested = new Set(sources ?? []);
    const targets = [];
    for (const sourceId of requested) {
      const provider = this.get(sourceId);
      if (!provider || !this.providerMeta.get(sourceId)?.isExternal) continue;
      targets.push(provider);
    }

    const entries = await Promise.all(
      targets.map(async (provider) => {
        if (typeof provider.getUnavailableTrackState === 'function') {
          const state = await provider.getUnavailableTrackState(ctx);
          return state && state.status !== 'available' ? [provider.id, state] : null;
        }
        const status = await provider.getStatus(ctx);
        const resolved = resolveTrackAvailability({ availability: 'available' }, status);
        return resolved.status !== 'available' ? [provider.id, resolved] : null;
      }),
    );

    const result = new Map();
    for (const entry of entries) {
      if (entry) result.set(entry[0], entry[1]);
    }
    return result;
  }

  async readyExternalSources(ctx) {
    const externals = this.externalProviders();
    const statuses = await Promise.all(
      externals.map(async (provider) => {
        const state = await provider.getStatus(ctx);
        const ready = Boolean(state?.enabled) && state?.status === 'ready' && state?.connected !== false;
        return ready ? provider.id : null;
      }),
    );
    return statuses.filter(Boolean);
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

    // A query scoped to a built-in, always-enabled source never needs external account state.
    const fixed = sourceFilter && this.get(sourceFilter)?.alwaysEnabled;
    const statesList = ctx?.db && !fixed ? await this.listExtensionStates(ctx.db, { kind: 'source' }) : [];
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
    // A single selected source keeps the full page budget; fan-out only
    // splits the budget fairly when multiple providers are queried together.
    const perSourceLimit = Math.max(1, Math.floor(limit / selected.length));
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
