import { normalizeSearchText } from '../sources/normalize.js';
import { resolveLocalMediaKey, streamLocalMedia } from '../sources/local/mediaStream.js';
import { structuredLyrics } from '../subsonic/lyrics.js';
import { ProtocolError, reply, reject, required } from '../subsonic/response.js';
import { readTrackLyrics } from './freshLyrics.js';
import { audioTrack, findLocalAudio, readCatalog, suffixOf } from './subsonic/catalog.js';
import { authenticateSubsonic } from './subsonic/credentials.js';
import { handlePlaylist, playlistEndpoints } from './subsonic/playlists.js';

export { readFreshSubsonicSettings, writeFreshSubsonicSettings } from './subsonic/credentials.js';

const binaryEndpoints = new Set(['stream', 'download', 'getCoverArt', 'getCoverArt2']);
const repeatable = new Set(['id', 'songId', 'songIdToAdd', 'songIndexToRemove', 'albumId', 'artistId']);
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);

function subsonicError(request, format, binary, error, status = 200) {
  if (binary && status === 200) {
    status = error.code === 70 ? 404 : error.code === 40 || error.code === 50 ? 403 : 400;
  }
  const response = reply({}, binary ? 'xml' : format, error, status);
  if (binary) response.headers.set('Content-Type', 'text/xml; charset=utf-8');
  return request.method === 'HEAD' ? new Response(null, { status: response.status, headers: response.headers }) : response;
}

async function findCoverRef(db, id) {
  if (id.startsWith('ar-') || id.startsWith('al-')) {
    const table = id.startsWith('ar-') ? 'artists' : 'albums';
    return (await db.prepare(`SELECT cover_ref FROM ${table} WHERE id = ? AND source = 'local'`)
      .bind(id.slice(3)).first())?.cover_ref;
  }
  return (await findLocalAudio(db, id.startsWith('cover_') ? id.slice(6) : id)).cover_ref;
}

async function readMedia(method, params, request, context) {
  const cover = method === 'getCoverArt' || method === 'getCoverArt2';
  const id = required(params, 'id');
  const track = cover ? { media_ref: await findCoverRef(context.db, id) } : await findLocalAudio(context.db, id);
  const mediaRef = track.media_ref;
  const key = resolveLocalMediaKey(mediaRef, context);
  if (key?.split('/').at(-2) !== (cover ? 'cover' : 'audio')) {
    reject(70, 'Media was not found');
  }
  if (!cover) {
    if (params.has('format') && !['raw', suffixOf(mediaRef)].includes(params.get('format').toLowerCase())) reject(0, 'Transcoding is not supported');
    if (params.has('maxBitRate') && params.get('maxBitRate') !== '0') reject(0, 'Bitrate limiting is not supported');
    if (params.has('timeOffset') && params.get('timeOffset') !== '0') reject(0, 'Use HTTP Range to seek');
  }
  const response = await streamLocalMedia(context, track, request);
  if (response.status === 404) reject(70, 'Media was not found');
  if (response.status >= 500) return subsonicError(request, 'xml', true, { code: 0, message: 'Service unavailable' }, 503);
  response.headers.set('Referrer-Policy', 'no-referrer');
  return response;
}

async function findLyricRows(params, db) {
  if (params.has('id')) return [await findLocalAudio(db, required(params, 'id'))];
  const title = params.has('title') ? required(params, 'title') : '';
  const artist = params.has('artist') ? required(params, 'artist') : '';
  if (!title && !artist) return [];
  const conditions = [audioTrack];
  const bindings = [];
  if (title) { conditions.push('t.title_norm = ?'); bindings.push(normalizeSearchText(title)); }
  if (artist) {
    conditions.push("COALESCE(NULLIF(t.artist_norm, ''), 'unknown artist') = ?");
    bindings.push(normalizeSearchText(artist));
  }
  const { results } = await db.prepare(`SELECT t.* FROM tracks t WHERE ${conditions.join(' AND ')} ORDER BY t.id LIMIT 9`)
    .bind(...bindings).all();
  return results.length > 8 ? [] : results;
}

async function readLyrics(method, params, request, context) {
  const byId = method === 'getLyricsBySongId';
  const enhanced = params.get('enhanced');
  if (byId && enhanced !== null && !['true', 'false'].includes(enhanced)) reject(10, 'Invalid enhanced');
  const rows = byId ? [await findLocalAudio(context.db, required(params, 'id'))] : await findLyricRows(params, context.db);
  const scoped = rows.length > 1 ? { ...context, subsonicLyrics: false } : context;
  let firstEmpty;
  for (const row of rows) {
    const lyrics = await readTrackLyrics(scoped, row.id, { signal: request.signal });
    const song = { title: row.title, artist: row.artist_display, language: row.language };
    const lines = lyrics.lines || [];
    const plain = { lyrics: { artist: song.artist || '', title: song.title, value: lines.map(line => line.text).join('\n') } };
    firstEmpty ||= plain;
    if (!lines.length) continue;
    if (!byId) return plain;
    return structuredLyrics({ status: 'ready', original: { lines, syncMode: lyrics.syncMode }, offsetMs: 0,
      translation: lyrics.translation?.state === 'ready' ? lyrics.translation : null,
    }, song, enhanced === 'true');
  }
  return byId ? { lyricsList: { structuredLyrics: [] } } : firstEmpty || { lyrics: {} };
}

function validateRequest(request, url, path) {
  if (url.protocol !== 'https:' && !loopback.has(url.hostname)) reject(0, 'HTTPS is required');
  if (request.method !== 'GET' && request.method !== 'HEAD') reject(0, 'Only GET is supported');
  if (!path) reject(70, 'Endpoint was not found');
  if (request.method === 'HEAD' && !binaryEndpoints.has(path)) reject(0, 'HEAD is only supported for media');
  if (url.search.length > 32 * 1024) reject(10, 'Request is too large');
  const params = url.searchParams;
  for (const key of new Set(params.keys())) {
    if (!repeatable.has(key) && params.getAll(key).length !== 1) reject(10, 'Duplicate parameter');
  }
  if (params.has('f') && !['xml', 'json'].includes(params.get('f'))) reject(0, 'Unsupported response format');
  const version = required(params, 'v');
  required(params, 'c');
  if (!/^1\.\d+\.\d+$/u.test(version)) reject(30, 'Unsupported protocol version');
  const minor = Number(version.split('.')[1]);
  if (minor > 16) reject(30, 'Server must upgrade');
  if (minor < 13) reject(20, 'Client must upgrade');
}

// Called by the fresh Worker once the instance is ready. Protocol clients use
// their own password-derived token and never acquire a browser session.
export async function handleFreshSubsonic(request, env, executionContext) {
  const url = new URL(request.url);
  const method = /^\/rest\/([A-Za-z0-9]+)(?:\.view)?$/u.exec(url.pathname)?.[1];
  const params = url.searchParams;
  const format = params.get('f') === 'json' ? 'json' : 'xml';
  const binary = binaryEndpoints.has(method);
  try {
    validateRequest(request, url, method);
    if (method === 'getOpenSubsonicExtensions') {
      return reply({ openSubsonicExtensions: [{ name: 'songLyrics', versions: [1, 2] }] }, format);
    }
    const db = env.DB;
    const account = await authenticateSubsonic(db, params, env, request);
    if (method === 'ping') return reply({}, format);
    if (method === 'getLicense') return reply({ license: { valid: true } }, format);
    if (method === 'getUser') {
      if (required(params, 'username') !== account.username) reject(50, 'Cross-user access is not allowed');
      return reply({ user: { username: account.username, scrobblingEnabled: false, adminRole: false,
        settingsRole: false, downloadRole: true, uploadRole: false, playlistRole: true, coverArtRole: false,
        commentRole: false, podcastRole: false, streamRole: true, jukeboxRole: false, shareRole: false,
        videoConversionRole: false, folder: [1] } }, format);
    }
    if (method === 'scrobble') reject(0, 'Playback reporting is not supported');
    const context = { env, db, accountId: account.accountId, executionContext, subsonicLyrics: true };
    if (binary) return await readMedia(method, params, request, context);
    const data = method === 'getLyrics' || method === 'getLyricsBySongId' ? await readLyrics(method, params, request, context)
      : playlistEndpoints.has(method) ? await handlePlaylist(method, params, db, account) : await readCatalog(method, params, db);
    return reply(data, format);
  } catch (error) {
    if (error instanceof ProtocolError) return subsonicError(request, format, binary, { code: error.code, message: error.message });
    if (error?.status === 404) return subsonicError(request, format, binary, { code: 70, message: 'Requested item was not found' });
    if ([401, 403].includes(error?.status)) return subsonicError(request, format, binary, { code: 50, message: 'Access denied' });
    if (error?.status === 409) return subsonicError(request, format, binary, { code: 0, message: 'Conflict or quota exceeded; refresh and retry' });
    if (error?.status === 400) return subsonicError(request, format, binary, { code: 10, message: 'Invalid request parameters' });
    return subsonicError(request, format, binary, { code: 0, message: 'Service unavailable' }, 503);
  }
}
