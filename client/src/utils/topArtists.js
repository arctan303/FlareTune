import { artistFromSong, isExternalEntity, isGroupArtistId, isUnifiedArtistId, parseEntitySource } from './musicSource.js';

const hasStableId = id => isUnifiedArtistId(id) || isGroupArtistId(id) || /^yt:artist:/u.test(String(id || ''));

function extractSongArtistEntries(song) {
  const rows = Array.isArray(song?.artists) ? song.artists : [];
  const entries = rows.map(item => {
    const name = String(item?.name || '').trim();
    if (!name) return null;
    const rawId = hasStableId(item?.id) ? item.id
      : (rows.length === 1 && hasStableId(song?.artistId) ? song.artistId : undefined);
    const grouped = isGroupArtistId(rawId);
    const source = grouped ? null : (item?.source || parseEntitySource(rawId) || parseEntitySource(song) || 'local');
    return { ...(rawId ? { id: rawId } : {}), name, source };
  }).filter(Boolean);
  if (entries.length > 0) return entries;

  const fallbackName = String(song?.artist || '').trim();
  if (!fallbackName) return [];
  const external = isExternalEntity(song);
  const reference = external || hasStableId(song?.artistId) ? artistFromSong(song) : null;
  const rawId = hasStableId(reference?.id) ? reference.id : undefined;
  const grouped = isGroupArtistId(rawId);
  const source = grouped ? null : (reference?.source || (external ? parseEntitySource(song) : 'local'));
  return [{ ...reference, ...(rawId ? { id: rawId } : {}), name: reference?.name || fallbackName, source }];
}

export function deriveTopArtists(songs = []) {
  const artistMap = new Map();
  for (const song of songs) {
    const seenInSong = new Set();
    for (const entry of extractSongArtistEntries(song)) {
      const key = entry.id
        ? JSON.stringify(['id', entry.id])
        : JSON.stringify(['name', entry.source || 'local', entry.name]);
      if (seenInSong.has(key)) continue;
      seenInSong.add(key);
      const existing = artistMap.get(key) || {
        ...entry,
        songs: [],
        coverUrl: song.cover_url,
        playCount: 0,
      };
      existing.songs.push(song);
      existing.playCount += Number(song.play_count) || 1;
      if ((!existing.coverUrl || existing.coverUrl === '/placeholder-album.svg') && song.cover_url) {
        existing.coverUrl = song.cover_url;
      }
      artistMap.set(key, existing);
    }
  }
  return Array.from(artistMap.values()).sort((a, b) => b.playCount - a.playCount);
}
