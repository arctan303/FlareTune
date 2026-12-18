import { createLyricArtifactStore, LyricArtifactStoreError } from './lyricArtifactStore.js';
import {
  fetchLyricsDocumentWithFallback,
  fetchSourceLyricsDocument,
} from './lyricSourceLoader.js';
import { applyLyricOffset } from './lyricResolution.js';
import { createLyricDocument, projectCanonicalLrc } from '../utils/lyricDocument.js';
import { computeHash } from '../utils/lyricsParsing.js';
import { scheduleLyricAssetUpgrade } from './lyricAssetUpgrade.js';
import { lyricSourceLoaderForDb } from './lyricSourcesConfig.js';
import { LEGACY_LYRIC_SOURCES, isCustomLyricSourceId, lyricTranslationLanguageMatches, isValidLyricTranslationTarget, storedLyricTranslationLanguage } from '../../../shared/lyricSources.js';
import { createLyricRequestBudget } from './lyricRequestBudget.js';
import { lyricLanguageScript, preferredAutomaticDocument } from './lyricAutomaticSelection.js';
import { LyricSourceError } from './lyricSourceError.js';
import { isEchoedTranslationLine, meaningfulLyricLines, resolveLyricTranslationNeed, getCurrentLyricTranslationDecision,
  hasCurrentLyricNoTranslationDecision, stripEchoedTranslationLines } from './lyricTranslationPolicy.js';
export { LYRIC_TRANSLATION_POLICY_VERSION, resolveLyricTranslationNeed, getCurrentLyricTranslationDecision,
  hasCurrentLyricNoTranslationDecision, buildLyricNoTranslationDecision, buildLyricTranslationDecision } from './lyricTranslationPolicy.js';

export const LYRIC_AI_PENDING_FRESH_MS = 195_000;
export const LYRIC_NOT_FOUND_RETRY_MS = 10 * 60_000;
export const isProcessedLyricArtifact = artifact => artifact?.status === 'ready'
  && (artifact.original?.source === 'manual' || artifact.provenance?.evaluation === 'manual'
    || artifact.provenance?.managedBy === 'lyrics-workbench' && artifact.provenance?.evaluation === 'assessed');
const storesByBucket = new WeakMap();

const nowIso = (now) => new Date(now).toISOString();

export function lyricArtifactStoreForEnv(env) {
  const bucket = env?.MEDIA_BUCKET;
  if (!bucket || (typeof bucket !== 'object' && typeof bucket !== 'function')) {
    return createLyricArtifactStore(env);
  }
  let store = storesByBucket.get(bucket);
  if (!store) {
    store = createLyricArtifactStore(env);
    storesByBucket.set(bucket, store);
  }
  return store;
}

function stripProviderTranslation(line) {
  const { tlyric: _translation, ...original } = line || {};
  return original;
}

function safeProvenance(document) {
  const meta = document?.providerMeta || {};
  const provenance = {};
  if (typeof meta.providerLyricId === 'string' && meta.providerLyricId) {
    provenance.providerLyricId = meta.providerLyricId;
  }
  if (typeof meta.matchedTitle === 'string' && meta.matchedTitle) {
    provenance.matchedTitle = meta.matchedTitle;
  }
  if (typeof meta.matchedArtist === 'string' && meta.matchedArtist) {
    provenance.matchedArtist = meta.matchedArtist;
  }
  const matchedDuration = Number(meta.matchedDuration);
  if (Number.isFinite(matchedDuration) && matchedDuration >= 0) {
    provenance.matchedDuration = matchedDuration;
  }
  return provenance;
}

export function lyricTextForHash(lines) {
  return (Array.isArray(lines) ? lines : [])
    .map((line) => String(line?.text || '').trim())
    .filter(Boolean)
    .join('\n');
}

export function shouldAiCompleteLyrics(original, song = {}, { targetLanguage = 'zh' } = {}) {
  return resolveLyricTranslationNeed(original, song, { targetLanguage }).state !== 'not_needed';
}

export async function buildReadyLyricArtifact(song, document, {
  offsetMs = 0,
  now = Date.now(),
  targetLanguage = null,
} = {}) {
  const canonical = createLyricDocument(document);
  const lines = canonical.lines.map(stripProviderTranslation);
  const original = {
    source: canonical.source,
    format: canonical.format,
    syncMode: canonical.syncMode,
    lines,
    ...(canonical.interludes ? { interludes: canonical.interludes } : {}),
  };
  const textHash = await computeHash(lyricTextForHash(lines));
  const providerTranslationLines = canonical.lines.map((line) => String(line.tlyric || '').trim());
  const hasProviderTranslation = (
    (canonical.source === 'custom_krc' && canonical.format === 'krc')
    || (canonical.source === 'custom_lrc' && canonical.format === 'lrc')
    || (isCustomLyricSourceId(canonical.source) && !['custom_krc', 'custom_lrc'].includes(canonical.source))
    || (canonical.source === 'youtube' && canonical.providerMeta?.translationLanguage)
    || canonical.source === 'manual'
    || Object.hasOwn(LEGACY_LYRIC_SOURCES, canonical.source)
  ) && providerTranslationLines.some(Boolean);
  const updatedAt = nowIso(now);
  const translation = hasProviderTranslation
    ? {
        source: canonical.source,
        originalTextHash: textHash,
        lines: providerTranslationLines,
        ...(canonical.source === 'manual' && targetLanguage ? { language: targetLanguage }
          : canonical.providerMeta?.translationLanguage ? { language: canonical.providerMeta.translationLanguage } : {}),
        ...(canonical.source === 'youtube' ? { kind: 'machine' } : {}),
        updatedAt,
      }
    : null;
  const selectedTargetLanguage = targetLanguage || translation?.language || null;
  const useKugouTranslation = canonical.providerMeta?.translationProvider === 'kugou'
    && lyricTranslationLanguageMatches(translation?.language, selectedTargetLanguage);
  return {
    artifact: {
      schemaVersion: 1,
      songId: song.id,
      status: 'ready',
      original,
      translation: useKugouTranslation ? translation
        : projectLyricTranslation(original, translation, { song, targetLanguage: selectedTargetLanguage }),
      aiCompletion: null,
      offsetMs,
      textHash,
      provenance: safeProvenance(canonical),
      updatedAt,
    },
  };
}

export async function buildEditedLyricArtifact(song, lines, {
  now = Date.now(), targetLanguage = 'zh', translationLanguage = targetLanguage, interludes, verifyAiDraft,
} = {}) {
  if (!isValidLyricTranslationTarget(translationLanguage) && !['zh-CN', 'zh-TW'].includes(translationLanguage)) {
    throw new RangeError('translation language is invalid');
  }
  const hasWords = lines.some((line) => Array.isArray(line.words) && line.words.length > 0);
  const canonical = createLyricDocument({
    source: 'manual', format: hasWords ? 'lyricsfile' : 'lrc', lines, interludes,
  });
  if (canonical.lines.length !== lines.length || !canonical.lines.some((line) => line.text.trim())) {
    throw new RangeError('edited lyric lines are invalid');
  }
  const originalLines = canonical.lines.map(stripProviderTranslation);
  const textHash = await computeHash(lyricTextForHash(originalLines));
  const translations = canonical.lines.map((line) => String(line.tlyric || '').trim());
  const updatedAt = nowIso(now);
  const artifact = {
    schemaVersion: 1,
    songId: song.id,
    status: 'ready',
    original: {
      source: 'manual', format: canonical.format, syncMode: canonical.syncMode, lines: originalLines,
      ...(canonical.interludes ? { interludes: canonical.interludes } : {}),
    },
    translation: translations.some(Boolean) ? {
      source: 'manual', originalTextHash: textHash, lines: translations,
      language: translationLanguage, updatedAt,
    } : null,
    aiCompletion: null,
    offsetMs: 0,
    textHash,
    provenance: {},
    updatedAt,
  };
  const verified = await verifyAiDraft?.(artifact);
  if (verified?.matchesTranslation) {
    if (artifact.translation) {
      const cleaned = stripEchoedTranslationLines(artifact.original.lines, artifact.translation.lines);
      artifact.translation = cleaned.some(Boolean) ? { ...artifact.translation, lines: cleaned } : null;
    }
  } else {
    artifact.translation = projectLyricTranslation(artifact.original, artifact.translation, { song, targetLanguage: translationLanguage });
  }
  if (verified && (verified.decision.status === 'not_needed' || artifact.translation)) {
    artifact.translationDecision = verified.decision;
  }
  return artifact;
}

export function buildNotFoundLyricArtifact(songId, now = Date.now()) {
  return {
    schemaVersion: 1,
    songId,
    status: 'not_found',
    updatedAt: nowIso(now),
  };
}

export async function readOrCreateLyricArtifact({
  env,
  song,
  signal,
  executionContext,
  store,
  fetchDocument = fetchSourceLyricsDocument,
  fetchNativeDocument,
  requestBudget = createLyricRequestBudget(),
  songStillExists,
  now = Date.now,
}) {
  if (song?.language === 'instrumental') {
    return { state: 'not_needed', artifact: null, etag: null };
  }

  const loader = fetchDocument === fetchSourceLyricsDocument ? await lyricSourceLoaderForDb(env?.DB) : null;
  const enabledSources = loader?.enabledSources;
  const upgradeFetcher = loader?.fetchSourceDocument || fetchDocument;
  if (loader) fetchDocument = loader.cachedDocument;
  const artifactStore = store || lyricArtifactStoreForEnv(env);
  const ensureReadable = (read) => {
    if (read.state === 'found' && read.artifact.status === 'deleting') {
      throw new LyricArtifactStoreError(
        'lyric_asset_deleting',
        'get',
        'Lyric asset is temporarily unavailable while its song is being deleted',
      );
    }
    return read;
  };
  const isTerminalArtifact = (read) => (
    read.state === 'found' && (read.artifact.status === 'ready'
      || (read.artifact.status === 'not_found'
        && Number.isFinite(Date.parse(read.artifact.updatedAt))
        && now() - Date.parse(read.artifact.updatedAt) < LYRIC_NOT_FOUND_RETRY_MS))
  );

  const current = ensureReadable(await artifactStore.get(song.id));
  if (isTerminalArtifact(current)) {
    scheduleLyricAssetUpgrade({ store: artifactStore, song, read: current, executionContext,
      buildArtifact: buildReadyLyricArtifact, songStillExists, now, enabledSources, requestBudget,
      fetchNativeDocument,
      ...(upgradeFetcher !== fetchSourceLyricsDocument ? { fetchDocument: upgradeFetcher } : {}),
    });
    return current;
  }

  return artifactStore.singleflight(song.id, async ({ signal: sharedSignal = signal } = {}) => {
    const afterWait = ensureReadable(await artifactStore.get(song.id));
    if (isTerminalArtifact(afterWait)) return afterWait;

    const options = { signal: sharedSignal, executionContext, enabledSources, requestBudget };
    const automatic = () => fetchLyricsDocumentWithFallback('auto', song, fetchDocument, options);
    let document;
    if (typeof fetchNativeDocument === 'function') {
      // The exact-resource native document and existing automatic scrapers run
      // once inside the same asset singleflight. Keep real word/line timing when
      // it is a better match; native plain lines never receive invented times.
      const [scraped, native] = await Promise.allSettled([
        automatic(), Promise.resolve().then(() => fetchNativeDocument(song, options)),
      ]);
      sharedSignal?.throwIfAborted();
      document = scraped.status === 'fulfilled' ? scraped.value : null;
      let nativeDocument = null;
      if (native.status === 'fulfilled' && native.value) {
        nativeDocument = createLyricDocument(native.value);
        if (nativeDocument.source !== 'youtube') throw new TypeError('Invalid native lyric source');
      }
      if (preferredAutomaticDocument(nativeDocument, document)) document = nativeDocument;
      if (!document && scraped.status === 'rejected') throw scraped.reason;
      if (!document && native.status === 'rejected') {
        throw new LyricSourceError('upstream', 'youtube', 'native', 'Native lyric source temporarily unavailable');
      }
    } else document = await automatic();
    const built = document
      ? await buildReadyLyricArtifact(song, document, { now: now() })
      : { artifact: buildNotFoundLyricArtifact(song.id, now()) };
    if (songStillExists && !await songStillExists()) {
      return { state: 'song_deleted', artifact: null, etag: null };
    }
    sharedSignal?.throwIfAborted();
    const writeOptions = built.artifact.status === 'ready'
      ? { automation: { checkedAt: nowIso(now()) }, signal: sharedSignal } : { signal: sharedSignal };
    const written = afterWait.state === 'legacy'
      || (afterWait.state === 'found' && ['reset', 'not_found'].includes(afterWait.artifact.status))
      ? await artifactStore.putIfMatch(song.id, built.artifact, afterWait.etag, writeOptions)
      : await artifactStore.createIfAbsent(song.id, built.artifact, writeOptions);
    if (written.state === 'created' || written.state === 'updated') {
      return written;
    }
    const winner = ensureReadable(await artifactStore.get(song.id));
    if (!isTerminalArtifact(winner)) {
      throw new LyricArtifactStoreError(
        'lyric_asset_conflict',
        'put',
        'Lyric asset changed while it was being rebuilt',
      );
    }
    return winner;
  }, { signal, executionContext });
}

export function isFreshLyricAiPending(aiCompletion, now = Date.now()) {
  if (aiCompletion?.status !== 'pending') return false;
  const startedAt = Date.parse(aiCompletion.updatedAt);
  const ageMs = now - startedAt;
  return Number.isFinite(startedAt) && ageMs >= 0 && ageMs <= LYRIC_AI_PENDING_FRESH_MS;
}

export function projectLyricTranslation(original, translation, { targetLanguage = null, song = {} } = {}) {
  if (!translation) return null;
  const language = storedLyricTranslationLanguage(translation);
  if (targetLanguage && !lyricTranslationLanguageMatches(language, targetLanguage)) return null;
  // Hide old same-language rewrites without deleting user assets. A different
  // target and genuine foreign passages still retain their valid translations.
  if (language && !shouldAiCompleteLyrics(original, song, { targetLanguage: language })) return null;
  const semantic = meaningfulLyricLines(original, song);
  const translatedBody = semantic.filter(({ text, index }) => String(translation.lines[index] || '').trim()
    && !isEchoedTranslationLine(text, translation.lines[index]))
    .map(({ index }) => translation.lines[index]).join('\n');
  if (!translatedBody) return null;
  // A declared language cannot make an obviously incompatible script valid.
  // Latin remains ambiguous between several languages; this is rejection
  // evidence only, never language inference or a catalog metadata update.
  const script = lyricLanguageScript(language);
  if (script && !script.test(translatedBody)) return null;
  // A translated song may keep a name or phrase unchanged. Render that row
  // once while retaining alignment and the rest of the useful translation.
  const lines = stripEchoedTranslationLines(original.lines, translation.lines);
  return { ...translation, lines };
}
export function lyricArtifactProjectionSong(artifact, song = {}) {
  return song.language === 'instrumental' && isProcessedLyricArtifact(artifact)
    ? { ...song, language: artifact.translationDecision?.songLanguage || null } : song;
}
function activeTranslation(artifact, targetLanguage, song = {}) {
  // A processed file precedes an older instrumental catalog tag. Restore the
  // decision's original tag only for read validation; never mutate the song.
  song = lyricArtifactProjectionSong(artifact, song);
  const target = targetLanguage || storedLyricTranslationLanguage(artifact.translation);
  const decision = target ? getCurrentLyricTranslationDecision(artifact, song, { targetLanguage: target }) : null;
  if (decision?.status === 'not_needed') return null;
  if (artifact.translation?.source === 'ai' && artifact.translationDecision && !decision) return null;
  const need = target ? resolveLyricTranslationNeed(artifact.original, song, { targetLanguage: target }) : null;
  // Legacy unassessed AI layers retain their read-only script sanity check.
  // This neither classifies a song nor reopens tagged dominant-language rules.
  const targetScript = lyricLanguageScript(target);
  const originalText = meaningfulLyricLines(artifact.original, song).map(line => line.text).join('\n');
  if (artifact.translation?.source === 'ai' && need?.state === 'unknown' && decision?.status !== 'translated'
    && decision?.status !== 'needed' && (!targetScript || targetScript.test(originalText))) return null;
  const effectiveSong = ['needed', 'translated'].includes(decision?.status)
    ? { ...song, language: decision.sourceLanguage } : song;
  return projectLyricTranslation(artifact.original, artifact.translation, { targetLanguage, song: effectiveSong });
}

export function resolveLyricTranslationState(artifact, song = {}, now = Date.now(), targetLanguage = null) {
  if (!artifact || artifact.status !== 'ready') return 'unavailable';
  if (artifact.aiCompletion?.status === 'failed'
    && artifact.aiCompletion.errorCode === 'language_update_failed') return 'failed';
  if (targetLanguage && hasCurrentLyricNoTranslationDecision(artifact, song, { targetLanguage })) return 'unavailable';
  if (!shouldAiCompleteLyrics(artifact.original, song, { targetLanguage: targetLanguage || 'zh' })
    && !activeTranslation(artifact, targetLanguage, song)) return 'unavailable';
  if (isFreshLyricAiPending(artifact.aiCompletion, now)) return 'pending';
  if (activeTranslation(artifact, targetLanguage, song)) return 'ready';
  if (artifact.aiCompletion?.status === 'completed') return 'unavailable';
  if (artifact.aiCompletion?.status === 'failed' || artifact.aiCompletion?.status === 'pending') {
    return 'failed';
  }
  return 'missing';
}

const formatTimestamp = (seconds) => {
  const totalMs = Math.max(0, Math.round(Number(seconds || 0) * 1_000));
  const minutes = Math.floor(totalMs / 60_000);
  const remainder = totalMs % 60_000;
  return `[${String(minutes).padStart(2, '0')}:${String(Math.floor(remainder / 1_000)).padStart(2, '0')}.${String(remainder % 1_000).padStart(3, '0')}]`;
};

export function projectLyricArtifact(artifact, { song = {}, now = Date.now(), targetLanguage = null } = {}) {
  if (!artifact || artifact.status !== 'ready') return null;
  const translationState = resolveLyricTranslationState(artifact, song, now, targetLanguage);
  const document = applyLyricOffset({
    version: 2,
    ...artifact.original,
    lrc: projectCanonicalLrc(artifact.original.lines),
  }, artifact.offsetMs);
  const selectedTranslation = activeTranslation(artifact, targetLanguage, song);
  const translatedLines = selectedTranslation?.lines || [];
  const lines = document.lines.map((line, index) => {
    const tlyric = String(translatedLines[index] || '').trim();
    return tlyric ? { ...line, tlyric } : line;
  });
  const tlyric = document.lines
    .map((line, index) => {
      const text = String(translatedLines[index] || '').trim();
      if (!text) return '';
      return line.time === undefined ? text : `${formatTimestamp(line.time)}${text}`;
    })
    .filter(Boolean)
    .join('\n');
  return {
    ...document,
    lines,
    tlyric,
    translation: selectedTranslation,
    translationAvailable: Boolean(selectedTranslation),
    translationState,
    translationStartedAt: translationState === 'pending'
      ? artifact.aiCompletion.updatedAt
      : null,
    offsetMs: artifact.offsetMs,
    updatedAt: artifact.updatedAt,
    provenance: artifact.provenance,
  };
}
