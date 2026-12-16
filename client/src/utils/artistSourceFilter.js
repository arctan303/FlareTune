import { isYouTubeEntity } from './musicSource.js';

export function songSourceOf(song) {
  if (song?.source) return song.source;
  return isYouTubeEntity(song) ? 'youtube' : 'local';
}

export function albumSourceOf(album, albumTrackSources = null) {
  if (album?.source) return album.source;
  if (isYouTubeEntity(album)) return 'youtube';
  if (String(album?.id || '').startsWith('alb_loc_')) return 'local';
  const inferred = albumTrackSources?.get(album?.id);
  return inferred || 'local';
}

export function collectArtistSources({ songs = [], albums = [], artistAliases = [] } = {}) {
  const seen = new Set();
  const albumTrackSources = new Map();
  for (const song of songs) {
    const src = songSourceOf(song);
    if (src) {
      seen.add(src);
      if (song?.albumId && !albumTrackSources.has(song.albumId)) {
        albumTrackSources.set(song.albumId, src);
      }
    }
  }
  for (const album of albums) {
    const src = albumSourceOf(album, albumTrackSources);
    if (src) seen.add(src);
  }
  for (const alias of artistAliases) {
    if (alias?.source) seen.add(alias.source);
  }
  return [...seen].sort((a, b) => (a === 'local' ? -1 : b === 'local' ? 1 : a.localeCompare(b)));
}

export function filterArtistCatalogBySource({ songs = [], albums = [], source = 'all' } = {}) {
  if (!source || source === 'all') {
    return { songs, albums };
  }
  const albumTrackSources = new Map();
  for (const song of songs) {
    const src = songSourceOf(song);
    if (song?.albumId && src && !albumTrackSources.has(song.albumId)) {
      albumTrackSources.set(song.albumId, src);
    }
  }
  return {
    songs: songs.filter(song => songSourceOf(song) === source),
    albums: albums.filter(album => albumSourceOf(album, albumTrackSources) === source),
  };
}
