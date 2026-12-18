import { createYouTubeCache } from './cache.js';
import { DEFAULT_YOUTUBE_CONFIG } from './config.js';
import {
  TRACK_ID_PREFIX,
  YOUTUBE_SOURCE_ID,
  YouTubeError,
  extractBrowseId,
  extractVideoId,
  publicError,
  raceWithSignal,
  resolveCtx,
} from './core.js';
import {
  assertEpochCurrent,
  assertExtensionReady,
  availabilityOfState,
  markAuthExpired,
  readExtensionState,
} from './extension-store.js';
import { resolveYouTubeLyrics } from './lyric-source.js';
import { streamThroughRuntime } from './media.js';
import {
  DEFAULT_AVAILABILITY,
  YOUTUBE_TRACK_CAPABILITIES,
  toUnifiedTrackDTO,
} from './normalize.js';
import { SearchContinuationError } from './pagination.js';
import { createYouTubeService } from './service.js';

export {
  DEFAULT_YOUTUBE_CONFIG,
  DEFAULT_AVAILABILITY,
  YOUTUBE_SOURCE_ID,
  YOUTUBE_TRACK_CAPABILITIES,
  YouTubeError,
  publicError,
  toUnifiedTrackDTO,
};

export {
  disconnectConnection,
  getYouTubeExtensionStatus,
  importConnection,
  pollDeviceOAuth,
  safeDeviceDisplay,
  setYouTubeEnabled,
  startDeviceOAuth,
  updateYouTubeConfig,
} from './admin.js';

function mapSearchType(type = 'all') {
  switch (type) {
    case 'tracks':
    case 'track':
    case 'song':
      return 'song';
    case 'artists':
    case 'artist':
      return 'artist';
    case 'albums':
    case 'album':
      return 'album';
    case 'video':
    case 'videos':
      return 'video';
    case 'all':
    case undefined:
    case null:
      return 'all';
    default:
      throw new YouTubeError('INVALID_REQUEST', 400, `Unsupported search type: ${type}`);
  }
}

function parseCursor(cursor) {
  if (cursor === undefined || cursor === null || cursor === '') return 0;
  if (typeof cursor === 'number' && Number.isSafeInteger(cursor) && cursor >= 0) return cursor;
  if (typeof cursor === 'string' && /^\d+$/u.test(cursor)) return Number(cursor);
  throw new YouTubeError('INVALID_REQUEST', 400, 'Invalid search cursor');
}

function parseLimit(limit) {
  if (limit === undefined || limit === null) return 20;
  const value = Number(limit);
  if (!Number.isSafeInteger(value) || value < 1 || value > 100) {
    throw new YouTubeError('INVALID_REQUEST', 400, 'Invalid search limit');
  }
  return value;
}

function applyTrackAvailability(track, availability) {
  return {
    ...track,
    availability: { ...availability },
  };
}

async function readMetadataState(ctx) {
  const state = await readExtensionState(ctx);
  if (!state.enabled || state.status === 'disabled' || !state.epoch) {
    throw new YouTubeError('SOURCE_DISABLED', 503, 'YouTube Music source is disabled');
  }
  if (state.status === 'error') {
    throw new YouTubeError('SOURCE_UNAVAILABLE', 503, 'YouTube Music source is in error state');
  }
  return state;
}

async function assertMetadataEpochCurrent(ctx, state) {
  const { db } = resolveCtx(ctx);
  const row = await db.prepare('SELECT enabled, status, epoch FROM extensions WHERE id = ?')
    .bind(YOUTUBE_SOURCE_ID)
    .first();
  if (!row || !row.enabled || row.status === 'disabled' || !row.epoch) {
    throw new YouTubeError('SOURCE_DISABLED', 503, 'YouTube Music source was disabled during request');
  }
  if (row.epoch !== state.epoch) {
    throw new YouTubeError('CONFLICT', 409, 'YouTube Music extension epoch changed during request');
  }
}

export function createYouTubeSourceProvider(factoryOptions = {}) {
  const createService = factoryOptions.createService || createYouTubeService;

  function buildService(ctx, state, { streaming = false } = {}) {
    const { env, executionContext, services } = resolveCtx(ctx);
    const mergedServices = { ...factoryOptions.services, ...services };
    const cache = mergedServices.cache || createYouTubeCache(env);
    return createService({
      env,
      credentials: state.binding?.credentials || null,
      epoch: state.epoch,
      ctx: executionContext,
      services: { ...mergedServices, cache },
      config: state.config,
      onAuthExpired: () => {
        if (!streaming) return markAuthExpired(ctx, state.epoch);
        if (typeof executionContext?.waitUntil === 'function') {
          executionContext.waitUntil(markAuthExpired(ctx, state.epoch).catch(() => {}));
        }
      },
    });
  }

  return Object.freeze({
    id: YOUTUBE_SOURCE_ID,
    alwaysEnabled: false,
    manageArchivedTracks: true,

    async getStatus(ctx) {
      const { env } = resolveCtx(ctx);
      const state = await readExtensionState(ctx);
      return {
        id: state.id,
        kind: state.kind,
        enabled: state.enabled,
        status: state.status,
        epoch: state.epoch,
        revision: state.revision,
        config: state.config,
        connected: state.hasCredentials && !state.authExpired,
        hasCredentials: state.hasCredentials,
        connectedAt: state.connectedAt,
        needsReconnect: state.needsReconnect,
        cacheAvailable: Boolean(env?.YTM_KV),
        updatedAt: state.updatedAt,
      };
    },

    async search(ctx, { query, type = 'all', limit = 20, cursor = null, signal } = {}) {
      signal?.throwIfAborted?.();
      const state = await readMetadataState(ctx);
      const filter = mapSearchType(type);
      const offset = parseCursor(cursor);
      const pageLimit = parseLimit(limit);
      const service = buildService(ctx, state);
      const availability = availabilityOfState(state);

      let raw;
      let warning = state.authExpired
        ? { source: YOUTUBE_SOURCE_ID, code: 'SOURCE_AUTH_EXPIRED', reason: 'SOURCE_AUTH_EXPIRED' }
        : null;

      try {
        raw = await service.search(query, {
          filter,
          hl: state.config.metadataLanguage,
          offset,
          limit: pageLimit,
          signal,
        });
      } catch (error) {
        if (error instanceof SearchContinuationError) {
          throw new YouTubeError('SOURCE_UNAVAILABLE', 502, 'YouTube search continuation unavailable');
        }
        throw error;
      }

      signal?.throwIfAborted?.();
      await assertMetadataEpochCurrent(ctx, state);

      let tracks = filter === 'artist' || filter === 'album'
        ? []
        : (raw.tracks || []).slice(offset, offset + pageLimit).map(track => applyTrackAvailability(track, availability));
      const artists = filter === 'song' || filter === 'album' || filter === 'video'
        ? []
        : (raw.artists || []).slice(offset, offset + pageLimit);
      const albums = filter === 'song' || filter === 'artist' || filter === 'video'
        ? []
        : (raw.albums || []).slice(offset, offset + pageLimit);

      // Explicit regional presets use the localized titles returned by the music source.
      if (state.config.enrichOriginalTitles === true && tracks.length > 0 && typeof service.projectSearchDisplayTitles === 'function') {
        tracks = await service.projectSearchDisplayTitles(tracks, { signal });
        signal?.throwIfAborted?.();
        await assertMetadataEpochCurrent(ctx, state);
      }

      if (raw.continuationError && !warning) {
        warning = {
          source: YOUTUBE_SOURCE_ID,
          code: 'YOUTUBE_SEARCH_CONTINUATION_PARTIAL',
          reason: raw.continuationError.cause?.code || 'SOURCE_UNAVAILABLE',
        };
      }

      let nextCursor = null;
      if (raw.hasMore) {
        const consumed = filter === 'song' || filter === 'video'
          ? (tracks.length || pageLimit)
          : filter === 'artist'
            ? (artists.length || pageLimit)
            : filter === 'album'
              ? (albums.length || pageLimit)
              : pageLimit;
        nextCursor = String(offset + consumed);
      }

      return {
        tracks,
        artists,
        albums,
        nextCursor,
        warning,
      };
    },

    async getTrack(ctx, sourceId, { signal, creditEvidence = false } = {}) {
      signal?.throwIfAborted?.();
      const state = await readMetadataState(ctx);
      const videoId = extractVideoId(sourceId);
      const service = buildService(ctx, state);
      const availability = availabilityOfState(state);

      let track = await service.song(videoId, { hl: state.config.metadataLanguage, signal });
      if (track && !track.language && creditEvidence && service.cachedAudioLanguage) {
        const language = await service.cachedAudioLanguage(videoId).catch(() => null);
        if (language) track = { ...track, language };
      }
      signal?.throwIfAborted?.();
      await assertMetadataEpochCurrent(ctx, state);

      if (!track) return null;
      track = applyTrackAvailability(track, availability);

      if (state.config.enrichOriginalTitles === true && typeof service.projectSearchDisplayTitles === 'function') {
        [track] = await service.projectSearchDisplayTitles([track], { signal });
        signal?.throwIfAborted?.();
        await assertMetadataEpochCurrent(ctx, state);
      }

      const { kind: _kind, ...dto } = track;
      return dto;
    },

    async getArtist(ctx, sourceId, { limit = 20, cursor = null, signal } = {}) {
      signal?.throwIfAborted?.();
      const state = await readMetadataState(ctx);
      const browseId = extractBrowseId(sourceId, 'artist');
      const offset = parseCursor(cursor);
      const pageLimit = parseLimit(limit);
      const service = buildService(ctx, state);
      const availability = availabilityOfState(state);

      const artist = await service.artist(browseId, {
        hl: state.config.metadataLanguage,
        offset,
        limit: pageLimit,
        signal,
      });
      signal?.throwIfAborted?.();
      await assertMetadataEpochCurrent(ctx, state);
      if (!artist) return null;

      let tracks = (artist.tracks || []).slice(offset, offset + pageLimit)
        .map(track => applyTrackAvailability(track, availability));
      if (state.config.enrichOriginalTitles === true && tracks.length > 0 && typeof service.projectSearchDisplayTitles === 'function') {
        tracks = await service.projectSearchDisplayTitles(tracks, { signal });
        signal?.throwIfAborted?.();
        await assertMetadataEpochCurrent(ctx, state);
      }

      return {
        ...artist,
        tracks,
        nextCursor: artist.hasMore ? String(offset + (tracks.length || pageLimit)) : null,
      };
    },

    async getAlbum(ctx, sourceId, { signal } = {}) {
      signal?.throwIfAborted?.();
      const state = await readMetadataState(ctx);
      const browseId = extractBrowseId(sourceId, 'album');
      const service = buildService(ctx, state);
      const availability = availabilityOfState(state);

      const album = await service.album(browseId, { hl: state.config.metadataLanguage, signal });
      signal?.throwIfAborted?.();
      await assertMetadataEpochCurrent(ctx, state);
      if (!album) return null;

      let tracks = (album.tracks || []).map(track => applyTrackAvailability(track, availability));
      if (state.config.enrichOriginalTitles === true && tracks.length > 0 && typeof service.projectSearchDisplayTitles === 'function') {
        tracks = await service.projectSearchDisplayTitles(tracks, { signal });
        signal?.throwIfAborted?.();
        await assertMetadataEpochCurrent(ctx, state);
      }

      return {
        ...album,
        tracks,
      };
    },

    // Hot path: ZERO D1 writes. Verifies extensions enabled/epoch before and after
    // resolving from YTM_KV (or isolate LRU fallback) and proxying googlevideo.com.
    async streamMedia(ctx, trackRowOrRef, request, { expectedEpoch } = {}) {
      if (!request || typeof request.method !== 'string') {
        throw new YouTubeError('INVALID_REQUEST', 400, 'Missing Request object');
      }
      request.signal?.throwIfAborted?.();
      const videoId = extractVideoId(trackRowOrRef);
      const state = await assertExtensionReady(ctx, { requireCredentials: true });
      if (expectedEpoch !== undefined && state.epoch !== expectedEpoch) {
        throw new YouTubeError('CONFLICT', 409, 'YouTube Music extension epoch changed during request');
      }
      const { env } = resolveCtx(ctx);
      const namespace = factoryOptions.useMediaRuntime === false ? null : env.YTM_MEDIA_RUNTIME;

      const response = namespace
        ? await streamThroughRuntime(namespace, request, videoId, state.epoch)
        : await buildService(ctx, state, { streaming: true }).stream(request, videoId);
      try {
        request.signal?.throwIfAborted?.();
        await assertEpochCurrent(ctx, state.epoch);
      } catch (error) {
        await response.body?.cancel().catch(() => {});
        throw error;
      }
      return response;
    },

    async fetchLyrics(ctx, track, { signal, targetLanguage } = {}) {
      signal?.throwIfAborted?.();
      const state = await readMetadataState(ctx);
      if (!state.config.lyricsEnabled) return null;
      const service = buildService(ctx, state);
      const result = await resolveYouTubeLyrics({
        service,
        config: state.config,
        track,
        signal,
        targetLanguage,
      });
      signal?.throwIfAborted?.();
      await assertMetadataEpochCurrent(ctx, state);
      return result;
    },

    async prepareTrackLyrics(ctx, track) {
      const authorized = ctx?.accountId && (ctx.session?.mode === 'normal' && ctx.session.account?.accountId === ctx.accountId
        || ctx.subsonicLyrics === true);
      if (!authorized || track?.source !== YOUTUBE_SOURCE_ID || track.availability !== 'available'
        || track.media_type !== 'audio' || !/^[\w-]{11}$/u.test(track.sourceId ?? '')
        || track.id !== `${TRACK_ID_PREFIX}${track.sourceId}`) return null;
      const state = await readExtensionState(ctx);
      if (!state.config.lyricsEnabled || availabilityOfState(state).status !== 'available') return null;
      return async ({ signal, targetLanguage } = {}) => {
        signal?.throwIfAborted?.();
        const result = await raceWithSignal(resolveYouTubeLyrics({ service: buildService(ctx, state), config: state.config,
          track, signal, targetLanguage, workbench: true }), signal);
        // A Workbench operation uses its admitted provider snapshot. Playback
        // retains its separate live session and extension epoch guard.
        signal?.throwIfAborted?.();
        return result?.document ?? null;
      };
    },

    async proxyCoverImage(ctx, request) {
      request.signal?.throwIfAborted?.();
      const state = await readMetadataState(ctx);
      const rawUrl = new URL(request.url).searchParams.get('url');
      const service = buildService(ctx, state);
      const response = await service.image(request, rawUrl);
      try {
        request.signal?.throwIfAborted?.();
        await assertMetadataEpochCurrent(ctx, state);
      } catch (error) {
        await response.body?.cancel().catch(() => {});
        throw error;
      }
      return response;
    },
  });
}

export const youtubeSourceProvider = createYouTubeSourceProvider();
