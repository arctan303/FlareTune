import { buildTrackSearchFields } from '../sources/normalize.js';
import { youtubeSourceProvider } from '../sources/youtube/index.js';
import { isValidSongLanguage } from '../utils/songLanguage.js';
import { InstanceRequestError } from './freshAuth.js';
import { storeCatalogArtwork } from './freshCatalogArtwork.js';
import { artworkFetcherForSource, defaultSourceRegistry, hasInjectedExternalSource, resolveRegistry } from './sourceContext.js';
import { createRequestSingleFlight } from '../utils/sharedRequestTask.js';

const maxColdTracks = 6;
const noPlan = Object.freeze({ trackIds: null, snapshots: null, proofs: null, albums: [], artworkJobs: [] });
const coldTrackFlights = new WeakMap();
const currentSource = `EXISTS (SELECT 1 FROM extensions e WHERE e.id = ? AND e.kind = 'source'
  AND e.enabled = 1 AND e.status = 'ready' AND e.epoch = ?)`;
const sourceGuard = `EXISTS (SELECT 1 FROM extensions e WHERE e.id = ? AND e.kind = 'source'
  AND e.enabled = 1 AND e.status = 'ready' AND e.epoch = ?)`;

export const isColdSourceId = (id, registryOrContext = null) =>
  resolveRegistry(registryOrContext).isColdExternalTrackId(id);

const notFound = () => new InstanceRequestError('TRACK_NOT_FOUND', 404, 'Track not found');
const unavailable = () => new InstanceRequestError('SOURCE_UNAVAILABLE', 503, 'Track source is unavailable');
const text = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

function parseProviderId(provider, value, kind) {
  if (typeof value !== 'string' || !value) return null;
  if (typeof provider.parseId === 'function') {
    const parsed = provider.parseId(value, kind);
    return typeof parsed === 'string' && parsed.length > 0 ? parsed : null;
  }
  const short = kind === 'artist' ? 'art' : kind === 'album' ? 'alb' : 'trk';
  const prefix = provider.idPrefixes?.[kind] ?? `${short}_${provider.id}_`;
  if (!value.startsWith(prefix)) return null;
  const sourceId = value.slice(prefix.length);
  return sourceId.length > 0 ? sourceId : null;
}

function artistPayload(provider, id, name) {
  const sourceId = parseProviderId(provider, id, 'artist');
  const clean = text(name, 500);
  if (!sourceId || !clean) return null;
  const fields = buildTrackSearchFields({ title: clean });
  return {
    id, sourceId, name: clean, normalized: fields.title_norm,
    romanized: fields.romanized_norm, grams: fields.search_grams,
  };
}

function verifiedCredits(track, fallback, provider) {
  const entries = track.artists?.length ? track.artists : [{ id: track.artistId, name: fallback }];
  const seen = new Set();
  const result = [];
  for (const item of entries.slice(0, 32)) {
    const name = text(item?.name, 500);
    const id = item?.id;
    if (!name || typeof id !== 'string' || seen.has(id)) continue;
    const sourceId = parseProviderId(provider, id, 'artist');
    if (!sourceId) continue;
    if (item.sourceId && item.sourceId !== sourceId) continue;
    const fields = buildTrackSearchFields({ title: name });
    seen.add(id);
    result.push({ id, sourceId, name, normalized: fields.title_norm, romanized: fields.romanized_norm, grams: fields.search_grams });
  }
  return result.length ? result : undefined;
}

export function toSnapshot(track, id, sourceId, epoch, provider = null) {
  const activeProvider = provider
    ?? (track?.source && defaultSourceRegistry.get(track.source))
    ?? youtubeSourceProvider;
  const title = text(track?.title, 1024);
  if (!title || track.id !== id || track.source !== activeProvider.id || track.sourceId !== sourceId
    || track.mediaType !== 'audio' || track.availability?.status !== 'available') return null;
  const artist = text(track.artist, 1024);
  const album = text(track.album, 1024);
  const coverRef = text(track.coverUrl, 4096);
  const duration = Number.isFinite(track.duration) && track.duration >= 0 ? track.duration : null;
  const albumSourceId = parseProviderId(activeProvider, track.albumId, 'album');
  const albumPrefix = activeProvider.idPrefixes?.album ?? `alb_${activeProvider.id}_`;
  const providerAlbumId = albumSourceId ? albumPrefix + albumSourceId : undefined;
  const providerArtists = verifiedCredits(track, artist, activeProvider);
  const known = new Set(providerArtists?.map(a => a.id));
  const providerArtistLine = providerArtists && track.artists?.some(a => !known.has(a.id))
    ? track.artists.slice(0, 32).map(a => ({ id: known.has(a.id) ? a.id : null,
      name: text(a.name, 500), source: activeProvider.id })).filter(a => a.name) : undefined;
  const coverPrefix = activeProvider.coverProxyPrefix ? activeProvider.coverProxyPrefix + '?' : null;
  return {
    id, source: activeProvider.id, sourceId, epoch, title, artist, album, duration,
    recordingVersion: text(track.recordingVersion, 256),
    coverRef: coverPrefix && coverRef.startsWith(coverPrefix) ? coverRef : null,
    metadata: {
      providerAlbumId,
      providerArtists,
      providerArtistLine,
      languageSource: isValidSongLanguage(track.language) ? 'provider' : undefined,
      ...(track.hashes && typeof track.hashes === 'object' ? { kugouHashes: track.hashes } : {}),
    },
    language: isValidSongLanguage(track.language) ? track.language : null,
    search: buildTrackSearchFields({ title, artist, album }),
  };
}

async function assertProviderReady(provider, sourceContext) {
  try {
    if (typeof provider.assertReadyForRegistration === 'function') {
      return await provider.assertReadyForRegistration(sourceContext);
    }
    const state = await provider.getStatus(sourceContext);
    if (!state?.enabled || state.status === 'disabled') {
      throw new InstanceRequestError('SOURCE_DISABLED', 503, 'The external track source is unavailable');
    }
    if (state.status === 'auth_expired') {
      throw new InstanceRequestError('SOURCE_AUTH_EXPIRED', 503, 'The external track source is unavailable');
    }
    if (state.status !== 'ready' || !state.epoch || state.connected === false) throw unavailable();
    return state;
  } catch (error) {
    if (error instanceof InstanceRequestError) throw error;
    if (error?.code === 'SOURCE_DISABLED') {
      throw new InstanceRequestError('SOURCE_DISABLED', 503, 'The external track source is unavailable');
    }
    if (error?.code === 'SOURCE_AUTH_EXPIRED') {
      throw new InstanceRequestError('SOURCE_AUTH_EXPIRED', 503, 'The external track source is unavailable');
    }
    throw unavailable();
  }
}

function normalizeRelease(provider, albumId, albumSourceId, release) {
  if (!release || release.id !== albumId || release.source !== provider.id) return null;
  const releaseSourceId = release.sourceId ?? parseProviderId(provider, release.id, 'album');
  if (releaseSourceId !== albumSourceId) return null;
  const title = text(release.title, 1024);
  if (!title) return null;
  const artist = text(release.artist, 1024);
  const year = Number.isInteger(release.year) && release.year >= 1000 && release.year <= 9999 ? release.year : null;
  const coverUrl = typeof release.coverUrl === 'string' && release.coverUrl.length <= 4096 ? release.coverUrl : null;
  const albumArtist = release.artistId ? artistPayload(provider, release.artistId, artist || title) : null;
  return {
    id: albumId, source: provider.id, sourceId: albumSourceId, title, artist,
    artistId: albumArtist?.id ?? null, artistRecord: albumArtist, year, coverUrl,
    search: buildTrackSearchFields({ title }),
  };
}

// Resolve a single verified external track without writing D1. Used by the
// independent lyric pipeline and by admission preparation.
export async function resolveVerifiedExternalTrack(context, trackId, { signal = context.signal, includeAlbum = false } = {}) {
  if (!hasInjectedExternalSource(context)) return null;
  const registry = resolveRegistry(context);
  const match = registry.resolveById(trackId, 'track');
  if (!match?.provider?.isExternal) return null;
  const provider = match.provider;
  let state;
  try { state = await assertProviderReady(provider, context); }
  catch (error) {
    if (error instanceof InstanceRequestError && ['SOURCE_DISABLED', 'SOURCE_AUTH_EXPIRED'].includes(error.code)) throw error;
    throw unavailable();
  }
  try {
    if (typeof provider.verifyTrackForRegistration === 'function') {
      await provider.verifyTrackForRegistration(context, match.sourceId, signal);
    }
    const track = await provider.getTrack(context, trackId, { signal, creditEvidence: true });
    const snapshot = toSnapshot(track, trackId, match.sourceId, state.epoch, provider);
    if (!snapshot) throw notFound();
    if (!includeAlbum) return { snapshot, epoch: state.epoch, provider };
    const albumId = snapshot.metadata.providerAlbumId;
    const albumSourceId = albumId ? parseProviderId(provider, albumId, 'album') : null;
    const release = albumId && albumSourceId && typeof provider.getAlbum === 'function'
      ? await provider.getAlbum(context, albumId, { signal }) : null;
    return { snapshot, album: albumSourceId ? normalizeRelease(provider, albumId, albumSourceId, release) : null,
      epoch: state.epoch, provider };
  } catch (error) {
    if (error instanceof InstanceRequestError) throw error;
    if (error?.status === 404) throw notFound();
    throw unavailable();
  }
}

// Cold lyric reads from concurrent requests share one source verification and
// metadata lookup per database. A cancelled reader only drops its own wait.
export function resolveColdLyricTrack(context, trackId, { signal = context.signal } = {}) {
  if (!hasInjectedExternalSource(context)) return Promise.resolve(null);
  let flight = coldTrackFlights.get(context.db);
  if (!flight) {
    flight = createRequestSingleFlight();
    coldTrackFlights.set(context.db, flight);
  }
  return flight(trackId, ({ signal: sharedSignal }) =>
    resolveVerifiedExternalTrack({ ...context, signal: sharedSignal }, trackId),
  { signal, executionContext: context.executionContext });
}

export async function prepareTrackAdmission(context, ids, { requireAll = false, includeAlbums = true } = {}) {
  if (!hasInjectedExternalSource(context)) return { ...noPlan, alreadyAdmitted: [], entries: [] };
  const registry = resolveRegistry(context);
  const uniqueIds = [...new Set(ids)];
  const entries = [];
  for (const id of uniqueIds) {
    const match = registry.resolveById(id, 'track');
    if (match?.provider?.isExternal) entries.push({ id, provider: match.provider, sourceId: match.sourceId });
  }
  if (!entries.length) return { ...noPlan, alreadyAdmitted: [], entries: [] };
  const { db } = context;
  const { results: rows = [] } = await db.prepare(`SELECT id, cataloged_at, source_verified_at, availability
    FROM tracks WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(entries.map(entry => entry.id))).all();
  const existingTracks = new Map(rows.map(row => [row.id, row]));
  const alreadyAdmitted = [];
  const missing = [];
  for (const entry of entries) {
    const row = existingTracks.get(entry.id);
    if (row && row.cataloged_at != null && row.source_verified_at != null && row.availability !== 'deleted') {
      alreadyAdmitted.push(entry.id);
    } else missing.push(entry);
  }
  if (!missing.length) return { ...noPlan, alreadyAdmitted, entries };
  if (requireAll && missing.length > maxColdTracks) {
    throw new InstanceRequestError('EXTERNAL_TRACK_BATCH_LIMIT', 422, `Save at most ${maxColdTracks} new external tracks at a time`);
  }
  const batch = missing.slice(0, maxColdTracks);
  const grouped = new Map();
  for (const entry of batch) {
    const list = grouped.get(entry.provider.id) ?? [];
    list.push(entry);
    grouped.set(entry.provider.id, list);
  }
  const deadline = AbortSignal.timeout(8000);
  const signal = context.signal ? AbortSignal.any([context.signal, deadline]) : deadline;
  const epochs = {};
  const snapshots = [];
  for (const [providerId, group] of grouped) {
    const provider = group[0].provider;
    let state;
    try { state = await assertProviderReady(provider, context); }
    catch (error) {
      if (!requireAll) continue;
      if (error?.code && ['SOURCE_DISABLED', 'SOURCE_AUTH_EXPIRED'].includes(error.code)) {
        throw new InstanceRequestError(error.code, 503, 'The external track source is unavailable');
      }
      throw unavailable();
    }
    epochs[providerId] = state.epoch;
    const lookups = await Promise.allSettled(group.map(async ({ id, sourceId }) => {
      if (typeof provider.verifyTrackForRegistration === 'function') {
        await provider.verifyTrackForRegistration(context, sourceId, signal);
      }
      const track = await provider.getTrack(context, id, { signal, creditEvidence: true });
      return toSnapshot(track, id, sourceId, state.epoch, provider);
    }));
    let failed = null;
    let foundInGroup = 0;
    for (const result of lookups) {
      if (result.status === 'fulfilled' && result.value) { snapshots.push(result.value); foundInGroup++; }
      else failed ??= result.status === 'rejected' ? result.reason : null;
    }
    if (requireAll && foundInGroup !== group.length) {
      if (failed && failed.status !== 404) throw unavailable();
      throw notFound();
    }
  }
  if (requireAll && snapshots.length !== missing.length) throw notFound();

  const albumMap = new Map();
  if (includeAlbums) {
    const albumIds = [...new Set(snapshots.map(snapshot => snapshot.metadata.providerAlbumId).filter(Boolean))];
    const existingAlbums = new Map();
    if (albumIds.length) {
      const { results: albumRows = [] } = await db.prepare(`SELECT id, source, source_id, title, cover_ref, artist_display, artist_id, year
        FROM albums WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(albumIds)).all();
      for (const row of albumRows) existingAlbums.set(row.id, row);
    }
    for (const snapshot of snapshots) {
      const albumId = snapshot.metadata.providerAlbumId;
      if (!albumId || albumMap.has(albumId)) continue;
      const provider = registry.get(snapshot.source);
      const albumSourceId = provider ? parseProviderId(provider, albumId, 'album') : null;
      if (!provider || !albumSourceId) continue;
      const existing = existingAlbums.get(albumId);
      let info = null;
      const existingInfo = () => ({
        id: albumId, source: provider.id, sourceId: albumSourceId, title: existing.title,
        artist: existing.artist_display ?? '', artistId: existing.artist_id ?? null,
        artistRecord: null, year: existing.year ?? null, coverUrl: null,
        search: buildTrackSearchFields({ title: existing.title }), existingCover: existing.cover_ref ?? null,
      });
      if (existing && existing.source === provider.id && existing.source_id === albumSourceId && existing.cover_ref) {
        info = existingInfo();
      } else if (typeof provider.getAlbum === 'function') {
        try {
          const release = await provider.getAlbum(context, albumId, { signal });
          const normalized = normalizeRelease(provider, albumId, albumSourceId, release);
          if (normalized) info = { ...normalized, existingCover: existing?.cover_ref ?? null };
        } catch { /* Album metadata is optional; keep verified track metadata. */ }
        if (!info && existing && existing.source === provider.id && existing.source_id === albumSourceId) info = existingInfo();
      } else if (snapshot.album) {
        const primary = snapshot.metadata.providerArtists?.[0] ?? null;
        info = {
          id: albumId, source: provider.id, sourceId: albumSourceId, title: snapshot.album,
          artist: snapshot.artist, artistId: primary?.id ?? null, artistRecord: null, year: null,
          coverUrl: null, search: buildTrackSearchFields({ title: snapshot.album }),
          existingCover: existing?.cover_ref ?? null,
        };
      }
      if (info) {
        info.epoch = snapshot.epoch;
        albumMap.set(albumId, info);
      }
    }
  }

  const preparedSnapshots = snapshots.map(snapshot => {
    const album = snapshot.metadata.providerAlbumId ? albumMap.get(snapshot.metadata.providerAlbumId) : null;
    const artists = [...(snapshot.metadata.providerArtists ?? [])];
    if (album?.artistRecord && !artists.some(artist => artist.id === album.artistRecord.id)) {
      artists.push(album.artistRecord);
    }
    return {
      ...snapshot,
      artists,
      primaryArtistId: snapshot.metadata.providerArtists?.[0]?.id ?? null,
      albumId: album?.id ?? null,
      albumDisplay: snapshot.album || album?.title || '',
      contributors: (snapshot.metadata.providerArtists ?? []).slice(1).map((artist, index) => ({
        position: index + 1, id: artist.id, sourceId: artist.sourceId,
      })),
      hasTrustedArtists: Boolean(snapshot.metadata.providerArtists?.length),
      coverRef: album?.existingCover ?? snapshot.coverRef,
    };
  });
  const albums = [...albumMap.values()];
  const trackIdsByAlbum = new Map();
  for (const snapshot of preparedSnapshots) {
    if (!snapshot.albumId) continue;
    const list = trackIdsByAlbum.get(snapshot.albumId) ?? [];
    list.push(snapshot.id);
    trackIdsByAlbum.set(snapshot.albumId, list);
  }
  const artworkJobs = albums
    .filter(album => album.coverUrl && !album.existingCover)
    .map(album => ({
      albumId: album.id, source: album.source, sourceId: album.sourceId, epoch: album.epoch,
      coverUrl: album.coverUrl, trackIds: trackIdsByAlbum.get(album.id) ?? [],
    }));
  const proofs = preparedSnapshots.map(snapshot => ({ id: snapshot.id, source: snapshot.source, epoch: snapshot.epoch }));
  return {
    trackIds: JSON.stringify(entries.map(entry => entry.id)),
    proofs: JSON.stringify(proofs),
    snapshots: preparedSnapshots,
    albums,
    artworkJobs,
    epochs,
    alreadyAdmitted,
    entries,
  };
}

export function admissionStatements(db, plan, time, operation = null) {
  if (!plan?.snapshots?.length) return [];
  const statements = [];
  const opSql = operation ? ` AND ${operation.predicate}` : '';
  const opBindings = operation?.bindings ?? [];
  const guard = (source, epoch) => [source, epoch, ...opBindings];
  for (const snapshot of plan.snapshots) {
    if (!snapshot.artists.length) continue;
    statements.push(db.prepare(`INSERT INTO artists
      (id, source, source_id, name, name_norm, romanized_norm, search_grams, created_at, updated_at)
      SELECT json_extract(value, '$.id'), ?, json_extract(value, '$.sourceId'), json_extract(value, '$.name'),
        json_extract(value, '$.normalized'), json_extract(value, '$.romanized'), json_extract(value, '$.grams'), ?, ?
      FROM json_each(?) WHERE ${sourceGuard}${opSql}
      ON CONFLICT DO NOTHING`)
      .bind(snapshot.source, time, time, JSON.stringify(snapshot.artists), ...guard(snapshot.source, snapshot.epoch)));
  }
  for (const album of plan.albums ?? []) {
    statements.push(db.prepare(`INSERT INTO albums
      (id, source, source_id, title, title_norm, romanized_norm, search_grams, artist_display, artist_id, year, cover_ref,
        metadata_json, created_at, updated_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '{}', ?, ?
      WHERE ${sourceGuard}${opSql}
        AND NOT EXISTS (SELECT 1 FROM albums WHERE source = ? AND source_id = ? AND id <> ?)
      ON CONFLICT(id) DO UPDATE SET
        artist_display = CASE WHEN albums.artist_display = '' THEN excluded.artist_display ELSE albums.artist_display END,
        artist_id = COALESCE(albums.artist_id, excluded.artist_id),
        year = COALESCE(albums.year, excluded.year),
        title_norm = CASE WHEN albums.title_norm = '' THEN excluded.title_norm ELSE albums.title_norm END,
        romanized_norm = CASE WHEN albums.romanized_norm = '' THEN excluded.romanized_norm ELSE albums.romanized_norm END,
        search_grams = CASE WHEN albums.search_grams = '' THEN excluded.search_grams ELSE albums.search_grams END,
        updated_at = CASE WHEN albums.artist_display = '' OR albums.artist_id IS NULL OR albums.year IS NULL
          OR albums.title_norm = '' THEN excluded.updated_at ELSE albums.updated_at END
      WHERE albums.source = excluded.source AND albums.source_id = excluded.source_id`)
      .bind(album.id, album.source, album.sourceId, album.title, album.search.title_norm, album.search.romanized_norm,
        album.search.search_grams, album.artist, album.artistId, album.year, time, time,
        ...guard(album.source, album.epoch), album.source, album.sourceId, album.id));
  }
  for (const snapshot of plan.snapshots) {
    statements.push(db.prepare(`INSERT INTO tracks
      (id, source, source_id, recording_version, title, artist_display, album_display,
        duration_sec, language, media_ref, cover_ref, metadata_json, capabilities_json,
        title_norm, artist_norm, album_norm, romanized_norm, search_grams,
        artist_id, album_id, source_verified_at, cataloged_at, created_at, updated_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, '{"stream":true,"seek":true,"cacheable":false,"offline":false}',
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE ${sourceGuard}${opSql}
      ON CONFLICT(id) DO UPDATE SET
        recording_version = COALESCE(NULLIF(excluded.recording_version, ''), tracks.recording_version),
        title = excluded.title, artist_display = excluded.artist_display, album_display = excluded.album_display,
        duration_sec = COALESCE(excluded.duration_sec, tracks.duration_sec),
        language = COALESCE(tracks.language, excluded.language),
        cover_ref = COALESCE(tracks.cover_ref, excluded.cover_ref),
        metadata_json = json_patch(tracks.metadata_json, excluded.metadata_json),
        title_norm = excluded.title_norm, artist_norm = excluded.artist_norm, album_norm = excluded.album_norm,
        romanized_norm = excluded.romanized_norm, search_grams = excluded.search_grams,
        artist_id = COALESCE(excluded.artist_id, tracks.artist_id),
        album_id = COALESCE(excluded.album_id, tracks.album_id),
        availability = 'available',
        source_verified_at = excluded.source_verified_at,
        cataloged_at = COALESCE(tracks.cataloged_at, excluded.cataloged_at),
        updated_at = excluded.updated_at
      WHERE tracks.source = excluded.source AND tracks.source_id = excluded.source_id`)
      .bind(snapshot.id, snapshot.source, snapshot.sourceId, snapshot.recordingVersion, snapshot.title,
        snapshot.artist, snapshot.albumDisplay, snapshot.duration, snapshot.language, snapshot.coverRef,
        JSON.stringify(snapshot.metadata), snapshot.search.title_norm, snapshot.search.artist_norm,
        snapshot.search.album_norm, snapshot.search.romanized_norm, snapshot.search.search_grams,
        snapshot.primaryArtistId, snapshot.albumId, time, time, time, time,
        ...guard(snapshot.source, snapshot.epoch)));
    if (snapshot.hasTrustedArtists) {
      statements.push(db.prepare(`DELETE FROM track_contributors WHERE track_id = ?
        AND EXISTS (SELECT 1 FROM tracks t WHERE t.id = ? AND t.source = ? AND t.source_id = ?
          AND t.source_verified_at = ? AND t.cataloged_at IS NOT NULL)
        AND ${sourceGuard}${opSql}`)
        .bind(snapshot.id, snapshot.id, snapshot.source, snapshot.sourceId, time,
          ...guard(snapshot.source, snapshot.epoch)));
    }
    if (snapshot.contributors.length) {
      statements.push(db.prepare(`INSERT INTO track_contributors (track_id, position, artist_id)
        SELECT ?, json_extract(value, '$.position'), json_extract(value, '$.id')
        FROM json_each(?)
        WHERE ${sourceGuard}${opSql}
          AND EXISTS (SELECT 1 FROM tracks t WHERE t.id = ? AND t.source = ? AND t.source_id = ?
            AND t.source_verified_at = ? AND t.cataloged_at IS NOT NULL)
          AND EXISTS (SELECT 1 FROM artists a WHERE a.id = json_extract(value, '$.id')
            AND a.source = ? AND a.source_id = json_extract(value, '$.sourceId'))
        ON CONFLICT DO NOTHING`)
        .bind(snapshot.id, JSON.stringify(snapshot.contributors), ...guard(snapshot.source, snapshot.epoch),
          snapshot.id, snapshot.source, snapshot.sourceId, time, snapshot.source));
    }
  }
  return statements;
}

export async function completeAdmissionArtwork(context, plan) {
  const { db } = context;
  for (const job of plan.artworkJobs ?? []) {
    try {
      const { results: activeRows = [] } = await db.prepare(`SELECT 1 AS active FROM extensions
        WHERE id = ? AND kind = 'source' AND enabled = 1 AND status = 'ready' AND epoch = ?`)
        .bind(job.source, job.epoch).all();
      if (!activeRows.length) continue;
      const album = await db.prepare(`SELECT cover_ref FROM albums WHERE id = ? AND source = ? AND source_id = ?`)
        .bind(job.albumId, job.source, job.sourceId).first();
      let coverRef = album?.cover_ref ?? null;
      if (!coverRef) {
        const stored = await storeCatalogArtwork(context, job.coverUrl, {
          fetcher: artworkFetcherForSource(context, job.source), source: job.source,
        });
        if (!stored) continue;
        coverRef = stored;
        await db.prepare(`UPDATE albums SET cover_ref = ?, updated_at = ?
          WHERE id = ? AND source = ? AND source_id = ? AND cover_ref IS NULL AND ${currentSource}`)
          .bind(coverRef, new Date().toISOString(), job.albumId, job.source, job.sourceId, job.source, job.epoch).run();
      }
      if (!coverRef || !job.trackIds.length) continue;
      const proxyLike = `/media/covers/${job.source}?%`;
      await db.prepare(`UPDATE tracks SET cover_ref = ?, updated_at = ?
        WHERE id IN (SELECT value FROM json_each(?)) AND source = ?
          AND cataloged_at IS NOT NULL AND source_verified_at IS NOT NULL AND availability <> 'deleted'
          AND json_type(metadata_json, '$.catalogOriginal.cover') IS NULL
          AND json_type(metadata_json, '$.catalogOriginal.album') IS NULL
          AND (cover_ref IS NULL OR cover_ref LIKE ?) AND ${currentSource}`)
        .bind(coverRef, new Date().toISOString(), JSON.stringify(job.trackIds), job.source, proxyLike,
          job.source, job.epoch).run();
    } catch { /* A temporary artwork failure never rolls back admitted metadata. */ }
  }
}

export async function admitExternalTracks(context, ids, { requireAll = true, operation = null } = {}) {
  const plan = await prepareTrackAdmission(context, ids, { requireAll, includeAlbums: true });
  if (!plan.snapshots?.length) {
    return { trackIds: [...new Set(ids)], admitted: [], alreadyAdmitted: plan.alreadyAdmitted ?? [] };
  }
  const time = new Date().toISOString();
  await context.db.batch(admissionStatements(context.db, plan, time, operation));
  const expected = plan.snapshots.map(snapshot => snapshot.id);
  const { results = [] } = await context.db.prepare(`SELECT id FROM tracks
    WHERE id IN (SELECT value FROM json_each(?)) AND cataloged_at IS NOT NULL AND source_verified_at = ?`)
    .bind(JSON.stringify(expected), time).all();
  if (results.length !== expected.length) {
    await assertRegistrationSourceCurrent(context.db, plan);
    if (operation) throw new InstanceRequestError('UNAUTHORIZED', 401, 'Session is no longer active');
    throw new InstanceRequestError('TRACK_NOT_FOUND', 404, 'Track not found');
  }
  const artwork = completeAdmissionArtwork(context, plan);
  if (context.executionContext?.waitUntil) {
    context.executionContext.waitUntil(artwork.catch(() => {}));
  } else {
    await artwork;
  }
  return {
    trackIds: [...new Set(ids)],
    admitted: plan.snapshots.map(snapshot => snapshot.id),
    alreadyAdmitted: plan.alreadyAdmitted ?? [],
  };
}

export async function assertRegistrationSourceCurrent(db, plan) {
  const epochs = plan?.epochs ?? (plan?.epoch ? { youtube: plan.epoch } : null);
  if (!epochs) return;
  for (const [sourceId, expectedEpoch] of Object.entries(epochs)) {
    const state = await db.prepare("SELECT enabled, status, epoch FROM extensions WHERE id = ? AND kind = 'source'")
      .bind(sourceId).first();
    if (!state?.enabled || state.status === 'disabled') {
      throw new InstanceRequestError('SOURCE_DISABLED', 503, 'The external track source was disabled');
    }
    if (state.status === 'auth_expired') {
      throw new InstanceRequestError('SOURCE_AUTH_EXPIRED', 503, 'The external track source requires authorization');
    }
    if (state.status !== 'ready') throw unavailable();
    if (state.epoch !== expectedEpoch) throw new InstanceRequestError('SOURCE_CHANGED', 409, 'The external track source changed');
  }
}

export function trackReferenceScope(encodedIds, plan = noPlan) {
  const raw = plan?.proofs ?? null;
  const proofs = typeof raw === 'string' ? raw : raw ? JSON.stringify(raw) : null;
  const prospective = proofs ? `AND NOT EXISTS (SELECT 1 FROM json_each(?) p
    WHERE json_extract(p.value, '$.id') = requested.value
      AND EXISTS (SELECT 1 FROM extensions e WHERE e.id = json_extract(p.value, '$.source')
        AND e.kind = 'source' AND e.enabled = 1 AND e.status = 'ready'
        AND e.epoch = json_extract(p.value, '$.epoch')))` : '';
  return {
    predicate: `NOT EXISTS (SELECT 1 FROM json_each(?) requested
      WHERE NOT EXISTS (SELECT 1 FROM tracks t WHERE t.id = requested.value
        AND t.availability <> 'deleted'
        AND (t.source = 'local'
          OR (t.cataloged_at IS NOT NULL AND t.source_verified_at IS NOT NULL))) ${prospective})`,
    bindings: [encodedIds, ...(proofs ? [proofs] : [])],
  };
}
