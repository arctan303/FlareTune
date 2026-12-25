import { createAccountPlaylist, readAccountPlaylist, updateAccountPlaylist } from '../freshLibrary.js';
import { reject, required } from '../../subsonic/response.js';
import { audioTrack, subsonicSong } from './catalog.js';

export const playlistEndpoints = new Set([
  'getPlaylists', 'getPlaylist', 'getPlaylist2', 'createPlaylist', 'updatePlaylist', 'deletePlaylist',
  'getStarred', 'getStarred2', 'star', 'unstar',
]);

const unique = values => [...new Set(values)];

function summary(row, account) {
  return { id: row.id, name: row.name, comment: row.description, owner: account.username,
    public: false, songCount: row.song_count, duration: Math.round(row.duration || 0),
    created: row.created_at, changed: row.updated_at,
    coverArt: row.cover_track ? `cover_${row.cover_track}` : undefined };
}

async function rowsForPlaylist(db, id, accountId) {
  const { results } = await db.prepare(`SELECT t.*, i.added_at FROM member_playlists p
    JOIN member_playlist_items i ON i.playlist_id = p.id JOIN tracks t ON t.id = i.track_id
    WHERE p.id = ? AND p.account_id = ? AND ${audioTrack} ORDER BY i.sort_order, t.id`).bind(id, accountId).all();
  return results || [];
}

async function playlistDetails(db, account, id) {
  const row = await db.prepare('SELECT * FROM member_playlists WHERE account_id = ? AND id = ?')
    .bind(account.accountId, id).first();
  if (!row) reject(70, 'Playlist was not found');
  const entries = await rowsForPlaylist(db, id, account.accountId);
  return { playlist: { ...summary({ ...row, song_count: entries.length,
    duration: entries.reduce((total, track) => total + (track.duration_sec || 0), 0),
    cover_track: entries.find(track => track.cover_ref)?.id,
  }, account), entry: entries.map(subsonicSong) } };
}

async function localIds(db, ids) {
  if (ids.length > 500 || ids.some(id => !/^[A-Za-z0-9_-]{1,256}$/u.test(id))) reject(10, 'Invalid song IDs');
  if (!ids.length) return ids;
  const { count } = await db.prepare(`SELECT COUNT(*) AS count FROM json_each(?) j
    JOIN tracks t ON t.id = j.value WHERE ${audioTrack}`).bind(JSON.stringify(ids)).first();
  if (count !== ids.length) reject(70, 'Song was not found');
  return ids;
}

// A Subsonic client can only edit its local projection. Keep every hidden
// entry in its existing slot relative to the visible songs when replacing it.
function preserveHiddenSongs(current, previousVisible, nextVisible) {
  const visible = new Set(previousVisible);
  let index = 0;
  return [...current.flatMap(track => {
    if (!visible.has(track.id)) return [track.id];
    return index < nextVisible.length ? [nextVisible[index++]] : [];
  }), ...nextVisible.slice(index)];
}

export async function handlePlaylist(method, params, db, account) {
  if (params.has('username') && params.get('username') !== account.username) reject(50, 'Cross-user access is not allowed');
  if (params.has('public') && params.get('public') !== 'false') reject(50, 'Only private playlists are supported');
  const accountId = account.accountId;
  if (method === 'getPlaylists') {
    const { results } = await db.prepare(`SELECT p.*, COUNT(t.id) AS song_count, SUM(t.duration_sec) AS duration,
      MIN(CASE WHEN t.cover_ref IS NOT NULL THEN t.id END) AS cover_track
      FROM member_playlists p LEFT JOIN member_playlist_items i ON i.playlist_id = p.id
      LEFT JOIN tracks t ON t.id = i.track_id AND ${audioTrack}
      WHERE p.account_id = ? AND p.kind = 'regular' GROUP BY p.id ORDER BY p.created_at, p.id`).bind(accountId).all();
    return { playlists: { playlist: results.map(row => summary(row, account)) } };
  }
  if (method === 'getPlaylist' || method === 'getPlaylist2') return playlistDetails(db, account, required(params, 'id'));

  const scope = {
    protocolScope: {
      accountId,
      predicate: `EXISTS (SELECT 1 FROM accounts a JOIN subsonic_credentials s USING (account_id)
        WHERE a.account_id = ? AND a.status = 'active' AND s.enabled = 1)`,
      bindings: () => [accountId],
    },
  };
  const session = { account };
  if (method === 'createPlaylist' && !params.has('playlistId')) {
    const ids = await localIds(db, unique(params.getAll('songId')));
    const { playlist } = await createAccountPlaylist(db, session, { name: required(params, 'name'), trackIds: ids }, scope);
    return playlistDetails(db, account, playlist.id);
  }
  if (['createPlaylist', 'updatePlaylist', 'deletePlaylist'].includes(method)) {
    const id = required(params, method === 'deletePlaylist' ? 'id' : 'playlistId');
    const { playlist } = await readAccountPlaylist(db, accountId, id);
    if (playlist.kind !== 'regular') reject(50, 'Use star and unstar to change favorites');
    const input = { expectedRevision: playlist.revision };
    if (method === 'deletePlaylist') {
      await updateAccountPlaylist(db, session, id, 'delete', input, scope);
      return {};
    }
    const visible = (await rowsForPlaylist(db, id, accountId)).map(track => track.id);
    const remove = params.getAll('songIndexToRemove');
    if (remove.some(index => !/^\d+$/u.test(index) || Number(index) >= visible.length)) reject(10, 'Invalid song index');
    const removed = new Set(remove.map(Number));
    const requested = method === 'createPlaylist' ? params.getAll('songId') : params.getAll('songIdToAdd');
    const additions = await localIds(db, unique(requested));
    const desired = method === 'createPlaylist' ? additions : unique([...visible.filter((_, index) => !removed.has(index)), ...additions]);
    if (params.has('name')) input.name = params.get('name');
    if (params.has('comment')) input.description = params.get('comment');
    input.trackIds = preserveHiddenSongs(playlist.tracks, visible, desired);
    await updateAccountPlaylist(db, session, id, 'replace', input, scope);
    return method === 'createPlaylist' ? playlistDetails(db, account, id) : {};
  }

  if (params.has('albumId') || params.has('artistId')) reject(0, 'Only song favorites are supported');
  const favorite = await db.prepare("SELECT id FROM member_playlists WHERE account_id = ? AND kind = 'favorite'").bind(accountId).first();
  if (!favorite) reject(70, 'Favorites were not found');
  if (method.startsWith('get')) {
    const rows = await rowsForPlaylist(db, favorite.id, accountId);
    return { [method === 'getStarred' ? 'starred' : 'starred2']: {
      artist: [], album: [], song: rows.map(row => subsonicSong({ ...row, starred: row.added_at })),
    } };
  }
  const ids = unique(params.getAll('id'));
  if (!ids.length) reject(10, 'Missing id');
  await localIds(db, ids);
  const { playlist } = await readAccountPlaylist(db, accountId, favorite.id);
  await updateAccountPlaylist(db, session, favorite.id, method === 'star' ? 'add' : 'remove',
    { expectedRevision: playlist.revision, trackIds: ids }, scope);
  return {};
}
