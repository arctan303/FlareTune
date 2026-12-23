import { InstanceRequestError } from './freshAuth.js';
import { createValidatedMediaStream } from '../routes/localCatalogMedia.js';
import { mediaPrefix } from '../services/adminMusicMedia.js';
import { normalizeSearchText } from '../sources/normalize.js';
import { formatCoverUrl } from '../sources/registry.js';
import { resolveRegistry } from './sourceContext.js';
import { parseArtistNames } from '../utils/artistParser.js';
import { ARTIST_PHOTO_ARTIST_ID, ARTIST_PHOTO_REF, artistPhotoPath } from '../utils/artistPhotoPath.js';
import { artistPhotoDimensions } from '../utils/artistPhotoDimensions.js';
import { downloadCommonsPhoto, findCommonsArtistPhotos } from './artistPhotoCommons.js';
import { downloadKugouPhoto, findKugouArtistPhotos } from './artistPhotoKugou.js';

const MAX_BYTES = 8 * 1024 * 1024;
const NO_RESULT_TTL = 24 * 60 * 60 * 1000;
const RETRY_TTL = 5 * 60 * 1000;
const AUTO_MATCH_VERSION = 5;
const CANDIDATE_TTL = 10 * 60 * 1000;
const mimeExtensions = Object.freeze({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' });
const COVER_REF = /^cover\/([a-f0-9]{16}\.(?:jpe?g|png|webp))$/u;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const inFlightByDb = new WeakMap();
const error = (code, status, message) => new InstanceRequestError(code, status, message);
const invalid = () => error('INVALID_REQUEST', 400, 'Invalid artist photo request');
const missing = () => error('NOT_FOUND', 404, 'Artist or photo not found');
const stale = () => error('ARTIST_PHOTO_CHANGED', 409, 'Artist photos changed');
const unavailable = () => error('ARTIST_PHOTO_SOURCE_UNAVAILABLE', 503, 'Artist photo source temporarily unavailable');
const fetcher = context => context.services?.artistPhotoFetch || fetch;

function safeName(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 200 && !/[\u0000-\u001f\u007f]/u.test(value);
}

function stateFor(artist) {
  try {
    const state = JSON.parse(artist.metadata_json).artistPhotos;
    if (state && Number.isSafeInteger(state.revision) && state.revision >= 0) return state;
  } catch { /* Catalog metadata may predate photos. */ }
  return { revision: 0, photo: null, retryAfter: 0 };
}

function publicPhoto(artist, state) {
  const url = artistPhotoPath(artist.id, state.photo?.ref);
  if (!url) return null;
  const { ref, albumRef, remoteRef, ...details } = state.photo;
  return { ...details, id: ref, url, artistName: artist.name, isRealArtist: details.source !== 'local_album' };
}

function resultFor(artist, state) {
  const photo = publicPhoto(artist, state);
  return { revision: state.revision, photos: photo ? [photo] : [], mode: photo ? state.mode ?? 'manual' : null };
}

async function artistById(db, id) {
  if (!ARTIST_PHOTO_ARTIST_ID.test(id)) throw missing();
  const artist = await db.prepare("SELECT id, name, metadata_json FROM artists WHERE id = ? AND source = 'local'").bind(id).first();
  if (!artist) throw missing();
  return artist;
}

async function exactArtistByName(db, name) {
  const norm = normalizeSearchText(name);
  const { results = [] } = await db.prepare("SELECT id, name, metadata_json FROM artists WHERE source = 'local' AND name_norm = ? LIMIT 2")
    .bind(norm).all();
  return results.length === 1 ? results[0] : null;
}

export async function resolveArtistPhotoIdentity(context, query) {
  const name = query.get('name');
  if (query.size !== 1 || !safeName(name)) throw invalid();
  const found = await exactArtistByName(context.db, name);
  return { artist: found ? { id: found.id, name: found.name, source: 'local' } : null, status: found ? 'found' : 'not_found' };
}

function candidateSignal(signal) {
  const timeout = AbortSignal.timeout(10_000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function mediaKey(context, artistId, ref) {
  const prefix = mediaPrefix(context.env);
  if (!prefix) throw error('MEDIA_STORAGE_UNAVAILABLE', 503, 'Media storage unavailable');
  return `${prefix}/artist-photos/${artistId}/${ref}`;
}

async function validatedImage(input, expectedSize) {
  const type = input.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  const extension = Object.hasOwn(mimeExtensions, type) && mimeExtensions[type];
  if (!extension || !input.body) throw error('INVALID_ARTIST_PHOTO', 415, 'A JPEG, PNG or WebP image is required');
  const declaredSize = input.headers.get('Content-Length');
  if ([expectedSize, declaredSize].some(size => size !== null && size !== undefined && (!/^\d+$/u.test(size) || Number(size) > MAX_BYTES))) {
    throw error('MEDIA_TOO_LARGE', 413, 'Artist photo exceeds 8 MiB');
  }
  const validated = createValidatedMediaStream(input.body, { extension, maxBytes: MAX_BYTES });
  let bytes;
  try { bytes = await new Response(validated.stream).arrayBuffer(); }
  catch {
    const reason = validated.error();
    if (reason?.status === 413) throw error('MEDIA_TOO_LARGE', 413, 'Artist photo exceeds 8 MiB');
    throw error('INVALID_ARTIST_PHOTO', 415, 'Invalid artist image');
  }
  if ([expectedSize, declaredSize].some(size => size !== null && size !== undefined && Number(size) !== bytes.byteLength)) {
    throw error('MEDIA_SIZE_MISMATCH', 400, 'Image length does not match');
  }
  const dimensions = artistPhotoDimensions(bytes, type);
  if (!dimensions?.width || !dimensions.height) throw error('INVALID_ARTIST_PHOTO', 415, 'Invalid artist image dimensions');
  if (dimensions.width > 6000 || dimensions.height > 6000 || dimensions.width * dimensions.height > 20_000_000) {
    throw error('ARTIST_PHOTO_DIMENSIONS', 413, 'Artist photos must be at most 6000 pixels per side and 20 megapixels');
  }
  return { bytes, extension, type, dimensions };
}

async function publishState(context, artist, before, after) {
  return context.db.prepare(`UPDATE artists SET metadata_json = json_set(metadata_json, '$.artistPhotos', json(?))
    WHERE id = ? AND source = 'local' AND COALESCE(json_extract(metadata_json, '$.artistPhotos.revision'), 0) = ?
    RETURNING id`).bind(JSON.stringify(after), artist.id, before.revision).first();
}

async function publishImage(context, artist, before, photo, image, mode = 'manual') {
  const bucket = context.env.MEDIA_BUCKET;
  if (!bucket?.put) throw error('MEDIA_STORAGE_UNAVAILABLE', 503, 'Media storage unavailable');
  const ref = `${crypto.randomUUID()}.${image.extension}`;
  const key = mediaKey(context, artist.id, ref);
  const object = await bucket.put(key, image.bytes, { onlyIf: new Headers({ 'If-None-Match': '*' }), httpMetadata: { contentType: image.type } });
  if (!object) throw error('MEDIA_STORAGE_UNAVAILABLE', 503, 'Could not store image');
  const after = { revision: before.revision + 1, mode, photo: { ref, ...photo, ...image.dimensions }, retryAfter: 0 };
  // A failed comparison definitively leaves this newly generated object unused.
  if (!await publishState(context, artist, before, after)) {
    await bucket.delete(key).catch(() => {});
    throw stale();
  }
  if (ARTIST_PHOTO_REF.test(before.photo?.ref || '')) {
    await bucket.delete(mediaKey(context, artist.id, before.photo.ref)).catch(() => {});
  }
  return after;
}

function storedCandidate(photo) {
  const { source, credit, license, licenseUrl, pageUrl, entityId, entityName, albumTitle, localRef, url } = photo;
  return { source, credit, license, licenseUrl, pageUrl, entityId, entityName, albumTitle,
    albumRef: localRef, remoteRef: localRef ? undefined : url };
}

function sampleNames(rows, field, count) {
  const values = [...new Map(rows.map(row => row[field]).filter(safeName)
    .map(value => [normalizeSearchText(value), value])).values()];
  if (values.length <= count) return values;
  return Array.from({ length: count }, (_, index) => values[Math.round(index * (values.length - 1) / (count - 1))]);
}

async function localAlbumRows(context, artistId, coverRef = null) {
  const { results = [] } = await context.db.prepare(`SELECT DISTINCT l.id, l.title, l.cover_ref AS coverRef
    FROM albums l JOIN tracks t ON t.album_id = l.id
    WHERE t.artist_id = ? AND t.source = 'local' AND t.availability = 'available'
      AND l.artist_id = ? AND l.source = 'local' AND l.cover_ref IS NOT NULL
      AND (? IS NULL OR l.cover_ref = ?)
    ORDER BY l.id LIMIT 4`).bind(artistId, artistId, coverRef, coverRef).all();
  return results;
}

async function readAlbumImage(context, coverRef) {
  if (!COVER_REF.test(coverRef || '')) throw missing();
  const prefix = mediaPrefix(context.env);
  if (!prefix || !context.env.MEDIA_BUCKET?.get) throw unavailable();
  const object = await context.env.MEDIA_BUCKET.get(`${prefix}/${coverRef}`);
  if (!object) throw missing();
  const extension = coverRef.split('.').at(-1);
  const kind = extension === 'png' ? 'image/png' : extension === 'webp' ? 'image/webp' : 'image/jpeg';
  return validatedImage(new Response(object.body, { headers: { 'Content-Type': kind, 'Content-Length': String(object.size) } }));
}

async function localAlbumCandidates(context, artistId) {
  const rows = await localAlbumRows(context, artistId);
  const candidates = [];
  for (const row of rows) {
    const filename = COVER_REF.exec(row.coverRef || '')?.[1];
    if (!filename) continue;
    try {
      const { dimensions } = await readAlbumImage(context, row.coverRef);
      candidates.push({ source: 'local_album', url: `/media/covers/${filename}`, albumTitle: row.title,
        localRef: row.coverRef, ...dimensions });
    } catch { /* A missing or unsupported cover is not a usable alternative. */ }
  }
  return candidates;
}

const landscape = ({ width, height }) => width >= 1280 && height >= 720 && width / height >= 1.65 && width / height <= 1.92;
const preference = photo => Math.log2(photo.width * photo.height) - 3 * Math.abs(photo.width / photo.height - 16 / 9);
const rankPhotos = candidates => [...candidates].sort((a, b) => Number(landscape(b)) - Number(landscape(a))
  || Number(a.source === 'local_album') - Number(b.source === 'local_album') || preference(b) - preference(a));

async function gatherCandidates(context, artist, query, signal, auto) {
  const metadata = JSON.parse(artist.metadata_json) ?? {};
  // Candidate discovery must leave time to download and validate the selected image.
  const commonsSignal = auto ? AbortSignal.any([signal, AbortSignal.timeout(6500)]) : signal;
  const kugouSignal = AbortSignal.any([signal, AbortSignal.timeout(4800)]);
  let partialFailure = false;
  const onPartialFailure = () => { if (auto) partialFailure = true; };
  const recordings = auto
    ? context.db.prepare(`SELECT title, album_display FROM tracks WHERE artist_id = ?
      AND availability = 'available' AND source = 'local' ORDER BY title COLLATE NOCASE, id LIMIT 40`)
      .bind(artist.id).all().then(({ results = [] }) => results)
    : Promise.resolve([]);
  const outbound = fetcher(context);
  const outcomes = await Promise.allSettled([
    localAlbumCandidates(context, artist.id),
    recordings.then(rows => {
      if (auto && !rows.length && !metadata.wikidataId) return [];
      return findCommonsArtistPhotos(outbound, query, {
        signal: commonsSignal, auto, exactEntityId: auto ? metadata.wikidataId : undefined, onPartialFailure,
        titles: sampleNames(rows, 'title', 5), albums: sampleNames(rows, 'album_display', 3),
      });
    }),
    recordings.then(rows => findKugouArtistPhotos(outbound, query, {
      signal: kugouSignal, auto, exactArtistId: auto ? metadata.kugouArtistId : undefined, onPartialFailure,
      titles: sampleNames(rows, 'title', 5),
    })),
  ]);
  const found = outcomes.flatMap(result => result.status === 'fulfilled' ? result.value : []);
  const incomplete = partialFailure || outcomes.some(result => result.status === 'rejected');
  if (!found.length && incomplete) throw unavailable();
  return { photos: rankPhotos([...new Map(found.map(photo => [photo.url, photo])).values()]), incomplete };
}

async function loadCandidateImage(context, artist, candidate, signal) {
  if (candidate.source === 'local_album') {
    if (!(await localAlbumRows(context, artist.id, candidate.localRef)).length) throw missing();
    return readAlbumImage(context, candidate.localRef);
  }
  let response;
  const download = candidate.source === 'kugou' ? downloadKugouPhoto : downloadCommonsPhoto;
  try { response = await download(fetcher(context), candidate.url, signal); }
  catch { throw unavailable(); }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw unavailable();
  }
  return validatedImage(response);
}

async function bestArtistPhoto(context, artist, before, signal) {
  const { photos, incomplete } = await gatherCandidates(context, artist, artist.name, signal, true);
  const candidates = photos.filter(landscape);
  const providerSignals = new Map();
  const attempts = new Map();
  let failure;
  for (const candidate of candidates) {
    const local = candidate.source === 'local_album';
    if (!local && !providerSignals.has(candidate.source)) {
      providerSignals.set(candidate.source, AbortSignal.any([signal, AbortSignal.timeout(1500)]));
    }
    const downloadSignal = local ? signal : providerSignals.get(candidate.source);
    const used = attempts.get(candidate.source) || 0;
    if (!local && (used >= 4 || downloadSignal.aborted)) continue;
    attempts.set(candidate.source, used + 1);
    const samePhoto = candidate.source === before.photo?.source && (candidate.source === 'local_album'
      ? before.photo.albumRef === candidate.localRef
      : before.photo.remoteRef === candidate.url || (candidate.source === 'commons' && !before.photo.remoteRef
        && Boolean(candidate.pageUrl) && before.photo.pageUrl === candidate.pageUrl));
    if (samePhoto && landscape(before.photo)) {
      if (before.mode === 'automatic') return { state: before, outcome: 'unchanged' };
      const after = { ...before, revision: before.revision + 1, mode: 'automatic' };
      if (!await publishState(context, artist, before, after)) throw stale();
      return { state: after, outcome: 'updated' };
    }
    let image;
    try { image = await loadCandidateImage(context, artist, candidate, downloadSignal); }
    catch (error) { failure = error; continue; }
    if (!landscape(image.dimensions)) continue;
    const state = await publishImage(context, artist, before, storedCandidate(candidate), image, 'automatic');
    return { state, outcome: 'updated' };
  }
  if (failure) throw failure;
  if (incomplete) throw unavailable();
  return { state: before, outcome: 'no_match' };
}

async function acquireAutomatic(context, artist, before, signal) {
  try {
    const { state, outcome } = await bestArtistPhoto(context, artist, before, candidateSignal(signal));
    if (outcome !== 'no_match') return state;
    await publishState(context, artist, before, { ...before, autoMatchVersion: AUTO_MATCH_VERSION, retryAfter: Date.now() + NO_RESULT_TTL });
  } catch (failure) {
    if (failure?.code === 'ARTIST_PHOTO_CHANGED') return stateFor(await artistById(context.db, artist.id));
    if (!signal?.aborted) await publishState(context, artist, before, { ...before, autoMatchVersion: AUTO_MATCH_VERSION, retryAfter: Date.now() + RETRY_TTL }).catch(() => {});
  }
  return stateFor(await artistById(context.db, artist.id));
}

function lookupPhoto(context, artist, signal) {
  const state = stateFor(artist);
  if (state.photo || (state.autoMatchVersion === AUTO_MATCH_VERSION && state.retryAfter > Date.now()) || !context.env.MEDIA_BUCKET?.put) return state;
  if (!inFlightByDb.has(context.db)) inFlightByDb.set(context.db, new Map());
  const inFlight = inFlightByDb.get(context.db);
  const active = inFlight.get(artist.id);
  if (active) return active;
  if (inFlight.size >= 16) return state;
  const work = acquireAutomatic(context, artist, state, signal).finally(() => inFlight.delete(artist.id));
  inFlight.set(artist.id, work);
  return work;
}

export async function acquireVisitedArtistPhoto(context, id, signal) {
  if (!ARTIST_PHOTO_ARTIST_ID.test(id)) return null;
  const artist = await artistById(context.db, id);
  return publicPhoto(artist, await lookupPhoto(context, artist, signal));
}

export async function readArtistPhotos(context, query) {
  const name = query.get('name');
  const id = query.get('id');
  if (query.size !== 1 || (!id && !safeName(name))) throw invalid();
  const resolved = id ? resolveRegistry(context).resolveById(id, 'artist') : null;
  if (resolved?.provider?.isExternal) {
    const sourceId = resolved.provider.id;
    const row = await context.db.prepare('SELECT name, cover_ref FROM artists WHERE id = ? AND source = ?').bind(id, sourceId).first();
    const url = formatCoverUrl(row?.cover_ref) || '';
    const photos = url ? [{ id, url, artistName: row.name, source: sourceId, isRealArtist: true }] : [];
    return { artist: row?.name || '', artistNames: row ? [row.name] : [], primary: url, photos,
      meta: { artistsCount: Number(Boolean(row)), totalPhotos: photos.length } };
  }
  const exact = id ? await artistById(context.db, id) : await exactArtistByName(context.db, name);
  const names = (!exact ? parseArtistNames(name) : [exact.name]).slice(0, 6);
  const artists = exact ? [exact] : await Promise.all(names.map(value => exactArtistByName(context.db, value)));
  const photoRows = artists.filter(Boolean).slice(0, 3);
  // An old player name lookup can also receive a multi-credit string.
  const photos = photoRows.map(artist => publicPhoto(artist, stateFor(artist))).filter(Boolean);
  return { artist: name?.trim() || exact?.name, artistNames: names, primary: photos[0]?.url || '', photos,
    meta: { artistsCount: names.length, totalPhotos: photos.length } };
}

function base64url(value) { return btoa(String.fromCharCode(...value)).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/gu, ''); }
function from64(value) { return Uint8Array.from(atob(value.replace(/-/gu, '+').replace(/_/gu, '/')), ch => ch.charCodeAt(0)); }

async function candidateKey(context) {
  const secret = context.env.SETUP_SECRET;
  if (typeof secret !== 'string' || secret.length < 32) throw unavailable();
  return crypto.subtle.importKey('raw', encoder.encode(`artist-photo-candidate:v1:${secret}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function sealCandidate(context, artistId, candidate) {
  const bytes = encoder.encode(JSON.stringify({ artistId, candidate, expires: Date.now() + CANDIDATE_TTL }));
  const signature = await crypto.subtle.sign('HMAC', await candidateKey(context), bytes);
  return `${base64url(bytes)}.${base64url(new Uint8Array(signature))}`;
}

async function openCandidate(context, artistId, token) {
  if (typeof token !== 'string' || token.length > 6500 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u.test(token)) throw invalid();
  try {
    const [bytes, signature] = token.split('.').map(from64);
    if (!await crypto.subtle.verify('HMAC', await candidateKey(context), signature, bytes)) throw invalid();
    const payload = JSON.parse(decoder.decode(bytes));
    if (payload.artistId !== artistId || payload.expires < Date.now()) throw invalid();
    return payload.candidate;
  } catch { throw invalid(); }
}

export async function listArtistPhotoCandidates(context, id, body, signal) {
  const artist = await artistById(context.db, id);
  if (Object.keys(body).some(key => key !== 'query') || (body.query !== undefined && !safeName(body.query))) throw invalid();
  try {
    const { photos } = await gatherCandidates(context, artist, body.query?.trim() || artist.name, candidateSignal(signal), false);
    const otherCandidates = photos.filter(photo => photo.source !== 'commons');
    const commons = photos.filter(photo => photo.source === 'commons').slice(0, 16 - otherCandidates.length);
    const visible = rankPhotos([...commons, ...otherCandidates]);
    return { candidates: await Promise.all(visible.map(async photo => {
      const { localRef, ...details } = photo;
      return { ...details, isRealArtist: photo.source !== 'local_album', id: await sealCandidate(context, artist.id, photo) };
    })) };
  } catch { throw unavailable(); }
}

export async function readArtistPhotoWorkspace(context, id) {
  const artist = await artistById(context.db, id);
  return resultFor(artist, stateFor(artist));
}

function expectedState(artist, expectedRevision) {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw invalid();
  const before = stateFor(artist);
  if (before.revision !== expectedRevision) throw stale();
  return before;
}

export async function selectArtistPhoto(context, id, body, signal) {
  const artist = await artistById(context.db, id);
  if (Object.keys(body).some(key => !['candidateId', 'expectedRevision'].includes(key))) throw invalid();
  const before = expectedState(artist, body.expectedRevision);
  const candidate = await openCandidate(context, id, body.candidateId);
  const image = await loadCandidateImage(context, artist, candidate, candidateSignal(signal));
  const state = await publishImage(context, artist, before, storedCandidate(candidate), image);
  return resultFor(artist, state);
}

export async function chooseAutomaticArtistPhoto(context, id, body, signal) {
  const artist = await artistById(context.db, id);
  if (Object.keys(body).some(key => key !== 'expectedRevision')) throw invalid();
  const before = expectedState(artist, body.expectedRevision);
  const { state, outcome } = await bestArtistPhoto(context, artist, before, candidateSignal(signal));
  if (outcome !== 'updated' && stateFor(await artistById(context.db, id)).revision !== before.revision) throw stale();
  return { ...resultFor(artist, state), outcome };
}

export async function uploadArtistPhoto(context, id, request, query) {
  const rawRevision = query.get('expectedRevision');
  if (query.size !== 1 || !/^\d+$/u.test(rawRevision || '')) throw invalid();
  const artist = await artistById(context.db, id);
  const before = expectedState(artist, Number(rawRevision));
  const image = await validatedImage(request, request.headers.get('X-FlareTune-Media-Size'));
  return resultFor(artist, await publishImage(context, artist, before, { source: 'upload' }, image));
}

export async function serveArtistPhoto(context, request, id, ref) {
  const artist = await artistById(context.db, id);
  if (!ARTIST_PHOTO_REF.test(ref) || stateFor(artist).photo?.ref !== ref) throw missing();
  const key = mediaKey(context, id, ref);
  const bucket = context.env.MEDIA_BUCKET;
  if (!bucket?.get) throw error('MEDIA_STORAGE_UNAVAILABLE', 503, 'Media storage unavailable');
  const object = request.method === 'HEAD' ? await bucket.head(key) : await bucket.get(key);
  if (!object) throw missing();
  const type = Object.keys(mimeExtensions).find(mime => mimeExtensions[mime] === ref.split('.').at(-1));
  return new Response(request.method === 'HEAD' ? null : object.body, { headers: {
    'Content-Type': type, 'Content-Length': String(object.size), 'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  } });
}
