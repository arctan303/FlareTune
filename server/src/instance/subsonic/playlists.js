import { createAccountPlaylist, readAccountPlaylist, updateAccountPlaylist } from '../freshLibrary.js';
import { isAccountImageId } from '../freshAccountAvatar.js';
import { isGroupArtistId } from '../artistGroups.js';
import { resolveRegistry } from '../sourceContext.js';
import { reject, required } from '../../subsonic/response.js';
import { subsonicActivePredicate } from './credentials.js';
import {
  applyScript, displayArtistName, enrichSubsonicSongs, formatAlbumRow,
  hasArtistArtwork, isUsableCoverRef, readArtistAlbumCounts,
} from './scope.js';

export const playlistEndpoints = new Set([
  'getPlaylists', 'getPlaylist', 'getPlaylist2', 'createPlaylist', 'updatePlaylist', 'deletePlaylist',
  'getStarred', 'getStarred2', 'star', 'unstar',
]);

const MAX_PINS = 100;
const unique = values => [...new Set(values)];
const libraryCoverUrl = cover => (typeof cover === 'string' && cover.startsWith('/media/') && cover.length <= 1500 ? cover : null);

function localPinCoverUrl(coverRef) {
  if (!isUsableCoverRef(coverRef)) return null;
  const trimmed = coverRef.trim();
  if (trimmed.startsWith('/media/')) return libraryCoverUrl(trimmed);
  if (trimmed.startsWith('cover/')) return libraryCoverUrl(`/media/covers/${trimmed.slice('cover/'.length)}`);
  return null;
}

function summary(row, account) {
  const customCover = isAccountImageId(row.cover_ref) ? `pl-${row.id}` : undefined;
  const fallbackCover = row.cover_art
    || (row.cover_track ? `cover_${row.cover_track}` : (row.cover_album ? `al-${row.cover_album}` : undefined));
  return {
    id: row.id,
    name: row.name,
    comment: row.description,
    owner: account.username,
    public: false,
    songCount: row.song_count,
    duration: Math.round(row.duration || 0),
    created: row.created_at,
    changed: row.updated_at,
    coverArt: customCover || fallbackCover,
  };
}

async function rowsForPlaylist(db, scope, id, accountId) {
  const { results } = await db.prepare(`SELECT t.*, i.added_at FROM member_playlists p
    JOIN member_playlist_items i ON i.playlist_id = p.id JOIN tracks t ON t.id = i.track_id
    WHERE p.id = ? AND p.account_id = ? AND (${scope.trackSql}) ORDER BY i.sort_order, t.id`)
    .bind(id, accountId, ...scope.trackBindings).all();
  return results || [];
}

async function playlistDetails(db, viewContext, account, id) {
  const row = await db.prepare('SELECT * FROM member_playlists WHERE account_id = ? AND id = ?')
    .bind(account.accountId, id).first();
  if (!row) reject(70, 'Playlist was not found');
  const entries = await rowsForPlaylist(db, viewContext.scope, id, account.accountId);
  const songs = await enrichSubsonicSongs(db, entries, viewContext, account.accountId);
  const fallbackCoverArt = songs.find(song => song.coverArt)?.coverArt;
  return {
    playlist: {
      ...summary({
        ...row,
        song_count: entries.length,
        duration: entries.reduce((total, track) => total + (track.duration_sec || 0), 0),
        cover_art: fallbackCoverArt,
      }, account),
      entry: songs,
    },
  };
}

async function validTrackIds(db, scope, ids) {
  if (ids.length > 500 || ids.some(id => !/^[A-Za-z0-9_-]{1,256}$/u.test(id))) reject(10, 'Invalid song IDs');
  if (!ids.length) return ids;
  const { count } = await db.prepare(`SELECT COUNT(*) AS count FROM json_each(?) j
    JOIN tracks t ON t.id = j.value WHERE (${scope.trackSql})`)
    .bind(JSON.stringify(ids), ...scope.trackBindings).first();
  if (count !== ids.length) reject(70, 'Song was not found');
  return ids;
}

// Keep hidden entries (e.g. tracks from a currently disabled external source)
// in their existing slots relative to the visible projection.
function preserveHiddenSongs(current, previousVisible, nextVisible) {
  const visible = new Set(previousVisible);
  let index = 0;
  return [...current.flatMap(track => {
    if (!visible.has(track.id)) return [track.id];
    return index < nextVisible.length ? [nextVisible[index++]] : [];
  }), ...nextVisible.slice(index)];
}

async function readPinLayout(db, accountId) {
  const row = await db.prepare(`SELECT sort_order, metadata_json FROM member_library_refs
    WHERE account_id = ? AND ref_type = 'layout' AND ref_id = 'personal'`).bind(accountId).first();
  let items = [];
  if (row?.metadata_json) {
    try {
      const parsed = JSON.parse(row.metadata_json);
      if (Array.isArray(parsed)) items = parsed;
    } catch { items = []; }
  }
  return { revision: row?.sort_order ?? 0, items };
}

async function updateEntityPins(db, context, viewContext, accountId, add, artistIds, albumIds) {
  const { scope, groupState } = viewContext;
  const registry = resolveRegistry(context);
  const resolvedItems = [];
  if (add) {
    for (const id of artistIds) {
      if (!/^[A-Za-z0-9_-]{1,256}$/u.test(id)) reject(10, 'Invalid artist ID');
      if (isGroupArtistId(id)) {
        const group = groupState?.groups?.[id];
        if (!group) reject(70, 'Artist was not found');
        const memberIds = (group.members || []).map(m => m.id);
        const { counts } = await readArtistAlbumCounts(db, scope, groupState, memberIds);
        if (!counts.has(id)) reject(70, 'Artist was not found');
        resolvedItems.push({ kind: 'artist', id: group.id, source: null, title: group.name.slice(0, 500), subtitle: null, coverUrl: null, addedAt: Date.now() });
      } else {
        const artist = await db.prepare('SELECT id, source, name, cover_ref FROM artists WHERE id = ?').bind(id).first();
        if (!artist) reject(70, 'Artist was not found');
        const { playableMembers } = await readArtistAlbumCounts(db, scope, groupState, [artist.id]);
        if (!playableMembers.has(artist.id)) reject(70, 'Artist was not found');
        resolvedItems.push({
          kind: 'artist', id: artist.id,
          source: artist.source || registry.resolveById(artist.id, 'artist')?.provider?.id || 'local',
          title: artist.name.slice(0, 500), subtitle: null,
          coverUrl: localPinCoverUrl(artist.cover_ref), addedAt: Date.now(),
        });
      }
    }
    for (const id of albumIds) {
      if (!/^[A-Za-z0-9_-]{1,256}$/u.test(id)) reject(10, 'Invalid album ID');
      const album = await db.prepare(`SELECT a.id, a.source, a.title, a.artist_display, a.cover_ref
        FROM albums a WHERE a.id = ? AND ${scope.albumHasPlayableSql('a')}`)
        .bind(id, ...scope.trackBindings).first();
      if (!album) reject(70, 'Album was not found');
      resolvedItems.push({
        kind: 'album', id: album.id,
        source: album.source || registry.resolveById(album.id, 'album')?.provider?.id || 'local',
        title: album.title.slice(0, 500),
        subtitle: album.artist_display ? album.artist_display.slice(0, 500) : null,
        coverUrl: localPinCoverUrl(album.cover_ref), addedAt: Date.now(),
      });
    }
  }
  const removeKeys = new Set([
    ...artistIds.map(id => `artist:${id}`),
    ...albumIds.map(id => `album:${id}`),
  ]);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await readPinLayout(db, accountId);
    const existingKeys = new Set(current.items.map(item => `${item.kind}:${item.id}`));
    let nextItems;
    if (add) {
      const additions = resolvedItems.filter(item => !existingKeys.has(`${item.kind}:${item.id}`));
      if (!additions.length) {
        const active = await db.prepare(`SELECT ${subsonicActivePredicate} AS active`).bind(accountId).first();
        if (active?.active !== 1) reject(40, 'Wrong username or password');
        return;
      }
      const pinCount = current.items.filter(item => item.kind !== 'playlist').length;
      if (pinCount + additions.length > MAX_PINS) reject(0, 'Personal library pin limit reached');
      nextItems = [...current.items, ...additions];
    } else {
      nextItems = current.items.filter(item => !removeKeys.has(`${item.kind}:${item.id}`));
      if (nextItems.length === current.items.length) {
        const active = await db.prepare(`SELECT ${subsonicActivePredicate} AS active`).bind(accountId).first();
        if (active?.active !== 1) reject(40, 'Wrong username or password');
        return;
      }
    }
    const now = new Date().toISOString();
    const result = await db.prepare(`INSERT INTO member_library_refs
        (account_id, ref_type, ref_id, sort_order, metadata_json, created_at)
      SELECT ?, 'layout', 'personal', ?, ?, ?
      WHERE COALESCE((SELECT sort_order FROM member_library_refs
        WHERE account_id = ? AND ref_type = 'layout' AND ref_id = 'personal'), 0) = ?
        AND ${subsonicActivePredicate}
      ON CONFLICT(account_id, ref_type, ref_id) DO UPDATE SET
        sort_order = excluded.sort_order, metadata_json = excluded.metadata_json, created_at = excluded.created_at
      RETURNING sort_order`)
      .bind(accountId, current.revision + 1, JSON.stringify(nextItems), now, accountId, current.revision, accountId).first();
    if (result) return;
    const active = await db.prepare(`SELECT ${subsonicActivePredicate} AS active`).bind(accountId).first();
    if (active?.active !== 1) reject(40, 'Wrong username or password');
  }
  reject(0, 'Conflict or quota exceeded; refresh and retry');
}

async function readStarredEntities(db, viewContext, accountId) {
  const { scope, groupState, chineseScript } = viewContext;
  const { items } = await readPinLayout(db, accountId);
  const artistPins = new Map();
  const albumPins = new Map();
  for (const item of items) {
    const starred = item.addedAt ? new Date(item.addedAt).toISOString() : undefined;
    if (item.kind === 'artist' && item.id) artistPins.set(item.id, starred);
    if (item.kind === 'album' && item.id) albumPins.set(item.id, starred);
  }

  const rawArtistIds = [...artistPins.keys()];
  const candidateMembers = new Set();
  for (const id of rawArtistIds) {
    if (isGroupArtistId(id) && groupState?.groups?.[id]) {
      for (const m of groupState.groups[id].members) candidateMembers.add(m.id);
    } else {
      candidateMembers.add(id);
    }
  }
  const nonGroupIds = rawArtistIds.filter(id => !isGroupArtistId(id));
  const [artistRows, albumCounts] = await Promise.all([
    nonGroupIds.length
      ? db.prepare('SELECT id, name, cover_ref, metadata_json FROM artists WHERE id IN (SELECT value FROM json_each(?))')
        .bind(JSON.stringify(nonGroupIds)).all().then(res => res.results ?? [])
      : Promise.resolve([]),
    readArtistAlbumCounts(db, scope, groupState, [...candidateMembers]),
  ]);
  const artistMap = new Map(artistRows.map(row => [row.id, row]));
  const artistList = [];
  for (const id of rawArtistIds) {
    const starred = artistPins.get(id);
    if (isGroupArtistId(id) && groupState?.groups?.[id]) {
      if (!albumCounts.counts.has(id)) continue;
      const group = groupState.groups[id];
      artistList.push({
        id,
        name: applyScript(group.name, chineseScript),
        albumCount: albumCounts.counts.get(id) ?? 0,
        coverArt: hasArtistArtwork({ id }, groupState, scope) ? `ar-${id}` : undefined,
        starred,
      });
    } else if (artistMap.has(id)) {
      if (!albumCounts.playableMembers.has(id)) continue;
      const row = artistMap.get(id);
      const canonical = groupState?.links?.[id] ?? id;
      artistList.push({
        id,
        name: displayArtistName(row, chineseScript),
        albumCount: albumCounts.counts.get(canonical) ?? 0,
        coverArt: hasArtistArtwork(row, groupState, scope) ? `ar-${id}` : undefined,
        starred,
      });
    }
  }

  const albumIds = [...albumPins.keys()];
  const albumRows = albumIds.length
    ? (await db.prepare(`SELECT a.*,
        (SELECT COUNT(*) FROM tracks t WHERE t.album_id = a.id AND (${scope.trackSql})) AS track_count,
        (SELECT SUM(t.duration_sec) FROM tracks t WHERE t.album_id = a.id AND (${scope.trackSql})) AS track_duration
      FROM albums a WHERE a.id IN (SELECT value FROM json_each(?)) AND ${scope.albumHasPlayableSql('a')}`)
      .bind(...scope.trackBindings, ...scope.trackBindings, JSON.stringify(albumIds), ...scope.trackBindings).all()).results ?? []
    : [];
  const albumList = albumRows.map(row => formatAlbumRow(row, {
    chineseScript, groupState, starred: albumPins.get(row.id),
  }));
  return { artist: artistList, album: albumList };
}

export async function handlePlaylist(method, params, db, account, viewContext, context = {}) {
  if (params.has('username') && params.get('username') !== account.username) reject(50, 'Cross-user access is not allowed');
  if (params.has('public') && params.get('public') !== 'false') reject(50, 'Only private playlists are supported');
  const accountId = account.accountId;
  const { scope } = viewContext;

  if (method === 'getPlaylists') {
    const { results = [] } = await db.prepare(`SELECT p.*, COUNT(t.id) AS song_count, SUM(t.duration_sec) AS duration,
      MIN(CASE WHEN t.cover_ref IS NOT NULL AND TRIM(t.cover_ref) NOT IN ('', '/placeholder-album.svg') THEN t.id END) AS cover_track,
      MIN(CASE WHEN al.cover_ref IS NOT NULL AND TRIM(al.cover_ref) NOT IN ('', '/placeholder-album.svg') THEN al.id END) AS cover_album
      FROM member_playlists p LEFT JOIN member_playlist_items i ON i.playlist_id = p.id
      LEFT JOIN tracks t ON t.id = i.track_id AND (${scope.trackSql})
      LEFT JOIN albums al ON al.id = t.album_id
      WHERE p.account_id = ? AND p.kind = 'regular' GROUP BY p.id ORDER BY p.created_at, p.id`)
      .bind(...scope.trackBindings, accountId).all();
    return { playlists: { playlist: results.map(row => summary(row, account)) } };
  }
  if (method === 'getPlaylist' || method === 'getPlaylist2') {
    return playlistDetails(db, viewContext, account, required(params, 'id'));
  }

  const protocolOptions = {
    protocolScope: {
      accountId,
      predicate: subsonicActivePredicate,
      bindings: () => [accountId],
    },
    sourceContext: context,
  };
  const session = { account };
  if (method === 'createPlaylist' && !params.has('playlistId')) {
    const ids = await validTrackIds(db, scope, unique(params.getAll('songId')));
    const { playlist } = await createAccountPlaylist(db, session, { name: required(params, 'name'), trackIds: ids }, protocolOptions);
    return playlistDetails(db, viewContext, account, playlist.id);
  }
  if (['createPlaylist', 'updatePlaylist', 'deletePlaylist'].includes(method)) {
    const id = required(params, method === 'deletePlaylist' ? 'id' : 'playlistId');
    const { playlist } = await readAccountPlaylist(db, accountId, id);
    if (playlist.kind !== 'regular') reject(50, 'Use star and unstar to change favorites');
    const input = { expectedRevision: playlist.revision };
    if (method === 'deletePlaylist') {
      await updateAccountPlaylist(db, session, id, 'delete', input, protocolOptions);
      return {};
    }
    const visible = (await rowsForPlaylist(db, scope, id, accountId)).map(track => track.id);
    const remove = params.getAll('songIndexToRemove');
    if (remove.some(index => !/^\d+$/u.test(index) || Number(index) >= visible.length)) reject(10, 'Invalid song index');
    const removed = new Set(remove.map(Number));
    const requested = method === 'createPlaylist' ? params.getAll('songId') : params.getAll('songIdToAdd');
    const additions = await validTrackIds(db, scope, unique(requested));
    const desired = method === 'createPlaylist' ? additions : unique([...visible.filter((_, index) => !removed.has(index)), ...additions]);
    if (params.has('name')) input.name = params.get('name');
    if (params.has('comment')) input.description = params.get('comment');
    input.trackIds = preserveHiddenSongs(playlist.tracks, visible, desired);
    await updateAccountPlaylist(db, session, id, 'replace', input, protocolOptions);
    return method === 'createPlaylist' ? playlistDetails(db, viewContext, account, id) : {};
  }

  const favorite = await db.prepare("SELECT id FROM member_playlists WHERE account_id = ? AND kind = 'favorite'")
    .bind(accountId).first();
  if (!favorite) reject(70, 'Favorites were not found');
  if (method.startsWith('get')) {
    const [rows, entities] = await Promise.all([
      rowsForPlaylist(db, scope, favorite.id, accountId),
      readStarredEntities(db, viewContext, accountId),
    ]);
    const starredMap = new Map(rows.map(row => [row.id, row.added_at]));
    const song = await enrichSubsonicSongs(db, rows, viewContext, accountId, { starredMap });
    return {
      [method === 'getStarred' ? 'starred' : 'starred2']: {
        artist: entities.artist,
        album: entities.album,
        song,
      },
    };
  }

  const songIds = unique(params.getAll('id'));
  const artistIds = unique(params.getAll('artistId'));
  const albumIds = unique(params.getAll('albumId'));
  if (!songIds.length && !artistIds.length && !albumIds.length) reject(10, 'Missing id');
  const isStar = method === 'star';

  if (songIds.length) {
    await validTrackIds(db, scope, songIds);
    const { playlist } = await readAccountPlaylist(db, accountId, favorite.id);
    await updateAccountPlaylist(db, session, favorite.id, isStar ? 'add' : 'remove',
      { expectedRevision: playlist.revision, trackIds: songIds }, protocolOptions);
  }
  if (artistIds.length || albumIds.length) {
    await updateEntityPins(db, context, viewContext, accountId, isStar, artistIds, albumIds);
  }
  return {};
}
