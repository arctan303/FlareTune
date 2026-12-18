import { browseOf, localeOf, raceWithSignal, safeText, videoOf, YouTubeError } from './core.js';
import { DEFAULT_YOUTUBE_CONFIG } from './config.js';
import { createYouTubeCache } from './cache.js';
import { DEFAULT_AVAILABILITY, albumResult, item } from './normalize.js';
import { createSessionManager } from './upstream.js';
import { originalAudioLanguage } from './audioLanguage.js';
import { createPlayer } from './player.js';
import { streamResponse, imageResponse } from './media.js';
import { pagedSearch, pagedArtist, SearchContinuationError } from './pagination.js';
import { fetchTimedLyrics, normalizeTimedLyrics } from './timed-lyrics.js';
import { fetchNativeLyrics } from './native-translation.js';
import { createOriginalTitleResolver } from './original-title.js';
import { assertPublicVideo } from './public-visibility.js';

const metadata = new Map();

function remember(song, hl, region = 'US') {
  if (!song?.sourceId || song.kind !== 'song' || !song.title) return song;
  if (metadata.size >= 200) metadata.delete(metadata.keys().next().value);
  metadata.set(region + ':' + hl + ':' + song.sourceId, { at: Date.now(), song });
  return song;
}

const normalizedLyrics = value => {
  const text = safeText(value?.description).trim();
  if (text.length > 200000) throw new YouTubeError('YOUTUBE_LYRICS_TOO_LARGE', 502);
  return {
    status: text ? 'available' : 'unavailable',
    source: 'youtube',
    syncMode: 'none',
    text,
    attribution: safeText(value?.footer).slice(0, 2000),
  };
};

export function createYouTubeService({
  env,
  credentials,
  epoch,
  ctx,
  services = {},
  config = DEFAULT_YOUTUBE_CONFIG,
  onAuthExpired,
} = {}) {
  const activeMetadata = new Map();
  const cache = services.cache || createYouTubeCache(env);
  const manager = services.manager || createSessionManager({
    env,
    credentials,
    epoch,
    ctx,
    cache,
    onAuthExpired,
    ...(services.createSession ? { createSession: services.createSession } : {}),
    ...(services.fetchImpl ? { fetchImpl: services.fetchImpl } : {}),
  });
  const player = services.player || createPlayer({ env, manager, ctx, cache });
  const guest = async hl => {
    localeOf(hl, config.region);
    return manager.guest(hl, config.region);
  };

  const result = {
    async cachedAudioLanguage(id) {
      return player.cachedAudioLanguage?.(id) ?? null;
    },

    async projectSearchDisplayTitles(tracks, options = {}) {
      const resolver = createOriginalTitleResolver({
        ...(services.originalTitleFetch ? { fetchImpl: services.originalTitleFetch } : {}),
        ...(services.originalTitleCache ? { cache: services.originalTitleCache } : {}),
      });
      return resolver(tracks, options);
    },

    async validateAuth() {
      await manager.tv('en');
      return { connected: true, profile: 'TV_SAMSUNG_QJS' };
    },

    async search(query, { filter = 'all', hl = config.metadataLanguage, offset = 0, limit = 20, signal } = {}) {
      if (
        typeof query !== 'string'
        || !query.trim()
        || query.trim().length > 200
        || !['all', 'song', 'artist', 'album', 'video'].includes(filter)
      ) {
        throw new YouTubeError('INVALID_REQUEST', 400, 'Invalid YouTube search query or filter');
      }
      signal?.throwIfAborted?.();
      const yt = await raceWithSignal(
        guest(hl).catch(error => {
          if (filter === 'song' && offset > 0 && error instanceof YouTubeError && error.code === 'YOUTUBE_SESSION_UNAVAILABLE') {
            throw new SearchContinuationError(error);
          }
          throw error;
        }),
        signal,
      );
      const data = await raceWithSignal(
        pagedSearch(yt, query.trim(), {
          filter,
          hl,
          offset,
          limit,
          cacheNamespace: JSON.stringify([services.cacheNamespace || '', config.region]),
        }),
        signal,
      );
      data.tracks.forEach(track => remember({ ...track, kind: 'song' }, hl, config.region));
      return data;
    },

    async song(id, { hl = config.metadataLanguage, signal } = {}) {
      videoOf(id);
      localeOf(hl, config.region);
      signal?.throwIfAborted?.();

      const key = config.region + ':' + hl + ':' + id;
      const useSharedCache = !services.cacheNamespace && !services.createSession && !services.fetchImpl;
      if (useSharedCache) {
        const cached = metadata.get(key);
        if (cached?.at > Date.now() - 600000) return { ...cached.song };
      }
      if (activeMetadata.has(key)) return raceWithSignal(activeMetadata.get(key), signal);

      const work = (async () => {
        const yt = await guest(hl);
        let queue;
        try {
          queue = await yt.music.getUpNext(id, false);
        } catch {
          // Basic info is the fallback.
        }
        const exact = Array.from(queue?.contents || []).find(node => node.video_id === id || node.id === id);
        if (exact) {
          const mapped = item(exact, {}, DEFAULT_AVAILABILITY);
          return useSharedCache ? remember(mapped, hl, config.region) : mapped;
        }
        const info = await yt.music.getInfo(id);
        const basic = info?.basic_info || {};
        const song = item(
          {
            ...basic,
            video_id: id,
            artists: basic.channel_id ? [{ channel_id: basic.channel_id, name: basic.author || basic.channel?.name || '' }] : [],
            thumbnail: basic.thumbnail,
          },
          {},
          DEFAULT_AVAILABILITY,
        );
        if (!song?.title) return null;
        song.language = originalAudioLanguage(info);
        return useSharedCache ? remember(song, hl, config.region) : song;
      })().finally(() => activeMetadata.delete(key));

      activeMetadata.set(key, work);
      return raceWithSignal(work, signal);
    },

    async album(id, { hl = config.metadataLanguage, signal } = {}) {
      browseOf(id, 'album');
      signal?.throwIfAborted?.();
      const yt = await raceWithSignal(guest(hl), signal);
      const raw = await raceWithSignal(yt.music.getAlbum(id), signal);
      if (!raw) return null;
      const data = albumResult(raw, id);
      data.tracks.forEach(track => remember({ ...track, kind: 'song' }, hl, config.region));
      return data;
    },

    async artist(id, { hl = config.metadataLanguage, offset = 0, limit = 20, signal } = {}) {
      browseOf(id, 'artist');
      signal?.throwIfAborted?.();
      const yt = await raceWithSignal(guest(hl), signal);
      const data = await raceWithSignal(
        pagedArtist(yt, id, {
          hl,
          offset,
          limit,
          cacheNamespace: JSON.stringify([services.cacheNamespace || '', config.region]),
        }),
        signal,
      );
      data.tracks.forEach(track => remember({ ...track, kind: 'song' }, hl, config.region));
      return data;
    },

    async lyrics(
      id,
      {
        hl = config.translationLanguage,
        includeTranslation = config.translationEnabled,
        signal,
        songLanguage,
      } = {},
    ) {
      videoOf(id);
      signal?.throwIfAborted?.();
      if (typeof manager.musicIos === 'function') {
        return (
          (await fetchNativeLyrics(await raceWithSignal(manager.musicIos(hl, config.region), signal), id, {
            includeTranslation,
            targetLanguage: hl,
            songLanguage,
            signal,
            normalizeTimed: normalizeTimedLyrics,
            fallbackGuest: () => manager.guest(hl, config.region),
            fallbackMobile: () => manager.musicMobile(hl, config.region),
          })) || normalizedLyrics(null)
        );
      }

      const yt = await raceWithSignal(guest(hl), signal);
      let timingFailed = false;
      if (typeof manager.musicMobile === 'function') {
        try {
          const timed = await raceWithSignal(fetchTimedLyrics(yt, await manager.musicMobile(hl, config.region), id), signal);
          if (timed) return timed;
        } catch {
          timingFailed = true;
        }
      }
      try {
        const plain = normalizedLyrics(await raceWithSignal(yt.music.getLyrics(id), signal));
        if (timingFailed && plain.status !== 'available') {
          throw new YouTubeError('SOURCE_UNAVAILABLE', 503, 'YouTube lyrics temporarily unavailable');
        }
        return plain;
      } catch (error) {
        if (/^(?:Could not find target tab\.|Lyrics (?:are )?not available\.?|Lyrics not found\.?)$/iu.test(error?.message || '')) {
          if (timingFailed) throw new YouTubeError('SOURCE_UNAVAILABLE', 503, 'YouTube lyrics temporarily unavailable');
          return normalizedLyrics(null);
        }
        if (error instanceof YouTubeError) throw error;
        throw new YouTubeError('SOURCE_UNAVAILABLE', 503, 'YouTube lyrics temporarily unavailable');
      }
    },

    async stream(request, id) {
      videoOf(id);
      request.signal?.throwIfAborted?.();
      await (services.assertPublicVideo || assertPublicVideo)(id, request.signal);
      return streamResponse(request, id, player, services.fetchMedia);
    },

    image: (request, url) => imageResponse(request, url, services.fetchImage),
  };

  return Object.freeze(result);
}
