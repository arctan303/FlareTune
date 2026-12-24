import { consumeSetupVerificationAttempt, issueSetupProof, verifySetupProof } from './setupProof.js';
import { AUTH_REQUEST_HEADER, AUTH_REQUEST_VALUE, isTrustedMutationRequest, readBoundedJson, RequestBodyError } from './httpSecurity.js';
import { sessionCookie, clearSessionCookie, tokenFromCookie } from '../auth/local/sessionCookie.js';
import { verifyCsrfToken } from '../auth/local/crypto.js';
import { consumeAuthAttempt } from '../auth/local/rateLimit.js';
import { offlineDeviceSession } from '../auth/local/offlineDevice.js';
import { handleLocalCatalogMediaRoute } from '../routes/localCatalogMedia.js';
import { streamLocalMedia } from '../sources/local/mediaStream.js';
import { MAX_LYRIC_ARTIFACT_BYTES } from '../services/lyricArtifactStore.js';
import { deferredJsonTaskResponse } from '../services/jsonTaskResponse.js';
import { SourceError, formatUnifiedTrack } from '../sources/registry.js';
import { YouTubeError } from '../sources/youtube/index.js';
import { defaultSourceRegistry, localSourceProvider } from './sourceContext.js';
import { createAccountPlaylist, readAccountPlaylist, readAccountPlaylists, updateAccountPlaylist } from './freshLibrary.js';
import { handleFreshPersonalLibrary } from './freshPersonalLibrary.js';
import { applyTrackLyricCandidate, inspectTrackLyricCandidates, listTrackLyricCandidates, previewTrackLyrics, readLyricWorkspace,
  readTrackLyrics, readTrackLyricsSources, rescrapeTrackLyrics, saveTrackLyrics, translateTrackLyrics } from './freshLyrics.js';
import { createAiProfile, createAiProvider, deleteAiProfile, deleteAiProvider,
  listAiProfiles, listAiProviderModels, listAiProviders, updateAiProfile, updateAiProvider,
  createAiPlan, deleteAiPlan, listAiPlanModels, listAiPlans, updateAiPlan } from './freshAi.js';
import { readLyricSourceSettings, testLyricSourceSettings, writeLyricSourceSettings } from './lyrics/settings.js';
import { handleListeningHistory } from './freshHistory.js';
import { readPlaybackEvents, recordPlaybackEvents } from './freshPlayEvents.js';
import { readArtistCatalog, withLinkedArtistCards } from './freshArtistCatalog.js';
import {
  addArtistGroupMember, createArtistGroup, dissolveArtistGroup, findArtistLinkCandidates,
  removeArtistGroupMember, updateArtistGroup, updateArtistLink, uploadArtistGroupCover,
} from './freshArtistLinks.js';
import { readArtistLinksState } from './artistGroups.js';
import { isD1ReadQuotaError, isTransientD1Error, retryAfterDailyD1Reset } from './freshD1Errors.js';
import { readFreshSyncState } from './freshSyncState.js';
import { deletePlaybackCheckpoint, readPlaybackCheckpoint, readPlaybackCheckpointSummary, writePlaybackCheckpoint } from './freshPlaybackCheckpoint.js';
import { resolveUncachedExternalTracks, unresolvedExternalTrackIds } from './freshTrackResolution.js';
import { searchCatalog } from './catalogSearch.js';
import { projectCatalog } from './catalogProjection.js';
import { readStoredDetail, withAssignedRecordings } from './catalogDetails.js';
import { handleArchiveAdmin } from './catalogArchiveAdmin.js';
import { handleCatalogIdentity } from './catalogIdentityAdmin.js';
import { admitExternalTracks } from './externalTrackRegistration.js';
import { withStoredExternalArtwork } from './freshVisitedArtists.js';
import { acquireVisitedArtistPhoto, chooseAutomaticArtistPhoto, listArtistPhotoCandidates, readArtistPhotos, readArtistPhotoWorkspace,
  resolveArtistPhotoIdentity, selectArtistPhoto, serveArtistPhoto, uploadArtistPhoto } from './freshArtistPhotos.js';
import { handleFreshGoogle, isPublicFreshGoogleRoute } from './freshGoogle.js';
import { handleFreshSubsonic, readFreshSubsonicSettings, writeFreshSubsonicSettings } from './freshSubsonic.js';
import { allowsFreshOrigin, readFreshLyricSettings, readFreshSettings, writeFreshLyricSettings, writeFreshSetting } from './freshSettings.js';
import { handleFreshListeningPreferences, handleFreshProfile, readFreshUiLanguage } from './freshProfile.js';
import { handleFreshAccountAvatar, readFreshAvatarSlot } from './freshAccountAvatar.js';
import {
  authenticatePassword, changeFreshPassword, claimFreshInstance, createFreshAccount, deleteFreshAccount, FRESH_SCHEMA_VERSION,
  InstanceRequestError, listFreshAccounts, readFreshInstance, readFreshSession, resetFreshAccountPassword,
  renewFreshSession, revokeFreshSession, updateFreshAccount,
} from './freshAuth.js';

const mediaFilename = /^[0-9a-f]{16}\.[a-z0-9]+$/u;
const apiResponseHeaders = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
};

function respond(body, status, extraHeaders) {
  return Response.json(body, { status, headers: { ...apiResponseHeaders, ...extraHeaders } });
}

const success = (data, status = 200, headers) => respond({ ok: true, data }, status, headers);
const failure = (error, status, message, headers) => respond({ ok: false, error, message }, status, headers);

function readSourceFilter(url, registry) {
  const raw = url.searchParams.get('source');
  if (raw === null || raw === '' || raw === 'all') return null;
  if (!registry.validSourceIds().includes(raw)) {
    throw new InstanceRequestError('INVALID_REQUEST', 400, 'Invalid source');
  }
  return raw;
}

async function sessionPayload(db, session) {
  if (!session) return { authenticated: false, mustChangePassword: false };
  const [uiLanguage, avatar] = await Promise.all([
    readFreshUiLanguage(db, session.account.accountId),
    session.mode === 'normal' ? readFreshAvatarSlot(db, session.account.accountId) : null,
  ]);
  return {
    authenticated: true,
    mustChangePassword: session.mode === 'must_change_password',
    user: { ...session.account, uiLanguage, avatar, avatarUrl: avatar?.url ?? null },
    csrfToken: session.csrfToken,
  };
}

function catalogBody(body) {
  const audio = /^audio\/([0-9a-f]{16}\.(?:mp3|flac|wav|ogg|m4a|aac|wma))$/u;
  const cover = /^cover\/([0-9a-f]{16}\.(?:jpg|jpeg|png|webp))$/u;
  if (body.mediaRef !== undefined && (typeof body.mediaRef !== 'string' || !audio.test(body.mediaRef))) {
    throw new InstanceRequestError('INVALID_REQUEST', 400, 'Invalid uploaded audio reference');
  }
  if (body.coverRef != null && (typeof body.coverRef !== 'string' || !cover.test(body.coverRef))) {
    throw new InstanceRequestError('INVALID_REQUEST', 400, 'Invalid uploaded cover reference');
  }
  if (body.clientRequestId !== undefined && (typeof body.clientRequestId !== 'string'
    || !/^[a-z0-9_-]{1,128}$/iu.test(body.clientRequestId))) {
    throw new InstanceRequestError('INVALID_REQUEST', 400, 'Invalid upload request ID');
  }
  const { title, artist, album, trackNumber, discNumber, duration, language, mediaRef, coverRef, clientRequestId, trackGainDb, trackPeak,
    artistIds, albumId, albumArtistId, albumArtist, year } = body;
  return { title, artist, album, trackNumber, discNumber, duration, language, mediaRef, coverRef, clientRequestId, trackGainDb, trackPeak,
    artistIds, albumId, albumArtistId, albumArtist, year };
}

async function handleMedia(request, path, context) {
  if (!['GET', 'HEAD'].includes(request.method)) {
    return failure('INVALID_REQUEST', 405, 'Use GET or HEAD', { Allow: 'GET, HEAD' });
  }
  const local = context.registry.get('local') ?? localSourceProvider;
  const id = /^\/media\/tracks\/([A-Za-z0-9_-]+)$/u.exec(path)?.[1];
  if (id) {
    const resolved = context.registry.resolveById(id, 'track');
    if (resolved?.provider?.isExternal) return resolved.provider.streamMedia(context, id, request);
    const row = await local.getTrackRow(context, id);
    if (!row || row.id !== id || row.availability !== 'available') return failure('NOT_FOUND', 404, 'Track not found');
    return local.streamMedia(context, row, request);
  }
  const cover = /^\/media\/covers\/([^/]+)$/u.exec(path)?.[1];
  const artistPhoto = /^\/media\/artist-photos\/([A-Za-z0-9_-]+)(?:\/([A-Za-z0-9.-]+))?$/u.exec(path);
  if (artistPhoto) return serveArtistPhoto(context, request, artistPhoto[1], artistPhoto[2] || null);
  const coverProvider = cover ? context.registry.get(cover) : null;
  if (coverProvider?.isExternal && typeof coverProvider.proxyCoverImage === 'function') {
    return coverProvider.proxyCoverImage(context, request);
  }
  if (cover && mediaFilename.test(cover)) {
    return streamLocalMedia(context, { media_ref: `cover/${cover}` }, request);
  }
  return failure('NOT_FOUND', 404, 'Media not found');
}

async function handleCatalog(request, url, context) {
  const path = url.pathname;
  const { registry } = context;
  const local = registry.get('local') ?? localSourceProvider;
  const catalog = async (data, options) =>
    success(await projectCatalog(context.db, await withStoredExternalArtwork(context.db, data), options));
  const limit = url.searchParams.get('limit');
  const cursor = url.searchParams.get('cursor');
  const language = url.searchParams.get('language');
  const options = { limit, cursor, signal: request.signal };
  if (path === '/api/tracks/search' && request.method === 'GET') {
    const type = url.searchParams.get('type') || 'all';
    if (!['all', 'tracks', 'artists', 'albums'].includes(type)) {
      return failure('INVALID_REQUEST', 400, 'Invalid search type');
    }
    const query = url.searchParams.get('q') ?? '';
    if (query.length > 250 || (cursor?.length ?? 0) > 8192) return failure('INVALID_REQUEST', 400, 'Invalid search parameters');
    const { data, links, groups, cards } = await searchCatalog(context, registry, {
      ...options, query, type, source: url.searchParams.get('source'), language,
    });
    return catalog(data, { links, groups, cards });
  }
  if (request.method === 'GET' && path === '/api/tracks') {
    if (url.searchParams.get('counts') === 'language') {
      const includeUntagged = ['1', 'true'].includes(url.searchParams.get('includeUntagged')?.trim().toLowerCase());
      const { results } = await context.db.prepare(`SELECT NULLIF(TRIM(language), '') AS track_language, count(*) AS size FROM tracks
        WHERE availability = 'available' AND (source = 'local' OR (cataloged_at IS NOT NULL AND source_verified_at IS NOT NULL))
        GROUP BY track_language`).all();
      return success(Object.fromEntries(results.flatMap(row => row.track_language
        ? [[row.track_language, row.size]] : includeUntagged ? [['untagged', row.size]] : [])));
    }
    const result = await local.listTracks(context, { ...options, language, source: readSourceFilter(url, registry),
      sort: url.searchParams.get('sort'), includeExternal: true });
    const externalSources = [...new Set(result.tracks.filter(track => track.source !== 'local').map(track => track.source))];
    if (externalSources.length) {
      const unavailable = await registry.resolveUnavailableStates(context, externalSources);
      if (unavailable.size) {
        result.tracks = result.tracks.map(track => unavailable.has(track.source) && track.availability.status === 'available'
          ? { ...track, availability: unavailable.get(track.source) } : track);
      }
    }
    return catalog(result);
  }
  if (request.method === 'GET' && path === '/api/tracks/random') {
    const excludeIds = (url.searchParams.get('exclude') ?? '').split(',').slice(0, 100);
    const tracks = await local.sampleRandom(context, { limit, excludeIds,
      externalSources: await registry.readyExternalSources(context) });
    return catalog({ tracks });
  }
  if (request.method === 'GET' && path === '/api/artists') {
    const source = readSourceFilter(url, registry);
    const list = await local.listArtists(context, { ...options, language, source, includeExternal: true });
    return catalog(await withLinkedArtistCards(context, list, source));
  }
  if (request.method === 'GET' && path === '/api/albums') {
    return catalog(await local.listAlbums(context, { ...options, language, source: readSourceFilter(url, registry),
      includeExternal: true, artistId: url.searchParams.get('artist') }));
  }
  if (request.method === 'POST' && path === '/api/tracks/resolve') {
    const { trackIds } = await readBoundedJson(request, 60 * 1024);
    if (!Array.isArray(trackIds) || trackIds.length > 200
      || trackIds.some(id => typeof id !== 'string' || id.length > 3200 || !/^trk_[A-Za-z0-9_-]+$/u.test(id))) {
      return failure('INVALID_REQUEST', 400, 'Invalid track IDs');
    }
    const ids = [...new Set(trackIds)];
    const rows = new Map();
    for (let start = 0; start < ids.length; start += 90) {
      const batch = ids.slice(start, start + 90);
      const { results } = await context.db.prepare(`SELECT t.*, e.enabled AS extension_enabled, e.status AS extension_status
        FROM tracks t LEFT JOIN extensions e ON e.id = t.source AND e.kind = 'source'
        WHERE t.id IN (${batch.map(() => '?').join(',')}) AND (t.source = 'local' OR t.source_verified_at IS NOT NULL)`)
        .bind(...batch).all();
      for (const row of results) rows.set(row.id, formatUnifiedTrack(row, row.source === 'local' ? undefined : {
        enabled: row.extension_enabled === 1, status: row.extension_status,
      }));
    }
    const remoteIds = unresolvedExternalTrackIds(ids, rows, registry);
    const sourceWarnings = [];
    const remoteBySource = new Map();
    for (const id of remoteIds) {
      const match = registry.resolveById(id, 'track');
      if (!match?.provider?.isExternal) continue;
      const list = remoteBySource.get(match.provider.id) ?? [];
      list.push(id);
      remoteBySource.set(match.provider.id, list);
    }
    const externalRowSources = new Set(
      [...rows.values()].filter(track => track.source !== 'local' && track.availability.status === 'available').map(t => t.source),
    );
    const involvedSources = new Set([...remoteBySource.keys(), ...externalRowSources]);
    for (const sourceId of involvedSources) {
      const provider = registry.get(sourceId);
      if (!provider?.isExternal) continue;
      const state = await provider.getStatus(context);
      if (state.enabled && state.status === 'ready' && state.connected === false) {
        const reason = `${provider.displayName || sourceId} is not connected`;
        for (const track of rows.values()) {
          if (track.source === sourceId && track.availability.status === 'available') {
            rows.set(track.id, { ...track, availability: { status: 'temporarily_unavailable', reason } });
          }
        }
      }
      const sourceRemoteIds = remoteBySource.get(sourceId) ?? [];
      if (sourceRemoteIds.length && state.enabled && state.status === 'ready' && state.connected !== false) {
        if (await resolveUncachedExternalTracks(context, sourceRemoteIds, rows, options)) {
          sourceWarnings.push({ source: sourceId, code: 'unavailable', reason: `${sourceId.toUpperCase()}_RESOLVE_PARTIAL` });
        }
      }
    }
    return catalog(
      { tracks: ids.flatMap(id => rows.has(id) ? [rows.get(id)] : []), sourceWarnings });
  }
  const resource = /^\/api\/(tracks|artists|albums)\/([A-Za-z0-9_-]+)$/u.exec(path);
  if (request.method === 'GET' && resource) {
    const [, type, id] = resource;
    const resolved = registry.resolveById(id, type);
    const provider = resolved?.provider ?? local;
    const read = { tracks: provider.getTrack, artists: provider.getArtist, albums: provider.getAlbum }[type];
    if (typeof read !== 'function' && (!provider.isExternal || type === 'tracks')) {
      return failure('NOT_FOUND', 404, 'Catalog item not found');
    }
    const visit = type === 'artists' && !cursor && url.searchParams.get('visit') === '1'
      && request.headers.get(AUTH_REQUEST_HEADER) === AUTH_REQUEST_VALUE
      && (request.headers.get('Sec-Fetch-Site') === 'same-origin'
        || isTrustedMutationRequest(request, context.cors ? [context.cors] : []));
    const loadRequested = async page => {
      if (typeof read !== 'function') {
        if (page.cursor) return null;
        try {
          return await readStoredDetail(context, type, id, new SourceError('STORED_ONLY', 'Catalog item not found', 404));
        } catch (error) {
          if (error?.status === 404) return null;
          throw error;
        }
      }
      let result;
      try {
        result = await read.call(provider, context, id, page);
      } catch (error) {
        const isTransient = typeof provider.isTransientUpstreamError === 'function'
          ? provider.isTransientUpstreamError(error)
          : error?.status === 503;
        if (!provider.isExternal || page.cursor || !isTransient) throw error;
        return readStoredDetail(context, type, id, error);
      }
      if (result?.id !== id) return null;
      if (visit && !provider.isExternal) {
        const photo = await acquireVisitedArtistPhoto(context, id, page.signal);
        if (photo) return { ...result, coverUrl: photo.url };
      }
      return result;
    };
    const artistOptions = type === 'artists'
      ? { ...options, source: readSourceFilter(url, registry) } : options;
    const result = type === 'artists' ? await readArtistCatalog(context, id, artistOptions, { registry, visit, loadRequested })
      : await loadRequested(options);
    if (result?.id !== id) return failure('NOT_FOUND', 404, 'Catalog item not found');
    return catalog(await withAssignedRecordings(context, result, artistOptions));
  }
  return null;
}

async function handleAdmin(request, url, context, session) {
  const { pathname: path } = url;
  const { db, env, registry } = context;
  const local = registry.get('local') ?? localSourceProvider;
  if (path === '/api/admin/google') return handleFreshGoogle(request, context, success);
  if (path === '/api/admin/lyrics/settings') {
    if (request.method === 'GET') return success(await readFreshLyricSettings(db));
    if (request.method === 'PUT') return success(await writeFreshLyricSettings(db, session, await readBoundedJson(request)));
  }
  if (path === '/api/admin/lyrics/sources') {
    if (request.method === 'GET') return success(await readLyricSourceSettings(db));
    if (request.method === 'PUT') return success(await writeLyricSourceSettings(db, session, await readBoundedJson(request, 64 * 1024)));
  }
  if (path === '/api/admin/lyrics/sources/test' && request.method === 'POST') {
    return success(await testLyricSourceSettings(context, await readBoundedJson(request), { signal: request.signal }));
  }
  if (path === '/api/admin/extensions' && request.method === 'GET') {
    return success({ extensions: await registry.listExtensionStates(db) });
  }
  const extAdmin = /^\/api\/admin\/extensions\/([a-z0-9_-]+)(\/.*)?$/u.exec(path);
  if (extAdmin) {
    const provider = registry.get(extAdmin[1]);
    if (provider?.handleAdminRoute) {
      return provider.handleAdminRoute(request, extAdmin[2] || '', context, { success, failure, readBoundedJson });
    }
  }
  const aiProviderModelList = /^\/api\/admin\/ai\/providers\/([A-Za-z0-9_-]+)\/models$/u.exec(path)?.[1];
  if (aiProviderModelList && request.method === 'POST') {
    return success(await listAiProviderModels(context, aiProviderModelList, await readBoundedJson(request), { signal: request.signal }));
  }
  if (path === '/api/admin/ai/plans/models' && request.method === 'POST') {
    return success(await listAiPlanModels(context, await readBoundedJson(request, 16 * 1024), { signal: request.signal }));
  }
  if (path === '/api/admin/ai/plans') {
    if (request.method === 'GET') return success({ plans: await listAiPlans(context) });
    if (request.method === 'POST') return success(await createAiPlan(context, await readBoundedJson(request, 16 * 1024)), 201);
  }
  const aiPlan = /^\/api\/admin\/ai\/plans\/([A-Za-z0-9_-]+)$/u.exec(path)?.[1];
  if (aiPlan && request.method === 'PATCH') return success(await updateAiPlan(context, aiPlan, await readBoundedJson(request, 16 * 1024)));
  if (aiPlan && request.method === 'DELETE') return success(await deleteAiPlan(context, aiPlan, await readBoundedJson(request)));
  const aiTarget = /^\/api\/admin\/ai\/(providers|profiles)(?:\/([A-Za-z0-9_-]+))?$/u.exec(path);
  if (aiTarget) {
    const [, group, id] = aiTarget;
    const api = group === 'providers'
      ? { list: listAiProviders, create: createAiProvider, update: updateAiProvider, remove: deleteAiProvider }
      : { list: listAiProfiles, create: createAiProfile, update: updateAiProfile, remove: deleteAiProfile };
    if (request.method === 'GET' && !id) return success({ [group]: await api.list(context) });
    if (request.method === 'POST' && !id) return success(await api.create(context, await readBoundedJson(request, 16 * 1024)), 201);
    if (request.method === 'PATCH' && id) return success(await api.update(context, id, await readBoundedJson(request, 16 * 1024)));
    if (request.method === 'DELETE' && id) return success(await api.remove(context, id, await readBoundedJson(request)));
    return failure('NOT_FOUND', 404, 'Unknown AI configuration endpoint');
  }
  if (path === '/api/admin/accounts' && request.method === 'GET') return success(await listFreshAccounts(db));
  if (path === '/api/admin/settings' && request.method === 'GET') return success(await readFreshSettings(db));
  if (path === '/api/admin/settings' && request.method === 'PUT') {
    return success(await writeFreshSetting(db, session, await readBoundedJson(request, 16 * 1024)));
  }
  if (path === '/api/admin/accounts' && request.method === 'POST') {
    return success(await createFreshAccount(db, session, await readBoundedJson(request)), 201);
  }
  const account = /^\/api\/admin\/accounts\/([A-Za-z0-9_-]+)$/u.exec(path)?.[1];
  if (account && request.method === 'PATCH') {
    return success(await updateFreshAccount(db, session, account, await readBoundedJson(request)));
  }
  if (account && request.method === 'DELETE') {
    return success(await deleteFreshAccount(db, env, session, account, await readBoundedJson(request, 16 * 1024)));
  }
  const resetTarget = /^\/api\/admin\/accounts\/([A-Za-z0-9_-]+)\/reset-password$/u.exec(path)?.[1];
  if (resetTarget && request.method === 'POST') {
    return success(await resetFreshAccountPassword(db, session, resetTarget, await readBoundedJson(request)));
  }
  if (/^\/api\/admin\/catalog\/(?:artists|albums)(?:\/|$)/u.test(path)) {
    return handleCatalogIdentity(request, url, context, success);
  }
  const catalog = async data => success(await projectCatalog(db, data, { admin: true }));
  if (path.startsWith('/api/admin/catalog/')) {
    const archive = await handleArchiveAdmin(request, url, context, catalog, success);
    if (archive) return archive;
  }
  if (path.startsWith('/api/admin/catalog/media/')) {
    return handleLocalCatalogMediaRoute(request, url, null, {}, session, env);
  }
  if (path === '/api/admin/catalog/tracks' && request.method === 'GET') {
    const query = url.searchParams.get('q');
    const includeTotal = url.searchParams.get('includeTotal') === '1';
    if (query?.trim()) {
      return catalog(await local.search(context, { query, type: 'tracks',
        cursor: url.searchParams.get('cursor'), limit: url.searchParams.get('limit'), signal: request.signal, includeTotal }));
    }
    return catalog(await local.listTracks(context, {
      cursor: url.searchParams.get('cursor'),
      limit: url.searchParams.get('limit'),
      includeUnavailable: true,
      includeTotal,
      missingLoudness: url.searchParams.get('missingLoudness') === '1',
    }));
  }
  if (path === '/api/admin/catalog/tracks' && request.method === 'POST') {
    const body = catalogBody(await readBoundedJson(request, 32 * 1024));
    if (!body.mediaRef || !body.clientRequestId) return failure('INVALID_REQUEST', 400, 'An uploaded file and request ID are required');
    const result = await local.createTrackIdempotent(context, body);
    return success({ ...result, track: await projectCatalog(db, result.track, { admin: true }) }, result.created ? 201 : 200);
  }
  const trackLoudness = /^\/api\/admin\/catalog\/tracks\/(trk_loc_[A-Za-z0-9_-]+)\/loudness$/u.exec(path)?.[1];
  if (trackLoudness && request.method === 'PUT') {
    const input = await readBoundedJson(request, 4096);
    if (typeof input.expectedRecordingVersion !== 'string' || !input.expectedRecordingVersion.trim()) {
      return failure('INVALID_REQUEST', 400, 'A track recording version is required');
    }
    const value = await local.updateTrackLoudness(context, trackLoudness, {
      trackGainDb: input.trackGainDb,
      trackPeak: input.trackPeak,
      expectedRecordingVersion: input.expectedRecordingVersion,
    });
    return value ? catalog(value) : failure('NOT_FOUND', 404, 'Track not found');
  }
  const track = /^\/api\/admin\/catalog\/tracks\/(trk_loc_[A-Za-z0-9_-]+)$/u.exec(path)?.[1];
  if (track && request.method === 'GET') {
    const value = await local.getTrack(context, track);
    return value ? catalog(value) : failure('NOT_FOUND', 404, 'Track not found');
  }
  if (track && request.method === 'PUT') {
    const input = await readBoundedJson(request, 32 * 1024);
    if (typeof input.expectedUpdatedAt !== 'string') return failure('INVALID_REQUEST', 400, 'A track revision is required');
    const patch = { ...catalogBody(input), expectedUpdatedAt: input.expectedUpdatedAt };
    const value = await local.updateTrack(context, track, patch);
    return value ? catalog(value) : failure('NOT_FOUND', 404, 'Track not found');
  }
  if (track && request.method === 'DELETE') {
    const input = await readBoundedJson(request);
    if (input.confirmDelete !== true || typeof input.expectedUpdatedAt !== 'string') {
      return failure('INVALID_REQUEST', 400, 'A track revision and explicit confirmation are required');
    }
    const value = await local.deleteTrack(context, track, { expectedUpdatedAt: input.expectedUpdatedAt });
    return value.deleted ? success(value) : failure('NOT_FOUND', 404, 'Track not found');
  }
  return null;
}

async function handleAccountPlaylists(request, path, context) {
  const method = request.method;
  const { db, session } = context;
  const accountId = session.account.accountId;
  const send = async (data, status) => success(data.playlist
    ? { ...data, playlist: await projectCatalog(db, data.playlist) } : data, status);
  const options = { sourceContext: { ...context, signal: request.signal } };
  if (path === '/api/account/playlists') {
    if (method === 'GET') return send(await readAccountPlaylists(db, accountId));
    if (method === 'POST') {
      const result = await createAccountPlaylist(db, session, await readBoundedJson(request, 150_000), options);
      return send(result, result.outcome === 'applied' ? 201 : 200);
    }
  }
  const playlist = /^\/api\/account\/playlists\/([A-Za-z0-9_-]{1,240})(\/items)?$/u.exec(path);
  if (!playlist) return null;
  const [, id, items] = playlist;
  if (!items && method === 'GET') return send(await readAccountPlaylist(db, accountId, id, context));
  const mode = items ? { POST: 'add', DELETE: 'remove', PUT: 'replace' }[method]
    : { PATCH: 'metadata', DELETE: 'delete' }[method];
  return mode ? send(await updateAccountPlaylist(db, session, id, mode, await readBoundedJson(request, 150_000), options)) : null;
}

export async function routeFreshRequest(request, env, executionContext, options = {}) {
  const url = new URL(request.url);
  if (!/^\/(?:api|auth|media|rest)(?:\/|$)/u.test(url.pathname)) return null;
  const origin = request.headers.get('Origin');
  const cors = origin && origin !== url.origin && await allowsFreshOrigin(env.DB, origin) ? origin : null;
  const response = await routeInstanceRequest(request, env, executionContext, url, cors, options.registry ?? defaultSourceRegistry);
  if (!cors) return response;
  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', cors);
  headers.set('Access-Control-Allow-Credentials', 'true');
  headers.append('Vary', 'Origin');
  return new Response(response.body, { status: response.status, headers });
}

async function routeInstanceRequest(request, env, executionContext, url, cors, registry) {
  const path = url.pathname;
  const db = env.DB;
  try {
    const method = request.method;
    if (method === 'OPTIONS') return new Response(null, { status: 204, headers: {
      'Cache-Control': 'no-store',
      ...(cors ? {
        'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-Requested-With, X-CSRF-Token, X-FlareTune-Expected-Account, X-FlareTune-Offline-Device, X-FlareTune-Media-Size',
      } : {}),
    } });
    const instance = await readFreshInstance(db);
    if (method === 'GET' && path === '/api/instance/status') {
      return success({ ...instance, targetVersion: FRESH_SCHEMA_VERSION });
    }
    if (method === 'GET' && path === '/api/health') {
      return instance.state === 'recovery_required'
        ? failure('INTERNAL_ERROR', 503, 'Instance unavailable') : success({ state: instance.state });
    }
    const isMutation = !['GET', 'HEAD'].includes(method);
    const isSetup = method === 'POST' && ['/api/auth/verify-setup', '/api/auth/setup'].includes(path);
    if (isSetup) {
      if (!isTrustedMutationRequest(request)) return failure('FORBIDDEN', 403, 'Untrusted request origin');
      if (instance.state === 'ready') return failure('CONFLICT', 409, 'The instance has already been claimed');
      if (instance.state !== 'setup_required') return failure('INTERNAL_ERROR', 503, 'Instance unavailable');
      const body = await readBoundedJson(request);
      if (path === '/api/auth/verify-setup') {
        const limit = consumeSetupVerificationAttempt(request);
        if (!limit.allowed) return failure('RATE_LIMITED', 429, 'Too many attempts', { 'Retry-After': String(limit.retryAfterSeconds) });
        const proof = await issueSetupProof(env.SETUP_SECRET, body.setupSecret, url.origin);
        return proof ? success({ proof, expiresInSeconds: 600 }) : failure('FORBIDDEN', 403, 'Invalid setup secret');
      }
      if (!await verifySetupProof(env.SETUP_SECRET, body.proof, url.origin)) {
        return failure('FORBIDDEN', 403, 'Invalid setup proof');
      }
      return success(await claimFreshInstance(db, instance, body), 201);
    }
    if (instance.state !== 'ready') return failure('INTERNAL_ERROR', 503, 'Instance unavailable');
    if (path.startsWith('/rest/')) return await handleFreshSubsonic(request, env, executionContext);
    if (isMutation && !isTrustedMutationRequest(request, cors ? [cors] : [])) return failure('FORBIDDEN', 403, 'Untrusted request origin');
    if (isPublicFreshGoogleRoute(path, method)) {
      return await handleFreshGoogle(request, { db, env, executionContext, session: null }, success);
    }
    if (method === 'POST' && path === '/api/auth/login') {
      const body = await readBoundedJson(request);
      const limit = await consumeAuthAttempt({ db, request, kind: 'login', username: body.username });
      if (!limit.allowed) return failure('RATE_LIMITED', 429, 'Too many attempts', { 'Retry-After': String(limit.retryAfterSeconds) });
      const session = await authenticatePassword(db, body.username, body.password);
      return success(await sessionPayload(db, session), 200, {
        'Set-Cookie': sessionCookie(session.token, { ...session, sameSite: cors ? 'None' : 'Strict' }),
      });
    }
    const token = tokenFromCookie(request.headers.get('Cookie'));
    const session = token ? await readFreshSession(db, token) : null;
    const expectedAccount = request.headers.get('X-FlareTune-Expected-Account');
    if (session && expectedAccount && expectedAccount !== session.account.accountId) {
      return failure('ACCOUNT_MISMATCH', 409, 'The session account changed', { 'X-FlareTune-Session-State': 'ACCOUNT_MISMATCH' });
    }
    if (request.method === 'GET' && path === '/api/auth/session') {
      const origin = request.headers.get('Origin');
      const trusted = cors || (origin ? origin === url.origin : request.headers.get('Sec-Fetch-Site') !== 'cross-site');
      const current = trusted ? await renewFreshSession(db, session, token) : session;
      const [offline, payload] = await Promise.all([offlineDeviceSession(db, request, current, token), sessionPayload(db, current)]);
      // Sync the remaining lifetime even when a previous renewal response was lost.
      return success({ ...payload, ...offline }, 200, trusted && current?.mode === 'normal' ? {
        'Set-Cookie': sessionCookie(token, { expiresAt: current.expiresAt, sameSite: cors ? 'None' : 'Strict' }),
      } : {});
    }
    if (!session) return failure('UNAUTHORIZED', 401, 'Sign in first');
    if (isMutation && !await verifyCsrfToken(token, request.headers.get('X-CSRF-Token'))) {
      return failure('FORBIDDEN', 403, 'Invalid CSRF token');
    }
    if (method === 'POST' && path === '/api/auth/logout') {
      await revokeFreshSession(db, session);
      return success({}, 200, { 'Set-Cookie': clearSessionCookie() });
    }
    if (method === 'POST' && path === '/api/auth/change-password') {
      await changeFreshPassword(db, session, await readBoundedJson(request));
      return success({}, 200, { 'Set-Cookie': clearSessionCookie() });
    }
    if (session.mode !== 'normal') return failure('FORBIDDEN', 403, 'Change the temporary password first');
    const youtube = registry.get('youtube');
    const context = { db, env, executionContext, session, cors, accountId: session.account.accountId, registry, youtube, signal: request.signal };
    if (method === 'GET' && path === '/api/account/sync-state') {
      return success(await readFreshSyncState(db, context.accountId, {
        includeHistory: true,
        includePlaybackCheckpoint: url.searchParams.get('includePlaybackCheckpoint') !== '0',
      }));
    }
    if (path === '/api/account/playback-checkpoint') {
      if (method === 'GET') {
        if (url.searchParams.get('summary') === '1') {
          return success({ checkpoint: await readPlaybackCheckpointSummary(db, context.accountId) });
        }
        return success(await readPlaybackCheckpoint(db, context.accountId, context));
      }
      if (method === 'PUT') return success(await writePlaybackCheckpoint(db, session, await readBoundedJson(request, 24 * 1024)));
      if (method === 'DELETE') return success(await deletePlaybackCheckpoint(db, session));
    }
    if (['GET', 'PATCH'].includes(method) && path === '/api/account/listening-preferences') {
      return await handleFreshListeningPreferences(request, context, success);
    }
    if (method === 'PATCH' && ['/api/account/profile', '/api/account/ui-language'].includes(path)) {
      return await handleFreshProfile(request, url, context, success);
    }
    if (path.startsWith('/api/account/images/')) {
      const image = await handleFreshAccountAvatar(request, url, context, success);
      if (image) return image;
    }
    if (path.startsWith('/media/')) return await handleMedia(request, path, context);
    if (path.startsWith('/api/admin/')) {
      if (session.account.role !== 'admin') return failure('FORBIDDEN', 403, 'Administrator role required');
      return await handleAdmin(request, url, context, session) ?? failure('NOT_FOUND', 404, 'Unknown administrative endpoint');
    }
    if (path === '/api/account/google' || path.startsWith('/api/account/google/')) {
      return await handleFreshGoogle(request, context, success) ?? failure('NOT_FOUND', 404, 'Unknown Google account endpoint');
    }
    if (path === '/api/account/subsonic') {
      if (method === 'GET') return success(await readFreshSubsonicSettings(db, session, env));
      if (method === 'PUT') return success(await writeFreshSubsonicSettings(db, session, await readBoundedJson(request), env, request));
    }
    if (path === '/api/account/library' || path === '/api/account/playlist-shelf') {
      return await handleFreshPersonalLibrary(request, url, context, registry, success);
    }
    if (path.startsWith('/api/account/playlists')) {
      return await handleAccountPlaylists(request, path, context) ?? failure('NOT_FOUND', 404, 'Unknown playlist endpoint');
    }
    if (path === '/api/account/history') return await handleListeningHistory(request, context, success);
    if (path === '/api/account/play-events') {
      if (method === 'GET') return success(await projectCatalog(db,
        await readPlaybackEvents(db, context.accountId, url.searchParams, Date.now(), context)));
      if (method === 'POST') {
        const input = await readBoundedJson(request, 32 * 1024);
        const receipt = await recordPlaybackEvents(db, session, input, Date.now());
        return success(receipt);
      }
    }
    if (method === 'POST' && path === '/api/tracks/admit') {
      const body = await readBoundedJson(request, 8 * 1024);
      if (!body || typeof body !== 'object' || Array.isArray(body)
        || Object.keys(body).some(key => key !== 'trackId')
        || typeof body.trackId !== 'string' || !/^trk_[A-Za-z0-9_-]{1,256}$/u.test(body.trackId)) {
        return failure('INVALID_REQUEST', 400, 'Invalid track ID');
      }
      const trackId = body.trackId;
      const match = registry.resolveById(trackId, 'track');
      if (!match) return failure('INVALID_REQUEST', 400, 'Invalid track ID');
      if (!match.provider?.isExternal) {
        // A local-looking ID must exist before the endpoint answers as a no-op.
        const localRow = await db.prepare("SELECT 1 AS found FROM tracks WHERE id = ? AND source = 'local'")
          .bind(trackId).first();
        if (!localRow?.found) return failure('TRACK_NOT_FOUND', 404, 'Track not found');
        return success({ trackIds: [trackId], admitted: [], alreadyAdmitted: [trackId] });
      }
      const time = new Date().toISOString();
      const activeSession = `EXISTS (SELECT 1 FROM account_sessions s JOIN accounts a USING (account_id)
        JOIN account_credentials c USING (account_id) WHERE s.token_hash = ? AND s.account_id = ?
        AND s.mode = 'normal' AND s.revoked_at IS NULL AND s.expires_at > ?
        AND a.status = 'active' AND c.must_change_password = 0)`;
      return success(await admitExternalTracks(context, [trackId], {
        requireAll: true,
        operation: { predicate: activeSession, bindings: [session.tokenHash, context.accountId, time] },
      }));
    }
    if (method === 'GET' && path === '/api/sources') {
      const extStates = await registry.listExtensionStates(db, { kind: 'source' });
      const extMap = new Map(extStates.map(ext => [ext.id, ext]));
      const providers = registry.list();
      const ordered = [
        ...providers.filter(p => p.id === 'local'),
        ...providers.filter(p => p.id !== 'local'),
      ];
      const sources = (await Promise.all(ordered.map(async (provider) => {
        const ext = extMap.get(provider.id);
        if (!provider.alwaysEnabled && !(ext?.enabled && ext.status !== 'disabled')) return null;
        let status = provider.alwaysEnabled ? 'ready' : ext.status;
        let connected = Boolean(provider.alwaysEnabled);
        if (typeof provider.getStatus === 'function') {
          try {
            const realState = await provider.getStatus(context);
            if (realState && typeof realState === 'object') {
              if (typeof realState.status === 'string' && realState.status) status = realState.status;
              if (realState.connected !== undefined) connected = Boolean(realState.connected);
              else if (provider.alwaysEnabled) connected = true;
            }
          } catch {
            // Fall back to the extension row when live status cannot be read.
          }
        }
        return {
          id: provider.id,
          displayName: provider.displayName || provider.id,
          isExternal: Boolean(provider.isExternal),
          status,
          connected,
        };
      }))).filter(Boolean);
      return success({ sources });
    }
    if (method === 'GET' && path === '/api/lyrics/sources') {
      return success(await readTrackLyricsSources(context, url.searchParams.get('trackId')));
    }
    if (method === 'GET' && path === '/api/artist-photo') {
      return respond({ ok: true, code: 0, data: await readArtistPhotos(context, url.searchParams) }, 200);
    }
    if (method === 'GET' && path === '/api/artists/resolve') {
      return success(await resolveArtistPhotoIdentity(context, url.searchParams));
    }
    if (path === '/api/artist-groups' && method === 'POST') {
      return success(await createArtistGroup(context, await readBoundedJson(request, 32 * 1024)), 201);
    }
    const artistGroup = /^\/api\/artist-groups\/(art_grp_[0-9a-f-]{36})(?:\/(members|cover)(?:\/([A-Za-z0-9_-]+))?)?$/u.exec(path);
    if (artistGroup) {
      const [, groupId, action, artistId] = artistGroup;
      if (!action && method === 'PATCH') {
        return success(await updateArtistGroup(context, groupId, await readBoundedJson(request, 32 * 1024)));
      }
      if (!action && method === 'DELETE') {
        return success(await dissolveArtistGroup(context, groupId, await readBoundedJson(request, 8 * 1024)));
      }
      if (action === 'members' && !artistId && method === 'POST') {
        return success(await addArtistGroupMember(context, groupId, await readBoundedJson(request, 8 * 1024)), 201);
      }
      if (action === 'members' && artistId && method === 'DELETE') {
        return success(await removeArtistGroupMember(context, groupId, artistId, await readBoundedJson(request, 8 * 1024)));
      }
      if (action === 'cover' && !artistId && method === 'PUT') {
        return success(await uploadArtistGroupCover(context, groupId, request, url));
      }
    }
    if (path === '/api/artists/links') {
      if (method === 'GET' && url.searchParams.size === 1 && url.searchParams.get('includeCandidates') === '0') {
        return success(await readArtistLinksState(context.db));
      }
      if (method === 'GET') return success(await findArtistLinkCandidates(context, url.searchParams));
      if (method === 'PUT') return success(await updateArtistLink(context, await readBoundedJson(request)));
    }
    const artistPhotos = /^\/api\/artists\/([A-Za-z0-9_-]+)\/photos(?:\/(automatic|candidates|upload))?$/u.exec(path);
    if (artistPhotos) {
      const [, id, action] = artistPhotos;
      if (method === 'GET' && !action) return success(await readArtistPhotoWorkspace(context, id));
      if (method === 'POST' && action === 'candidates') {
        return success(await listArtistPhotoCandidates(context, id, await readBoundedJson(request), request.signal));
      }
      if (method === 'POST' && action === 'automatic') {
        return success(await chooseAutomaticArtistPhoto(context, id, await readBoundedJson(request), request.signal));
      }
      if (method === 'PUT' && action === 'upload') return success(await uploadArtistPhoto(context, id, request, url.searchParams));
      if (method === 'PUT' && !action) {
        return success(await selectArtistPhoto(context, id, await readBoundedJson(request), request.signal));
      }
    }
    const lyricRoute = /^\/api\/tracks\/([A-Za-z0-9_-]{1,256})\/lyrics(?:\/(workspace|candidates|candidates\/(?:inspect|apply)|rescrape|preview|translate))?$/u.exec(path);
    if (lyricRoute) {
      const [, id, action] = lyricRoute;
      const options = { signal: request.signal };
      if (method === 'GET' && !action) return success(await readTrackLyrics(context, id, options));
      if (method === 'GET' && action === 'workspace') return success(await readLyricWorkspace(context, id));
      if (method === 'GET' && action === 'candidates') return success(await listTrackLyricCandidates(context, id, {
        title: url.searchParams.get('title'), artist: url.searchParams.get('artist'),
        source: url.searchParams.get('source') || 'all', ...options,
      }));
      if (method === 'PUT' && !action) return success(await saveTrackLyrics(context, id, await readBoundedJson(request, MAX_LYRIC_ARTIFACT_BYTES)));
      if (method === 'POST' && action === 'candidates/inspect') {
        return success(await inspectTrackLyricCandidates(context, id, await readBoundedJson(request, 16 * 1024), options));
      }
      if (method === 'POST' && action === 'rescrape') {
        return success(await rescrapeTrackLyrics(context, id, await readBoundedJson(request, 16 * 1024), options));
      }
      if (method === 'POST' && action === 'candidates/apply') {
        return success(await applyTrackLyricCandidate(context, id, await readBoundedJson(request, 16 * 1024), options));
      }
      if (method === 'POST' && action === 'preview') {
        return success(await previewTrackLyrics(context, id, await readBoundedJson(request, MAX_LYRIC_ARTIFACT_BYTES + 4096)));
      }
      if (method === 'POST' && action === 'translate') {
        const body = await readBoundedJson(request, MAX_LYRIC_ARTIFACT_BYTES);
        return await deferredJsonTaskResponse(async ({ signal, onStart }) =>
          success(await translateTrackLyrics(context, id, body, { signal, onModelStart: onStart })),
        { ...options, headers: apiResponseHeaders });
      }
    }
    return await handleCatalog(request, url, context) ?? failure('NOT_FOUND', 404, 'Unknown endpoint');
  } catch (error) {
    if (isD1ReadQuotaError(error)) {
      return failure('D1_READ_QUOTA_EXCEEDED', 503, 'Database temporarily unavailable', {
        'Retry-After': String(retryAfterDailyD1Reset()),
      });
    }
    if (isTransientD1Error(error)) {
      return failure('D1_TEMPORARILY_UNAVAILABLE', 503, 'Database temporarily unavailable');
    }
    if (error instanceof RequestBodyError) return failure('INVALID_REQUEST', 400, 'Invalid JSON request');
    if (error instanceof YouTubeError) {
      const retryAfter = error.details?.retryAfter;
      return failure(error.code, error.status, error.message, Number.isSafeInteger(retryAfter) ? { 'Retry-After': String(retryAfter) } : undefined);
    }
    if (error instanceof InstanceRequestError || error instanceof SourceError) {
      return failure(error.code, error.status, error.message);
    }
    return failure('INTERNAL_ERROR', 503, 'Service unavailable');
  }
}
