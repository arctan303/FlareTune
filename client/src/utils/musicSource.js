// Source identity must survive queues, deep links and metadata-only references.
// YouTube ids identify a particular upload/version, rather than an acoustic work.
export const isYouTubeEntity = (value) => value?.source === 'youtube'
  || /^(?:yt:|(?:trk|art|alb)_youtube_)/u.test(String(value?.id ?? value ?? ''));

// Editing/importing a catalog record is distinct from retaining an account reference.
export const canUseLocalSongLibrary = (song) => !isYouTubeEntity(song);
export const isLocalCatalogSong = song => !isYouTubeEntity(song) && (!song?.source || ['local', 'r2'].includes(song.source));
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
  return UNIFIED_TRACK_ID.test(id) || !(isYouTubeEntity(songOrId) || id.startsWith('yt:')) || YOUTUBE_SONG_ID.test(id);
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
  if (!/^art_(?:loc|youtube)_[\w-]+$/u.test(id ?? '') || artist.id === id) return artist;
  const primary = artist.artistAliases?.find(item => item.id === id);
  return {
    ...artist, id,
    source: artist.canonicalSource || primary?.source || (id.startsWith('art_loc_') ? 'local' : 'youtube'),
    sourceId: primary?.sourceId,
  };
}

export function artistIdentity(artist) {
  const value = canonicalArtist(artist);
  return /^(?:yt:artist:|art_(?:youtube|loc)_)/u.test(value?.id ?? '')
    ? value.id : value?.name || '';
}

export function artistFromSong(song, name = song?.artist || '') {
  const match = canonicalArtist(song?.artists?.find(artist => artist.name === name) || song?.artists?.[0]);
  const rawId = match?.id || song?.artistId;
  // A YouTube recording can have a local primary artist, and vice versa.
  const local = /^art_loc_/u.test(rawId ?? '');
  const external = /^(?:yt:artist:|art_youtube_)/u.test(rawId ?? '');
  const source = local ? 'local' : external ? 'youtube' : match?.source || (isYouTubeEntity(song) ? 'youtube' : song?.source);
  const id = local || external ? rawId : rawId && source === 'youtube' ? 'yt:artist:' + rawId : undefined;
  return { name: match?.name || name, coverUrl: song?.cover_url,
    ...(id ? { id } : {}), ...(source ? { source } : {}) };
}

const isPartialYouTubeSongSearch = item => item?.source === 'youtube' && item.reason === 'YOUTUBE_SEARCH_CONTINUATION_PARTIAL';
const requiresYouTubeSearchRestart = item => item?.source === 'youtube' && !isPartialYouTubeSongSearch(item)
  && (item.code === 'unavailable' || item.code === 'rate_limited');

export function canRestartYouTubeSongSearch(warnings) {
  return warnings.some(requiresYouTubeSearchRestart);
}

export function continuedSongSearchWarnings(previous, incoming) {
  const skippedYouTubePage = previous.find(requiresYouTubeSearchRestart);
  if (!skippedYouTubePage || canRestartYouTubeSongSearch(incoming)) return incoming;
  return [skippedYouTubePage, ...incoming.filter(item => item?.source !== 'youtube')];
}

export function youtubeSearchWarning(warnings = []) {
  if (warnings.some(isPartialYouTubeSongSearch)) {
    return 'YouTube Music 搜索结果不完整，可以稍后继续加载。';
  }
  if (warnings.some(item => item?.source === 'youtube' && item.code === 'language_filter')) {
    return 'YouTube 暂不提供可靠的歌曲语种筛选，请选择全部语种查看结果。';
  }
  if (warnings.some(item => item?.source === 'youtube' && item.code === 'rate_limited')) {
    return 'YouTube Music 请求过于频繁，请稍后重试。';
  }
  return warnings.some(item => item?.source === 'youtube' && item.code === 'unavailable')
    ? 'YouTube Music 暂时不可用。' : '';
}
