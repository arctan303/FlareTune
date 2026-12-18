import { isPlayableSong } from '../utils.js';
import { isYouTubeEntity } from './musicSource.js';

export function playlistSongSource(song) {
  return song.source?.trim() || (isYouTubeEntity(song) ? 'youtube' : 'local');
}

const normalize = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();

// Keep the original list intact for writes. Unavailable tracks still belong to the
// view, including multi-select removal, but never start a playback queue.
export function playlistSongView(songs, { source = '', query = '', sort = 'default' } = {}) {
  const terms = normalize(query).split(/\s+/u).filter(Boolean);
  const sources = new Set();
  const visible = songs.filter(song => {
    const key = playlistSongSource(song);
    sources.add(key);
    if (source && source !== key) return false;
    if (!terms.length) return true;
    const fields = [song.title, song.artist, song.album, ...(song.artists ?? []).map(artist => artist?.name)]
      .map(normalize).join(' ');
    return terms.every(term => fields.includes(term));
  });

  if (sort === 'title' || sort === 'artist') {
    visible.sort((a, b) => String(a[sort] || '').localeCompare(String(b[sort] || '')));
  } else if (sort === 'duration') {
    visible.sort((a, b) => (Number(b.duration) || 0) - (Number(a.duration) || 0));
  } else if (sort === 'reverse') {
    visible.reverse();
  }

  // An emptied tab must not silently switch a subsequent batch action to all songs.
  if (source) sources.add(source);
  const orderedSources = [...sources].sort((a, b) => a === 'local' ? -1 : b === 'local' ? 1 : a.localeCompare(b));
  return {
    sources: orderedSources,
    visible,
    playable: visible.filter(isPlayableSong),
  };
}
