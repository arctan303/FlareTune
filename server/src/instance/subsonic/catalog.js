import { buildFtsMatchQuery, normalizeSearchText } from '../../sources/normalize.js';
import { isValidSongLanguage } from '../../utils/songLanguage.js';
import { integer, reject, required } from '../../subsonic/response.js';
import { isGroupArtistId } from '../artistGroups.js';
import { readGenres, parseSubsonicGenre } from './genres.js';
import {
  applyScript, displayArtistName, enrichSubsonicSongs, formatAlbumRow,
  groupIntoIndexes, hasArtistArtwork, parseMetadata, readArtistAlbumCounts,
} from './scope.js';

const found = value => value || reject(70, 'Requested item was not found');
const queryRows = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).all()).results || [];

async function readPinnedMaps(db, accountId) {
  const row = await db.prepare(`SELECT metadata_json FROM member_library_refs
    WHERE account_id = ? AND ref_type = 'layout' AND ref_id = 'personal'`).bind(accountId).first();
  const artist = new Map();
  const album = new Map();
  if (!row?.metadata_json) return { artist, album };
  try {
    const items = JSON.parse(row.metadata_json);
    if (Array.isArray(items)) {
      for (const item of items) {
        const ts = item?.addedAt ? new Date(item.addedAt).toISOString() : new Date(0).toISOString();
        if (item?.kind === 'artist' && typeof item.id === 'string') artist.set(item.id, ts);
        if (item?.kind === 'album' && typeof item.id === 'string') album.set(item.id, ts);
      }
    }
  } catch { /* ignore invalid JSON */ }
  return { artist, album };
}

function albumStatsSql(scope) {
  return `(SELECT COUNT(*) FROM tracks t WHERE t.album_id = a.id AND (${scope.trackSql})) AS track_count,
    (SELECT SUM(t.duration_sec) FROM tracks t WHERE t.album_id = a.id AND (${scope.trackSql})) AS track_duration`;
}

function artistCard(id, name, albumCount, hasArt, starred) {
  return {
    id,
    name,
    albumCount: Math.max(0, Math.round(Number(albumCount) || 0)),
    coverArt: hasArt ? `ar-${id}` : undefined,
    starred: starred || undefined,
  };
}

async function listFoldedArtists(db, viewContext, accountId, filterMemberIds = null) {
  const { scope, groupState, chineseScript } = viewContext;
  const links = groupState?.links ?? {};
  const groups = groupState?.groups ?? {};
  const [{ artist: pinned }, { playableMembers, counts }] = await Promise.all([
    readPinnedMaps(db, accountId),
    readArtistAlbumCounts(db, scope, groupState, filterMemberIds),
  ]);
  if (!playableMembers.size) return [];

  const canonicalIds = new Set();
  const singleIds = [];
  for (const memberId of playableMembers) {
    const owner = links[memberId];
    if (owner && groups[owner]) canonicalIds.add(owner);
    else {
      canonicalIds.add(memberId);
      singleIds.push(memberId);
    }
  }
  if (canonicalIds.size > 10000) reject(0, 'Compatibility catalog exceeds 10000 artists');

  const singleRows = singleIds.length
    ? await queryRows(db, `SELECT id, name, name_norm, cover_ref, metadata_json FROM artists
        WHERE id IN (SELECT value FROM json_each(?)) ORDER BY name_norm, id`, JSON.stringify(singleIds))
    : [];
  const singleMap = new Map(singleRows.map(row => [row.id, row]));

  const cards = [];
  for (const id of canonicalIds) {
    const group = groups[id];
    if (group) {
      cards.push(artistCard(
        id,
        applyScript(group.name, chineseScript),
        counts.get(id) ?? 0,
        hasArtistArtwork({ id }, groupState, scope),
        pinned.get(id),
      ));
      continue;
    }
    const row = singleMap.get(id);
    if (!row) continue;
    cards.push(artistCard(
      row.id,
      displayArtistName(row, chineseScript),
      counts.get(row.id) ?? 0,
      hasArtistArtwork(row, groupState, scope),
      pinned.get(row.id),
    ));
  }
  return cards.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

async function resolveArtistMembers(db, id, viewContext) {
  const { scope, groupState } = viewContext;
  const links = groupState?.links ?? {};
  const groups = groupState?.groups ?? {};

  // Fold merged member artist IDs to their canonical group so getArtist /
  // getArtistInfo2 / getTopSongs / getMusicDirectory stay consistent.
  const canonicalId = isGroupArtistId(id) ? id : (links[id] ?? id);
  let entity;
  let memberIds;
  let isGroup = false;
  if (isGroupArtistId(canonicalId) && groups[canonicalId]) {
    isGroup = true;
    entity = groups[canonicalId];
    memberIds = (entity.members || []).map(m => m.id);
  } else {
    const row = await db.prepare('SELECT * FROM artists WHERE id = ?').bind(canonicalId).first();
    if (!row) return null;
    entity = row;
    memberIds = [row.id];
  }
  if (!memberIds.length) return null;

  const { counts } = await readArtistAlbumCounts(db, scope, groupState, memberIds);
  if (!counts.has(canonicalId)) return null;
  return { isGroup, canonicalId, entity, memberIds, albumCount: counts.get(canonicalId) ?? 0 };
}

async function albumDetails(db, id, viewContext, accountId) {
  const { scope, groupState, chineseScript } = viewContext;
  const stats = albumStatsSql(scope);
  const hasPlayable = scope.albumHasPlayableSql('a');
  const [albumRes, songsRes, pins] = await Promise.all([
    db.prepare(`SELECT a.*, ${stats} FROM albums a WHERE a.id = ? AND ${hasPlayable}`)
      .bind(...scope.trackBindings, ...scope.trackBindings, id, ...scope.trackBindings).first(),
    queryRows(db, `SELECT t.* FROM tracks t WHERE t.album_id = ? AND (${scope.trackSql})
      ORDER BY t.disc_number, t.track_number, t.id LIMIT 10001`, id, ...scope.trackBindings),
    readPinnedMaps(db, accountId),
  ]);
  if (songsRes.length > 10000) reject(0, 'Album exceeds 10000 songs');
  const album = found(albumRes);
  const songs = await enrichSubsonicSongs(db, songsRes, viewContext, accountId);
  return {
    ...formatAlbumRow(album, { chineseScript, groupState, starred: pins.album.get(id) }),
    song: songs,
  };
}

async function artistDetails(db, id, viewContext, accountId) {
  const { scope, groupState, chineseScript } = viewContext;
  const resolved = await resolveArtistMembers(db, id, viewContext);
  if (!resolved) reject(70, 'Requested item was not found');
  const idsJson = JSON.stringify(resolved.memberIds);
  const stats = albumStatsSql(scope);
  const hasPlayable = scope.albumHasPlayableSql('a');
  const [albums, pins] = await Promise.all([
    queryRows(db, `
      SELECT DISTINCT a.*, ${stats}
      FROM albums a
      WHERE ${hasPlayable}
        AND (
          a.artist_id IN (SELECT value FROM json_each(?))
          OR EXISTS (
            SELECT 1 FROM tracks t
            WHERE t.album_id = a.id AND (${scope.trackSql})
              AND (
                t.artist_id IN (SELECT value FROM json_each(?))
                OR EXISTS (
                  SELECT 1 FROM track_contributors tc
                  WHERE tc.track_id = t.id AND tc.artist_id IN (SELECT value FROM json_each(?))
                )
              )
          )
        )
      ORDER BY a.year DESC, a.title_norm, a.id
      LIMIT 10001
    `, ...scope.trackBindings, ...scope.trackBindings, ...scope.trackBindings,
    idsJson, ...scope.trackBindings, idsJson, idsJson),
    readPinnedMaps(db, accountId),
  ]);
  if (albums.length > 10000) reject(0, 'Artist exceeds 10000 albums');
  const name = resolved.isGroup
    ? applyScript(resolved.entity.name, chineseScript)
    : displayArtistName(resolved.entity, chineseScript);
  const hasArt = hasArtistArtwork({ id: resolved.canonicalId, ...resolved.entity }, groupState, scope);
  const formattedAlbums = albums.map(row => formatAlbumRow(row, {
    chineseScript, groupState, starred: pins.album.get(row.id),
  }));
  return {
    ...artistCard(
      resolved.canonicalId,
      name,
      formattedAlbums.length,
      hasArt,
      pins.artist.get(resolved.canonicalId) || pins.artist.get(id),
    ),
    album: formattedAlbums,
  };
}

async function searchSongs(db, params, match, viewContext, accountId) {
  const limit = integer(params, 'songCount', 20);
  const offset = integer(params, 'songOffset', 0, 1_000_000);
  if (!limit) return [];
  const { scope } = viewContext;
  const rows = match
    ? await queryRows(db, `SELECT t.* FROM tracks_fts JOIN tracks t ON t.rowid = tracks_fts.rowid
        WHERE tracks_fts MATCH ? AND (${scope.trackSql})
        ORDER BY t.title_norm, t.id LIMIT ? OFFSET ?`, match, ...scope.trackBindings, limit, offset)
    : await queryRows(db, `SELECT t.* FROM tracks t WHERE (${scope.trackSql})
        ORDER BY t.title_norm, t.id LIMIT ? OFFSET ?`, ...scope.trackBindings, limit, offset);
  return enrichSubsonicSongs(db, rows, viewContext, accountId);
}

async function searchAlbums(db, params, match, norm, viewContext, accountId) {
  const limit = integer(params, 'albumCount', 20);
  const offset = integer(params, 'albumOffset', 0, 1_000_000);
  if (!limit) return [];
  const { scope, groupState, chineseScript } = viewContext;
  const stats = albumStatsSql(scope);
  const hasPlayable = scope.albumHasPlayableSql('a');
  const [rows, pins] = await Promise.all([
    match
      ? queryRows(db, `SELECT DISTINCT a.*, ${stats} FROM albums a
          WHERE ${hasPlayable} AND (
            a.rowid IN (SELECT rowid FROM albums_fts WHERE albums_fts MATCH ?)
            OR a.id IN (SELECT entity_id FROM catalog_aliases WHERE kind = 'album' AND instr(normalized, ?) > 0)
          )
          ORDER BY a.title_norm, a.id LIMIT ? OFFSET ?`,
      ...scope.trackBindings, ...scope.trackBindings, ...scope.trackBindings, match, norm, limit, offset)
      : queryRows(db, `SELECT a.*, ${stats} FROM albums a WHERE ${hasPlayable}
          ORDER BY a.title_norm, a.id LIMIT ? OFFSET ?`,
      ...scope.trackBindings, ...scope.trackBindings, ...scope.trackBindings, limit, offset),
    readPinnedMaps(db, accountId),
  ]);
  return rows.map(row => formatAlbumRow(row, { chineseScript, groupState, starred: pins.album.get(row.id) }));
}

async function searchArtists(db, params, match, norm, viewContext, accountId) {
  const limit = integer(params, 'artistCount', 20);
  const offset = integer(params, 'artistOffset', 0, 1_000_000);
  if (!limit) return [];
  if (!match) {
    const allArtists = await listFoldedArtists(db, viewContext, accountId);
    return allArtists.slice(offset, offset + limit);
  }
  const { groupState } = viewContext;
  const links = groupState?.links ?? {};
  const groups = groupState?.groups ?? {};
  const [ftsArtists, ftsGroups, aliasHits] = await Promise.all([
    queryRows(db, 'SELECT a.id FROM artists_fts JOIN artists a ON a.rowid = artists_fts.rowid WHERE artists_fts MATCH ?', match),
    queryRows(db, 'SELECT g.id FROM artist_groups_fts JOIN artist_groups g ON g.rowid = artist_groups_fts.rowid WHERE artist_groups_fts MATCH ?', match),
    queryRows(db, "SELECT entity_id AS id FROM catalog_aliases WHERE kind = 'artist' AND instr(normalized, ?) > 0", norm),
  ]);
  const memberIds = new Set();
  for (const row of [...ftsArtists, ...aliasHits]) {
    const owner = links[row.id];
    if (owner && groups[owner]) {
      for (const m of groups[owner].members) memberIds.add(m.id);
    } else if (isGroupArtistId(row.id) && groups[row.id]) {
      for (const m of groups[row.id].members) memberIds.add(m.id);
    } else {
      memberIds.add(row.id);
    }
  }
  for (const row of ftsGroups) {
    for (const m of groups[row.id]?.members ?? []) memberIds.add(m.id);
  }
  if (!memberIds.size) return [];
  const matched = await listFoldedArtists(db, viewContext, accountId, [...memberIds]);
  return matched.slice(offset, offset + limit);
}

async function readAlbumList(method, params, db, viewContext, accountId) {
  const type = required(params, 'type');
  const output = method === 'getAlbumList2' ? 'albumList2' : 'albumList';
  const size = integer(params, 'size', 10);
  const offset = integer(params, 'offset', 0, 1_000_000);
  const { scope, groupState, chineseScript } = viewContext;
  const stats = albumStatsSql(scope);
  const hasPlayable = scope.albumHasPlayableSql('a');
  const { album: pinned } = await readPinnedMaps(db, accountId);
  const format = rows => ({ [output]: { album: rows.map(row => formatAlbumRow(row, {
    chineseScript, groupState, starred: pinned.get(row.id),
  })) } });
  if (!size) return format([]);

  if (type === 'starred') {
    const pinnedIds = [...pinned.keys()];
    if (!pinnedIds.length) return format([]);
    const rows = await queryRows(db, `SELECT a.*, ${stats} FROM albums a
      WHERE a.id IN (SELECT value FROM json_each(?)) AND ${hasPlayable}
      ORDER BY a.title_norm, a.id LIMIT ? OFFSET ?`,
    ...scope.trackBindings, ...scope.trackBindings, JSON.stringify(pinnedIds), ...scope.trackBindings, size, offset);
    return format(rows);
  }
  if (type === 'recent') {
    // Unified single query combining album-origin history and played-track albums
    // so pagination remains consistent across pages.
    const rows = await queryRows(db, `
      SELECT a.*, ${stats}, recent.sort_at
      FROM (
        SELECT album_id, MAX(played_at) AS sort_at FROM (
          SELECT h.item_id AS album_id, h.played_at AS played_at
            FROM member_history h WHERE h.account_id = ? AND h.kind = 'album'
          UNION ALL
          SELECT t.album_id AS album_id, p.last_played_at AS played_at
            FROM member_track_plays p JOIN tracks t ON t.id = p.track_id
            WHERE p.account_id = ? AND (${scope.trackSql}) AND t.album_id IS NOT NULL
        )
        GROUP BY album_id
      ) recent
      JOIN albums a ON a.id = recent.album_id
      WHERE ${hasPlayable}
      ORDER BY recent.sort_at DESC, a.id
      LIMIT ? OFFSET ?
    `, ...scope.trackBindings, ...scope.trackBindings, accountId, accountId, ...scope.trackBindings, ...scope.trackBindings, size, offset);
    return format(rows);
  }
  if (type === 'frequent') {
    const rows = await queryRows(db, `SELECT a.*, ${stats}, SUM(p.play_count) AS total_plays, MAX(p.last_played_at) AS last_at
      FROM member_track_plays p JOIN tracks t ON t.id = p.track_id JOIN albums a ON a.id = t.album_id
      WHERE p.account_id = ? AND (${scope.trackSql})
      GROUP BY a.id ORDER BY total_plays DESC, last_at DESC, a.id LIMIT ? OFFSET ?`,
    ...scope.trackBindings, ...scope.trackBindings, accountId, ...scope.trackBindings, size, offset);
    return format(rows);
  }
  if (type === 'byYear') {
    const fromYear = integer(params, 'fromYear', 0, 9999);
    const toYear = integer(params, 'toYear', 9999, 9999);
    const desc = fromYear > toYear;
    const minY = desc ? toYear : fromYear;
    const maxY = desc ? fromYear : toYear;
    const rows = await queryRows(db, `SELECT a.*, ${stats} FROM albums a
      WHERE ${hasPlayable} AND a.year IS NOT NULL AND a.year BETWEEN ? AND ?
      ORDER BY a.year ${desc ? 'DESC' : 'ASC'}, a.title_norm, a.id LIMIT ? OFFSET ?`,
    ...scope.trackBindings, ...scope.trackBindings, ...scope.trackBindings, minY, maxY, size, offset);
    return format(rows);
  }
  if (type === 'byGenre') {
    const code = parseSubsonicGenre(required(params, 'genre'));
    if (!code) return format([]);
    const rows = await queryRows(db, `SELECT a.*, ${stats} FROM albums a
      WHERE EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = a.id AND (${scope.trackSql}) AND t.language = ?)
      ORDER BY a.title_norm, a.id LIMIT ? OFFSET ?`,
    ...scope.trackBindings, ...scope.trackBindings, ...scope.trackBindings, code, size, offset);
    return format(rows);
  }

  const order = {
    newest: 'a.created_at DESC, a.id',
    alphabeticalByName: 'a.title_norm, a.id',
    alphabeticalByArtist: 'a.artist_display, a.title_norm, a.id',
    random: 'random()',
  }[type];
  if (typeof order !== 'string') reject(0, 'Album list type is not supported');
  const rows = await queryRows(db, `SELECT a.*, ${stats} FROM albums a
    WHERE ${hasPlayable} ORDER BY ${order} LIMIT ? OFFSET ?`,
  ...scope.trackBindings, ...scope.trackBindings, ...scope.trackBindings, size, offset);
  return format(rows);
}

async function readArtistInfo(method, params, db, viewContext, accountId) {
  const id = required(params, 'id');
  const count = integer(params, 'count', 20, 100);
  const output = method === 'getArtistInfo2' ? 'artistInfo2' : 'artistInfo';
  const resolved = await resolveArtistMembers(db, id, viewContext);
  if (!resolved) reject(70, 'Requested item was not found');
  const meta = resolved.isGroup ? resolved.entity.metadata : parseMetadata(resolved.entity.metadata_json);
  const aliases = Array.isArray(meta?.aliases) ? meta.aliases.filter(Boolean) : [];
  const all = await listFoldedArtists(db, viewContext, accountId);
  const similarArtist = all.filter(artist => artist.id !== resolved.canonicalId).slice(0, count);
  return {
    [output]: {
      ...(aliases.length ? { biography: `Aliases: ${aliases.join(', ')}` } : {}),
      similarArtist,
    },
  };
}

async function readTopSongs(params, db, viewContext, accountId) {
  const count = integer(params, 'count', 50, 500);
  const { scope, groupState } = viewContext;
  let memberIds = [];
  if (params.has('id')) {
    const resolved = await resolveArtistMembers(db, required(params, 'id'), viewContext);
    if (!resolved) return { topSongs: { song: [] } };
    memberIds = resolved.memberIds;
  } else {
    const artistName = required(params, 'artist');
    const norm = normalizeSearchText(artistName);
    const [artistRows, groupRows, aliasRows] = await Promise.all([
      queryRows(db, 'SELECT id FROM artists WHERE name_norm = ?', norm),
      queryRows(db, 'SELECT id FROM artist_groups WHERE name_norm = ?', norm),
      queryRows(db, "SELECT entity_id AS id FROM catalog_aliases WHERE kind = 'artist' AND normalized = ?", norm),
    ]);
    const collected = new Set();
    for (const r of [...artistRows, ...aliasRows]) {
      const owner = groupState?.links?.[r.id];
      if (owner && groupState.groups[owner]) {
        for (const m of groupState.groups[owner].members) collected.add(m.id);
      } else {
        collected.add(r.id);
      }
    }
    for (const g of groupRows) {
      for (const m of groupState?.groups?.[g.id]?.members ?? []) collected.add(m.id);
    }
    memberIds = [...collected];
  }
  if (!memberIds.length) return { topSongs: { song: [] } };
  const idsJson = JSON.stringify(memberIds);
  const rows = await queryRows(db, `
    SELECT t.* FROM tracks t
    LEFT JOIN member_track_plays p ON p.account_id = ? AND p.track_id = t.id
    WHERE (${scope.trackSql}) AND (
      t.artist_id IN (SELECT value FROM json_each(?))
      OR EXISTS (SELECT 1 FROM track_contributors tc WHERE tc.track_id = t.id
        AND tc.artist_id IN (SELECT value FROM json_each(?)))
    )
    ORDER BY COALESCE(p.play_count, 0) DESC, t.created_at DESC, t.id
    LIMIT ?
  `, accountId, ...scope.trackBindings, idsJson, idsJson, count);
  return { topSongs: { song: await enrichSubsonicSongs(db, rows, viewContext, accountId) } };
}

async function readSimilarSongs(method, params, db, viewContext, accountId) {
  const id = required(params, 'id');
  const count = integer(params, 'count', 50, 500);
  const output = method === 'getSimilarSongs2' ? 'similarSongs2' : 'similarSongs';
  const { scope, groupState } = viewContext;
  let excludeId = '';
  let language = null;
  let artistIds = [];
  const expandArtist = (rawId) => {
    if (!rawId) return [];
    const owner = groupState?.links?.[rawId];
    if (owner && groupState.groups[owner]) return groupState.groups[owner].members.map(m => m.id);
    return [rawId];
  };

  const track = await db.prepare(`SELECT id, artist_id, language FROM tracks t WHERE t.id = ? AND (${scope.trackSql})`)
    .bind(id, ...scope.trackBindings).first();
  if (track) {
    excludeId = track.id;
    language = isValidSongLanguage(track.language) ? track.language : null;
    artistIds = expandArtist(track.artist_id);
  } else {
    const resolved = await resolveArtistMembers(db, id, viewContext);
    if (resolved) {
      artistIds = resolved.memberIds;
      const sample = await db.prepare(`SELECT language FROM tracks t WHERE (${scope.trackSql})
        AND t.artist_id IN (SELECT value FROM json_each(?)) AND t.language IS NOT NULL LIMIT 1`)
        .bind(...scope.trackBindings, JSON.stringify(artistIds)).first();
      language = isValidSongLanguage(sample?.language) ? sample.language : null;
    } else {
      const album = await db.prepare(`SELECT a.id, a.artist_id FROM albums a
        WHERE a.id = ? AND ${scope.albumHasPlayableSql('a')}`)
        .bind(id, ...scope.trackBindings).first();
      if (!album) reject(70, 'Requested item was not found');
      artistIds = expandArtist(album.artist_id);
    }
  }
  const artistJson = JSON.stringify(artistIds);
  const rows = await queryRows(db, `
    SELECT t.* FROM tracks t
    WHERE (${scope.trackSql}) AND t.id <> ?
    ORDER BY (CASE
      WHEN t.artist_id IN (SELECT value FROM json_each(?)) THEN 0
      WHEN ? IS NOT NULL AND t.language = ? THEN 1
      ELSE 2 END), random()
    LIMIT ?
  `, ...scope.trackBindings, excludeId, artistJson, language, language, count);
  return { [output]: { song: await enrichSubsonicSongs(db, rows, viewContext, accountId) } };
}

export async function readCatalog(method, params, db, viewContext, account) {
  if (params.has('musicFolderId') && params.get('musicFolderId') !== '1') {
    reject(70, 'Music folder was not found');
  }
  const { scope, uiLanguage } = viewContext;
  const accountId = account.accountId;

  if (method === 'getMusicFolders') return { musicFolders: { musicFolder: [{ id: '1', name: 'Music' }] } };
  if (method === 'getNowPlaying') return { nowPlaying: { entry: [] } };
  if (method === 'getGenres') return { genres: { genre: await readGenres(db, scope, uiLanguage) } };
  if (method === 'getSongsByGenre') {
    const code = parseSubsonicGenre(required(params, 'genre'));
    if (!code) return { songsByGenre: { song: [] } };
    const count = integer(params, 'count', 10, 500);
    const offset = integer(params, 'offset', 0, 1_000_000);
    const rows = await queryRows(db, `SELECT t.* FROM tracks t
      WHERE (${scope.trackSql}) AND t.language = ?
      ORDER BY t.title_norm, t.id LIMIT ? OFFSET ?`, ...scope.trackBindings, code, count, offset);
    return { songsByGenre: { song: await enrichSubsonicSongs(db, rows, viewContext, accountId) } };
  }
  if (method === 'getSong') {
    const row = await db.prepare(`SELECT t.* FROM tracks t WHERE t.id = ? AND (${scope.trackSql})`)
      .bind(required(params, 'id'), ...scope.trackBindings).first();
    const [song] = await enrichSubsonicSongs(db, [found(row)], viewContext, accountId);
    return { song };
  }
  if (method === 'getScanStatus') {
    const { count } = await db.prepare(`SELECT COUNT(*) AS count FROM tracks t WHERE (${scope.trackSql})`)
      .bind(...scope.trackBindings).first();
    return { scanStatus: { scanning: false, count } };
  }
  if (method === 'getArtists' || method === 'getIndexes') {
    const artists = await listFoldedArtists(db, viewContext, accountId);
    return {
      [method === 'getArtists' ? 'artists' : 'indexes']: {
        ...(method === 'getIndexes' ? { lastModified: Date.now() } : {}),
        ignoredArticles: '',
        index: groupIntoIndexes(artists),
      },
    };
  }
  if (method === 'getAlbum') return { album: await albumDetails(db, required(params, 'id'), viewContext, accountId) };
  if (method === 'getArtist') return { artist: await artistDetails(db, required(params, 'id'), viewContext, accountId) };
  if (method === 'getMusicDirectory') {
    const id = required(params, 'id');
    const isGroup = isGroupArtistId(id) && Boolean(viewContext.groupState?.groups?.[id]);
    const artist = isGroup ? { id } : await db.prepare('SELECT id FROM artists WHERE id = ?').bind(id).first();
    if (artist) {
      const value = await artistDetails(db, id, viewContext, accountId);
      return { directory: { id, name: value.name, child: value.album } };
    }
    const value = await albumDetails(db, id, viewContext, accountId);
    return { directory: { id, name: value.name, child: value.song } };
  }
  if (method === 'search3' || method === 'search2') {
    if (!params.has('query')) reject(10, 'Missing query');
    const rawQuery = params.get('query').trim();
    const query = rawQuery === '""' ? '' : rawQuery;
    if (query.length > 200) reject(10, 'Query too long');
    const key = method === 'search3' ? 'searchResult3' : 'searchResult2';
    const match = buildFtsMatchQuery(query);
    const norm = normalizeSearchText(query);
    if (query && !match) return { [key]: { artist: [], album: [], song: [] } };
    const [artist, album, song] = await Promise.all([
      searchArtists(db, params, match, norm, viewContext, accountId),
      searchAlbums(db, params, match, norm, viewContext, accountId),
      searchSongs(db, params, match, viewContext, accountId),
    ]);
    return { [key]: { artist, album, song } };
  }
  if (method === 'getRandomSongs') {
    const limit = integer(params, 'size', 10, 500);
    if (!limit) return { randomSongs: { song: [] } };
    const clauses = [`(${scope.trackSql})`];
    const bindings = [...scope.trackBindings];
    if (params.has('genre') && params.get('genre').trim()) {
      const code = parseSubsonicGenre(params.get('genre'));
      if (!code) return { randomSongs: { song: [] } };
      clauses.push('t.language = ?');
      bindings.push(code);
    }
    let joinAlbum = '';
    if (params.has('fromYear') || params.has('toYear')) {
      joinAlbum = 'JOIN albums al ON al.id = t.album_id';
      if (params.has('fromYear')) {
        clauses.push('al.year >= ?');
        bindings.push(integer(params, 'fromYear', 0, 9999));
      }
      if (params.has('toYear')) {
        clauses.push('al.year <= ?');
        bindings.push(integer(params, 'toYear', 9999, 9999));
      }
    }
    const rows = await queryRows(db, `SELECT t.* FROM tracks t ${joinAlbum}
      WHERE ${clauses.join(' AND ')} ORDER BY random() LIMIT ?`, ...bindings, limit);
    return { randomSongs: { song: await enrichSubsonicSongs(db, rows, viewContext, accountId) } };
  }
  if (method === 'getAlbumList2' || method === 'getAlbumList') {
    return readAlbumList(method, params, db, viewContext, accountId);
  }
  if (method === 'getArtistInfo' || method === 'getArtistInfo2') {
    return readArtistInfo(method, params, db, viewContext, accountId);
  }
  if (method === 'getAlbumInfo' || method === 'getAlbumInfo2') {
    const id = required(params, 'id');
    const album = await db.prepare(`SELECT a.id FROM albums a WHERE a.id = ? AND ${scope.albumHasPlayableSql('a')}`)
      .bind(id, ...scope.trackBindings).first();
    found(album);
    return { albumInfo: {} };
  }
  if (method === 'getTopSongs') return readTopSongs(params, db, viewContext, accountId);
  if (method === 'getSimilarSongs' || method === 'getSimilarSongs2') {
    return readSimilarSongs(method, params, db, viewContext, accountId);
  }
  return reject(70, 'Endpoint was not found');
}
