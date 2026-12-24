import { InstanceRequestError } from './freshAuth.js';
import { createValidatedMediaStream } from '../routes/localCatalogMedia.js';
import { mediaPrefix } from '../services/adminMusicMedia.js';
import { normalizeSearchText } from '../sources/normalize.js';
import { formatCoverUrl } from '../sources/registry.js';
import { resolveRegistry } from './sourceContext.js';
import { parseArtistNames } from '../utils/artistParser.js';
import { ARTIST_PHOTO_ARTIST_ID, ARTIST_PHOTO_FIXED_REF, ARTIST_PHOTO_LEGACY_REF, artistPhotoPath } from '../utils/artistPhotoPath.js';
import { isGroupArtistId } from './artistGroups.js';
import { artistPhotoDimensions } from '../utils/artistPhotoDimensions.js';
import { upgradeKugouSoftheadUrl } from '../../../shared/kugouArtwork.js';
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
  const url = artistPhotoPath(artist.id, state.photo?.ref, state.revision);
  if (!url) return null;
  const { ref, albumRef, remoteRef, type, ...details } = state.photo;
  return { ...details, id: ref, url, artistName: artist.name, isRealArtist: details.source !== 'local_album' };
}

function resultFor(artist, state) {
  const photo = publicPhoto(artist, state);
  return { revision: state.revision, photos: photo ? [photo] : [], mode: photo ? state.mode ?? 'manual' : null };
}

async function artistEntity(db, id) {
  if (!ARTIST_PHOTO_ARTIST_ID.test(id || '')) return null;
  if (isGroupArtistId(id)) {
    const row = await db.prepare('SELECT id, name, metadata_json FROM artist_groups WHERE id = ?').bind(id).first();
    if (!row) return null;
    const kugouMember = await db.prepare(`SELECT a.source_id FROM artist_group_members m
      JOIN artists a ON a.id = m.artist_id WHERE m.group_id = ? AND a.source = 'kugou'
      ORDER BY m.position, a.id LIMIT 1`).bind(id).first().catch(() => null);
    return { ...row, source: 'group', cover_ref: null, kugouArtistId: kugouMember?.source_id || null };
  }
  const row = await db.prepare('SELECT id, name, source, source_id, cover_ref, metadata_json FROM artists WHERE id = ?').bind(id).first();
  if (!row) return null;
  const rawKugouId = row.source === 'kugou' ? row.source_id : /^art_kugou_(\d+)$/u.exec(row.id)?.[1];
  return { ...row, kugouArtistId: /^\d+$/u.test(String(rawKugouId || '')) ? String(rawKugouId) : null };
}

async function artistById(db, id) {
  const artist = await artistEntity(db, id);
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
  return ref === ARTIST_PHOTO_FIXED_REF
    ? `${prefix}/artist-photos/${artistId}`
    : `${prefix}/artist-photos/${artistId}/${ref}`;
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
    const key = mediaKey(context, artist.id, ref);
    const after = { revision: current.revision + 1, mode, photo: { ref, type: image.type, ...photo, ...image.dimensions }, retryAfter: 0 };
    await bucket.put(key, image.bytes, { httpMetadata: { contentType: image.type } });
    if (!await publishState(context, artist, current, after)) throw stale();
    if (ARTIST_PHOTO_LEGACY_REF.test(current.photo?.ref || '')) {
      await bucket.delete(mediaKey(context, artist.id, current.photo.ref)).catch(() => {});
    }
    return { state: after, published: true };
  });
}

export async function deleteStoredArtistPhoto(context, artistId, legacyRef) {
  if (!isGroupArtistId(artistId) || !context.env?.MEDIA_BUCKET?.delete) return;
  try { await context.env.MEDIA_BUCKET.delete(mediaKey(context, artistId, ARTIST_PHOTO_FIXED_REF)); } catch { /* best-effort cleanup */ }
  if (ARTIST_PHOTO_LEGACY_REF.test(legacyRef || '')) {
    try { await context.env.MEDIA_BUCKET.delete(mediaKey(context, artistId, legacyRef)); } catch { /* best-effort cleanup */ }
  }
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
  const kugouHint = artist.kugouArtistId || metadata.kugouArtistId || null;
  const recordings = auto
    ? context.db.prepare(`SELECT title, album_display FROM tracks WHERE artist_id = ?
      AND availability = 'available' AND source = 'local' ORDER BY title COLLATE NOCASE, id LIMIT 40`)
      .bind(artist.id).all().then(({ results = [] }) => results).catch(() => [])
    : Promise.resolve([]);
  const outbound = fetcher(context);
  const outcomes = await Promise.allSettled([
    artist.source === 'local' ? localAlbumCandidates(context, artist.id) : Promise.resolve([]),
    recordings.then(rows => {
      if (auto && !rows.length && !metadata.wikidataId) return [];
      return findCommonsArtistPhotos(outbound, query, {
        signal: commonsSignal, auto, exactEntityId: auto ? metadata.wikidataId : undefined, onPartialFailure,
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
  if (!ARTIST_PHOTO_ARTIST_ID.test(id || '')) return null;
  const artist = await artistEntity(context.db, id);
  if (!artist || artist.source === 'group' || artist.source !== 'local') return null;
  return publicPhoto(artist, await lookupPhoto(context, artist, signal));
}

const KUGOU_PORTRAIT_CACHE_TTL = 30 * 60 * 1000;
const KUGOU_PORTRAIT_NEGATIVE_TTL = 5 * 60 * 1000;
const kugouPortraitCache = new Map();
const kugouPortraitInFlight = new Map();

function cachedKugouPortraits(key) {
  const entry = kugouPortraitCache.get(key);
  if (!entry) return { hit: false, value: null };
  const ttl = entry.negative ? KUGOU_PORTRAIT_NEGATIVE_TTL : KUGOU_PORTRAIT_CACHE_TTL;
  if (Date.now() - entry.at > ttl) { kugouPortraitCache.delete(key); return { hit: false, value: null }; }
  return { hit: true, value: entry.value };
}

async function findExternalKugouPortraits(context, id, resolved) {
  const cached = cachedKugouPortraits(id);
  if (cached.hit) return cached.value;
  const active = kugouPortraitInFlight.get(id);
  if (active) return active;
  const task = loadExternalKugouPortraits(context, id, resolved)
    .finally(() => { kugouPortraitInFlight.delete(id); });
  kugouPortraitInFlight.set(id, task);
  return task;
}

async function loadExternalKugouPortraits(context, id, resolved) {
  const provider = resolved.provider;
  const signal = AbortSignal.timeout(8000);
  const row = await context.db.prepare('SELECT name, cover_ref, source_id FROM artists WHERE id = ? AND source = ?')
    .bind(id, provider.id).first().catch(() => null);
  let profile = null;
  if (!row?.name) {
    try { profile = await provider.getArtist(context, id, { limit: 1, signal }); } catch { profile = null; }
  }
  const artistName = row?.name || profile?.name || '';
  if (!artistName) return null;
  const kugouAuthorId = String(row?.source_id || resolved.sourceId || profile?.sourceId || /^art_kugou_(\d+)$/u.exec(id)?.[1] || '');
  const found = await findKugouArtistPhotos(fetcher(context), artistName, {
    exactArtistId: /^[1-9][0-9]{0,9}$/u.test(kugouAuthorId) ? kugouAuthorId : undefined,
    signal,
  });
  // 16:9 高清横屏写真优先，走既有酷狗图片代理避免跨域与防盗链问题。
  const photos = rankPhotos(found).map(photo => ({
    id, url: `/media/covers/kugou?url=${encodeURIComponent(photo.url)}`,
    artistName, source: 'kugou', isRealArtist: true, width: photo.width, height: photo.height,
  }));
  // 无官方横屏写真的歌手，酷狗方头像 softhead 支持 800 原图档位，替换默认 400 减少放大糊感。
  const rawAvatar = formatCoverUrl(row?.cover_ref) || profile?.coverUrl || '';
  const rawFallback = upgradeKugouSoftheadUrl(rawAvatar, 800);
  const fallbackUrl = rawFallback.startsWith('http') ? `/media/covers/kugou?url=${encodeURIComponent(rawFallback)}` : rawFallback;
  const value = { artistName, photos, fallbackUrl };
  if (kugouPortraitCache.size >= 200) kugouPortraitCache.delete(kugouPortraitCache.keys().next().value);
  kugouPortraitCache.set(id, { at: Date.now(), value, negative: !photos.length });
  return value;
}

function photoResponse(artistName, photos) {
  return { artist: artistName || '', artistNames: artistName ? [artistName] : [],
    primary: photos[0]?.url || '', photos,
    meta: { artistsCount: artistName ? 1 : 0, totalPhotos: photos.length } };
}

async function readEntityFallbackPhoto(context, entity) {
  if (entity.source === 'group') {
    const row = await context.db.prepare(`SELECT a.cover_ref FROM artist_group_members m
      JOIN artists a ON a.id = m.artist_id WHERE m.group_id = ? AND a.cover_ref IS NOT NULL
      ORDER BY m.position, a.id LIMIT 1`).bind(entity.id).first().catch(() => null);
    const url = formatCoverUrl(row?.cover_ref) || '';
    return url ? [{ id: entity.id, url, artistName: entity.name, source: 'group', isRealArtist: true, temporary: true }] : [];
  }
  const raw = formatCoverUrl(entity.cover_ref) || '';
  const url = entity.source === 'kugou' ? upgradeKugouSoftheadUrl(raw, 800) : raw;
  return url ? [{ id: entity.id, url, artistName: entity.name, source: entity.source, isRealArtist: true, temporary: true }] : [];
}

export async function readArtistPhotos(context, query) {
  const name = query.get('name');
  const id = query.get('id');
  if (query.size !== 1 || (!id && !safeName(name))) throw invalid();

  if (id) {
    const entity = await artistEntity(context.db, id);
    if (entity) {
      // 已入库实体（本地歌手、已注册外源歌手、合并组）：R2 固定写真优先，首次无图才自动落盘。
      const state = stateFor(entity);
      const stored = publicPhoto(entity, state);
      if (stored) return photoResponse(entity.name, [stored]);
      if (context.env?.MEDIA_BUCKET?.put) {
        try {
          const acquired = await lookupPhoto(context, entity, AbortSignal.timeout(9_500));
          const nextPhoto = publicPhoto(entity, acquired);
          if (nextPhoto) return photoResponse(entity.name, [nextPhoto]);
        } catch { /* fall through to temporary source cover */ }
      }
      return photoResponse(entity.name, await readEntityFallbackPhoto(context, entity));
    }

    // 未入库临时歌手：现场挂削加载，不写 R2、不落库。
    const resolved = resolveRegistry(context).resolveById(id, 'artist');
    if (resolved?.provider?.isExternal) {
      const sourceId = resolved.provider.id;
      if (sourceId === 'kugou') {
        let hd = null;
        try { hd = await findExternalKugouPortraits(context, id, resolved); }
        catch { /* 高清写真查询失败时回落到歌手头像，不影响页面可用性。 */ }
        if (hd?.photos?.length) return photoResponse(hd.artistName, hd.photos);
        if (hd?.artistName) {
          const url = hd.fallbackUrl || '';
          const photos = url ? [{ id, url, artistName: hd.artistName, source: sourceId, isRealArtist: true, temporary: true }] : [];
          return photoResponse(hd.artistName, photos);
        }
      }
      const row = await context.db.prepare('SELECT name, cover_ref FROM artists WHERE id = ? AND source = ?').bind(id, sourceId).first();
      const url = formatCoverUrl(row?.cover_ref) || '';
      const photos = url ? [{ id, url, artistName: row.name, source: sourceId, isRealArtist: true }] : [];
      return photoResponse(row?.name || '', photos);
    }
    return photoResponse('', []);
  }

  const exact = await exactArtistByName(context.db, name);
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

export async function serveArtistPhoto(context, request, id, ref) {
  const artist = await artistEntity(context.db, id);
  if (!artist) throw missing();
  const stored = stateFor(artist).photo;
  if (!stored) throw missing();
  if (ref) {
    if (!ARTIST_PHOTO_LEGACY_REF.test(ref) || stored.ref !== ref) throw missing();
  } else if (stored.ref !== ARTIST_PHOTO_FIXED_REF) {
    throw missing();
  }
  const key = mediaKey(context, id, ref || ARTIST_PHOTO_FIXED_REF);
  const bucket = context.env.MEDIA_BUCKET;
  if (!bucket?.get) throw error('MEDIA_STORAGE_UNAVAILABLE', 503, 'Media storage unavailable');
  const object = request.method === 'HEAD' ? await bucket.head(key) : await bucket.get(key);
  if (!object) throw missing();
  const type = ref
    ? Object.keys(mimeExtensions).find(mime => mimeExtensions[mime] === ref.split('.').at(-1))
    : object.httpMetadata?.contentType || stored.type || 'image/jpeg';
  const headers = {
    'Content-Type': type, 'Content-Length': String(object.size), 'Cache-Control': 'private, max-age=86400, immutable',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  };
  if (object.httpEtag) headers.ETag = object.httpEtag;
  if (object.httpEtag && request.headers.get('If-None-Match') === object.httpEtag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(request.method === 'HEAD' ? null : object.body, { headers });
}
