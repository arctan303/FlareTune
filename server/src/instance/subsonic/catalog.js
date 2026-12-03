import { createLocalSourceProvider } from '../../sources/local/index.js';
import { buildFtsMatchQuery } from '../../sources/normalize.js';
import { integer, reject, required } from '../../subsonic/response.js';

const local = createLocalSourceProvider();
export const audioTrack = "t.source = 'local' AND t.media_type = 'audio' AND t.availability = 'available' AND t.media_ref IS NOT NULL";
const audioTypes = { mp3: 'audio/mpeg', flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac',
  ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', wma: 'audio/x-ms-wma', aiff: 'audio/aiff' };
const hasArtistTracks = `EXISTS (SELECT 1 FROM tracks t WHERE t.artist_id = a.id AND ${audioTrack})`;
const albumStats = `(SELECT COUNT(*) FROM tracks t WHERE t.album_id = a.id AND ${audioTrack}) AS track_count,
  (SELECT SUM(t.duration_sec) FROM tracks t WHERE t.album_id = a.id AND ${audioTrack}) AS track_duration`;
const artistStats = `(SELECT COUNT(DISTINCT t.album_id) FROM tracks t WHERE t.artist_id = a.id AND ${audioTrack}) AS album_count`;
const hasAlbumTracks = `EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = a.id AND ${audioTrack})`;
const number = value => Math.max(0, Math.round(Number(value) || 0));
const found = value => value || reject(70, 'Requested item was not found');
const queryRows = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).all()).results || [];

export const suffixOf = mediaRef => typeof mediaRef === 'string' ? mediaRef.split('.').pop().toLowerCase() : '';
export function subsonicSong(row) {
  const suffix = suffixOf(row.media_ref);
  return { id: row.id, parent: row.album_id || row.artist_id, isDir: false, title: row.title,
    artist: row.artist_display || 'Unknown artist', album: row.album_display || 'Unknown album',
    artistId: row.artist_id, albumId: row.album_id, track: row.track_number, discNumber: row.disc_number,
    duration: number(row.duration_sec), size: row.file_size, type: 'music', suffix,
    contentType: row.mime_type || audioTypes[suffix] || 'application/octet-stream',
    coverArt: row.cover_ref ? `cover_${row.id}` : undefined, created: row.created_at,
    starred: row.starred || undefined };
}

const subsonicAlbum = row => ({ id: row.id, parent: row.artist_id, name: row.title, title: row.title, isDir: true,
  artist: row.artist_display || 'Unknown artist', artistId: row.artist_id, year: row.year,
  coverArt: row.cover_ref ? `al-${row.id}` : undefined, songCount: number(row.track_count),
  duration: number(row.track_duration), created: row.created_at });

const subsonicArtist = row => ({ id: row.id, name: row.name, albumCount: number(row.album_count),
  coverArt: row.cover_ref ? `ar-${row.id}` : undefined });

export async function findLocalAudio(db, id) {
  const row = await db.prepare(`SELECT t.* FROM tracks t WHERE t.id = ? AND ${audioTrack}`).bind(id).first();
  return row || reject(70, 'Song was not found');
}

async function albumDetails(db, id) {
  const [album, songs] = await db.batch([
    db.prepare(`SELECT a.*, ${albumStats} FROM albums a WHERE a.id = ? AND a.source = 'local' AND ${hasAlbumTracks}`).bind(id),
    db.prepare(`SELECT t.* FROM tracks t WHERE t.album_id = ? AND ${audioTrack}
      ORDER BY t.disc_number, t.track_number, t.id LIMIT 10001`).bind(id),
  ]);
  if (songs.results.length > 10000) reject(0, 'Album exceeds 10000 songs');
  return { ...subsonicAlbum(found(album.results[0])), song: songs.results.map(subsonicSong) };
}

async function artistDetails(db, id) {
  const [artist, albums] = await db.batch([
    db.prepare(`SELECT a.*, ${artistStats} FROM artists a WHERE a.id = ? AND a.source = 'local' AND ${hasArtistTracks}`).bind(id),
    db.prepare(`SELECT a.*, ${albumStats} FROM albums a WHERE a.artist_id = ? AND a.source = 'local' AND ${hasAlbumTracks}
      ORDER BY a.title_norm, a.id LIMIT 10001`).bind(id),
  ]);
  if (albums.results.length > 10000) reject(0, 'Artist exceeds 10000 albums');
  return { ...subsonicArtist(found(artist.results[0])), album: albums.results.map(subsonicAlbum) };
}

function searchPage(db, params, name, match) {
  const limit = integer(params, `${name}Count`, 20);
  const offset = integer(params, `${name}Offset`, 0, 1_000_000);
  if (!limit) return [];
  const source = {
    song: { table: 'tracks', alias: 't', cols: 't.*', filter: audioTrack, order: 't.title_norm, t.id' },
    album: { table: 'albums', alias: 'a', cols: `a.*, ${albumStats}`,
      filter: `a.source = 'local' AND ${hasAlbumTracks}`, order: 'a.title_norm, a.id' },
    artist: { table: 'artists', alias: 'a', cols: `a.*, ${artistStats}`,
      filter: `a.source = 'local' AND ${hasArtistTracks}`, order: 'a.name_norm, a.id' },
  }[name];
  const { table, alias, cols, filter, order } = source;
  const fts = `${table}_fts`;
  if (match) return queryRows(db, `SELECT ${cols} FROM ${fts} JOIN ${table} ${alias} ON ${alias}.rowid = ${fts}.rowid
    WHERE ${fts} MATCH ? AND ${filter} ORDER BY ${order} LIMIT ? OFFSET ?`, match, limit, offset);
  return queryRows(db, `SELECT ${cols} FROM ${table} ${alias} WHERE ${filter} ORDER BY ${order} LIMIT ? OFFSET ?`, limit, offset);
}

export async function readCatalog(method, params, db) {
  if (params.has('musicFolderId') && params.get('musicFolderId') !== '1') reject(70, 'Music folder was not found');
  if (method === 'getMusicFolders') return { musicFolders: { musicFolder: [{ id: '1', name: 'Music' }] } };
  if (method === 'getGenres') return { genres: { genre: [] } };
  if (method === 'getSong') return { song: subsonicSong(await findLocalAudio(db, required(params, 'id'))) };
  if (method === 'getScanStatus') {
    const { count } = await db.prepare(`SELECT COUNT(*) AS count FROM tracks t WHERE ${audioTrack}`).first();
    return { scanStatus: { scanning: false, count } };
  }
  if (method === 'getArtists' || method === 'getIndexes') {
    const rows = await queryRows(db, `SELECT a.*, ${artistStats} FROM artists a WHERE a.source = 'local' AND ${hasArtistTracks}
      ORDER BY a.name_norm, a.id LIMIT 10001`);
    if (rows.length > 10000) reject(0, 'Compatibility catalog exceeds 10000 artists');
    return { [method === 'getArtists' ? 'artists' : 'indexes']: {
      ...(method === 'getIndexes' ? { lastModified: Date.now() } : {}), ignoredArticles: '',
      index: [{ name: '#', artist: rows.map(subsonicArtist) }],
    } };
  }
  if (method === 'getAlbum') return { album: await albumDetails(db, required(params, 'id')) };
  if (method === 'getArtist') return { artist: await artistDetails(db, required(params, 'id')) };
  if (method === 'getMusicDirectory') {
    const id = required(params, 'id');
    // Use the stored entity type, including imported rows with a nonstandard ID prefix.
    const artist = await db.prepare("SELECT id FROM artists WHERE id = ? AND source = 'local'").bind(id).first();
    if (artist) {
      const value = await artistDetails(db, id);
      return { directory: { id, name: value.name, child: value.album } };
    }
    const value = await albumDetails(db, id);
    return { directory: { id, name: value.name, child: value.song } };
  }
  if (method === 'search3' || method === 'search2') {
    if (!params.has('query')) reject(10, 'Missing query');
    const query = params.get('query').trim();
    if (query.length > 200) reject(10, 'Query too long');
    const key = method === 'search3' ? 'searchResult3' : 'searchResult2';
    const match = buildFtsMatchQuery(query);
    if (query && !match) return { [key]: { artist: [], album: [], song: [] } };
    const [artists, albums, songs] = await Promise.all(['artist', 'album', 'song'].map(type => searchPage(db, params, type, match)));
    return { [key]: { artist: artists.map(subsonicArtist), album: albums.map(subsonicAlbum), song: songs.map(subsonicSong) } };
  }
  if (method === 'getRandomSongs') {
    if (['genre', 'fromYear', 'toYear'].some(key => params.has(key))) reject(0, 'Genre and year filtering are not supported');
    const limit = integer(params, 'size', 10, 500);
    if (!limit) return { randomSongs: { song: [] } };
    const picked = await local.sampleRandom({ db }, { limit });
    const ids = picked.map(track => track.id);
    const rows = await queryRows(db, `SELECT t.* FROM json_each(?) j JOIN tracks t ON t.id = j.value
      WHERE ${audioTrack} ORDER BY CAST(j.key AS INTEGER)`, JSON.stringify(ids));
    return { randomSongs: { song: rows.map(subsonicSong) } };
  }
  if (method === 'getAlbumList2' || method === 'getAlbumList') {
    const type = required(params, 'type');
    const output = method === 'getAlbumList2' ? 'albumList2' : 'albumList';
    if (['recent', 'frequent', 'starred'].includes(type)) return { [output]: { album: [] } };
    const order = { newest: 'a.created_at DESC, a.id', alphabeticalByName: 'a.title_norm, a.id',
      alphabeticalByArtist: 'a.artist_display, a.title_norm, a.id', random: 'random()' }[type];
    if (typeof order !== 'string') reject(0, 'Album list type is not supported');
    const rows = await queryRows(db, `SELECT a.*, ${albumStats} FROM albums a
      WHERE a.source = 'local' AND ${hasAlbumTracks} ORDER BY ${order} LIMIT ? OFFSET ?`,
    integer(params, 'size', 10), integer(params, 'offset', 0, 1_000_000));
    return { [output]: { album: rows.map(subsonicAlbum) } };
  }
  return reject(70, 'Endpoint was not found');
}
