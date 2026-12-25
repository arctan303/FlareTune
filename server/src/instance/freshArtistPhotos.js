import { InstanceRequestError } from './freshAuth.js';
import { createValidatedMediaStream } from '../routes/localCatalogMedia.js';
import { mediaPrefix } from '../utils/mediaObjectKey.js';
import { normalizeSearchText } from '../sources/normalize.js';
import { resolveRegistry } from './sourceContext.js';
import { ARTIST_PHOTO_ARTIST_ID, ARTIST_PHOTO_FIXED_REF, artistPhotoFromState, readArtistPhotoState } from '../utils/artistPhotoPath.js';
import { createRequestSingleFlight } from '../utils/sharedRequestTask.js';
import { isGroupArtistId } from './artistGroups.js';
import { artistPhotoDimensions } from '../utils/artistPhotoDimensions.js';
import { downloadCommonsPhoto, findCommonsArtistPhotos } from './artistPhotoCommons.js';
import { downloadKugouPhoto, findKugouArtistPhotos } from './artistPhotoKugou.js';

const MAX_BYTES = 8 * 1024 * 1024;
const NO_RESULT_TTL = 24 * 60 * 60 * 1000;
const RETRY_TTL = 5 * 60 * 1000;
const AUTO_MATCH_VERSION = 5;
const mimeExtensions = Object.freeze({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' });
const COVER_REF = /^cover\/([a-f0-9]{16}\.(?:jpe?g|png|webp))$/u;
const LOCAL_COVER_URL = /^\/media\/covers\/([a-f0-9]{16}\.(?:jpe?g|png|webp))$/u;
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

const stateFor = artist => readArtistPhotoState(artist.metadata_json);

function resultFor(artist, state) {
  const photo = artistPhotoFromState(artist.id, state);
  return { revision: state.revision, managed: true, photo, mode: photo ? state.mode ?? 'manual' : null };
}

function databaseFlight(db) {
  let flight = inFlightByDb.get(db);
  if (!flight) {
    flight = createRequestSingleFlight();
    inFlightByDb.set(db, flight);
  }
  return flight;
}

async function artistEntity(db, id) {
  if (!ARTIST_PHOTO_ARTIST_ID.test(id || '')) return null;
  if (isGroupArtistId(id)) {
    const row = await db.prepare('SELECT id, name, metadata_json FROM artist_groups WHERE id = ?').bind(id).first();
    if (!row) return null;
    const { results: members = [] } = await db.prepare(`SELECT a.id, a.source, a.source_id, a.metadata_json
      FROM artist_group_members m JOIN artists a ON a.id = m.artist_id
      WHERE m.group_id = ? ORDER BY m.position, a.id`).bind(id).all().catch(() => ({ results: [] }));
    const groupMeta = parseJsonObject(row.metadata_json);
    const memberIds = members.map(member => member.id);
    const localMemberIds = members.filter(member => member.source === 'local').map(member => member.id);
    let kugouArtistId = validKugouId(groupMeta.kugouArtistId);
    let wikidataId = typeof groupMeta.wikidataId === 'string' ? groupMeta.wikidataId : null;
    for (const member of members) {
      const memberMeta = parseJsonObject(member.metadata_json);
      if (!kugouArtistId) {
        const raw = member.source === 'kugou' ? member.source_id : (/^art_kugou_(\d+)$/u.exec(member.id)?.[1] ?? memberMeta.kugouArtistId);
        kugouArtistId = validKugouId(raw);
      }
      if (!wikidataId && typeof memberMeta.wikidataId === 'string' && memberMeta.wikidataId) {
        wikidataId = memberMeta.wikidataId;
      }
    }
    return { ...row, source: 'group', memberIds, localMemberIds, kugouArtistId, wikidataId };
  }
  const row = await db.prepare('SELECT id, name, source, source_id, metadata_json FROM artists WHERE id = ?').bind(id).first();
  if (!row) return null;
  const meta = parseJsonObject(row.metadata_json);
  const rawKugouId = row.source === 'kugou' ? row.source_id : (/^art_kugou_(\d+)$/u.exec(row.id)?.[1] ?? meta.kugouArtistId);
  return { ...row, kugouArtistId: validKugouId(rawKugouId), wikidataId: meta.wikidataId ?? null };
}

function parseJsonObject(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

function validKugouId(value) {
  const text = String(value || '');
  return /^\d+$/u.test(text) ? text : null;
}

async function artistById(db, id) {
  const artist = await artistEntity(db, id);
  if (!artist) throw missing();
  return artist;
}

async function exactArtistByName(db, name) {
  const norm = normalizeSearchText(name);
  const [localRows, groupRows, aliasRows] = await Promise.all([
    db.prepare("SELECT id, name, source FROM artists WHERE source = 'local' AND name_norm = ? LIMIT 2")
      .bind(norm).all(),
    db.prepare('SELECT id, name FROM artist_groups WHERE name_norm = ? LIMIT 2')
      .bind(norm).all().catch(() => ({ results: [] })),
    db.prepare(`SELECT entity_id AS id FROM catalog_aliases WHERE kind = 'artist' AND normalized = ? LIMIT 4`)
      .bind(norm).all().catch(() => ({ results: [] })),
  ]);
  const matches = new Map();
  for (const row of groupRows.results ?? []) {
    matches.set(row.id, { id: row.id, name: row.name, source: null, merged: true });
  }
  const localIds = (localRows.results ?? []).map(row => row.id);
  const aliasIds = (aliasRows.results ?? []).map(row => row.id).filter(id => !matches.has(id));
  const checkGroupIds = aliasIds.filter(id => isGroupArtistId(id));
  if (checkGroupIds.length) {
    const { results = [] } = await db.prepare(`SELECT id, name FROM artist_groups
      WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(checkGroupIds)).all().catch(() => ({ results: [] }));
    for (const row of results) matches.set(row.id, { id: row.id, name: row.name, source: null, merged: true });
  }
  const checkArtistIds = [...new Set([...localIds, ...aliasIds.filter(id => !isGroupArtistId(id))])];
  if (checkArtistIds.length) {
    const { results: memberships = [] } = await db.prepare(`SELECT m.artist_id, g.id AS group_id, g.name AS group_name
      FROM artist_group_members m JOIN artist_groups g ON g.id = m.group_id
      WHERE m.artist_id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(checkArtistIds)).all().catch(() => ({ results: [] }));
    const ownerByArtist = new Map(memberships.map(row => [row.artist_id, row]));
    for (const row of localRows.results ?? []) {
      const owner = ownerByArtist.get(row.id);
      if (owner) matches.set(owner.group_id, { id: owner.group_id, name: owner.group_name, source: null, merged: true });
      else matches.set(row.id, { id: row.id, name: row.name, source: 'local' });
    }
    const ungroupedAliasIds = aliasIds.filter(id => !isGroupArtistId(id) && !matches.has(id));
    if (ungroupedAliasIds.length) {
      const { results: aliasArtists = [] } = await db.prepare(`SELECT id, name, source FROM artists
        WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ungroupedAliasIds)).all().catch(() => ({ results: [] }));
      for (const row of aliasArtists) {
        const owner = ownerByArtist.get(row.id);
        if (owner) matches.set(owner.group_id, { id: owner.group_id, name: owner.group_name, source: null, merged: true });
        else matches.set(row.id, { id: row.id, name: row.name, source: row.source });
      }
    }
  }
  return matches.size === 1 ? [...matches.values()][0] : null;
}

export async function resolveArtistIdentity(context, query) {
  const name = query.get('name');
  if (query.size !== 1 || !safeName(name)) throw invalid();
  const found = await exactArtistByName(context.db, name);
  return { artist: found, status: found ? 'found' : 'not_found' };
}

function candidateSignal(signal) {
  const timeout = AbortSignal.timeout(10_000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function mediaKey(context, artistId) {
  const prefix = mediaPrefix(context.env);
  if (!prefix) throw error('MEDIA_STORAGE_UNAVAILABLE', 503, 'Media storage unavailable');
  return `${prefix}/artist-photos/${artistId}`;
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
  const table = isGroupArtistId(artist.id) ? 'artist_groups' : 'artists';
  return context.db.prepare(`UPDATE ${table} SET metadata_json = json_set(COALESCE(metadata_json, '{}'), '$.artistPhotos', json(?))
    WHERE id = ? AND COALESCE(json_extract(metadata_json, '$.artistPhotos.revision'), 0) = ?
    RETURNING id`).bind(JSON.stringify(after), artist.id, before.revision).first();
}

const photoPublishLocks = new Map();

async function withPhotoPublishLock(context, artistId, task) {
  const lockKey = `${mediaPrefix(context.env) || 'media'}:${artistId}`;
  const previous = photoPublishLocks.get(lockKey) || Promise.resolve();
  let release;
  const current = new Promise(resolve => { release = resolve; });
  photoPublishLocks.set(lockKey, current);
  await previous.catch(() => {});
  try { return await task(); } finally {
    release();
    if (photoPublishLocks.get(lockKey) === current) photoPublishLocks.delete(lockKey);
  }
}

async function publishImage(context, artist, before, photo, image, mode = 'manual') {
  return withPhotoPublishLock(context, artist.id, async () => {
    const bucket = context.env.MEDIA_BUCKET;
    if (!bucket?.put) throw error('MEDIA_STORAGE_UNAVAILABLE', 503, 'Media storage unavailable');
    // 在锁内重读版本，确保排队/并发请求若在下载期间已有人写入，不再覆盖 R2 固定文件。
    const current = stateFor(await artistById(context.db, artist.id));
    if (current.revision !== before.revision) {
      if (mode === 'automatic') return { state: current, published: false };
      throw stale();
    }
    const ref = ARTIST_PHOTO_FIXED_REF;
    const key = mediaKey(context, artist.id);
    const after = { revision: current.revision + 1, mode, photo: { ref, type: image.type, ...photo, ...image.dimensions }, retryAfter: 0 };
    await bucket.put(key, image.bytes, { httpMetadata: { contentType: image.type } });
    if (!await publishState(context, artist, current, after)) throw stale();
    return { state: after, published: true };
  });
}

export async function deleteStoredArtistPhoto(context, artistId) {
  if (!isGroupArtistId(artistId) || !context.env?.MEDIA_BUCKET?.delete) return;
  try { await context.env.MEDIA_BUCKET.delete(mediaKey(context, artistId)); } catch { /* best-effort cleanup */ }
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

async function localAlbumRows(context, artistIds, coverRef = null) {
  const ids = Array.isArray(artistIds) ? artistIds : [artistIds];
  if (!ids.length) return [];
  const encoded = JSON.stringify(ids);
  const { results = [] } = await context.db.prepare(`SELECT DISTINCT l.id, l.title, l.cover_ref AS coverRef
    FROM albums l JOIN tracks t ON t.album_id = l.id
    WHERE t.artist_id IN (SELECT value FROM json_each(?)) AND t.source = 'local' AND t.availability = 'available'
      AND l.artist_id IN (SELECT value FROM json_each(?)) AND l.source = 'local' AND l.cover_ref IS NOT NULL
      AND (? IS NULL OR l.cover_ref = ?)
    ORDER BY l.id LIMIT 4`).bind(encoded, encoded, coverRef, coverRef).all();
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

async function localAlbumCandidates(context, artistIds) {
  const rows = await localAlbumRows(context, artistIds);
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
  const metadata = parseJsonObject(artist.metadata_json);
  // Candidate discovery must leave time to download and validate the selected image.
  const commonsSignal = auto ? AbortSignal.any([signal, AbortSignal.timeout(6500)]) : signal;
  const kugouSignal = AbortSignal.any([signal, AbortSignal.timeout(4800)]);
  let partialFailure = false;
  const onPartialFailure = () => { if (auto) partialFailure = true; };
  const kugouHint = artist.kugouArtistId || metadata.kugouArtistId || null;
  const wikidataHint = artist.wikidataId || metadata.wikidataId || null;
  const localIds = artist.source === 'group' ? (artist.localMemberIds ?? [])
    : artist.source === 'local' ? [artist.id] : [];
  const memberIds = artist.source === 'group' ? (artist.memberIds ?? []) : [artist.id];
  const recordings = auto && memberIds.length
    ? context.db.prepare(`SELECT title, album_display FROM tracks
      WHERE artist_id IN (SELECT value FROM json_each(?))
        AND availability = 'available' AND source = 'local'
      ORDER BY title COLLATE NOCASE, id LIMIT 40`)
      .bind(JSON.stringify(memberIds)).all().then(({ results = [] }) => results).catch(() => [])
    : Promise.resolve([]);
  const outbound = fetcher(context);
  const outcomes = await Promise.allSettled([
    localIds.length ? localAlbumCandidates(context, localIds) : Promise.resolve([]),
    recordings.then(rows => {
      if (auto && !rows.length && !wikidataHint) return [];
      return findCommonsArtistPhotos(outbound, query, {
        signal: commonsSignal, auto, exactEntityId: auto ? wikidataHint : undefined, onPartialFailure,
        titles: sampleNames(rows, 'title', 5), albums: sampleNames(rows, 'album_display', 3),
      });
    }),
    findKugouArtistPhotos(outbound, query, {
      signal: kugouSignal, auto, exactArtistId: kugouHint || undefined, onPartialFailure,
      titles: await recordings.then(rows => sampleNames(rows, 'title', 5)),
    }),
  ]);
  const found = outcomes.flatMap(result => result.status === 'fulfilled' ? result.value : []);
  const incomplete = partialFailure || outcomes.some(result => result.status === 'rejected');
  if (!found.length && incomplete) throw unavailable();
  return { photos: rankPhotos([...new Map(found.map(photo => [photo.url, photo])).values()]), incomplete };
}

async function loadCandidateImage(context, artist, candidate, signal) {
  const localRef = candidate.localRef ?? candidate.albumRef;
  if (candidate.source === 'local_album') {
    const localIds = artist.source === 'group' ? (artist.localMemberIds ?? []) : [artist.id];
    if (!(await localAlbumRows(context, localIds, localRef)).length) throw missing();
    return readAlbumImage(context, localRef);
  }
  let response;
  const download = candidate.source === 'kugou' ? downloadKugouPhoto : downloadCommonsPhoto;
  try { response = await download(fetcher(context), candidate.url ?? candidate.remoteRef, signal); }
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
  if (artist.kugouArtistId) {
    candidates.sort((a, b) => Number(b.source === 'kugou') - Number(a.source === 'kugou'));
  }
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
    const published = await publishImage(context, artist, before, storedCandidate(candidate), image, 'automatic');
    return { state: published.state, outcome: published.published ? 'updated' : 'unchanged' };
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
  return databaseFlight(context.db)(artist.id, ({ signal: sharedSignal }) =>
    acquireAutomatic(context, artist, state, sharedSignal), { signal, executionContext: context.executionContext });
}

export async function acquireVisitedArtistPhoto(context, id, signal) {
  if (!ARTIST_PHOTO_ARTIST_ID.test(id || '')) return null;
  const artist = await artistEntity(context.db, id);
  if (!artist) return null;
  // Do not waste retryAfter writes on unmerged YouTube artists that have no curated photo feed.
  if (artist.source === 'youtube') return artistPhotoFromState(id, stateFor(artist));
  return artistPhotoFromState(id, await lookupPhoto(context, artist, signal));
}

function validateOptionalText(value, maxLen = 500) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > maxLen || /[\u0000-\u001f\u007f]/u.test(value)) throw invalid();
  return value.trim();
}

function validateOptionalHttpsUrl(value, allowed) {
  const text = validateOptionalText(value, 1000);
  if (!text) return undefined;
  let parsed;
  try { parsed = new URL(text); } catch { throw invalid(); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) throw invalid();
  if (!allowed(parsed)) throw invalid();
  return parsed.href;
}

function validatePhotoCandidate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid();
  const source = raw.source;
  if (!['local_album', 'kugou', 'commons'].includes(source)) throw invalid();
  const credit = validateOptionalText(raw.credit);
  const license = validateOptionalText(raw.license, 200);
  const entityId = validateOptionalText(raw.entityId, 200);
  const entityName = validateOptionalText(raw.entityName, 300);
  const albumTitle = validateOptionalText(raw.albumTitle, 300);
  if (source === 'local_album') {
    if (validateOptionalText(raw.pageUrl, 1000) || validateOptionalText(raw.licenseUrl, 1000)) throw invalid();
    let albumRef = typeof raw.albumRef === 'string' && COVER_REF.test(raw.albumRef) ? raw.albumRef
      : typeof raw.localRef === 'string' && COVER_REF.test(raw.localRef) ? raw.localRef : null;
    if (!albumRef && typeof raw.url === 'string') {
      const match = LOCAL_COVER_URL.exec(raw.url);
      if (match) albumRef = `cover/${match[1]}`;
    }
    if (!albumRef) throw invalid();
    return { source, albumRef, localRef: albumRef, ...(albumTitle && { albumTitle }) };
  }
  const pageUrl = validateOptionalHttpsUrl(raw.pageUrl, url => source === 'commons'
    ? url.hostname === 'commons.wikimedia.org' && url.pathname.startsWith('/wiki/')
    : url.hostname === 'pc.service.kugou.com');
  const licenseUrl = source === 'commons'
    ? validateOptionalHttpsUrl(raw.licenseUrl, url => url.hostname === 'creativecommons.org'
      && /^\/(?:licenses|publicdomain)\//u.test(url.pathname))
    : (validateOptionalText(raw.licenseUrl, 1000) ? (() => { throw invalid(); })() : undefined);
  const remoteUrl = raw.url ?? raw.remoteRef;
  if (typeof remoteUrl !== 'string' || remoteUrl.length > 1000) throw invalid();
  let parsed;
  try { parsed = new URL(remoteUrl); } catch { throw invalid(); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) throw invalid();
  if (source === 'kugou' && parsed.hostname !== 'singerimg.kugou.com') throw invalid();
  if (source === 'commons' && !['upload.wikimedia.org', 'thumb.wikimedia.org'].includes(parsed.hostname)) throw invalid();
  return {
    source,
    url: parsed.href,
    remoteRef: parsed.href,
    ...(credit && { credit }),
    ...(license && { license }),
    ...(licenseUrl && { licenseUrl }),
    ...(pageUrl && { pageUrl }),
    ...(entityId && { entityId }),
    ...(entityName && { entityName }),
  };
}

export async function listArtistPhotoCandidates(context, id, body, signal) {
  const artist = await artistById(context.db, id);
  if (Object.keys(body).some(key => key !== 'query') || (body.query !== undefined && !safeName(body.query))) throw invalid();
  try {
    const { photos } = await gatherCandidates(context, artist, body.query?.trim() || artist.name, candidateSignal(signal), false);
    const otherCandidates = photos.filter(photo => photo.source !== 'commons').slice(0, 16);
    const commons = photos.filter(photo => photo.source === 'commons').slice(0, Math.max(0, 16 - otherCandidates.length));
    const visible = rankPhotos([...commons, ...otherCandidates]).slice(0, 16);
    return { candidates: visible.map(photo => {
      const { localRef, ...details } = photo;
      return {
        ...details,
        ...(localRef ? { albumRef: localRef } : {}),
        id: localRef || photo.url,
      };
    }) };
  } catch { throw unavailable(); }
}

export async function readArtistPhotoWorkspace(context, id) {
  const entity = await artistEntity(context.db, id);
  if (entity) return resultFor(entity, stateFor(entity));
  if (ARTIST_PHOTO_ARTIST_ID.test(id || '') && resolveRegistry(context).resolveById(id, 'artist')?.provider?.isExternal) {
    return { revision: 0, managed: false, photo: null, mode: null };
  }
  throw missing();
}

function expectedState(artist, expectedRevision) {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw invalid();
  const before = stateFor(artist);
  if (before.revision !== expectedRevision) throw stale();
  return before;
}

export async function selectArtistPhoto(context, id, body, signal) {
  const artist = await artistById(context.db, id);
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some(key => !['candidate', 'expectedRevision'].includes(key))) throw invalid();
  const before = expectedState(artist, body.expectedRevision);
  const candidate = validatePhotoCandidate(body.candidate);
  const image = await loadCandidateImage(context, artist, candidate, candidateSignal(signal));
  const { state } = await publishImage(context, artist, before, storedCandidate(candidate), image);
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
  const { state } = await publishImage(context, artist, before, { source: 'upload' }, image);
  return resultFor(artist, state);
}

export async function serveArtistPhoto(context, request, id) {
  const artist = await artistEntity(context.db, id);
  if (!artist) throw missing();
  const stored = stateFor(artist).photo;
  if (!stored || stored.ref !== ARTIST_PHOTO_FIXED_REF) throw missing();
  const key = mediaKey(context, id);
  const bucket = context.env.MEDIA_BUCKET;
  if (!bucket?.get) throw error('MEDIA_STORAGE_UNAVAILABLE', 503, 'Media storage unavailable');
  const object = request.method === 'HEAD' ? await bucket.head(key) : await bucket.get(key);
  if (!object) throw missing();
  const type = object.httpMetadata?.contentType || stored.type || 'image/jpeg';
  const versionParam = new URL(request.url).searchParams.get('v');
  const cacheControl = /^\d+$/u.test(versionParam || '')
    ? 'private, max-age=86400, immutable'
    : 'private, no-cache';
  const headers = {
    'Content-Type': type, 'Content-Length': String(object.size), 'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  };
  if (object.httpEtag) headers.ETag = object.httpEtag;
  if (object.httpEtag && request.headers.get('If-None-Match') === object.httpEtag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(request.method === 'HEAD' ? null : object.body, { headers });
}
