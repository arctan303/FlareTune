import { isLocalCatalogSong } from './musicSource.js';

export const normalizeSongIdentityText = (value) => String(value || '').normalize('NFKC').toLocaleLowerCase()
  .replace(/[\p{P}\p{S}\s]/gu, '');
export const duplicateReviewSignature = (matches) => JSON.stringify(matches.map((match) => {
  const song = match.song || match;
  return JSON.stringify([match.source, match.id || match.key || song.id, song.version || '', match.strength,
    song.title || '', song.artist || '', song.album || '', song.duration ?? null, song.language || '']);
}).sort());
const seconds = (value) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;

export function compareSongIdentity(candidate, existing) {
  const title = normalizeSongIdentityText(candidate.title);
  if (!title || title !== normalizeSongIdentityText(existing.title)) return null;
  const artist = normalizeSongIdentityText(candidate.artist);
  const existingArtist = normalizeSongIdentityText(existing.artist);
  if (artist && existingArtist && artist !== existingArtist) return null;
  const candidateDuration = seconds(candidate.duration);
  const existingDuration = seconds(existing.duration);
  const closeDuration = candidateDuration !== null && existingDuration !== null
    && Math.abs(candidateDuration - existingDuration) <= 3;
  if (!artist || !existingArtist) {
    const album = normalizeSongIdentityText(candidate.album);
    if (!closeDuration && (!album || album !== normalizeSongIdentityText(existing.album))) return null;
    return 'possible';
  }
  return closeDuration ? 'strong' : 'possible';
}

export function findQueueDuplicates(candidate, entries, currentKey) {
  const currentIndex = entries.findIndex((entry) => entry.key === currentKey);
  if (currentIndex < 0) return [];
  return entries.slice(0, currentIndex).flatMap((entry) => {
    const strength = compareSongIdentity(candidate, entry.draft);
    return strength ? [{ source: 'queue', key: entry.key, strength, ...entry.draft }] : [];
  });
}

async function collectSongs(query, listSongs) {
  const result = [];
  let cursor = null;
  do {
    const data = await listSongs({ cursor, q: query });
    result.push(...data.songs.filter(isLocalCatalogSong));
    if (result.length > 300 || (data.nextCursor && data.nextCursor === cursor)) {
      throw new Error('同名搜索结果过多，无法自动完成查重');
    }
    cursor = data.nextCursor;
  } while (cursor);
  return result;
}

export async function findCatalogDuplicates(candidate, listSongs) {
  const title = String(candidate.title || '').trim();
  if (!title) return [];
  const full = await collectSongs(Array.from(title).slice(0, 120).join(''), listSongs);
  const asMatch = song => {
    const strength = compareSongIdentity(candidate, song);
    // The review UI distinguishes catalog matches from queue entries, even when a track has source: 'local'.
    return strength ? [{ ...song, source: 'catalog', strength }] : [];
  };
  const matches = full.flatMap(asMatch);
  if (matches.length || Array.from(title).length <= 4) return matches;
  const prefix = Array.from(title).slice(0, 4).join('');
  const nearby = await collectSongs(prefix, listSongs);
  return nearby.flatMap(asMatch);
}
