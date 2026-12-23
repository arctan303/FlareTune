import { lyricTranslationLanguageMatches } from '../../../../shared/lyricSources.js';
import { decodeKrcPayload } from '../../utils/krcDecoder.js';
import { parseKrcTranslationLines } from '../../utils/krcTranslation.js';
import { createLyricDocument, LYRIC_DOCUMENT_LIMITS } from '../../utils/lyricDocument.js';
import {
  KUGOU_SOURCE_ID,
  KugouError,
  fetchKrcLyrics,
  fetchTrackMetaBySourceId,
  refreshAuthToken,
  searchSongs,
} from './client.js';
import {
  ALBUM_ID_PREFIX,
  ARTIST_ID_PREFIX,
  COVER_PROXY_PREFIX,
  backfillArtistIdOnSongs,
  extractNumericCatalogId,
  fetchAlbumInfo,
  fetchAlbumSongs,
  fetchArtistAlbums,
  fetchArtistInfo,
  fetchArtistSongs,
  proxiedCoverUrl,
  searchAlbums,
  searchArtists,
} from './catalog.js';
import {
  assertKugouEpochCurrent,
  assertKugouReady,
  availabilityOfKugouState,
  markKugouAuthExpired,
  persistRefreshedKugouCredentials,
  readKugouState,
  resolveKugouCtx,
} from './extension-store.js';
import { handleKugouAdminRoute } from './admin.js';
import { createPlayUrlCache, proxyKugouCoverImage, resolveRequestedQuality, streamKugouMedia } from './media.js';

export { KugouError, KUGOU_SOURCE_ID } from './client.js';
export {
  disconnectKugou,
  getKugouExtensionStatus,
  handleKugouAdminRoute,
  pollKugouQrLogin,
  setKugouEnabled,
  startKugouQrLogin,
  updateKugouConfig,
} from './admin.js';

const TRACK_ID_PREFIX = 'trk_kugou_';
const KUGOU_ID_PREFIXES = Object.freeze({
  track: TRACK_ID_PREFIX,
  artist: ARTIST_ID_PREFIX,
  album: ALBUM_ID_PREFIX,
});
const SOURCE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u;
const NUMERIC_SOURCE_ID_PATTERN = /^\d+$/u;
const MAX_TRACK_CACHE_ENTRIES = 512;
const MAX_KV_WARM_TRACKS = 10;
const KV_WARM_DEDUPE_MS = 20 * 60 * 1000;
const KUGOU_SEARCH_PAGE_SIZE = 50;
const KUGOU_SEARCH_MAX_WINDOW_PAGES = 4;
const TRACK_KV_TTL_SECONDS = 3600;
const ARTIST_KV_TTL_SECONDS = 86400;
const MAX_KRC_COMPRESSED_BYTES = 2_000_000;
const TOKEN_REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000;
const TOKEN_REFRESH_COOLDOWN_MS = 5 * 60 * 1000;

function toUnifiedTrack(song, availability) {
  const id = `${TRACK_ID_PREFIX}${song.sourceId}`;
  const artists = (song.artists || []).map((a) => ({
    id: a.id ? `${ARTIST_ID_PREFIX}${a.id}` : null,
    sourceId: a.id || null,
    name: a.name,
  }));
  const primaryArtistId = artists.find((a) => a.id)?.id || null;
  const albumId = song.albumId ? `${ALBUM_ID_PREFIX}${song.albumId}` : null;
  return {
    id,
    source: KUGOU_SOURCE_ID,
    sourceId: song.sourceId,
    mediaType: 'audio',
    recordingVersion: song.hashes?.flac || song.hashes?.['320'] || song.hashes?.['128'] || 'v1',
    title: song.title,
    artist: song.artistDisplay || artists.map((a) => a.name).join(' / '),
    album: song.albumName || '',
    artistId: primaryArtistId,
    albumId,
    artists,
    trackNumber: song.trackNumber ?? null,
    discNumber: song.discNumber ?? null,
    duration: song.durationSec ?? null,
    language: song.language ?? null,
    coverUrl: proxiedCoverUrl(song.coverUrl),
    mediaUrl: `/media/tracks/${encodeURIComponent(id)}`,
    capabilities: { stream: true, seek: true, cacheable: false, offline: false },
    availability: { ...availability },
    hashes: { ...song.hashes },
    privilege: song.privilege ?? 0,
    payType: song.payType ?? 0,
  };
}

function parseKrcToDocument(krcText, track, { targetLanguage } = {}) {
  const text = String(krcText || '').replace(/\r\n?/gu, '\n');
  const globalOffsetMatch = text.match(/^\[offset:([-+]?\d+)\]/mi);
  const globalOffsetMs = globalOffsetMatch ? Number(globalOffsetMatch[1]) : 0;
  const lines = [];

  for (const rawLine of text.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^\[[A-Za-z][\w-]*:/u.test(trimmed)) continue;
    const match = rawLine.trimStart().match(/^\[(\d+),(\d+)\](.*)$/u);
    if (!match) continue;
    const rawStartMs = Number(match[1]) + globalOffsetMs;
    const lineDurationMs = Number(match[2]);
    if (lineDurationMs < 0) continue;
    const lineStartMs = Math.max(0, rawStartMs);
    const payload = match[3];
    const words = [];
    const tags = [...payload.matchAll(/<(\d+),(\d+),\d+>/gu)];
    for (let i = 0; i < tags.length; i += 1) {
      const tag = tags[i];
      const nextIndex = tags[i + 1]?.index ?? payload.length;
      const wordText = payload.slice(tag.index + tag[0].length, nextIndex);
      const startTime = (lineStartMs + Number(tag[1])) / 1000;
      const endTime = startTime + Number(tag[2]) / 1000;
      words.push({ text: wordText, startTime, endTime });
    }
    const lineText = tags.length > 0 ? words.map((w) => w.text).join('') : payload;
    lines.push({
      time: lineStartMs / 1000,
      endTime: (lineStartMs + lineDurationMs) / 1000,
      text: lineText,
      ...(words.length > 0 ? { words } : {}),
    });
  }

  if (lines.length === 0) return null;
  const translations = parseKrcTranslationLines(text, lines.length);
  const includeKrcTranslation = Boolean(translations)
    && (!targetLanguage || lyricTranslationLanguageMatches('zh', targetLanguage));
  if (includeKrcTranslation) {
    for (let i = 0; i < lines.length; i += 1) {
      const tlyric = String(translations[i] || '').trim();
      if (tlyric) lines[i].tlyric = tlyric;
    }
  }

  return createLyricDocument({
    source: KUGOU_SOURCE_ID,
    format: 'krc',
    lines,
    providerMeta: {
      providerLyricId: track.id,
      matchedTitle: track.title || '',
      matchedArtist: track.artist || '',
      matchedDuration: track.duration ?? null,
      ...(includeKrcTranslation ? {
        translationLanguage: 'zh',
        translationProvider: 'kugou',
        ...(globalOffsetMs ? { krcOffsetMs: globalOffsetMs } : {}),
      } : {}),
    },
  });
}

function extractSourceId(trackRowOrRef) {
  if (typeof trackRowOrRef === 'string') {
    const raw = trackRowOrRef.startsWith(TRACK_ID_PREFIX)
      ? trackRowOrRef.slice(TRACK_ID_PREFIX.length)
      : trackRowOrRef;
    if (SOURCE_ID_PATTERN.test(raw)) return raw;
    throw new KugouError('INVALID_REQUEST', 'Invalid KuGou track ID', 400);
  }
  if (trackRowOrRef && typeof trackRowOrRef === 'object') {
    const candidate = trackRowOrRef.sourceId || trackRowOrRef.source_id || trackRowOrRef.id;
    if (typeof candidate === 'string') return extractSourceId(candidate);
  }
  throw new KugouError('INVALID_REQUEST', 'Missing KuGou track reference', 400);
}

function hasCompleteArtistIds(song) {
  return Array.isArray(song?.artists) && song.artists.length > 0
    && song.artists.every((artist) => artist && typeof artist.name === 'string' && (artist.id || artist.sourceId));
}

function normalizeSearchType(type = 'all') {
  switch (type) {
    case 'all':
    case undefined:
    case null:
      return 'all';
    case 'tracks':
    case 'track':
    case 'song':
      return 'tracks';
    case 'artists':
    case 'artist':
      return 'artists';
    case 'albums':
    case 'album':
      return 'albums';
    default:
      throw new KugouError('INVALID_REQUEST', `Unsupported search type: ${type}`, 400);
  }
}

function parsePageCursor(cursor) {
  if (cursor === undefined || cursor === null || cursor === '') return 1;
  const raw = String(cursor).trim();
  if (/^\d+$/u.test(raw)) {
    const page = Number.parseInt(raw, 10);
    if (Number.isSafeInteger(page) && page >= 1) return page;
  }
  throw new KugouError('INVALID_REQUEST', 'Invalid KuGou page cursor', 400);
}

function parseSearchOffsetCursor(cursor) {
  if (cursor === undefined || cursor === null || cursor === '') return 0;
  if (typeof cursor === 'number' && Number.isSafeInteger(cursor) && cursor >= 0) return cursor;
  const raw = String(cursor).trim();
  if (/^\d+$/u.test(raw)) {
    const offset = Number.parseInt(raw, 10);
    if (Number.isSafeInteger(offset) && offset >= 0) return offset;
  }
  throw new KugouError('INVALID_REQUEST', 'Invalid KuGou search cursor', 400);
}

async function collectSearchWindow(fetchPage, key, offset, limit) {
  const items = [];
  let page = Math.floor(offset / KUGOU_SEARCH_PAGE_SIZE) + 1;
  let skip = offset % KUGOU_SEARCH_PAGE_SIZE;
  let hasMore = false;
  for (let fetched = 0; fetched < KUGOU_SEARCH_MAX_WINDOW_PAGES && items.length < limit; fetched += 1) {
    const result = await fetchPage(page);
    const list = Array.isArray(result?.[key]) ? result[key] : [];
    const take = list.slice(skip, skip + (limit - items.length));
    items.push(...take);
    const hasUnreadOnPage = skip + take.length < list.length;
    skip = 0;
    hasMore = hasUnreadOnPage || Boolean(result?.hasMore);
    if (hasUnreadOnPage || items.length >= limit || !result?.hasMore) break;
    page += 1;
  }
  return { items, hasMore };
}

export function createKugouSource(factoryOptions = {}) {
  const trackCache = new Map();
  const artistMetaCache = new Map();
  const recentKvWrites = new Map();
  const playUrlCache = createPlayUrlCache();
  let refreshInFlight = null;
  let lastRefreshAttemptMs = 0;

  function cacheArtistMeta(authorId, meta) {
    if (!authorId || !meta?.name) return;
    if (artistMetaCache.size >= MAX_TRACK_CACHE_ENTRIES) {
      const oldestKey = artistMetaCache.keys().next().value;
      if (oldestKey !== undefined) artistMetaCache.delete(oldestKey);
    }
    artistMetaCache.set(authorId, { name: meta.name, coverUrl: meta.coverUrl ?? null });
  }

  function writeKvBestEffort(env, key, value, expirationTtl) {
    return Promise.resolve()
      .then(() => env.YTM_KV.put(key, value, { expirationTtl }))
      .catch(() => {});
  }

  function holdBackground(executionContext, work) {
    if (typeof executionContext?.waitUntil === 'function') {
      try {
        executionContext.waitUntil(work);
        return;
      } catch {
        // Fall through to awaiting the best-effort task.
      }
    }
    return work;
  }

  async function readCachedArtistMeta(ctx, authorId) {
    const cached = artistMetaCache.get(authorId);
    if (cached) return cached;
    const { env } = resolveKugouCtx(ctx);
    if (env?.YTM_KV?.get) {
      try {
        const raw = await env.YTM_KV.get(`kugou:artist:${authorId}`, 'json');
        if (raw && typeof raw.name === 'string' && raw.name.trim()) {
          const meta = { name: raw.name, coverUrl: typeof raw.coverUrl === 'string' ? raw.coverUrl : null };
          cacheArtistMeta(authorId, meta);
          return meta;
        }
      } catch {
        // Ignore transient KV read errors
      }
    }
    return null;
  }

  async function saveArtistMeta(ctx, authorId, meta) {
    if (!authorId || !meta?.name) return;
    cacheArtistMeta(authorId, meta);
    const { env, executionContext } = resolveKugouCtx(ctx);
    if (!env?.YTM_KV?.put) return;
    const work = writeKvBestEffort(
      env,
      `kugou:artist:${authorId}`,
      JSON.stringify({ name: meta.name, coverUrl: meta.coverUrl ?? null }),
      ARTIST_KV_TTL_SECONDS,
    );
    await holdBackground(executionContext, work);
  }

  async function warmTrackKvCache(ctx, songs) {
    const { env, executionContext } = resolveKugouCtx(ctx);
    if (!env?.YTM_KV?.put || !Array.isArray(songs)) return;
    const currentMs = nowMs();
    for (const [sourceId, entry] of recentKvWrites) {
      if (currentMs - entry.at >= KV_WARM_DEDUPE_MS) recentKvWrites.delete(sourceId);
    }
    const scheduled = [];
    for (const song of songs) {
      if (scheduled.length >= MAX_KV_WARM_TRACKS) break;
      if (!song?.sourceId) continue;
      if (!song.hashes || !Object.values(song.hashes).some(Boolean)) continue;
      const complete = hasCompleteArtistIds(song);
      const recent = recentKvWrites.get(song.sourceId);
      if (recent && (recent.complete || !complete)) continue;
      recentKvWrites.set(song.sourceId, { at: currentMs, complete });
      scheduled.push({ song, complete });
    }
    if (!scheduled.length) return;
    const tasks = scheduled.map(async ({ song, complete }) => {
      const key = `kugou:track:${song.sourceId}`;
      try {
        if (!complete && typeof env.YTM_KV.get === 'function') {
          const raw = await env.YTM_KV.get(key, 'json');
          let existing = raw;
          if (typeof raw === 'string') {
            try { existing = JSON.parse(raw); } catch { existing = null; }
          }
          if (hasCompleteArtistIds(existing)) {
            recentKvWrites.set(song.sourceId, { at: currentMs, complete: true });
            return;
          }
        }
        await env.YTM_KV.put(key, JSON.stringify(song), { expirationTtl: TRACK_KV_TTL_SECONDS });
      } catch {
        recentKvWrites.delete(song.sourceId);
      }
    });
    await holdBackground(executionContext, Promise.all(tasks));
  }

  function cacheTrack(song) {
    if (!song?.sourceId) return;
    if (trackCache.size >= MAX_TRACK_CACHE_ENTRIES) {
      const oldestKey = trackCache.keys().next().value;
      if (oldestKey !== undefined) trackCache.delete(oldestKey);
    }
    trackCache.set(song.sourceId, song);
  }

  function getFetcher(ctx) {
    const { services } = resolveKugouCtx(ctx);
    return factoryOptions.fetcher || services.kugouFetch || services.fetch || fetch;
  }

  function nowMs() {
    return (factoryOptions.now || Date.now)();
  }

  async function scheduleMarkAuthExpired(ctx, epoch, revision) {
    const { executionContext } = resolveKugouCtx(ctx);
    const work = markKugouAuthExpired(ctx, epoch, revision).catch(() => false);
    if (typeof executionContext?.waitUntil === 'function') {
      executionContext.waitUntil(work);
    } else {
      await work;
    }
  }

  function maybeScheduleTokenRefresh(ctx, state) {
    if (!state?.enabled || state.status !== 'ready' || !state.hasCredentials || state.authExpired) return;
    const { executionContext } = resolveKugouCtx(ctx);
    if (typeof executionContext?.waitUntil !== 'function') return;

    const currentMs = nowMs();
    const lastRefreshedStr = state.credentials?.refreshedAt || state.credentials?.connectedAt || '';
    const lastRefreshedMs = lastRefreshedStr ? Date.parse(lastRefreshedStr) : 0;
    if (Number.isFinite(lastRefreshedMs) && lastRefreshedMs > 0 && currentMs - lastRefreshedMs < TOKEN_REFRESH_INTERVAL_MS) {
      return;
    }
    if (refreshInFlight || (lastRefreshAttemptMs > 0 && currentMs - lastRefreshAttemptMs < TOKEN_REFRESH_COOLDOWN_MS)) {
      return;
    }

    lastRefreshAttemptMs = currentMs;
    const work = (async () => {
      try {
        const refreshed = await refreshAuthToken(state.credentials, {
          fetcher: getFetcher(ctx),
          now: nowMs,
        });
        await persistRefreshedKugouCredentials(ctx, state, refreshed);
      } catch (err) {
        if (err?.code === 'SOURCE_AUTH_EXPIRED') {
          await markKugouAuthExpired(ctx, state.epoch, state.revision).catch(() => false);
        }
      } finally {
        refreshInFlight = null;
      }
    })();
    refreshInFlight = work;
    executionContext.waitUntil(work);
  }

  async function readEnabledMetadataState(ctx) {
    const state = await readKugouState(ctx);
    if (!state.enabled || state.status === 'disabled') {
      throw new KugouError('SOURCE_DISABLED', 'KuGou Music source is disabled', 503);
    }
    if (state.status === 'auth_expired' || state.authExpired) {
      throw new KugouError('SOURCE_AUTH_EXPIRED', 'KuGou Music authorization expired', 503);
    }
    if (state.status === 'error' || state.needsReconnect) {
      throw new KugouError('SOURCE_UNAVAILABLE', 'KuGou Music source is in error state', 503);
    }
    return state;
  }

  async function resolveTrackMetaReadOnly(ctx, sourceId, trackRowOrRef, { state = null, signal, bypassStored = false } = {}) {
    if (!bypassStored && trackRowOrRef && typeof trackRowOrRef === 'object' && trackRowOrRef.hashes) {
      return {
        sourceId,
        albumId: trackRowOrRef.albumId?.replace?.(ALBUM_ID_PREFIX, '') || trackRowOrRef.albumId || null,
        hashes: trackRowOrRef.hashes,
        title: trackRowOrRef.title || '',
        artistDisplay: trackRowOrRef.artist || '',
        durationSec: trackRowOrRef.duration ?? null,
        language: trackRowOrRef.language ?? null,
      };
    }
    if (!bypassStored) {
      const cached = trackCache.get(sourceId);
      if (cached) return cached;
    }

    const { env, db, executionContext } = resolveKugouCtx(ctx);
    if (!bypassStored && env?.YTM_KV?.get) {
      try {
        const kvRaw = await env.YTM_KV.get(`kugou:track:${sourceId}`, 'json');
        if (kvRaw && kvRaw.hashes) {
          cacheTrack(kvRaw);
          return kvRaw;
        }
      } catch {
        // Ignore transient KV read errors
      }
    }
    if (!bypassStored && db?.prepare) {
      const row = await db.prepare(
        `SELECT id, source_id, title, artist_display, album_display, duration_sec, language, cover_ref, metadata_json
           FROM tracks
          WHERE id = ? AND source = ?`,
      ).bind(`${TRACK_ID_PREFIX}${sourceId}`, KUGOU_SOURCE_ID).first();
      if (row?.metadata_json) {
        try {
          const meta = JSON.parse(row.metadata_json);
          if (meta?.kugouHashes) {
            const artists = Array.isArray(meta.providerArtists)
              ? meta.providerArtists
                  .filter((a) => a && typeof a.name === 'string' && a.name.trim())
                  .map((a) => ({
                    id: a.sourceId
                      ? String(a.sourceId)
                      : (typeof a.id === 'string' && a.id.startsWith(ARTIST_ID_PREFIX)
                        ? a.id.slice(ARTIST_ID_PREFIX.length)
                        : null),
                    name: a.name.trim(),
                  }))
              : [];
            const reconstructed = {
              sourceId,
              title: row.title || '',
              artistDisplay: row.artist_display || '',
              albumName: row.album_display || '',
              albumId: meta.providerAlbumId ? meta.providerAlbumId.replace(ALBUM_ID_PREFIX, '') : null,
              durationSec: row.duration_sec ?? null,
              language: row.language ?? null,
              coverUrl: row.cover_ref || null,
              hashes: meta.kugouHashes,
              artists,
            };
            cacheTrack(reconstructed);
            return reconstructed;
          }
        } catch {
          // Ignore malformed metadata_json
        }
      }
    }
    const auth = state?.credentials || state?.device || null;
    if (auth) {
      const fetched = await fetchTrackMetaBySourceId(sourceId, auth, {
        fetcher: getFetcher(ctx),
        signal,
      });
      if (fetched) {
        cacheTrack(fetched);
        if (env?.YTM_KV?.put) {
          const kvWrite = writeKvBestEffort(
            env,
            `kugou:track:${sourceId}`,
            JSON.stringify(fetched),
            TRACK_KV_TTL_SECONDS,
          );
          await holdBackground(executionContext, kvWrite);
        }
        return fetched;
      }
    }
    return null;
  }

  async function loadKugouLyricDocument(ctx, track, meta, { signal, targetLanguage } = {}) {
    signal?.throwIfAborted?.();
    const hash = meta?.hashes?.['128'] || meta?.hashes?.['320'] || meta?.hashes?.flac || meta?.hashes?.high || '';
    const durationMs = Number.isFinite(track.duration_sec ?? track.duration)
      ? Math.round((track.duration_sec ?? track.duration) * 1000)
      : (meta?.durationSec ? meta.durationSec * 1000 : 0);
    const keyword = [track.artist_display || track.artist || meta?.artistDisplay || '', track.title || meta?.title || '']
      .filter(Boolean)
      .join(' - ');

    const krc = await fetchKrcLyrics(hash, durationMs, keyword, {
      fetcher: getFetcher(ctx),
      signal,
    });
    if (!krc?.content) return null;
    const decoded = await decodeKrcPayload(krc.content, {
      maximumCompressedBytes: MAX_KRC_COMPRESSED_BYTES,
      maximumDecompressedBytes: LYRIC_DOCUMENT_LIMITS.maxLyricTextLength,
    });
    return parseKrcToDocument(decoded, {
      id: track.id || `${TRACK_ID_PREFIX}${meta?.sourceId || ''}`,
      title: track.title || meta?.title || '',
      artist: track.artist_display || track.artist || meta?.artistDisplay || '',
      duration: track.duration_sec ?? track.duration ?? meta?.durationSec ?? null,
    }, { targetLanguage });
  }

  function clientAuthOpts(state, ctx, signal) {
    return {
      dfid: state.credentials?.dfid || state.device?.dfid || '-',
      mid: state.credentials?.mid || state.device?.mid || '',
      fetcher: getFetcher(ctx),
      signal,
    };
  }

  return Object.freeze({
    id: KUGOU_SOURCE_ID,
    displayName: '酷狗音乐',
    isExternal: true,
    alwaysEnabled: false,
    manageArchivedTracks: true,
    idPrefixes: KUGOU_ID_PREFIXES,
    coverProxyPrefix: COVER_PROXY_PREFIX,

    parseId(id, kind = 'track') {
      if (typeof id !== 'string') return null;
      const prefix = KUGOU_ID_PREFIXES[kind];
      if (!prefix || !id.startsWith(prefix)) return null;
      const rest = id.slice(prefix.length);
      if (kind === 'artist' || kind === 'album') {
        return NUMERIC_SOURCE_ID_PATTERN.test(rest) && rest !== '0' ? rest : null;
      }
      return SOURCE_ID_PATTERN.test(rest) ? rest : null;
    },

    isTransientUpstreamError(error) {
      return error instanceof KugouError && (error.status === 502 || error.status === 503);
    },

    async getStatus(ctx) {
      // Pure read: status probes must not schedule background D1 writes.
      const state = await readKugouState(ctx);
      return {
        id: state.id,
        kind: state.kind,
        enabled: state.enabled,
        status: state.status,
        epoch: state.epoch,
        revision: state.revision,
        config: state.config,
        hasCredentials: state.hasCredentials,
        connected: state.hasCredentials && !state.authExpired,
        account: state.account,
        updatedAt: state.updatedAt,
      };
    },

    async assertReadyForRegistration(ctx) {
      return assertKugouReady(ctx, { requireCredentials: true });
    },

    async getUnavailableTrackState(ctx) {
      const availability = availabilityOfKugouState(await readKugouState(ctx));
      return availability.status === 'available' ? undefined : availability;
    },

    async search(ctx, { query = '', type = 'all', language = '', limit = 20, cursor = null, signal } = {}) {
      signal?.throwIfAborted?.();
      const state = await readEnabledMetadataState(ctx);
      maybeScheduleTokenRefresh(ctx, state);

      const normalizedType = normalizeSearchType(type);
      const normalizedLang = typeof language === 'string' ? language.trim() : '';
      if (normalizedLang && normalizedLang !== 'all') {
        return {
          tracks: [],
          artists: [],
          albums: [],
          nextCursor: null,
          warning: { code: 'language_filter' },
        };
      }

      const offset = parseSearchOffsetCursor(cursor);
      const pageLimit = Math.min(50, Math.max(1, Number(limit) || 20));
      const authOpts = clientAuthOpts(state, ctx, signal);
      const fetchSongsWindow = () => collectSearchWindow(
        (page) => searchSongs(query, { ...authOpts, page, limit: KUGOU_SEARCH_PAGE_SIZE }),
        'songs', offset, pageLimit);
      const fetchArtistsWindow = () => collectSearchWindow(
        (page) => searchArtists(query, { ...authOpts, page, limit: KUGOU_SEARCH_PAGE_SIZE }),
        'artists', offset, pageLimit);
      const fetchAlbumsWindow = () => collectSearchWindow(
        (page) => searchAlbums(query, { ...authOpts, page, limit: KUGOU_SEARCH_PAGE_SIZE }),
        'albums', offset, pageLimit);
      const availability = availabilityOfKugouState(state);

      let songsRes = null;
      let artistsRes = null;
      let albumsRes = null;

      if (normalizedType === 'all') {
        const [songResult, artistResult, albumResult] = await Promise.allSettled([
          fetchSongsWindow(),
          fetchArtistsWindow(),
          fetchAlbumsWindow(),
        ]);
        const settled = [songResult, artistResult, albumResult];
        const authExpired = settled.some((r) => r.status === 'rejected' && r.reason?.code === 'SOURCE_AUTH_EXPIRED');
        if (authExpired) {
          await scheduleMarkAuthExpired(ctx, state.epoch, state.revision);
        }
        if (settled.every((r) => r.status === 'rejected')) {
          throw settled[0].reason;
        }
        if (songResult.status === 'fulfilled') songsRes = { songs: songResult.value.items, hasMore: songResult.value.hasMore };
        if (artistResult.status === 'fulfilled') artistsRes = { artists: artistResult.value.items, hasMore: artistResult.value.hasMore };
        if (albumResult.status === 'fulfilled') albumsRes = { albums: albumResult.value.items, hasMore: albumResult.value.hasMore };
      } else {
        try {
          if (normalizedType === 'tracks') {
            const result = await fetchSongsWindow();
            songsRes = { songs: result.items, hasMore: result.hasMore };
          } else if (normalizedType === 'artists') {
            const result = await fetchArtistsWindow();
            artistsRes = { artists: result.items, hasMore: result.hasMore };
          } else if (normalizedType === 'albums') {
            const result = await fetchAlbumsWindow();
            albumsRes = { albums: result.items, hasMore: result.hasMore };
          }
        } catch (err) {
          if (err?.code === 'SOURCE_AUTH_EXPIRED') {
            await scheduleMarkAuthExpired(ctx, state.epoch, state.revision);
          }
          throw err;
        }
      }

      signal?.throwIfAborted?.();
      await assertKugouEpochCurrent(ctx, state.epoch);

      const tracks = [];
      for (const song of songsRes?.songs || []) {
        cacheTrack(song);
        tracks.push(toUnifiedTrack(song, availability));
      }
      await warmTrackKvCache(ctx, songsRes?.songs || []);
      const artists = artistsRes?.artists || [];
      const albums = albumsRes?.albums || [];
      const hasMore = Boolean(songsRes?.hasMore || artistsRes?.hasMore || albumsRes?.hasMore);

      return {
        tracks,
        artists,
        albums,
        nextCursor: hasMore ? String(offset + pageLimit) : null,
      };
    },

    async getTrack(ctx, idOrSourceId, { signal, bypassStored = false } = {}) {
      signal?.throwIfAborted?.();
      const sourceId = extractSourceId(idOrSourceId);
      const state = await readEnabledMetadataState(ctx);
      const meta = await resolveTrackMetaReadOnly(ctx, sourceId, idOrSourceId, { state, signal, bypassStored });
      signal?.throwIfAborted?.();
      await assertKugouEpochCurrent(ctx, state.epoch);
      if (!meta) return null;
      return toUnifiedTrack(meta, availabilityOfKugouState(state));
    },

    async getArtist(ctx, idOrSourceId, { limit = 20, cursor = null, signal } = {}) {
      signal?.throwIfAborted?.();
      const authorId = extractNumericCatalogId(idOrSourceId, ARTIST_ID_PREFIX, 'artist');
      const state = await readEnabledMetadataState(ctx);
      maybeScheduleTokenRefresh(ctx, state);

      const page = parsePageCursor(cursor);
      const firstPage = page <= 1;
      const pageLimit = Math.min(50, Math.max(1, Number(limit) || 20));
      const authOpts = clientAuthOpts(state, ctx, signal);
      const availability = availabilityOfKugouState(state);

      let info = null;
      let cachedMeta = null;
      let songsRes;
      let albums = [];
      try {
        if (firstPage) {
          const [infoResult, songsResult, albumsResult] = await Promise.all([
            fetchArtistInfo(authorId, authOpts),
            fetchArtistSongs(authorId, { ...authOpts, page, limit: pageLimit }),
            fetchArtistAlbums(authorId, { ...authOpts, page: 1, limit: 30 }),
          ]);
          info = infoResult;
          songsRes = songsResult;
          albums = albumsResult.albums;
        } else {
          const [songsResult, cached] = await Promise.all([
            fetchArtistSongs(authorId, { ...authOpts, page, limit: pageLimit }),
            readCachedArtistMeta(ctx, authorId),
          ]);
          songsRes = songsResult;
          cachedMeta = cached;
          // A direct page-2 request on a cold isolate still needs the artist
          // name and artwork; fetch the info once when no cache exists.
          if (!cachedMeta?.name) {
            try {
              info = await fetchArtistInfo(authorId, authOpts);
            } catch (err) {
              if (err?.code === 'SOURCE_AUTH_EXPIRED') throw err;
            }
          }
        }
      } catch (err) {
        if (err?.code === 'SOURCE_AUTH_EXPIRED') {
          await scheduleMarkAuthExpired(ctx, state.epoch, state.revision);
        }
        throw err;
      }

      signal?.throwIfAborted?.();
      await assertKugouEpochCurrent(ctx, state.epoch);

      if (firstPage && !info && songsRes.songs.length === 0 && albums.length === 0) {
        return null;
      }

      if (info?.name) await saveArtistMeta(ctx, authorId, { name: info.name, coverUrl: info.coverUrl ?? null });
      const artistMeta = info?.name
        ? { name: info.name, coverUrl: info.coverUrl ?? null }
        : cachedMeta?.name ? cachedMeta : await readCachedArtistMeta(ctx, authorId);
      const resolvedArtistName = artistMeta?.name || '';
      const hydratedSongs = backfillArtistIdOnSongs(songsRes.songs, authorId, resolvedArtistName);
      const tracks = [];
      for (const song of hydratedSongs) {
        cacheTrack(song);
        tracks.push(toUnifiedTrack(song, availability));
      }
      await warmTrackKvCache(ctx, hydratedSongs);

      return {
        id: `${ARTIST_ID_PREFIX}${authorId}`,
        source: KUGOU_SOURCE_ID,
        sourceId: authorId,
        name: artistMeta?.name || '',
        coverUrl: artistMeta?.coverUrl ?? null,
        tracks,
        albums,
        total: songsRes.total || info?.songCount || tracks.length,
        nextCursor: songsRes.hasMore ? String(page + 1) : null,
        hasMore: Boolean(songsRes.hasMore),
      };
    },

    async getAlbum(ctx, idOrSourceId, { signal } = {}) {
      signal?.throwIfAborted?.();
      const albumId = extractNumericCatalogId(idOrSourceId, ALBUM_ID_PREFIX, 'album');
      const state = await readEnabledMetadataState(ctx);
      maybeScheduleTokenRefresh(ctx, state);

      const authOpts = clientAuthOpts(state, ctx, signal);
      const availability = availabilityOfKugouState(state);

      let info;
      let songsRes;
      let allSongs = [];
      try {
        [info, songsRes] = await Promise.all([
          fetchAlbumInfo(albumId, authOpts),
          fetchAlbumSongs(albumId, { ...authOpts, page: 1, limit: 50 }),
        ]);
        allSongs = [...songsRes.songs];
        let nextPage = 2;
        let hasMore = songsRes.hasMore;
        while (hasMore && nextPage <= 3) {
          const extra = await fetchAlbumSongs(albumId, { ...authOpts, page: nextPage, limit: 50 });
          if (!extra.songs.length) break;
          allSongs.push(...extra.songs);
          hasMore = extra.hasMore;
          nextPage += 1;
        }
      } catch (err) {
        if (err?.code === 'SOURCE_AUTH_EXPIRED') {
          await scheduleMarkAuthExpired(ctx, state.epoch, state.revision);
        }
        throw err;
      }

      signal?.throwIfAborted?.();
      await assertKugouEpochCurrent(ctx, state.epoch);

      if (!info && allSongs.length === 0) {
        return null;
      }

      const albumTitle = info?.title || '';
      const tracks = [];
      const normalizedSongs = [];
      for (const rawSong of allSongs) {
        const song = albumTitle && !rawSong.albumName ? { ...rawSong, albumName: albumTitle } : rawSong;
        cacheTrack(song);
        normalizedSongs.push(song);
        tracks.push(toUnifiedTrack(song, availability));
      }
      await warmTrackKvCache(ctx, normalizedSongs);

      return {
        id: `${ALBUM_ID_PREFIX}${albumId}`,
        source: KUGOU_SOURCE_ID,
        sourceId: albumId,
        title: albumTitle,
        artist: info?.artist || tracks[0]?.artist || '',
        artistId: info?.artistId || tracks[0]?.artistId || null,
        year: info?.year ?? null,
        coverUrl: info?.coverUrl || tracks[0]?.coverUrl || null,
        tracks,
        total: songsRes.total || tracks.length,
      };
    },

    // Hot path: ZERO D1 writes on success. Verifies enabled/epoch before and after streaming.
    async streamMedia(ctx, trackRowOrRef, request, options = {}) {
      if (request?.url) resolveRequestedQuality(request.url);
      const sourceId = extractSourceId(trackRowOrRef);
      const state = await assertKugouReady(ctx, { requireCredentials: true });
      if (options?.expectedEpoch !== undefined && String(state.epoch) !== String(options.expectedEpoch)) {
        throw new KugouError('CONFLICT', 'KuGou Music extension epoch changed during request', 409);
      }
      const meta = await resolveTrackMetaReadOnly(ctx, sourceId, trackRowOrRef, { state, signal: request?.signal });
      if (!meta) {
        throw new KugouError('NOT_FOUND', 'KuGou track metadata not found', 404);
      }
      let response;
      try {
        response = await streamKugouMedia(ctx, request, meta, {
          fetcher: getFetcher(ctx),
          mediaFetcher: factoryOptions.mediaFetcher,
          state,
          urlCache: playUrlCache,
          ...options,
        });
      } catch (err) {
        if (err?.code === 'SOURCE_AUTH_EXPIRED') {
          await scheduleMarkAuthExpired(ctx, state.epoch, state.revision);
        }
        throw err;
      }
      try {
        request?.signal?.throwIfAborted?.();
        await assertKugouEpochCurrent(ctx, state.epoch);
      } catch (error) {
        await response.body?.cancel?.().catch(() => {});
        throw error;
      }
      return response;
    },

    async proxyCoverImage(ctx, request) {
      request?.signal?.throwIfAborted?.();
      const state = await readEnabledMetadataState(ctx);
      const response = await proxyKugouCoverImage(ctx, request, { fetcher: factoryOptions.artworkFetcher });
      try {
        request?.signal?.throwIfAborted?.();
        await assertKugouEpochCurrent(ctx, state.epoch);
      } catch (error) {
        await response.body?.cancel?.().catch(() => {});
        throw error;
      }
      return response;
    },

    async fetchArtworkResponse(ctx, coverUrl, { signal, fetcher } = {}) {
      if (typeof coverUrl !== 'string' || !coverUrl.startsWith(`${COVER_PROXY_PREFIX}?`)) return null;
      const request = new Request(new URL(coverUrl, 'https://kugou-image.internal'), { signal });
      return proxyKugouCoverImage(ctx, request, { fetcher: fetcher || factoryOptions.artworkFetcher });
    },

    async fetchLyrics(ctx, track, { signal, targetLanguage } = {}) {
      signal?.throwIfAborted?.();
      if (!track || typeof track !== 'object') return null;
      if (track.source && track.source !== KUGOU_SOURCE_ID) return null;
      let sourceId = null;
      if (typeof track.id === 'string' && track.id) {
        sourceId = this.parseId(track.id, 'track');
        if (!sourceId) return null;
      } else if (track.source === KUGOU_SOURCE_ID) {
        const rawSourceId = track.sourceId || track.source_id;
        if (typeof rawSourceId === 'string' && SOURCE_ID_PATTERN.test(rawSourceId)) {
          sourceId = rawSourceId;
        }
      }
      if (!sourceId) return null;
      const state = await readKugouState(ctx);
      if (!state.enabled || state.status === 'disabled' || state.status === 'error'
        || state.needsReconnect || !state.config.lyricsEnabled) return null;
      const meta = await resolveTrackMetaReadOnly(ctx, sourceId, track, { state, signal });
      const document = await loadKugouLyricDocument(ctx, track, meta, { signal, targetLanguage });
      signal?.throwIfAborted?.();
      await assertKugouEpochCurrent(ctx, state.epoch, { allowAuthExpired: true });
      if (!document) return null;
      return {
        quality: document.syncMode === 'line' || document.syncMode === 'word' ? 'good' : 'weak',
        document,
        provenance: {
          providerLyricId: track.id || `${TRACK_ID_PREFIX}${sourceId}`,
          matchedTitle: track.title || meta?.title || '',
          matchedArtist: track.artist_display || track.artist || meta?.artistDisplay || '',
          matchedDuration: track.duration_sec ?? track.duration ?? meta?.durationSec ?? null,
        },
      };
    },

    async prepareTrackLyrics(ctx, track) {
      const authorized = ctx?.accountId && (
        (ctx.session?.mode === 'normal' && ctx.session.account?.accountId === ctx.accountId)
        || ctx.subsonicLyrics === true
      );
      if (!authorized || track?.source !== KUGOU_SOURCE_ID || track.availability !== 'available'
        || track.media_type !== 'audio') return null;
      const sourceId = this.parseId(track.id, 'track');
      if (!sourceId) return null;

      const state = await readKugouState(ctx);
      if (!state.config.lyricsEnabled || availabilityOfKugouState(state).status !== 'available') return null;
      const meta = await resolveTrackMetaReadOnly(ctx, sourceId, track, { state });

      return async ({ signal, targetLanguage } = {}) => loadKugouLyricDocument(ctx, track, meta, { signal, targetLanguage });
    },

    handleAdminRoute(request, actionPath, ctx, helpers) {
      return handleKugouAdminRoute(request, actionPath, ctx, helpers);
    },

    // Expose cache seeding helper for tests / warm lookups
    _cacheTrack: cacheTrack,
  });
}

export const kugouSourceProvider = createKugouSource();
