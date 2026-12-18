import { isLyricSourceId } from '../../../../shared/lyricSources.js';
import { inspectLyricCandidates, LyricCandidateInspectionError,
  LYRIC_CANDIDATE_INSPECTION_LIMITS } from '../../services/lyricCandidateInspection.js';
import { listLyricsResolutionCandidates } from '../../services/lyricResolution.js';
import { completeTargetTranslation, nativeLyricCandidateScore, preferredAutomaticDocument } from '../../services/lyricAutomaticSelection.js';
import { lyricSourceBudgets } from '../../services/lyricRequestBudget.js';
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
const summaryLimit = 60;
const summariesPerSource = 3;

// Input is already deduplicated and ranked. Preserve that order so clients
// can schedule the first two rounds separately from the scored preview list.
function limitSummaries(ranked) {
  if (ranked.length <= summaryLimit) return ranked;
  const counts = new Map();
  const included = new Set();
  for (const candidate of ranked) {
    const count = counts.get(candidate.source) || 0;
    if (count >= summariesPerSource) continue;
    counts.set(candidate.source, count + 1);
    included.add(candidate);
    if (included.size === summaryLimit) break;
  }
  for (const candidate of ranked) {
    if (included.size === summaryLimit) break;
    included.add(candidate);
  }
  return ranked.filter(candidate => included.has(candidate));
}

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

async function loadNative(prepared, targetLanguage, signal, budget) {
  const native = await prepared;
  if (!native) return null;
  const timeout = AbortSignal.timeout(budget);
  return native({ signal: signal ? AbortSignal.any([signal, timeout]) : timeout, targetLanguage });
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
  const track = await readLyricTrack(context, trackId, { signal });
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
    return { candidates: limitSummaries(result), warnings, truncated: result.length > summaryLimit };
  } catch {
    throw sourceFailure();
  }
}

function trackCandidateLookup(context, track, policy, signal) {
  let loader;
  let preparedNative;
  let nativeDocument;
  const prepare = () => (preparedNative ??= prepareNative(context, track));
  const load = () => (nativeDocument ??= loadNative(prepare(), policy.targetLanguage, signal, 3_000));
  async function createProviderSnapshot(source, song, options) {
    if (source !== youtube) return (await (loader ??= sourceLoader(context))).createCandidateInspectionSnapshot(source, song, options);
    const native = await prepare();
    return { providerLyricIds: native ? [track.id] : [], async loadDocument() {
      const document = await load();
      if (!document) throw new LyricSourceError('unavailable', youtube, 'lyrics', 'No YouTube Music lyrics are available for this track');
      return document;
    } };
  }
  return { createProviderSnapshot, loadNativeDocument: load };
}

async function inspectFromSources(context, target, candidates, { signal, createProviderSnapshot, projectDetails }) {
  try {
    return await inspectLyricCandidates(target, candidates, {
      signal, executionContext: context.executionContext, createProviderSnapshot, projectDetails,
      isCandidateSource: isWorkbenchCandidateSource,
      // Reserve room for the host envelope around the bounded response.
      maxResponseBytes: LYRIC_CANDIDATE_INSPECTION_LIMITS.maxResponseBytes - 640,
    });
  } catch (error) {
    if (error instanceof LyricCandidateInspectionError
      && ['duplicate_candidate', 'invalid_candidate', 'invalid_candidates', 'too_many_candidates'].includes(error.code)) throw badQuery();
    throw sourceFailure();
  }
}

export async function inspectTrackLyricCandidates(context, trackId, body, { signal } = {}) {
  const track = await readLyricTrack(context, trackId, { signal });
  assertAudio(track);
  const target = searchSong(track, body.searchTitle, body.searchArtist);
  const changedSearch = target.title !== track.title?.trim() || target.artist !== track.artist?.trim();
  if (Object.keys(body).some(key => !['candidates', 'searchTitle', 'searchArtist'].includes(key))) throw badQuery();
  const policy = await lookupPolicy(context);
  const { createProviderSnapshot, loadNativeDocument } = trackCandidateLookup(context, track, policy, signal);
  const { items: results, truncated } = await inspectFromSources(context, target, body.candidates, {
    signal, createProviderSnapshot,
    async projectDetails(document) {
      const rankingUsesSearch = changedSearch && document.source !== youtube;
      const reference = track.source === youtube && document.source !== youtube && !rankingUsesSearch
        && document.syncMode !== 'none' ? await loadNativeDocument().catch(() => null) : null;
      const ranking = nativeLyricCandidateScore(document, { song: track, targetLanguage: policy.targetLanguage, reference });
      const targetTranslationAvailable = ranking.eligible ? ranking.translation > 0
        : completeTargetTranslation(document, track, policy.targetLanguage);
      return { ranking, targetTranslationAvailable, ...(rankingUsesSearch && { rankingUsesSearch }) };
    },
  });
  return { results, truncated, targetLanguage: policy.targetLanguage };
}

export async function loadSelectedTrackLyric(context, track, selection, policy, { signal } = {}) {
  const { source, providerLyricId, searchTitle, searchArtist } = selection;
  const target = searchSong(track, searchTitle, searchArtist);
  const { createProviderSnapshot } = trackCandidateLookup(context, track, policy, signal);
  let selected;
  const { items: [result] } = await inspectFromSources(context, target, [{ source, providerLyricId }], {
    signal, createProviderSnapshot, projectDetails(document) { selected = document; },
  });
  if (result.state === 'ready' && selected.lines.length) return selected;
  if (result.state === 'ready' || result.error?.code === 'candidate_not_found') {
    throw new InstanceRequestError('LYRIC_CANDIDATE_NOT_FOUND', 404, 'The selected lyric candidate is no longer available');
  }
  throw sourceFailure();
}

export async function findTrackLyricDocument(context, track, { signal, targetLanguage } = {}) {
  const timeout = AbortSignal.timeout(12_000);
  const boundedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const native = loadNative(prepareNative(context, track), targetLanguage, boundedSignal, 6_000);
  const reference = native.catch(() => null);
  const external = sourceLoader(context).then(loader => {
    const sources = [...loader.enabledSources].sort();
    const budgets = lyricSourceBudgets(sources);
    return Promise.allSettled(sources.map(async source => {
      const requestBudget = budgets.get(source);
      try {
        return await loader.fetchSourceDocument(source, track, {
          signal: boundedSignal, requestBudget, executionContext: context.executionContext, targetLanguage, reference,
        });
      } finally {
        requestBudget.release?.();
      }
    }));
  });
  const [nativeResult, externalResult] = await Promise.allSettled([native, external]);
  signal?.throwIfAborted();
  const ranking = { song: track, targetLanguage, reference: await reference };
  let unavailable = nativeResult.status === 'rejected' || externalResult.status === 'rejected';
  const attempts = externalResult.status === 'fulfilled' ? [nativeResult, ...externalResult.value] : [nativeResult];
  let best = null;
  for (const attempt of attempts) {
    if (attempt.status === 'fulfilled') {
      if (preferredAutomaticDocument(attempt.value, best, ranking)) best = attempt.value;
    } else if (!['not_found', 'no_match'].includes(attempt.reason?.kind)) unavailable = true;
  }
  if (!best && (unavailable || timeout.aborted)) throw sourceFailure();
  return best;
}
