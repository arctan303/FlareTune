import { isLeadingProviderMetadata, isSingableLineText } from '../utils/lyricDocument.js';
import { isNonLyricText } from '../utils/lyricsParsing.js';
import { isValidSongLanguage } from '../utils/songLanguage.js';
import { isValidLyricTranslationTarget } from '../../../shared/lyricSources.js';

export const LYRIC_TRANSLATION_POLICY_VERSION = 2;
const emptyLyric = /^(?:暂无歌词|无歌词|纯音乐(?:\s*[，,、-]?\s*请欣赏)?|此歌曲为纯音乐)[。.!！]?$/u;
const spoken = language => /^zh(?:-|$)/u.test(language || '') ? 'zh' : language;
const tagOf = song => isValidSongLanguage(song?.language) && !['other', 'instrumental'].includes(song.language) ? song.language : null;
const targetOf = language => ['zh-CN', 'zh-Hans'].includes(language) ? 'zh'
  : ['zh-TW', 'zh-HK'].includes(language) ? 'zh-Hant' : language;
const vocalization = /^(?:ye+a+h+|o+h+|o+o+h+|wo+a+h+|wo+w+|a+h+|u+h+|h+u+h+|m+m+|h+m+|h+a+|h+e+y+|d+o{2,}|[啊呀哦喔噢嗯呜嗚哇啦哈唔]+|あ{2,}|ラ{2,}|아{2,}|라{2,})$/u;
const chantSyllable = /^(?:la|na|da|du|lo)$/u;
const productionName = /^(?:[\p{Lu}\p{N}][\p{L}\p{N}.'’-]*\s+){1,3}(?:Sound|Music|Records|Entertainment|Productions?|Studios?)$/u;

export function normalizeLyricLineForEcho(text) {
  return String(text || '')
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u02BC]/gu, "'")
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu, '')
    .toLowerCase();
}

export function isEchoedTranslationLine(originalText, translatedText) {
  const translated = String(translatedText || '').trim();
  if (!translated) return false;
  const normalizedTranslated = normalizeLyricLineForEcho(translated);
  if (!normalizedTranslated) return true;
  return normalizedTranslated === normalizeLyricLineForEcho(originalText);
}

export function stripEchoedTranslationLines(originalLines, translatedLines) {
  if (!Array.isArray(translatedLines)) return [];
  return translatedLines.map((text, index) => {
    const trimmed = String(text || '').trim();
    if (!trimmed) return '';
    const original = typeof originalLines?.[index] === 'string'
      ? originalLines[index]
      : originalLines?.[index]?.text;
    return isEchoedTranslationLine(original, trimmed) ? '' : trimmed;
  });
}

function isVocalizationLine(text) {
  const tokens = text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}]+|\p{N}+/gu);
  return Boolean(tokens?.length && tokens.every((token, index) => vocalization.test(token) ||
    (chantSyllable.test(token) && (token === tokens[index - 1] || token === tokens[index + 1]))));
}

function isIntroMetadata(line, index, lines, song) {
  if (!isLeadingProviderMetadata(line, index, song)) return false;
  // A title can also be an actual sung line. A match alone is ambiguous
  // when the lyrics give it a later start or detailed word timing.
  if (line.time > 2 && line.words?.length) return false;
  if (!line.words?.length && (!Number.isFinite(line.time) || line.time <= 2)) return true;
  return [lines[index - 1], lines[index + 1]].some(neighbor => {
    const text = String(neighbor?.text || '').trim();
    return text && isNonLyricText(text);
  });
}

export function meaningfulLyricLines(original, song = {}) {
  const lines = original?.lines || [];
  return lines.map((line, index) => ({ line, index, text: String(line?.text || '').trim() }))
    .filter(({ line, index, text }) => text && !emptyLyric.test(text) && isSingableLineText(text)
      && !isIntroMetadata(line, index, lines, song));
}

const nameKey = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');

function isOpeningProductionCredit({ line, index, text }, lines, artistNames) {
  const gap = lines[index + 1]?.time - line.endTime;
  if (index >= 5 || !Number.isFinite(line.time) || line.time > 15 || !Number.isFinite(gap) || gap < 2) return false;
  const parts = text.normalize('NFKC').split(/\s+(?:and|&|×)\s+/iu);
  if (parts.length !== 2) return false;
  const [left, right] = parts;
  return productionName.test(left) && artistNames.has(nameKey(right))
    || productionName.test(right) && artistNames.has(nameKey(left));
}

export function translatableLyricLines(original, song) {
  const artist = song?.matchedArtist || song?.artist || '';
  const artistNames = new Set([artist, ...artist.split(/[/／,，&、+]|\bfeat\.?\s+/iu)].map(nameKey).filter(Boolean));
  return meaningfulLyricLines(original, song).filter(entry => !artistNames.has(nameKey(entry.text))
    && !isVocalizationLine(entry.text) && !isOpeningProductionCredit(entry, original.lines, artistNames));
}

// A valid catalog tag identifies the song's dominant language. Foreign inserts
// do not reopen classification or create a translation for a same-target song.
// Missing tags are classified once by the workbench's separate AI role.
export function resolveLyricTranslationNeed(original, song = {}, { targetLanguage = 'zh' } = {}) {
  const sourceLanguage = tagOf(song);
  const result = (state, reason) => ({ state, reason, sourceLanguage });
  if (song.language === 'instrumental') return result('not_needed', 'instrumental');
  if (!translatableLyricLines(original, song).length) return result('not_needed', 'empty');
  if (!isValidLyricTranslationTarget(targetOf(targetLanguage))) return result('unknown', 'invalid_target');
  if (!sourceLanguage) return result('unknown', 'unknown_language');
  return result(spoken(sourceLanguage) === spoken(targetLanguage) ? 'not_needed' : 'needed', 'catalog_language');
}

export function getCurrentLyricTranslationDecision(artifact, song = {}, { targetLanguage = 'zh' } = {}) {
  const decision = artifact?.translationDecision;
  if (!decision || artifact.status !== 'ready'
    || artifact.aiCompletion?.status === 'failed' && artifact.aiCompletion.errorCode === 'language_update_failed'
    || decision.policyVersion !== LYRIC_TRANSLATION_POLICY_VERSION
    || decision.textHash !== artifact.textHash || decision.targetLanguage !== targetOf(targetLanguage)
    || (decision.songLanguage !== tagOf(song) && !(decision.basis === 'ai'
      && decision.songLanguage === null && decision.sourceLanguage === tagOf(song)))
    || !['not_needed', 'needed', 'translated'].includes(decision.status)
    || !['tag', 'ai', 'rules'].includes(decision.basis)) return null;
  if (decision.basis === 'rules') return decision.status === 'not_needed'
    && resolveLyricTranslationNeed(artifact.original, song, { targetLanguage }).reason === 'empty' ? decision : null;
  if (!tagOf({ language: decision.sourceLanguage })) return null;
  if (decision.status === 'not_needed' && spoken(decision.sourceLanguage) !== spoken(targetLanguage)) return null;
  if (decision.status !== 'not_needed' && spoken(decision.sourceLanguage) === spoken(targetLanguage)) return null;
  if (decision.basis === 'tag' && (decision.sourceLanguage !== tagOf(song)
    || resolveLyricTranslationNeed(artifact.original, song, { targetLanguage }).state
      !== (decision.status === 'not_needed' ? 'not_needed' : 'needed'))) return null;
  return decision;
}

export const hasCurrentLyricNoTranslationDecision = (artifact, song, options) =>
  getCurrentLyricTranslationDecision(artifact, song, options)?.status === 'not_needed';

export function buildLyricTranslationDecision(artifact, song = {}, {
  status = 'translated', targetLanguage = 'zh', sourceLanguage = null, basis = 'ai', hasForeignPassages = false,
} = {}) {
  const decision = { status, textHash: artifact.textHash, targetLanguage: targetOf(targetLanguage),
    policyVersion: LYRIC_TRANSLATION_POLICY_VERSION, songLanguage: tagOf(song), sourceLanguage, basis,
    ...(hasForeignPassages ? { hasForeignPassages: true } : {}) };
  if (!isValidLyricTranslationTarget(decision.targetLanguage) || !['tag', 'ai', 'rules'].includes(basis)
    || !getCurrentLyricTranslationDecision({ ...artifact, translationDecision: decision }, song, { targetLanguage })) {
    throw new TypeError('INVALID_LYRIC_TRANSLATION_DECISION');
  }
  return decision;
}

export const buildLyricNoTranslationDecision = (artifact, song, options) =>
  buildLyricTranslationDecision(artifact, song, { ...options, status: 'not_needed' });
