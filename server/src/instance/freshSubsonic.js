import { normalizeSearchText } from '../sources/normalize.js';
import { structuredLyrics } from '../subsonic/lyrics.js';
import { ProtocolError, reply, reject, required } from '../subsonic/response.js';
import { readTrackLyrics } from './freshLyrics.js';
import { resolveRegistry } from './sourceContext.js';
import { readCatalog } from './subsonic/catalog.js';
import { authenticateSubsonic } from './subsonic/credentials.js';
import { readMedia } from './subsonic/media.js';
import { handlePlayQueue, handleScrobble, playbackEndpoints } from './subsonic/playback.js';
import { handlePlaylist, playlistEndpoints } from './subsonic/playlists.js';
import { findPlayableTrack, loadSubsonicViewContext } from './subsonic/scope.js';

export { readFreshSubsonicSettings, writeFreshSubsonicSettings } from './subsonic/credentials.js';

const binaryEndpoints = new Set(['stream', 'download', 'getCoverArt', 'getCoverArt2', 'getAvatar']);
const repeatable = new Set(['id', 'songId', 'songIdToAdd', 'songIndexToRemove', 'albumId', 'artistId', 'time']);
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
const MAX_FORM_BYTES = 64 * 1024;

function subsonicError(request, format, binary, error, status = 200) {
  if (binary && status === 200) {
    status = error.code === 70 ? 404 : error.code === 40 || error.code === 50 ? 403 : 400;
  }
  const response = reply({}, binary ? 'xml' : format, error, status);
  if (binary) response.headers.set('Content-Type', 'text/xml; charset=utf-8');
  return request.method === 'HEAD' ? new Response(null, { status: response.status, headers: response.headers }) : response;
}

async function findLyricRows(params, db, scope) {
  if (params.has('id')) return [await findPlayableTrack(db, scope, required(params, 'id'))];
  const title = params.has('title') ? required(params, 'title') : '';
  const artist = params.has('artist') ? required(params, 'artist') : '';
  if (!title && !artist) return [];
  const conditions = [`(${scope.trackSql})`];
  const bindings = [...scope.trackBindings];
  if (title) {
    conditions.push('t.title_norm = ?');
    bindings.push(normalizeSearchText(title));
  }
  if (artist) {
    conditions.push("COALESCE(NULLIF(t.artist_norm, ''), 'unknown artist') = ?");
    bindings.push(normalizeSearchText(artist));
  }
  const { results = [] } = await db.prepare(`SELECT t.* FROM tracks t WHERE ${conditions.join(' AND ')} ORDER BY t.id LIMIT 9`)
    .bind(...bindings).all();
  return results.length > 8 ? [] : results;
}

async function readLyrics(method, params, request, context, scope) {
  const byId = method === 'getLyricsBySongId';
  const enhanced = params.get('enhanced');
  if (byId && enhanced !== null && !['true', 'false'].includes(enhanced)) reject(10, 'Invalid enhanced');
  const rows = byId
    ? [await findPlayableTrack(context.db, scope, required(params, 'id'))]
    : await findLyricRows(params, context.db, scope);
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
    const translation = lyrics.translation?.state === 'ready'
      ? {
        ...lyrics.translation,
        language: lyrics.translation.language || lyrics.translationLanguage || undefined,
        source: lyrics.translation.source || lyrics.sourceId || undefined,
      }
      : null;
    return structuredLyrics({
      status: 'ready',
      original: { lines, syncMode: lyrics.syncMode },
      offsetMs: 0,
      translation,
    }, song, enhanced === 'true');
  }
  return byId ? { lyricsList: { structuredLyrics: [] } } : firstEmpty || { lyrics: {} };
}

async function readFormParams(request, url) {
  if (request.method !== 'POST') return url.searchParams;
  const contentType = request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  if (contentType && contentType !== 'application/x-www-form-urlencoded') {
    reject(10, 'Unsupported Content-Type for formPost');
  }
  const declaredLength = request.headers.get('Content-Length');
  if (declaredLength !== null && (!/^\d+$/u.test(declaredLength) || Number(declaredLength) > MAX_FORM_BYTES)) {
    reject(10, 'Request is too large');
  }
  let raw = '';
  if (request.body) {
    const reader = request.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > MAX_FORM_BYTES) {
          await reader.cancel().catch(() => {});
          reject(10, 'Request is too large');
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock?.();
    }
    if (totalBytes > 0) {
      const mergedBytes = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        mergedBytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      raw = new TextDecoder('utf-8').decode(mergedBytes);
    }
  }
  const merged = new URLSearchParams(url.searchParams);
  if (raw) {
    const bodyParams = new URLSearchParams(raw);
    for (const [key, value] of bodyParams.entries()) {
      merged.append(key, value);
    }
  }
  return merged;
}

function preValidateRequest(request, url, path) {
  if (url.protocol !== 'https:' && !loopback.has(url.hostname)) reject(0, 'HTTPS is required');
  if (!['GET', 'HEAD', 'POST'].includes(request.method)) reject(0, 'Only GET and POST are supported');
  if (!path) reject(70, 'Endpoint was not found');
  if (request.method === 'HEAD' && !binaryEndpoints.has(path)) reject(0, 'HEAD is only supported for media');
  if (url.search.length > 32 * 1024) reject(10, 'Request is too large');
}

function validateParams(params) {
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
export async function handleFreshSubsonic(request, env, executionContext, options = {}) {
  const url = new URL(request.url);
  const method = /^\/rest\/([A-Za-z0-9]+)(?:\.view)?$/u.exec(url.pathname)?.[1];
  let params = url.searchParams;
  let format = params.get('f') === 'json' ? 'json' : 'xml';
  const binary = binaryEndpoints.has(method);
  try {
    preValidateRequest(request, url, method);
    if (request.method === 'POST') {
      params = await readFormParams(request, url);
      format = params.get('f') === 'json' ? 'json' : 'xml';
    }
    validateParams(params);
    if (method === 'getOpenSubsonicExtensions') {
      return reply({
        openSubsonicExtensions: [
          { name: 'songLyrics', versions: [1, 2] },
          { name: 'formPost', versions: [1] },
          { name: 'indexBasedQueue', versions: [1] },
        ],
      }, format);
    }
    const db = env.DB;
    const account = await authenticateSubsonic(db, params, env, request);
    if (method === 'ping') return reply({}, format);
    if (method === 'getLicense') return reply({ license: { valid: true } }, format);
    if (method === 'getUser') {
      if (required(params, 'username') !== account.username) reject(50, 'Cross-user access is not allowed');
      return reply({
        user: {
          username: account.username,
          scrobblingEnabled: true,
          adminRole: false,
          settingsRole: false,
          downloadRole: true,
          uploadRole: false,
          playlistRole: true,
          coverArtRole: false,
          commentRole: false,
          podcastRole: false,
          streamRole: true,
          jukeboxRole: false,
          shareRole: false,
          videoConversionRole: false,
          folder: [1],
        },
      }, format);
    }
    const registry = resolveRegistry(options.registry ?? options);
    const context = { env, db, registry, accountId: account.accountId, executionContext, subsonicLyrics: true };
    const viewContext = await loadSubsonicViewContext(context, account.accountId, request);
    if (binary) {
      const mediaRequest = request.method === 'POST'
        ? new Request(request.url, { method: 'GET', headers: request.headers, signal: request.signal })
        : request;
      return await readMedia(method, params, mediaRequest, context, viewContext, account);
    }
    let data;
    if (method === 'getLyrics' || method === 'getLyricsBySongId') {
      data = await readLyrics(method, params, request, context, viewContext.scope);
    } else if (method === 'scrobble') {
      data = await handleScrobble(params, db, account, viewContext.scope);
    } else if (playbackEndpoints.has(method)) {
      data = await handlePlayQueue(method, params, db, account, viewContext);
    } else if (playlistEndpoints.has(method)) {
      data = await handlePlaylist(method, params, db, account, viewContext, context);
    } else {
      data = await readCatalog(method, params, db, viewContext, account);
    }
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
