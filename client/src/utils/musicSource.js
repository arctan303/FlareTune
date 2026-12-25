import { t } from '../i18n/index.js';

// Source identity must survive queues, deep links and metadata-only references.
const LOCAL_SOURCES = new Set(['local', 'r2']);
const UNIFIED_ID_SOURCE_PATTERN = /^(?:trk|art|alb)_([a-z0-9-]+)_/u;
const UNIFIED_ARTIST_ID_PATTERN = /^art_[a-z0-9-]+_[\w-]+$/u;
const GROUP_ARTIST_ID_PATTERN = /^art_grp_/u;
const LEGACY_YOUTUBE_ID_PATTERN = /^yt:/u;
const VALID_SOURCE_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/u;

export const SOURCE_LABELS = Object.freeze({
  youtube: 'YouTube Music',
  kugou: '酷狗音乐',
});

export const SOURCE_SHORT_LABELS = Object.freeze({
  youtube: 'YT',
  kugou: 'KG',
});

export function isValidSourceId(source) {
  return typeof source === 'string' && VALID_SOURCE_ID_PATTERN.test(source);
}

export function isUnifiedArtistId(id) {
  return UNIFIED_ARTIST_ID_PATTERN.test(String(id ?? ''));
}

// Aggregated "总歌手" containers are source-less; the trailing id is not a source prefix.
export function isGroupArtistId(id) {
  return GROUP_ARTIST_ID_PATTERN.test(String(id ?? ''));
}

export function parseEntitySource(value) {
  if (value && typeof value === 'object' && typeof value.source === 'string') {
    const trimmed = value.source.trim();
    if (trimmed) return trimmed === 'loc' ? 'local' : trimmed;
  }
  const raw = value && typeof value === 'object' ? value.id : value;
  const id = raw == null ? '' : String(raw).trim();
  if (!id) return null;
  if (isGroupArtistId(id)) return null;
  if (LEGACY_YOUTUBE_ID_PATTERN.test(id)) return 'youtube';
  const match = id.match(UNIFIED_ID_SOURCE_PATTERN);
  if (match) return match[1] === 'loc' ? 'local' : match[1];
  return null;
}

export function isExternalEntity(value) {
  const source = parseEntitySource(value);
  return Boolean(source && !LOCAL_SOURCES.has(source));
}

export function isLocalEntity(value) {
  return !isExternalEntity(value);
}

export function listHasMixedSources(songs = []) {
  const seen = new Set();
  for (const song of Array.isArray(songs) ? songs : []) {
    const source = parseEntitySource(song);
    if (!source) continue;
    seen.add(source);
    if (seen.size > 1) return true;
  }
  return false;
}

// YouTube ids identify a particular upload/version, rather than an acoustic work.
export const isYouTubeEntity = (value) => parseEntitySource(value) === 'youtube';

// Editing/importing a catalog record is distinct from retaining an account reference.
export const canUseLocalSongLibrary = (song) => !isExternalEntity(song);
export const isLocalCatalogSong = song => !isExternalEntity(song) && (!song?.source || LOCAL_SOURCES.has(song.source));
// Browsing, saving a reference, or having a track ID alone does not admit a remote song.
export function canEditCatalogSong(song) {
  if (!(typeof song === 'object' ? song?.id : song) || song.cataloged === false) return false;
  return song.cataloged === true || isLocalCatalogSong(song);
}
const YOUTUBE_SONG_ID = /^yt:([A-Za-z0-9_-]{11})$/;
const UNIFIED_TRACK_ID = /^trk_[A-Za-z0-9_-]+$/u;
export function canReferenceAccountSong(songOrId) {
  const value = songOrId && typeof songOrId === 'object' ? songOrId.id : songOrId;
  const id = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
  if (!id || id.length > 256) return false;
  return UNIFIED_TRACK_ID.test(id) || !(isExternalEntity(songOrId) || id.startsWith('yt:')) || YOUTUBE_SONG_ID.test(id);
}

// Keep a small public reference in browser history/statistics; never retain signed streams.
export function songSourceMetadata(song) {
  const artists = (Array.isArray(song?.artists) ? song.artists : []).flatMap(artist =>
    typeof artist?.id === 'string' && typeof artist?.name === 'string' ? [{
      id: artist.id, name: artist.name, ...(artist.source ? { source: artist.source } : {}),
    }] : []);
  const album = typeof song?.albumId === 'string' ? { albumId: song.albumId } : {};
  if (UNIFIED_TRACK_ID.test(String(song?.id || ''))) {
    return {
      ...(typeof song.source === 'string' ? { source: song.source } : {}),
      ...(typeof song.artistId === 'string' ? { artistId: song.artistId } : {}),
      artists, ...album,
    };
  }
  const match = String(song?.id || '').match(YOUTUBE_SONG_ID);
  if (!match) return {};
  return { source: 'youtube', sourceId: match[1], artists, ...album };
}

// Only trust a confirmed mapping. Name similarity never changes a link.
export function canonicalArtist(artist) {
  const id = artist?.canonicalArtistId;
  if (!isUnifiedArtistId(id) || artist.id === id) return artist;
  const primary = artist.members?.find(item => item.id === id);
  const group = isGroupArtistId(id);
  return {
    ...artist, id,
    source: group ? null : (artist.canonicalSource || primary?.source || parseEntitySource(id) || 'local'),
    ...(group ? { sourceId: id } : primary?.sourceId ? { sourceId: primary.sourceId } : {}),
  };
}

export function artistIdentity(artist) {
  const value = canonicalArtist(artist);
  return isUnifiedArtistId(value?.id) || /^yt:artist:/u.test(value?.id ?? '')
    ? value.id : value?.name || '';
}

export function artistFromSong(song, name = song?.artist || '') {
  const match = canonicalArtist(song?.artists?.find(artist => artist.name === name) || song?.artists?.[0]);
  const rawId = match?.id || song?.artistId;
  // An external recording can have a local primary artist, and vice versa.
  const grouped = isGroupArtistId(rawId);
  const rawIdSource = rawId && !grouped ? parseEntitySource(rawId) : null;
  const unified = isUnifiedArtistId(rawId);
  const legacyYt = /^yt:artist:/u.test(rawId ?? '');
  const source = grouped ? undefined : (rawIdSource || match?.source || parseEntitySource(song) || undefined);
  const id = unified || legacyYt ? rawId : rawId && source === 'youtube' ? 'yt:artist:' + rawId : undefined;
  return { name: match?.name || name, coverUrl: song?.cover_url,
    ...(id ? { id } : {}), ...(source ? { source } : {}) };
}

const isExternalWarningSource = source => Boolean(source && !LOCAL_SOURCES.has(source));
const isPartialExternalSongSearch = item => isExternalWarningSource(item?.source)
  && (item.reason === 'YOUTUBE_SEARCH_CONTINUATION_PARTIAL'
    || item.reason === 'SEARCH_CONTINUATION_PARTIAL'
    || /_SEARCH_CONTINUATION_PARTIAL$/u.test(item.reason || ''));
const RESTARTABLE_WARNING_CODES = new Set([
  'unavailable',
  'rate_limited',
  'SOURCE_UNAVAILABLE',
  'SOURCE_TIMEOUT',
]);
const requiresExternalSearchRestart = item => isExternalWarningSource(item?.source)
  && !isPartialExternalSongSearch(item)
  && RESTARTABLE_WARNING_CODES.has(item?.code);

export function canRestartExternalSongSearch(warnings = []) {
  return warnings.some(requiresExternalSearchRestart);
}

export function canRestartYouTubeSongSearch(warnings = []) {
  return canRestartExternalSongSearch(warnings.filter(item => item?.source === 'youtube'));
}

export function continuedSongSearchWarnings(previous = [], incoming = []) {
  const retained = [];
  const retainedSources = new Set();
  for (const item of previous) {
    if (!requiresExternalSearchRestart(item)) continue;
    const source = item.source;
    if (retainedSources.has(source)) continue;
    if (incoming.some(next => next?.source === source && requiresExternalSearchRestart(next))) continue;
    retainedSources.add(source);
    retained.push(item);
  }
  if (!retained.length) return incoming;
  return [...retained, ...incoming.filter(item => !retainedSources.has(item?.source))];
}

function defaultExternalSourceLabel(source) {
  return Object.hasOwn(SOURCE_LABELS, source) ? t(SOURCE_LABELS[source]) : source || '';
}

export function formatSearchSourceWarning(warnings = [], { labelOf = defaultExternalSourceLabel } = {}) {
  const partial = warnings.find(isPartialExternalSongSearch);
  if (partial) {
    if (partial.source === 'youtube') return 'YouTube Music 搜索结果不完整，可以稍后继续加载。';
    return t('{p0} 搜索结果不完整，可以稍后继续加载。', { p0: labelOf(partial.source) });
  }
  const languageFilter = warnings.find(item => isExternalWarningSource(item?.source) && item.code === 'language_filter');
  if (languageFilter) {
    if (languageFilter.source === 'youtube') return 'YouTube 暂不提供可靠的歌曲语种筛选，请选择全部语种查看结果。';
    return t('{p0} 暂不提供可靠的歌曲语种筛选，请选择全部语种查看结果。', { p0: labelOf(languageFilter.source) });
  }
  const authExpired = warnings.find(item => isExternalWarningSource(item?.source)
    && (item.code === 'SOURCE_AUTH_EXPIRED' || item.code === 'auth_expired'));
  if (authExpired) {
    if (authExpired.source === 'youtube') return 'YouTube 授权未完成或已过期，请重新连接。';
    return t('{p0} 授权需要更新，请联系管理员重新连接。', { p0: labelOf(authExpired.source) });
  }
  const disabled = warnings.find(item => isExternalWarningSource(item?.source) && item.code === 'SOURCE_DISABLED');
  if (disabled) {
    return t('{p0} 已停用。', { p0: labelOf(disabled.source) });
  }
  const rateLimited = warnings.find(item => isExternalWarningSource(item?.source) && item.code === 'rate_limited');
  if (rateLimited) {
    if (rateLimited.source === 'youtube') return 'YouTube Music 请求过于频繁，请稍后重试。';
    return t('{p0} 请求过于频繁，请稍后重试。', { p0: labelOf(rateLimited.source) });
  }
  const timeout = warnings.find(item => isExternalWarningSource(item?.source) && item.code === 'SOURCE_TIMEOUT');
  if (timeout) {
    return t('{p0} 搜索超时，请稍后重试。', { p0: labelOf(timeout.source) });
  }
  const unavailable = warnings.find(item => isExternalWarningSource(item?.source)
    && (item.code === 'unavailable' || item.code === 'SOURCE_UNAVAILABLE'));
  if (unavailable) {
    if (unavailable.source === 'youtube') return 'YouTube Music 暂时不可用。';
    return t('{p0} 暂时不可用。', { p0: labelOf(unavailable.source) });
  }
  return '';
}

export function youtubeSearchWarning(warnings = []) {
  return formatSearchSourceWarning(warnings.filter(item => item?.source === 'youtube'));
}
