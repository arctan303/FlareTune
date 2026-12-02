import { isLyricSourceId } from '../../../../shared/lyricSources.js';
import { inspectLyricCandidates, LyricCandidateInspectionError,
  LYRIC_CANDIDATE_INSPECTION_LIMITS } from '../../services/lyricCandidateInspection.js';
import { listLyricsResolutionCandidates } from '../../services/lyricResolution.js';
import { completeTargetTranslation, nativeLyricCandidateScore, preferredAutomaticDocument } from '../../services/lyricAutomaticSelection.js';
import { createLyricRequestBudget } from '../../services/lyricRequestBudget.js';
import { lyricSourceLoaderForDb } from '../../services/lyricSourcesConfig.js';
import { LyricSourceError } from '../../services/lyricSourceError.js';
import { youtubeSourceProvider } from '../../sources/youtube/index.js';
import { InstanceRequestError } from '../freshAuth.js';
import { readLyricPolicy } from './policy.js';
import { assertAudio, readLyricTrack } from './storage.js';

const badQuery = () => new InstanceRequestError('INVALID_LYRIC_CANDIDATES', 400, 'Invalid lyric candidate search');
const sourceFailure = () => new InstanceRequestError('LYRIC_SOURCE_UNAVAILABLE', 503, 'Lyric sources are temporarily unavailable');
const youtube = 'youtube';
const isWorkbenchCandidateSource = source => source === youtube || isLyricSourceId(source);

async function lookupPolicy(context) {
  const policy = await readLyricPolicy(context.db);
  if (!policy.onlineEnabled) throw new InstanceRequestError('LYRIC_ONLINE_DISABLED', 409, 'Online lyric lookup is disabled');
  return policy;
}

async function prepareNative(context, track) {
  if (track.source !== youtube) return null;
  const provider = context.services?.youtubeLyricProvider ?? youtubeSourceProvider;
  return provider.prepareTrackLyrics(context, track);
}

function nativeSummary(track) {
  return { source: youtube, providerLyricId: track.id, versionMatch: 'exact', versionMismatch: false,
    matchedTitle: track.title, matchedArtist: track.artist, matchedAlbum: track.album,
    matchedDuration: track.duration, durationDelta: 0, score: 100 };
}

function searchSong(track, title, artist) {
  const searchText = (value, fallback) => {
    if (value === undefined || value === null) return fallback;
    if (typeof value !== 'string' || value.length > 300 || /[\u0000-\u001f\u007f]/u.test(value)) throw badQuery();
    return value.trim() || fallback;
  };
  return { ...track, title: searchText(title, track.title), artist: searchText(artist, track.artist) };
}

async function sourceLoader(context) {
  try { return await lyricSourceLoaderForDb(context.db); }
  catch { throw sourceFailure(); }
}

export async function readTrackLyricsSources(context, trackId = null) {
  const loader = await sourceLoader(context);
  if (trackId === null) return { sources: loader.enabledSources, details: loader.sourceDetails };
  const track = await readLyricTrack(context, trackId);
  const policy = await readLyricPolicy(context.db);
  const native = policy.onlineEnabled && track.media_type === 'audio' && await prepareNative(context, track);
  return { sources: native ? [...loader.enabledSources, youtube] : loader.enabledSources,
    details: native ? [...loader.sourceDetails, { id: youtube, name: 'YouTube Music' }] : loader.sourceDetails,
    targetLanguage: policy.targetLanguage };
}

export async function listTrackLyricCandidates(context, trackId, { title, artist, source = 'all', signal } = {}) {
  const track = await readLyricTrack(context, trackId);
  assertAudio(track);
  const target = searchSong(track, title, artist);
  source ||= 'all';
  if (source !== 'all' && !isWorkbenchCandidateSource(source)) throw badQuery();
  await lookupPolicy(context);
  const native = ['all', youtube].includes(source) && await prepareNative(context, track);
  if (source === youtube) return { candidates: native ? [nativeSummary(track)] : [], warnings: [], truncated: false };
  const loader = await sourceLoader(context);
  if (source !== 'all' && !loader.enabledSources.includes(source)) throw badQuery();
  const timeout = AbortSignal.timeout(12_000);
  try {
    const { candidates, warnings } = await listLyricsResolutionCandidates(target, {
      source, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      enabledSources: loader.enabledSources, listCandidates: loader.listSourceCandidates,
      executionContext: context.executionContext,
    });
    const result = native ? [nativeSummary(track), ...candidates] : candidates;
    return { candidates: result.slice(0, 60), warnings, truncated: result.length > 60 };
  } catch {
    throw sourceFailure();
  }
}

export async function inspectTrackLyricCandidates(context, trackId, body, { signal } = {}) {
  const track = await readLyricTrack(context, trackId);
  assertAudio(track);
  const target = searchSong(track, body.searchTitle, body.searchArtist);
  const changedSearch = target.title !== track.title?.trim() || target.artist !== track.artist?.trim();
  if (Object.keys(body).some(key => !['candidates', 'searchTitle', 'searchArtist'].includes(key))) throw badQuery();
  const policy = await lookupPolicy(context);
  let loader;
  const createProviderSnapshot = async (source, song, options) => {
    if (source !== youtube) return (await (loader ??= sourceLoader(context))).createCandidateInspectionSnapshot(source, song, options);
    const native = await prepareNative(context, track);
    return { providerLyricIds: native ? [track.id] : [], async loadDocument(_id, { signal } = {}) {
      const document = await native?.({ signal, targetLanguage: policy.targetLanguage });
      if (!document) throw new LyricSourceError('unavailable', youtube, 'lyrics', 'No YouTube Music lyrics are available for this track');
      return document;
    } };
  };
  try {
    const { items: results, truncated } = await inspectLyricCandidates(target, body.candidates, {
      signal, executionContext: context.executionContext, createProviderSnapshot,
      isCandidateSource: isWorkbenchCandidateSource,
      projectDetails(document) {
        const ranking = nativeLyricCandidateScore(document, { song: track, targetLanguage: policy.targetLanguage });
        const targetTranslationAvailable = ranking.eligible ? ranking.translation > 0
          : completeTargetTranslation(document, track, policy.targetLanguage);
        const rankingUsesSearch = changedSearch && document.source !== youtube;
        return { ranking, targetTranslationAvailable, ...(rankingUsesSearch && { rankingUsesSearch }) };
      },
      // Reserve room for the host envelope around the bounded response.
      maxResponseBytes: LYRIC_CANDIDATE_INSPECTION_LIMITS.maxResponseBytes - 640,
    });
    return { results, truncated, targetLanguage: policy.targetLanguage };
  } catch (error) {
    if (error instanceof LyricCandidateInspectionError
      && ['duplicate_candidate', 'invalid_candidate', 'invalid_candidates', 'too_many_candidates'].includes(error.code)) throw badQuery();
    throw sourceFailure();
  }
}

export async function findTrackLyricDocument(context, track, { signal, targetLanguage } = {}) {
  const timeout = AbortSignal.timeout(12_000);
  const boundedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const ranking = { song: track, targetLanguage };
  let unavailable = false;
  const native = await prepareNative(context, track);
  if (native) {
    try {
      const nativeSignal = AbortSignal.any([boundedSignal, AbortSignal.timeout(6_000)]);
      const document = await native({ signal: nativeSignal, targetLanguage });
      if (preferredAutomaticDocument(document, null, ranking)) return document;
    } catch {
      signal?.throwIfAborted();
      unavailable = true;
    }
  }
  const loader = await sourceLoader(context);
  const requestBudget = createLyricRequestBudget();
  const providers = [...loader.enabledSources].sort();
  const attempts = await Promise.allSettled(providers.map(source => loader.fetchSourceDocument(source, track, {
    signal: boundedSignal, requestBudget, executionContext: context.executionContext, targetLanguage,
  })));
  signal?.throwIfAborted();
  let best = null;
  for (const attempt of attempts) {
    if (attempt.status === 'fulfilled') {
      if (preferredAutomaticDocument(attempt.value, best, ranking)) best = attempt.value;
    } else if (!['not_found', 'no_match'].includes(attempt.reason?.kind)) unavailable = true;
  }
  if (!best && (unavailable || timeout.aborted)) throw sourceFailure();
  return best;
}
