import { isPlayableSong } from '../utils.js';

const HOUR = 3_600_000;
const WINDOW = 30 * 24 * HOUR;

export function continueListening({ history = [], collectionHistory = [], artistHistory = [], playlistIds = new Set() }, now = Date.now()) {
  const cutoff = now - WINDOW;
  const manual = item => Number.isFinite(item.lastManualAt) && item.lastManualAt >= cutoff;
  const score = item => (manual(item) ? item.lastManualAt : item.playedAt)
    + HOUR * Math.min(3, Math.log2(Math.max(1, item.playCount || 1)));
  const compare = (a, b) => Number(manual(b)) - Number(manual(a)) || score(b) - score(a)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const recent = item => item?.id && item.playedAt >= cutoff;
  const revisited = item => recent(item) && manual(item) && item.manualCount >= 2;

  // An entry point takes precedence over the track for the very same event.
  // Albums remain in history but have no card in this shelf.
  const events = new Set();
  const seen = new Set();
  const songs = [], playlists = [], artists = [];
  function add(list, kind, item, limit) {
    const key = kind + ':' + item.id;
    if (list.length >= limit || seen.has(key) || (item.lastEventId && events.has(item.lastEventId))) return;
    if (item.lastEventId) events.add(item.lastEventId);
    seen.add(key);
    list.push({ kind, key, [kind]: item });
  }
  const entries = [
    ...collectionHistory.filter(item => item.kind === 'playlist' && playlistIds.has(String(item.id)) && revisited(item)),
    ...artistHistory.filter(revisited).map(artist => ({ ...artist, kind: 'artist' })),
  ].sort(compare);
  for (const item of entries) {
    if (item.kind === 'artist') add(artists, 'artist', item, 4);
    else add(playlists, 'playlist', item, 5);
  }
  for (const item of history.filter(item => recent(item) && isPlayableSong(item)).sort(compare)) {
    add(songs, 'song', item, 27 - playlists.length - artists.length);
  }

  const cards = [];
  while (cards.length < 27 && (songs.length || playlists.length || artists.length)) {
    for (const list of [songs, songs, playlists, songs, artists]) {
      if (list.length && cards.length < 27) cards.push(list.shift());
    }
  }
  return cards;
}
