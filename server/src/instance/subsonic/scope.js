import { convertChinese, hasChineseHint } from '../../services/chineseScript.js';
import { publicArtistPhoto } from '../../utils/artistPhotoPath.js';
import { reject } from '../../subsonic/response.js';
import { readArtistLinksState } from '../artistGroups.js';
import { readFreshUiLanguage } from '../freshProfile.js';
import { resolveRegistry } from '../sourceContext.js';
import { songGenreFields } from './genres.js';

const audioTypes = Object.freeze({
  mp3: 'audio/mpeg', flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac',
  ogg: 'audio/ogg', opus: 'audio/ogg', webm: 'audio/webm', wav: 'audio/wav',
  wma: 'audio/x-ms-wma', aiff: 'audio/aiff',
});

const mimeSuffixes = Object.freeze({
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/flac': 'flac', 'audio/x-flac': 'flac',
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/ogg': 'ogg',
  'audio/opus': 'opus', 'audio/webm': 'webm', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
  'audio/x-ms-wma': 'wma', 'audio/aiff': 'aiff',
});

const number = value => Math.max(0, Math.round(Number(value) || 0));

export function parseMetadata(raw) {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function isUsableCoverRef(ref) {
  if (typeof ref !== 'string') return false;
  const trimmed = ref.trim();
  return Boolean(trimmed) && trimmed !== '/placeholder-album.svg';
}

export function suffixOf(mediaRef, mimeType) {
  if (typeof mediaRef === 'string' && mediaRef.includes('.')) {
    const ext = mediaRef.split('.').pop().toLowerCase();
    if (/^[a-z0-9]{1,8}$/u.test(ext)) return ext;
  }
  const cleanMime = typeof mimeType === 'string' ? mimeType.split(';', 1)[0].trim().toLowerCase() : '';
  return mimeSuffixes[cleanMime] || '';
}

export function applyScript(text, chineseScript, language = '') {
  if (typeof text !== 'string' || !text) return text;
  if (chineseScript !== 'simplified' && chineseScript !== 'traditional') return text;
  return convertChinese(text, chineseScript, language || '');
}

export function displayArtistName(row, chineseScript = 'original') {
  const meta = parseMetadata(row?.metadata_json ?? row?.metadata);
  const name = meta.displayName || row?.name || '';
  return applyScript(name, chineseScript);
}

export function displayAlbumTitle(row, chineseScript = 'original') {
  const meta = parseMetadata(row?.metadata_json ?? row?.metadata);
  const title = meta.displayName || row?.title || '';
  return applyScript(title, chineseScript);
}

export function buildCatalogScope(context) {
  const registry = resolveRegistry(context);
  return registry.readyExternalSources(context).catch(() => []).then(readyExternal => {
    const sources = [...new Set((readyExternal || []).filter(id => typeof id === 'string' && id && id !== 'local'))];
    const placeholders = sources.map(() => '?').join(', ');
    const trackSqlFor = (alias = 't') => {
      const localClause = `(${alias}.source = 'local' AND ${alias}.media_type = 'audio' AND ${alias}.availability = 'available' AND ${alias}.media_ref IS NOT NULL)`;
      if (!sources.length) return localClause;
      return `(${localClause} OR (${alias}.source IN (${placeholders}) AND ${alias}.media_type = 'audio' AND ${alias}.availability = 'available' AND ${alias}.cataloged_at IS NOT NULL AND ${alias}.source_verified_at IS NOT NULL))`;
    };
    const sourceSqlFor = (alias = 'a') => sources.length
      ? `(${alias}.source = 'local' OR ${alias}.source IN (${placeholders}))`
      : `${alias}.source = 'local'`;
    const trackSql = trackSqlFor('t');
    return {
      readyExternalSources: sources,
      trackSql,
      trackBindings: sources,
      trackSqlFor,
      sourceSqlFor,
      albumHasPlayableSql: (alias = 'a') => `EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = ${alias}.id AND (${trackSql}))`,
      artistHasPlayableSql: (alias = 'a') => `EXISTS (SELECT 1 FROM tracks t WHERE (${trackSql}) AND (t.artist_id = ${alias}.id OR EXISTS (SELECT 1 FROM track_contributors tc WHERE tc.track_id = t.id AND tc.artist_id = ${alias}.id)))`,
    };
  });
}

async function readChineseScript(db) {
  const row = await db.prepare("SELECT value_json FROM instance_settings WHERE key = 'lyrics.ai'").first();
  if (!row?.value_json) return 'original';
  try {
    const mode = JSON.parse(row.value_json)?.chineseScript;
    return ['original', 'simplified', 'traditional'].includes(mode) ? mode : 'original';
  } catch {
    return 'original';
  }
}

export async function loadSubsonicViewContext(context, accountId, request) {
  const userAgent = request?.headers?.get('User-Agent') || '';
  const isAppleUa = /iP(?:hone|ad|od)/iu.test(userAgent)
    || (/Safari/iu.test(userAgent) && !/(?:Chrome|Chromium|Edg|OPR|Android)/iu.test(userAgent));
  const [scope, groupState, chineseScript, uiLanguage] = await Promise.all([
    buildCatalogScope(context),
    readArtistLinksState(context.db),
    readChineseScript(context.db),
    readFreshUiLanguage(context.db, accountId),
  ]);
  return { scope, groupState, chineseScript, uiLanguage, isAppleUa };
}

export async function findPlayableTrack(db, scope, id) {
  const row = await db.prepare(`SELECT t.* FROM tracks t WHERE t.id = ? AND (${scope.trackSql})`)
    .bind(id, ...scope.trackBindings).first();
  return row || reject(70, 'Song was not found');
}

export async function readArtistAlbumCounts(db, scope, groupState, filterMemberIds = null) {
  const links = groupState?.links ?? {};
  const hasFilter = Array.isArray(filterMemberIds);
  if (hasFilter && !filterMemberIds.length) {
    return { playableMembers: new Set(), counts: new Map() };
  }
  const memberFilter = hasFilter ? 'WHERE artist_id IN (SELECT value FROM json_each(?))' : '';
  const memberBindings = hasFilter ? [JSON.stringify([...new Set(filterMemberIds)])] : [];
  const { results = [] } = await db.prepare(`
    SELECT DISTINCT artist_id, album_id FROM (
      SELECT t.artist_id AS artist_id, t.album_id AS album_id
        FROM tracks t WHERE (${scope.trackSql}) AND t.artist_id IS NOT NULL
      UNION ALL
      SELECT tc.artist_id AS artist_id, t.album_id AS album_id
        FROM track_contributors tc JOIN tracks t ON t.id = tc.track_id WHERE (${scope.trackSql})
      UNION ALL
      SELECT a.artist_id AS artist_id, a.id AS album_id
        FROM albums a WHERE a.artist_id IS NOT NULL AND ${scope.albumHasPlayableSql('a')}
    )
    ${memberFilter}
  `).bind(...scope.trackBindings, ...scope.trackBindings, ...scope.trackBindings, ...memberBindings).all();

  const playableMembers = new Set();
  const albumsByCanonical = new Map();
  for (const row of results) {
    playableMembers.add(row.artist_id);
    const canonical = links[row.artist_id] ?? row.artist_id;
    if (!albumsByCanonical.has(canonical)) albumsByCanonical.set(canonical, new Set());
    if (row.album_id) albumsByCanonical.get(canonical).add(row.album_id);
  }
  const counts = new Map();
  for (const [canonical, set] of albumsByCanonical) {
    counts.set(canonical, set.size);
  }
  return { playableMembers, counts };
}

export function isCoverRefAvailable(coverRef, scope) {
  if (!isUsableCoverRef(coverRef)) return false;
  const trimmed = coverRef.trim();
  if (trimmed.startsWith('/media/covers/') && trimmed.includes('?')) {
    const match = /^\/media\/covers\/([a-z0-9_-]+)\?/u.exec(trimmed);
    return Boolean(match && scope?.readyExternalSources?.includes(match[1]));
  }
  return true;
}

export function hasArtistArtwork(artistRow, groupState, scope = null) {
  if (!artistRow) return false;
  const group = groupState?.groups?.[artistRow.id];
  if (group) {
    if (group.photo?.url) return true;
    if (!scope) return Boolean(group.coverUrl);
    return (group.members || []).some(member => {
      if (member.photo?.url) return true;
      const allowed = member.source === 'local' || scope.readyExternalSources.includes(member.source);
      return allowed && isCoverRefAvailable(member.coverUrl, scope);
    });
  }
  const meta = parseMetadata(artistRow.metadata_json ?? artistRow.metadata);
  if (publicArtistPhoto(artistRow.id, meta)) return true;
  return scope ? isCoverRefAvailable(artistRow.cover_ref, scope) : isUsableCoverRef(artistRow.cover_ref);
}

export function indexBucket(name) {
  const first = String(name ?? '').trim().charAt(0).toUpperCase();
  return /^[A-Z]$/u.test(first) ? first : '#';
}

export function groupIntoIndexes(artists) {
  const buckets = new Map();
  for (const artist of artists) {
    const bucket = indexBucket(artist.name);
    if (!buckets.has(bucket)) buckets.set(bucket, []);
    buckets.get(bucket).push(artist);
  }
  const keys = [...buckets.keys()].sort((a, b) => {
    if (a === '#') return 1;
    if (b === '#') return -1;
    return a.localeCompare(b);
  });
  return keys.map(name => ({
    name,
    artist: buckets.get(name).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
  }));
}

export function formatAlbumRow(row, { chineseScript = 'original', groupState, albumArtistName, songCount, duration, starred } = {}) {
  const canonicalArtistId = row.artist_id ? (groupState?.links?.[row.artist_id] ?? row.artist_id) : undefined;
  const group = canonicalArtistId ? groupState?.groups?.[canonicalArtistId] : null;
  const artistName = applyScript(albumArtistName || group?.name || row.artist_display || 'Unknown artist', chineseScript);
  const title = displayAlbumTitle(row, chineseScript);
  return {
    id: row.id,
    parent: canonicalArtistId,
    name: title,
    title,
    isDir: true,
    artist: artistName,
    artistId: canonicalArtistId,
    year: row.year ?? undefined,
    coverArt: isUsableCoverRef(row.cover_ref) ? `al-${row.id}` : undefined,
    songCount: songCount !== undefined ? number(songCount) : number(row.track_count),
    duration: duration !== undefined ? number(duration) : number(row.track_duration),
    created: row.created_at,
    starred: starred || undefined,
  };
}

function replayGainOf(row) {
  const gain = Number(row.replaygain_track_db);
  const peak = Number(row.replaygain_track_peak);
  const hasGain = row.replaygain_track_db != null && Number.isFinite(gain);
  const hasPeak = row.replaygain_track_peak != null && Number.isFinite(peak) && peak > 0;
  if (!hasGain && !hasPeak) return undefined;
  return {
    ...(hasGain ? { trackGain: gain } : {}),
    ...(hasPeak ? { trackPeak: peak } : {}),
  };
}

async function runBatch(db, statements) {
  if (!statements.length) return [];
  if (typeof db.batch === 'function') return db.batch(statements);
  return Promise.all(statements.map(stmt => stmt.all()));
}

export async function enrichSubsonicSongs(db, rows, viewContext, accountId, { starredMap: presetStarred } = {}) {
  if (!rows?.length) return [];
  const { groupState, chineseScript, uiLanguage } = viewContext;
  const links = groupState?.links ?? {};
  const groups = groupState?.groups ?? {};
  const canonical = id => (id ? (links[id] ?? id) : null);

  const trackIds = [...new Set(rows.map(r => r.id))];
  const albumIds = [...new Set(rows.map(r => r.album_id).filter(Boolean))];
  const trackIdsJson = JSON.stringify(trackIds);

  const statements = [
    db.prepare(`SELECT track_id, artist_id FROM track_contributors
      WHERE track_id IN (SELECT value FROM json_each(?)) ORDER BY track_id, position`).bind(trackIdsJson),
    albumIds.length
      ? db.prepare(`SELECT id, title, artist_display, artist_id, year, cover_ref, metadata_json
          FROM albums WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(albumIds))
      : db.prepare('SELECT NULL AS id WHERE 0'),
    db.prepare(`SELECT track_id, play_count, last_played_at FROM member_track_plays
      WHERE account_id = ? AND track_id IN (SELECT value FROM json_each(?))`).bind(accountId, trackIdsJson),
  ];
  if (!presetStarred) {
    statements.push(db.prepare(`SELECT i.track_id, i.added_at FROM member_playlists p
      JOIN member_playlist_items i ON i.playlist_id = p.id
      WHERE p.account_id = ? AND p.kind = 'favorite'
        AND i.track_id IN (SELECT value FROM json_each(?))`).bind(accountId, trackIdsJson));
  }

  const results = await runBatch(db, statements);
  const contributorsByTrack = new Map();
  for (const row of results[0]?.results ?? []) {
    if (!contributorsByTrack.has(row.track_id)) contributorsByTrack.set(row.track_id, []);
    contributorsByTrack.get(row.track_id).push(row.artist_id);
  }
  const albumMap = new Map((results[1]?.results ?? []).map(row => [row.id, row]));
  const playMap = new Map((results[2]?.results ?? []).map(row => [row.track_id, row]));
  const starredMap = presetStarred ?? new Map((results[3]?.results ?? []).map(row => [row.track_id, row.added_at]));

  const artistIds = new Set();
  for (const row of rows) {
    if (row.artist_id) artistIds.add(row.artist_id);
    for (const cid of contributorsByTrack.get(row.id) ?? []) artistIds.add(cid);
  }
  for (const album of albumMap.values()) {
    if (album.artist_id) artistIds.add(album.artist_id);
  }
  const artistIdList = [...artistIds].filter(id => !groups[id]);
  const artistRows = artistIdList.length
    ? (await db.prepare(`SELECT id, name, metadata_json FROM artists
        WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(artistIdList)).all()).results ?? []
    : [];
  const artistMap = new Map(artistRows.map(row => [row.id, row]));

  const resolveArtistEntry = (rawId) => {
    const owner = canonical(rawId);
    if (!owner) return null;
    if (groups[owner]) {
      return { id: owner, name: applyScript(groups[owner].name, chineseScript) };
    }
    const found = artistMap.get(owner);
    return found ? { id: found.id, name: displayArtistName(found, chineseScript) } : null;
  };

  return rows.map(row => {
    let suffix = suffixOf(row.media_ref, row.mime_type);
    if (!suffix && row.source && row.source !== 'local') {
      suffix = row.source === 'youtube' ? (viewContext.isAppleUa ? 'm4a' : 'webm') : 'mp3';
    }
    const album = row.album_id ? albumMap.get(row.album_id) : null;
    const rawArtists = [row.artist_id, ...(contributorsByTrack.get(row.id) ?? [])].filter(Boolean);
    const seen = new Set();
    const artists = [];
    for (const rawId of rawArtists) {
      const entry = resolveArtistEntry(rawId);
      if (!entry || seen.has(entry.id)) continue;
      seen.add(entry.id);
      artists.push(entry);
    }
    const primaryArtistId = artists[0]?.id ?? canonical(row.artist_id) ?? undefined;
    const creditLanguage = ['ja', 'ko'].includes(row.language) ? row.language : '';
    const artistDisplay = artists.length
      ? artists.map(a => a.name).join(' / ')
      : applyScript(row.artist_display || 'Unknown artist', chineseScript, creditLanguage);
    const titleLanguage = row.language || (hasChineseHint(artistDisplay) ? 'zh' : '');

    const albumArtistEntry = album?.artist_id ? resolveArtistEntry(album.artist_id) : null;
    const albumArtists = albumArtistEntry ? [albumArtistEntry] : undefined;
    const displayAlbumArtist = albumArtistEntry?.name
      ?? (album?.artist_display ? applyScript(album.artist_display, chineseScript, creditLanguage) : undefined);

    const coverArt = isUsableCoverRef(row.cover_ref)
      ? `cover_${row.id}`
      : (album && isUsableCoverRef(album.cover_ref) ? `al-${album.id}` : undefined);
    const play = playMap.get(row.id);
    const playCount = play ? number(play.play_count) : undefined;
    const replayGain = replayGainOf(row);
    const genreFields = songGenreFields(row.language, uiLanguage);
    const title = applyScript(row.title, chineseScript, titleLanguage);
    const albumTitle = album
      ? applyScript(parseMetadata(album.metadata_json).displayName || album.title || '', chineseScript, titleLanguage)
      : applyScript(row.album_display || 'Unknown album', chineseScript, titleLanguage);

    return {
      id: row.id,
      parent: row.album_id || primaryArtistId,
      isDir: false,
      title,
      artist: artistDisplay,
      displayArtist: artistDisplay,
      artistId: primaryArtistId,
      ...(artists.length ? { artists } : {}),
      album: albumTitle,
      albumId: row.album_id ?? undefined,
      ...(albumArtists ? { albumArtists, displayAlbumArtist } : {}),
      ...(album?.year ? { year: album.year } : {}),
      ...genreFields,
      track: row.track_number ?? undefined,
      discNumber: row.disc_number ?? undefined,
      duration: number(row.duration_sec),
      ...(row.file_size > 0 ? { size: row.file_size } : {}),
      type: 'music',
      mediaType: 'song',
      suffix,
      contentType: row.mime_type || audioTypes[suffix] || 'application/octet-stream',
      coverArt,
      created: row.created_at,
      starred: row.starred || starredMap.get(row.id) || undefined,
      ...(playCount !== undefined ? { playCount, played: play.last_played_at } : {}),
      ...(replayGain ? { replayGain } : {}),
    };
  });
}
