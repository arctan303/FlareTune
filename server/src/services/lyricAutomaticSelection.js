import { isLeadingProviderMetadata, isSingableLineText } from '../utils/lyricDocument.js';
import { lyricTranslationLanguageMatches } from '../../../shared/lyricSources.js';
import { meaningfulLyricLines, translatableLyricLines } from './lyricTranslationPolicy.js';

export const AUTOMATIC_LYRIC_CANDIDATE_LIMIT = 5;
export const AUTOMATIC_LYRIC_CLOSE_DURATION_SECONDS = 5;
export const AUTOMATIC_LYRIC_MAX_DURATION_SECONDS = 15;
export const WORKBENCH_LYRIC_MAX_DURATION_SECONDS = 25;

export const documentQuality = (document) => {
  if (document?.syncMode === 'word') return 3;
  if (document?.syncMode === 'line') return 2;
  if (document?.lines?.some((line) => isSingableLineText(line.text, document.providerMeta))) return 1;
  return 0;
};

export const resolutionQuality = (document) => {
  const quality = documentQuality(document);
  return quality ? quality * 2
    + (document?.lines?.some((line) => String(line?.tlyric || '').trim()) ? 1 : 0) : 0;
};

export const reliableAutomaticMetadata = (meta, maxDuration = AUTOMATIC_LYRIC_MAX_DURATION_SECONDS) => !meta?.versionMismatch
  && (!Number.isFinite(meta?.durationDelta)
    || (meta.durationDelta >= 0 && meta.durationDelta <= maxDuration));

export const reliableAutomaticMatch = (document) => reliableAutomaticMetadata(document?.providerMeta);

const normalized = value => String(value ?? '').normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();

export function lyricLanguageScript(language) {
  return ['zh', 'zh-CN', 'zh-TW', 'zh-Hant', 'yue'].includes(language) ? /\p{Script=Han}/u
    : language === 'ja' ? /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u
      : language === 'ko' ? /\p{Script=Hangul}/u : language === 'ru' ? /\p{Script=Cyrillic}/u
        : language === 'th' ? /\p{Script=Thai}/u
          : ['en', 'es', 'fr', 'de', 'sv', 'vi', 'it', 'pt'].includes(language) ? /\p{Script=Latin}/u : null;
}

export function completeTargetTranslation(document, song, targetLanguage) {
  if (!document?.providerMeta?.translationLanguage || !targetLanguage
    || !lyricTranslationLanguageMatches(document.providerMeta.translationLanguage, targetLanguage)) return false;
  // KuGou can leave parts of a song untranslated. A translated title or credit alone still needs AI completion.
  if (document.providerMeta.translationProvider === 'kugou') {
    const offsetMs = document.providerMeta.krcOffsetMs ?? 0;
    const sourceTime = value => Number.isFinite(value) ? (Math.round(value * 1_000) - offsetMs) / 1_000 : value;
    const sourceLyrics = offsetMs ? { lines: document.lines.map(line => ({ ...line,
      time: sourceTime(line.time), endTime: sourceTime(line.endTime),
    })) } : document;
    const title = { matchedTitle: document.providerMeta.matchedTitle || song?.title };
    return translatableLyricLines(sourceLyrics, song).some(({ line, index }) => {
      if (!isSingableLineText(line.tlyric)) return false;
      if (!isLeadingProviderMetadata(line, index, document.providerMeta)) return true;
      // A sung title can count when it starts later in the source timing.
      return line.time > 2 && isLeadingProviderMetadata(line, index, title);
    });
  }
  const lines = translatableLyricLines(document, song);
  if (!lines.length || lines.some(({ line }) => !normalized(line.tlyric))) return false;
  const changed = lines.filter(({ line, text }) => normalized(line.tlyric) !== normalized(text))
    .map(({ line }) => line.tlyric).join('\n');
  const script = lyricLanguageScript(targetLanguage);
  return Boolean(changed && (!script || script.test(changed)));
}

function timedAnchors(document, song) {
  const anchors = new Map();
  for (const { line, text } of meaningfulLyricLines(document, song)) {
    const key = normalized(text).replace(/[^\p{Letter}\p{Number}]/gu, '');
    if (key.length < 4 || !Number.isFinite(line.time)) continue;
    // Repeated choruses cannot identify which occurrence the provider timed.
    anchors.set(key, anchors.has(key) ? null : line.time);
  }
  return anchors;
}

function recordingAlignment(document, reference, song) {
  if (!reference || !document || document === reference || document.syncMode === 'none') return null;
  const own = timedAnchors(document, song);
  const paired = [...timedAnchors(reference, song)].flatMap(([key, time]) => {
    const candidate = own.get(key);
    return Number.isFinite(time) && Number.isFinite(candidate) ? [{ time, shift: candidate - time }] : [];
  }).sort((left, right) => left.time - right.time);
  if (paired.length < 3 || paired.at(-1).time - paired[0].time < 15) return null;
  const shifts = paired.map(({ shift }) => shift).sort((left, right) => left - right);
  const center = shifts[Math.floor(shifts.length / 2)];
  const consistent = paired.filter(({ shift }) => Math.abs(shift - center) <= 2.5);
  if (paired.length >= 4 && paired.at(-1).time - paired[0].time >= 20) {
    const early = paired.slice(0, 2).map(({ shift }) => shift);
    const late = paired.slice(-2).map(({ shift }) => shift);
    if (Math.abs(early[0] - early[1]) <= 2 && Math.abs(late[0] - late[1]) <= 2
      && Math.abs((late[0] + late[1] - early[0] - early[1]) / 2) > 5) return 'drift';
  }
  if (Math.abs(center) <= 5 && consistent.length >= Math.ceil(paired.length * 0.75)
    && consistent.at(-1).time - consistent[0].time >= 15) return 'aligned';
  return null;
}

const VERSION_POINTS = { exact: 12, aligned: 11, close: 10, unknown: 3, distant: 2 };
const SYNC_POINTS = [0, 0, 5, 12];

export function nativeLyricCandidateScore(document, { song, targetLanguage, reference }) {
  const delta = durationDelta(document);
  const knownDelta = Number.isFinite(delta) ? delta : null;
  const quality = documentQuality(document);
  const isExternalSong = Boolean(song?.source && song.source !== 'local');
  const exact = isExternalSong && document?.source === song.source
    && document.providerMeta?.providerLyricId === song.id;
  const nativeSourceMismatch = (document?.source === 'youtube' && !exact)
    || (isExternalSong && document?.source === song.source && !exact);
  const versionEvidence = !quality ? 'insufficient'
    : !reliableAutomaticMetadata(document.providerMeta, WORKBENCH_LYRIC_MAX_DURATION_SECONDS)
      || nativeSourceMismatch ? 'mismatch'
      : exact ? 'exact' : recordingAlignment(document, reference, song)
        ?? (delta <= AUTOMATIC_LYRIC_CLOSE_DURATION_SECONDS ? 'close' : Number.isFinite(delta) ? 'distant' : 'unknown');
  const version = VERSION_POINTS[versionEvidence];
  if (version === undefined) {
    return { score: null, version: 0, sync: 0, translation: 0, eligible: false, durationDelta: knownDelta, versionEvidence };
  }
  const sync = SYNC_POINTS[quality];
  const translation = Number(completeTargetTranslation(document, song, targetLanguage));
  return { score: version + sync + translation, version, sync, translation, eligible: true, durationDelta: knownDelta, versionEvidence };
}

const automaticScore = (document) => {
  if (!document || !reliableAutomaticMatch(document) || resolutionQuality(document) === 0) {
    return Number.NEGATIVE_INFINITY;
  }
  const delta = document.providerMeta?.durationDelta;
  // Close recordings compare precision, then translation. Outside that window,
  // confidence decays continuously: 14-second word timing loses to a close LRC.
  const durationPenalty = Number.isFinite(delta)
    ? Math.max(0, delta - AUTOMATIC_LYRIC_CLOSE_DURATION_SECONDS) * 0.5
    : 1;
  return resolutionQuality(document) - durationPenalty;
};

const durationDelta = (document) => Number.isFinite(document?.providerMeta?.durationDelta)
  ? document.providerMeta.durationDelta : Number.POSITIVE_INFINITY;

// Positive means left is preferred. Equality deliberately keeps the current
// candidate, so equal-quality provider results do not cause asset churn.
export function compareAutomaticDocuments(left, right, options) {
  const leftRank = options?.targetLanguage && nativeLyricCandidateScore(left, options);
  const rightRank = options?.targetLanguage && nativeLyricCandidateScore(right, options);
  const leftScore = leftRank ? leftRank.score ?? Number.NEGATIVE_INFINITY : automaticScore(left);
  const rightScore = rightRank ? rightRank.score ?? Number.NEGATIVE_INFINITY : automaticScore(right);
  if (leftScore !== rightScore) return leftScore > rightScore ? 1 : -1;
  if (leftScore === Number.NEGATIVE_INFINITY) return 0;
  if (leftRank && leftRank.version !== rightRank.version) return Math.sign(leftRank.version - rightRank.version);
  const leftDelta = durationDelta(left);
  const rightDelta = durationDelta(right);
  return leftDelta === rightDelta ? 0 : (leftDelta < rightDelta ? 1 : -1);
}

export const preferredAutomaticDocument = (candidate, current, options) => (
  compareAutomaticDocuments(candidate, current, options) > 0
);

export function isBestPossibleAutomaticDocument(document, options) {
  if (durationDelta(document) !== 0) return false;
  if (!options?.targetLanguage) return reliableAutomaticMatch(document) && resolutionQuality(document) === 7;
  const rank = nativeLyricCandidateScore(document, options);
  const bestEvidence = options.reference ? 'aligned' : 'close';
  return rank.sync === SYNC_POINTS[3] && rank.translation === 1
    && (rank.versionEvidence === 'exact' || rank.versionEvidence === bestEvidence);
}
