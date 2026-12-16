import { isLyricSourceId } from '../../../shared/lyricSources.js';
import { lyricSourceBudgets } from './lyricRequestBudget.js';
import { lyricSourceErrorCode, safeLyricRetryAfterSeconds } from './lyricSourceError.js';
import {
  invalidateSourceLyricsDocumentCache,
  listSourceLyricCandidates,
  LyricSourceError,
} from './lyricSourceLoader.js';

export { applyLyricOffset } from '../utils/lyricOffset.js';

const SOURCE_RANK = Object.freeze({ custom_krc: 0, custom_lrc: 1, lrclib: 2 });

const finiteOr = (value, fallback) => {
  if (value === undefined || value === null || value === '') return fallback;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
};

const compareText = (left, right) => {
  const first = String(left ?? '');
  const second = String(right ?? '');
  if (first === second) return 0;
  return first < second ? -1 : 1;
};

const candidateIdentity = (candidate) => {
  const source = String(candidate?.source || '');
  const providerLyricId = String(candidate?.providerLyricId || '');
  return source && providerLyricId ? `${source}:${providerLyricId}` : '';
};

const compareResolutionCandidates = (left, right) => (
  finiteOr(right?.score, Number.NEGATIVE_INFINITY)
    - finiteOr(left?.score, Number.NEGATIVE_INFINITY)
  || finiteOr(left?.durationDelta, Number.POSITIVE_INFINITY)
    - finiteOr(right?.durationDelta, Number.POSITIVE_INFINITY)
  || finiteOr(SOURCE_RANK[left?.source], Number.POSITIVE_INFINITY)
    - finiteOr(SOURCE_RANK[right?.source], Number.POSITIVE_INFINITY)
  || compareText(left?.providerLyricId, right?.providerLyricId)
  || compareText(left?.source, right?.source)
  || compareText(left?.matchedTitle, right?.matchedTitle)
  || compareText(left?.matchedArtist, right?.matchedArtist)
  || compareText(left?.matchedAlbum, right?.matchedAlbum)
  || finiteOr(left?.matchedDuration, Number.POSITIVE_INFINITY)
    - finiteOr(right?.matchedDuration, Number.POSITIVE_INFINITY)
  || compareText(left?.versionMismatch, right?.versionMismatch)
);

export function mergeLyricsResolutionCandidates(providerCandidateGroups) {
  const ranked = (Array.isArray(providerCandidateGroups) ? providerCandidateGroups : [])
    .flatMap((group) => (Array.isArray(group) ? group : []))
    .filter((candidate) => candidateIdentity(candidate))
    .sort(compareResolutionCandidates);
  const seen = new Set();
  return ranked.filter((candidate) => {
    const identity = candidateIdentity(candidate);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

export async function listLyricsResolutionCandidates(song, {
  signal,
  executionContext,
  source: selectedSource = 'all',
  listCandidates = listSourceLyricCandidates,
  enabledSources,
  requestBudget,
} = {}) {
  if (selectedSource !== 'all' && !isLyricSourceId(selectedSource)) {
    throw new RangeError('invalid lyric source filter');
  }
  const sources = selectedSource === 'all' ? (enabledSources || ['custom_krc', 'custom_lrc', 'lrclib'])
    : [selectedSource].filter(id => !enabledSources || enabledSources.includes(id));
  const budgets = lyricSourceBudgets(sources, requestBudget, { download: false });
  const results = await Promise.all(sources.map(async source => {
    const budget = budgets.get(source);
    try {
      const candidates = await listCandidates(source, song, { signal, requestBudget: budget, executionContext });
      if (!Array.isArray(candidates)) throw new TypeError('provider candidates must be an array');
      return { candidates };
    } catch (error) {
      if (error instanceof LyricSourceError && error.kind === 'aborted') {
        if (signal?.reason?.name === 'TimeoutError') return { warning: { source, code: 'timeout' } };
        throw error;
      }
      return { warning: {
        source,
        code: error instanceof LyricSourceError ? lyricSourceErrorCode(error) : 'invalid',
        ...(error instanceof LyricSourceError && safeLyricRetryAfterSeconds(error.retryAfterSeconds)
          && error.stage !== 'budget' ? { retryAfterSeconds: error.retryAfterSeconds } : {}),
      } };
    } finally {
      budget.release?.();
    }
  }));
  return {
    candidates: mergeLyricsResolutionCandidates(results.map(result => result.candidates)),
    warnings: results.map(result => result.warning).filter(Boolean),
  };
}

export function invalidateLyricsResolutionCache(songId) {
  return invalidateSourceLyricsDocumentCache(songId);
}
