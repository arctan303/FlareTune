import { normalizeTranslationTarget } from '../../../../translationLanguages.js';

const PROVIDER_WARNING_LABELS = Object.freeze({
  circuit_open: '暂时熔断',
  invalid: '返回异常',
  network: '网络异常',
  rate_limited: '上游暂时限制了请求，请稍后重试。',
  request_budget_exceeded: '本次检索已达到请求上限，请减少来源后重试。',
  timeout: '请求超时',
  unavailable: '暂时不可用',
  upstream: '上游异常',
});

const CANDIDATE_WARNING_LABELS = Object.freeze({
  no_word_timing: '仅逐行',
  unsynced: '无时间轴',
  version_mismatch: '版本不符',
});

export function projectCandidateInspectionError(error) {
  const match = /^(search|download)_(\w+)$/u.exec(error?.code || '');
  const reason = match && Object.hasOwn(PROVIDER_WARNING_LABELS, match[2]) ? PROVIDER_WARNING_LABELS[match[2]] : null;
  return reason ? { stage: match[1] === 'search' ? '搜索' : '下载', reason } : null;
}

export function lyricRetryAt(value, now = Date.now()) {
  if (!/(^|_)rate_limited$/u.test(value?.code || '')) return 0;
  const seconds = Number(value?.retryAfterSeconds);
  return Math.min(Number.MAX_SAFE_INTEGER, now + (Number.isFinite(seconds) && seconds > 0
    ? Math.ceil(seconds) : 30) * 1000);
}

export const LYRICS_WORKSPACE_MOBILE_QUERY = '(max-width: 639px)';

const normalizedSongId = (value) => String(value ?? '');

export function createWorkspaceRequestLifecycle() {
  let generation = 0;
  let isOpen = false;
  let songId = '';
  let controller = null;

  const abortCurrent = () => {
    controller?.abort();
    controller = null;
  };

  return {
    open(nextSongId) {
      abortCurrent();
      generation += 1;
      isOpen = true;
      songId = normalizedSongId(nextSongId);
    },
    close() {
      abortCurrent();
      generation += 1;
      isOpen = false;
      songId = '';
    },
    begin(nextSongId) {
      const requestedSongId = normalizedSongId(nextSongId);
      if (!isOpen || !requestedSongId || requestedSongId !== songId) return null;
      abortCurrent();
      generation += 1;
      controller = new AbortController();
      return { controller, generation, songId: requestedSongId };
    },
    isCurrent(request) {
      return Boolean(
        request
        && isOpen
        && songId === request.songId
        && generation === request.generation
        && !request.controller.signal.aborted
      );
    },
  };
}

export function getWorkspacePaneAccessibility(isMobile, mobileView) {
  const listHidden = Boolean(isMobile && mobileView === 'preview');
  const previewHidden = Boolean(isMobile && mobileView !== 'preview');
  return {
    list: {
      'aria-hidden': listHidden || undefined,
      inert: listHidden ? '' : undefined,
    },
    preview: {
      'aria-hidden': previewHidden || undefined,
      inert: previewHidden ? '' : undefined,
    },
  };
}

export function projectProviderWarnings(warnings, now = Date.now()) {
  if (!Array.isArray(warnings)) return [];
  const seen = new Set();
  return warnings.slice(0, 9).flatMap((warning, index) => {
    const source = warning?.source;
    const reason = Object.hasOwn(PROVIDER_WARNING_LABELS, warning?.code) ? PROVIDER_WARNING_LABELS[warning.code] : '返回未知状态';
    const identity = `${source || ''}:${reason}`;
    if (seen.has(identity)) return [];
    seen.add(identity);
    const retryAt = lyricRetryAt(warning, now);
    return [{ key: `provider-warning-${index}`, source, reason, ...(retryAt ? { retryAt } : {}) }];
  });
}

export function projectCandidateWarnings(...warningGroups) {
  const seen = new Set();
  return warningGroups.flatMap((warnings) => (Array.isArray(warnings) ? warnings : []))
    .slice(0, 12)
    .flatMap((warning) => {
      const label = CANDIDATE_WARNING_LABELS[warning] || '质量信息待确认';
      if (seen.has(label)) return [];
      seen.add(label);
      return [label];
    });
}

export function getCandidateQualityTier(inspection) {
  if (inspection?.state !== 'ready') return -1;
  const syncMode = inspection.syncMode
    || inspection.original?.syncMode
    || inspection.document?.syncMode
    || inspection.lyrics?.syncMode
    || 'none';
  const translationAvailable = Boolean(
    inspection.translationAvailable
    || inspection.translation
    || inspection.document?.translationAvailable
    || (Array.isArray(inspection.document?.tlyric) && inspection.document.tlyric.some((l) => String(l || '').trim()))
  );

  if (syncMode === 'word' && translationAvailable) return 4;
  if (syncMode === 'word' && !translationAvailable) return 3;
  if (syncMode === 'line' && translationAvailable) return 2;
  if (syncMode === 'line' && !translationAvailable) return 1;
  if (syncMode === 'none') return 0;
  return -1;
}

// Summaries arrive deduplicated in match order. Keep the inspection plan
// independent of the live ranking of the cards.
export function initialLyricInspections(candidates, batchSize) {
  const counts = new Map();
  const first = [], second = [], rest = [];
  for (const candidate of candidates) {
    const count = counts.get(candidate.source) || 0;
    counts.set(candidate.source, count + 1);
    if (!count) first.push(candidate);
    else if (count === 1) second.push(candidate);
    else rest.push(candidate);
  }
  const rounds = [...first, ...second];
  return rounds.concat(rest.slice(0, Math.max(0, batchSize - rounds.length)));
}

export function sortLyricsCandidates(candidates, inspections = {}, { targetLanguage } = {}) {
  if (!Array.isArray(candidates)) return [];
  const candidateKey = (c) => `${c?.source || ''}:${c?.providerLyricId || ''}`;
  const indexed = candidates.map((candidate, index) => ({ candidate, index }));
  const useServerRanking = Boolean(targetLanguage) || Object.values(inspections).some(item => item?.ranking);
  indexed.sort((a, b) => {
    const keyA = candidateKey(a.candidate);
    const keyB = candidateKey(b.candidate);
    const inspectionA = inspections[keyA];
    const inspectionB = inspections[keyB];
    if (useServerRanking) {
      return compareWorkbenchCandidates(a.candidate, inspectionA, b.candidate, inspectionB)
        || candidateDurationDelta(a.candidate, inspectionA) - candidateDurationDelta(b.candidate, inspectionB)
        || a.index - b.index;
    }
    // User-configured sources are the primary choices; built-in LRCLIB follows.
    const sourceDifference = Number(a.candidate?.source === 'lrclib') - Number(b.candidate?.source === 'lrclib');
    if (sourceDifference) return sourceDifference;
    const matchDifference = getCandidateMatchTier(b.candidate, inspectionB) - getCandidateMatchTier(a.candidate, inspectionA);
    if (matchDifference) return matchDifference;
    const scoreA = Number(a.candidate?.score);
    const scoreB = Number(b.candidate?.score);
    const hasScoreA = Number.isFinite(scoreA);
    const hasScoreB = Number.isFinite(scoreB);
    if (hasScoreA && hasScoreB && scoreA !== scoreB) {
      return scoreB - scoreA;
    }
    const tierA = getCandidateQualityTier(inspectionA);
    const tierB = getCandidateQualityTier(inspectionB);
    // An unknown body must stay discoverable among equally matched summaries.
    // Use an explicit rank to keep comparison transitive as inspection arrives.
    const rankA = tierA < 0 ? 5 : tierA;
    const rankB = tierB < 0 ? 5 : tierB;
    if (rankA !== rankB) return rankB - rankA;
    return a.index - b.index;
  });
  return indexed.map((item) => item.candidate);
}

function compareWorkbenchCandidates(candidateA, inspectionA, candidateB, inspectionB) {
  const rankingA = inspectionA?.ranking;
  const rankingB = inspectionB?.ranking;
  const groupA = workbenchCandidateGroup(candidateA, inspectionA);
  const groupB = workbenchCandidateGroup(candidateB, inspectionB);
  if (groupA !== groupB) return groupB - groupA;
  if (groupA === 2) return rankingB.score - rankingA.score || (rankingB.version ?? 0) - (rankingA.version ?? 0);
  return getCandidateMatchTier(candidateB, inspectionB, true) - getCandidateMatchTier(candidateA, inspectionA, true);
}

function workbenchCandidateGroup(candidate, inspection) {
  if (inspection?.ranking) {
    return inspection.ranking.eligible !== false && Number.isFinite(inspection.ranking.score) ? 2 : 0;
  }
  // Pick which summary to inspect first without presenting an uninspected score.
  return Number(inspection?.state !== 'error' && getCandidateMatchTier(candidate, inspection, true) > 0);
}

function candidateDurationDelta(candidate, inspection) {
  const delta = inspection?.ranking ? inspection.ranking.durationDelta : candidate.durationDelta;
  return delta ?? Infinity;
}

export function getCandidateMatchTier(candidate, inspection, native = false) {
  if (candidate?.versionMismatch || candidate?.warnings?.includes('version_mismatch')
    || inspection?.warnings?.includes('version_mismatch')) return 0;
  // Only a completed inspection can make a final decision about workbench eligibility.
  if (!native && Number(candidate?.durationDelta) > 15) return 1;
  if (!native) return 2;
  if (candidate?.versionMatch === 'exact') return 4;
  if (!Number.isFinite(candidate?.durationDelta)) return 2;
  return candidate.durationDelta <= 5 ? 3 : 1;
}

export function candidateTranslationLanguage(inspection) {
  const raw = inspection?.translation?.language;
  if (inspection?.state !== 'ready' || typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const [language] = Intl.getCanonicalLocales(raw.trim().replaceAll('_', '-'));
    if (!language || /^und(?:-|$)/u.test(language)) return null;
    return normalizeTranslationTarget(language) || language;
  } catch {
    return null;
  }
}

export function filterLyricsCandidates(candidates, inspections = {}, filter = 'all', translation = 'all') {
  if (!Array.isArray(candidates)) return [];
  if ((!filter || filter === 'all') && translation === 'all') return candidates;
  const candidateKey = (c) => `${c?.source || ''}:${c?.providerLyricId || ''}`;
  return candidates.filter((candidate) => {
    const key = candidateKey(candidate);
    const inspection = inspections[key];
    if (inspection?.state !== 'ready') return false;
    const syncMode = inspection.syncMode
      || inspection.original?.syncMode
      || inspection.document?.syncMode
      || inspection.lyrics?.syncMode
      || 'none';
    const translationAvailable = Boolean(
      inspection.translationAvailable
      || inspection.translation
      || inspection.document?.translationAvailable
      || (Array.isArray(inspection.document?.tlyric) && inspection.document.tlyric.some((l) => String(l || '').trim()))
    );
    if (['word', 'line', 'none'].includes(filter) && syncMode !== filter) return false;
    if (filter === 'translation') return translationAvailable;
    if (translation === 'yes' && !translationAvailable) return false;
    if (translation === 'no' && translationAvailable) return false;
    if (translation === 'target' && !inspection.targetTranslationAvailable) return false;
    if (translation.startsWith('language:') && (!translationAvailable
      || candidateTranslationLanguage(inspection) !== translation.slice('language:'.length))) return false;
    return true;
  });
}
