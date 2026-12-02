import { isSingableLineText } from '../utils/lyricDocument.js';
import { lyricTranslationLanguageMatches } from '../../../shared/lyricSources.js';
import { meaningfulLyricLines } from './lyricTranslationPolicy.js';

export const AUTOMATIC_LYRIC_CANDIDATE_LIMIT = 5;
export const AUTOMATIC_LYRIC_CLOSE_DURATION_SECONDS = 5;
export const AUTOMATIC_LYRIC_MAX_DURATION_SECONDS = 15;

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

export const reliableAutomaticMetadata = (meta) => !meta?.versionMismatch
  && (!Number.isFinite(meta?.durationDelta)
    || (meta.durationDelta >= 0 && meta.durationDelta <= AUTOMATIC_LYRIC_MAX_DURATION_SECONDS));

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
  const lines = meaningfulLyricLines(document, song);
  if (!lines.length || lines.some(({ line }) => !normalized(line.tlyric))) return false;
  const changed = lines.filter(({ line, text }) => normalized(line.tlyric) !== normalized(text))
    .map(({ line }) => line.tlyric).join('\n');
  const script = lyricLanguageScript(targetLanguage);
  return Boolean(changed && (!script || script.test(changed)));
}

function compareNativeOperationDocuments(left, right, { song, targetLanguage }) {
  const rank = document => {
    const quality = documentQuality(document);
    if (!quality || !reliableAutomaticMatch(document)) return [0, 0, 0, 0];
    const exact = document.source === 'youtube' && song?.source === 'youtube'
      && document.providerMeta?.providerLyricId === song.id;
    if (document.source === 'youtube' && !exact) return [0, 0, 0, 0];
    const delta = durationDelta(document);
    const version = exact ? 4 : delta <= AUTOMATIC_LYRIC_CLOSE_DURATION_SECONDS ? 3 : Number.isFinite(delta) ? 1 : 2;
    return [version, quality, Number(completeTargetTranslation(document, song, targetLanguage)), -delta];
  };
  const a = rank(left);
  const b = rank(right);
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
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
  if (options?.targetLanguage) return compareNativeOperationDocuments(left, right, options);
  const leftScore = automaticScore(left);
  const rightScore = automaticScore(right);
  if (leftScore !== rightScore) return leftScore > rightScore ? 1 : -1;
  if (leftScore === Number.NEGATIVE_INFINITY) return 0;
  const leftDelta = durationDelta(left);
  const rightDelta = durationDelta(right);
  return leftDelta === rightDelta ? 0 : (leftDelta < rightDelta ? 1 : -1);
}

export const preferredAutomaticDocument = (candidate, current, options) => (
  compareAutomaticDocuments(candidate, current, options) > 0
);

export const isBestPossibleAutomaticDocument = (document, options) => (
  reliableAutomaticMatch(document) && (options?.targetLanguage
    ? documentQuality(document) === 3 && completeTargetTranslation(document, options.song, options.targetLanguage)
    : resolutionQuality(document) === 7)
  && durationDelta(document) === 0
);
