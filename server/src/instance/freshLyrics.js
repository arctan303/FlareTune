import { validateLyricArtifact } from '../services/lyricArtifactStore.js';
import { buildEditedLyricArtifact, buildReadyLyricArtifact, isFreshLyricAiPending, lyricTextForHash } from '../services/lyricAssetWorkflow.js';
import { getCurrentLyricTranslationDecision, stripEchoedTranslationLines } from '../services/lyricTranslationPolicy.js';
import { LYRIC_DOCUMENT_LIMITS, formatLrcTimestamp, parseLrcDocument, projectCanonicalLrc, splitYouTubeLyricInterludes } from '../utils/lyricDocument.js';
import { convertChinese } from '../services/chineseScript.js';
import { applyLyricOffset } from '../utils/lyricOffset.js';
import { computeHash } from '../utils/lyricsParsing.js';
import { hasLyricsAi } from './freshAi.js';
import { InstanceRequestError } from './freshAuth.js';
import { acquireTrackLyrics, publishAcquiredLyrics } from './lyrics/automatic.js';
import { findTrackLyricDocument, loadSelectedTrackLyric } from './lyrics/candidates.js';
import { isChineseScript, readLyricPolicy } from './lyrics/policy.js';
import { assertAudio, assertLyricDraftCurrent, conflict, invalid, isInstrumental, isLyricManuallyCleared, lyricRevision, publishLyric, readLyricTrack,
  readPublishedLyric, sungLanguage } from './lyrics/storage.js';
import { completeLyricLines, completePublishedLyric } from './lyrics/translation.js';

export { listTrackLyricCandidates, inspectTrackLyricCandidates, readTrackLyricsSources } from './lyrics/candidates.js';

function emptyLyrics(instrumental) {
  return {
    version: 2,
    status: instrumental ? 'not_needed' : 'not_found',
    ...(instrumental ? { reason: 'instrumental' } : {}),
    source: null,
    format: null,
    syncMode: 'none',
    lines: [],
    translation: { supported: false, state: instrumental ? 'not_needed' : 'unavailable' },
  };
}

function standardizeStoredYoutube(artifact) {
  if (artifact?.original.source !== 'youtube') return artifact;
  const { lines, interludes, vocalIndices } = splitYouTubeLyricInterludes(artifact.original.lines, artifact.original.interludes);
  if (!vocalIndices) return artifact;
  const translationLines = artifact.translation && vocalIndices.map(index => artifact.translation.lines[index]);
  const translation = translationLines?.some(Boolean) ? { ...artifact.translation, lines: translationLines } : null;
  return { ...artifact, original: { ...artifact.original, lines, interludes }, translation };
}

async function standardizeYoutubeForWrite(published) {
  const artifact = standardizeStoredYoutube(published);
  if (artifact !== published) {
    artifact.textHash = await computeHash(lyricTextForHash(artifact.original.lines));
    if (artifact.translation) artifact.translation.originalTextHash = artifact.textHash;
    delete artifact.translationDecision;
  }
  return artifact;
}

// Convert whole phrases before splitting them back at the original word boundaries.
// A length-changing substitution cannot safely inherit karaoke timings.
function displayLine(line, text) {
  if (text === line.text) return line;
  if (!line.words?.length) return { ...line, text };
  const chars = Array.from(text);
  if (chars.length !== Array.from(line.text).length) return line;
  let start = 0;
  const words = line.words.map(word => {
    const end = start + Array.from(word.text).length;
    const part = chars.slice(start, end).join('');
    start = end;
    return { ...word, text: part };
  });
  return { ...line, text, words };
}

function displayTexts(lines, mode, language) {
  // Unknown-language tracks can have kanji-only lines alongside kana. Use the
  // entire layer as evidence. For tagged Chinese, skip only mixed-script lines.
  if (language && !['unknown', 'und'].includes(language)) {
    return lines.map(text => convertChinese(text, mode, language));
  }
  const converted = convertChinese(lines.join('\n'), mode).split('\n');
  return converted.length === lines.length ? converted : lines;
}

function projectLyrics(artifact, version, { timeline = false, playback, mode = playback?.chineseScript, targetLanguage } = {}) {
  artifact = standardizeStoredYoutube(artifact);
  const document = applyLyricOffset(artifact.original, artifact.offsetMs);
  let rawTranslation = artifact.translation;
  if (isChineseScript(mode) && mode !== 'original') {
    const language = playback.language || sungLanguage(playback, artifact) || '';
    const texts = displayTexts(document.lines.map(line => line.text), mode, language);
    const cleaned = rawTranslation && stripEchoedTranslationLines(document.lines, rawTranslation.lines);
    document.lines = document.lines.map((line, index) => displayLine(line, texts[index]));
    document.lrc = projectCanonicalLrc(document.lines);
    if (rawTranslation) rawTranslation = { ...rawTranslation,
      lines: displayTexts(cleaned, mode, rawTranslation.language) };
  }
  const cleanedLines = rawTranslation ? stripEchoedTranslationLines(document.lines, rawTranslation.lines) : null;
  const translation = rawTranslation && cleanedLines.some(Boolean) ? { ...rawTranslation, lines: cleanedLines } : null;
  const pending = !translation && isFreshLyricAiPending(artifact.aiCompletion);
  const failed = !translation && !pending && ['failed', 'pending'].includes(artifact.aiCompletion?.status);
  const resolvedTarget = targetLanguage ?? playback?.targetLanguage ?? 'zh';
  const notNeeded = !translation && Boolean(playback)
    && getCurrentLyricTranslationDecision(artifact, playback, { targetLanguage: resolvedTarget })?.status === 'not_needed';
  const translationState = translation ? 'ready' : pending ? 'pending' : failed ? 'failed' : notNeeded ? 'not_needed' : 'unavailable';
  return {
    ...document,
    ...version,
    status: 'ready',
    sourceId: artifact.original.source,
    resultRef: `${version.revision}.${version.etag}`,
    offsetMs: artifact.offsetMs,
    updatedAt: artifact.updatedAt,
    provenance: artifact.provenance,
    ...(translation?.language ? { translationLanguage: translation.language } : {}),
    ...(pending ? { translationStartedAt: artifact.aiCompletion.updatedAt } : {}),
    ...(timeline ? { lines: document.lines.map((line, index) => translation?.lines[index]
      ? { ...line, tlyric: translation.lines[index] } : line) } : {}),
    translationAvailable: Boolean(translation),
    translationState,
    translation: translation
      ? { supported: true, state: translationState, lines: translation.lines, language: translation.language }
      : { supported: pending || failed, state: translationState },
  };
}

function projectTranslationLrc(projected) {
  const translationLines = projected?.translation?.lines;
  if (!Array.isArray(translationLines) || !translationLines.length) return '';
  return projected.lines.flatMap((line, index) => {
    const text = String(translationLines[index] ?? '').trim();
    if (!text) return [];
    return [Number.isFinite(line?.time) ? `${formatLrcTimestamp(line.time)}${text}` : text];
  }).join('\n');
}

function workspaceData(record, artifact, version, aiCompletionEnabled = false, targetLanguage) {
  artifact = standardizeStoredYoutube(artifact);
  const { id, title, artist, album, duration, language } = record;
  const provenance = artifact?.provenance ?? {};
  const song = {
    id, title: title || provenance.matchedTitle || '', artist: artist || provenance.matchedArtist || '',
    album: album || '', duration: duration ?? (Number.isFinite(provenance.matchedDuration) ? provenance.matchedDuration : null),
    language: language ?? null,
  };
  const projected = artifact ? projectLyrics(artifact, version, { timeline: true, playback: record, mode: 'original', targetLanguage }) : null;
  return { ...version, status: artifact ? 'ready' : isInstrumental(record) ? 'instrumental' : 'missing',
    song, aiCompletionEnabled,
    // Internal retry tokens and review ownership are not editing data.
    asset: artifact ? { ...artifact, aiCompletion: null } : null,
    lyrics: projected ? { ...projected, tlyric: projectTranslationLrc(projected) } : null };
}

async function canTranslate(context, policy) {
  try {
    const settings = policy ?? await readLyricPolicy(context.db);
    return settings.completionEnabled && await hasLyricsAi(context, settings.aiProfileId);
  }
  catch { return false; }
}

export async function readTrackLyrics(context, trackId, { signal } = {}) {
  const record = await readLyricTrack(context, trackId, { signal, includeScript: true });
  const version = lyricRevision(record);
  const artifact = await readPublishedLyric(context.env, record);
  if (artifact) return projectLyrics(artifact, version, { playback: record });
  const instrumental = isInstrumental(record);
  if (instrumental || record.media_type !== 'audio' || isLyricManuallyCleared(record)) {
    return { ...emptyLyrics(instrumental), ...version };
  }
  const acquired = await acquireTrackLyrics(context, record, { signal });
  return acquired?.artifact ? projectLyrics(acquired.artifact, acquired.version, { playback: record })
    : { ...emptyLyrics(false), ...(acquired?.version ?? version) };
}

export async function readLyricWorkspace(context, trackId) {
  const record = await readLyricTrack(context, trackId, { requireMetadata: true, includeScript: true });
  return workspaceData(record, await readPublishedLyric(context.env, record), lyricRevision(record), await canTranslate(context), record.targetLanguage);
}

function validOffset(value) { return Number.isInteger(value) && Math.abs(value) <= 5000; }

function assertExpected(record, body) {
  const version = lyricRevision(record);
  if (!Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0 || typeof body.recordingVersion !== 'string'
    || !Object.hasOwn(body, 'etag') || (body.etag !== null && (typeof body.etag !== 'string' || !body.etag || body.etag.length > 256))) {
    throw invalid();
  }
  if (body.expectedRevision !== version.revision || body.recordingVersion !== version.recordingVersion || body.etag !== version.etag) {
    throw conflict();
  }
}

async function replacementBase(context, trackId, body, { fields = [], signal } = {}) {
  const allowed = ['expectedRevision', 'recordingVersion', 'etag', ...fields];
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !allowed.includes(key))) {
    throw invalid();
  }
  const record = await readLyricTrack(context, trackId, { signal, requireMetadata: true });
  assertAudio(record);
  assertExpected(record, body);
  const policy = await readLyricPolicy(context.db);
  if (!policy.onlineEnabled) throw new InstanceRequestError('LYRIC_ONLINE_DISABLED', 409, 'Online lyric lookup is disabled');
  return { record, policy };
}

export async function rescrapeTrackLyrics(context, trackId, body, { signal } = {}) {
  const { record, policy } = await replacementBase(context, trackId, body, { signal });
  const find = context.services?.lookupLyrics ?? findTrackLyricDocument;
  const document = await find(context, record, { signal, targetLanguage: policy.targetLanguage });
  if (!document) throw new InstanceRequestError('LYRIC_RESCRAPE_NOT_FOUND', 404, 'No suitable replacement lyrics were found');
  // Keep the published pointer readable during lookup. Only a successful, current save replaces it.
  const { artifact, version } = await publishAcquiredLyrics(context, record, document, policy, { signal });
  return projectLyrics(artifact, version, { playback: record, mode: policy.chineseScript, targetLanguage: policy.targetLanguage });
}

export async function applyTrackLyricCandidate(context, trackId, body, { signal } = {}) {
  const fields = ['source', 'providerLyricId', 'searchTitle', 'searchArtist'];
  const { record, policy } = await replacementBase(context, trackId, body, { fields, signal });
  const document = await loadSelectedTrackLyric(context, record, body, policy, { signal });
  const { artifact, version } = await publishAcquiredLyrics(context, record, document, policy, { signal, manualSelection: true });
  return projectLyrics(artifact, version, { playback: record, mode: policy.chineseScript, targetLanguage: policy.targetLanguage });
}

function assertEditorLines(lines) {
  if (!Array.isArray(lines) || !lines.length || lines.length > LYRIC_DOCUMENT_LIMITS.maxLines) throw invalid();
  let lastTime = -1;
  let timedEnded = false;
  for (const line of lines) {
    if (!line || typeof line !== 'object' || typeof line.text !== 'string' || !line.text.trim()
      || Object.keys(line).some(key => !['time', 'endTime', 'text', 'tlyric', 'words'].includes(key))
      || (line.tlyric !== undefined && (typeof line.tlyric !== 'string' || /[\r\n]/u.test(line.tlyric)))) throw invalid();
    if (line.time === undefined) timedEnded = true;
    else {
      if (timedEnded || !Number.isFinite(line.time) || line.time < 0 || line.time < lastTime) throw invalid();
      lastTime = line.time;
    }
  }
}

function shiftTimeValue(time, deltaMs) {
  const limit = LYRIC_DOCUMENT_LIMITS.maxTimeSeconds;
  return Math.max(0, Math.min(time + deltaMs / 1000, limit));
}

function shiftSyncedLines(lines, deltaMs) {
  if (!deltaMs) return lines;
  return lines.map(line => {
    if (line.time === undefined) return { ...line };
    const time = shiftTimeValue(line.time, deltaMs);
    const shifted = { ...line, time };
    if (line.endTime !== undefined) shifted.endTime = Math.max(time, shiftTimeValue(line.endTime, deltaMs));
    if (line.words?.length) {
      shifted.words = line.words.map(word => {
        const startTime = Math.max(time, shiftTimeValue(word.startTime, deltaMs));
        return { ...word, startTime, endTime: Math.max(startTime, shiftTimeValue(word.endTime, deltaMs)) };
      });
      const lastWordEnd = Math.max(...shifted.words.map(word => word.endTime));
      shifted.endTime = Math.max(shifted.endTime ?? time, lastWordEnd);
    }
    return shifted;
  });
}

function shiftInterludes(interludes, deltaMs) {
  if (!interludes) return undefined;
  return interludes.map(({ time, endTime }) => ({
    time: shiftTimeValue(time, deltaMs),
    endTime: shiftTimeValue(endTime, deltaMs),
  })).filter(range => range.endTime > range.time);
}

async function saveTimeline(context, record, { deltaMs, etag }, workspace) {
  if (!validOffset(deltaMs) || typeof etag !== 'string' || !etag || etag.length > 256) throw invalid();
  const version = lyricRevision(record);
  if (etag !== version.etag) throw conflict();
  const published = await readPublishedLyric(context.env, record);
  if (!published || published.original.syncMode === 'none') {
    throw new InstanceRequestError('LYRIC_TIMELINE_UNSUPPORTED', 422, 'The track has no synchronized lyrics');
  }
  if (!deltaMs) return workspace ? workspaceData(record, published, version, await canTranslate(context), record.targetLanguage)
    : projectLyrics(published, version, { timeline: true, playback: record, targetLanguage: record.targetLanguage });
  const artifact = await standardizeYoutubeForWrite(published);
  const totalDeltaMs = (artifact.offsetMs || 0) + deltaMs;
  const lines = shiftSyncedLines(artifact.original.lines, totalDeltaMs);
  const interludes = shiftInterludes(artifact.original.interludes, totalDeltaMs);
  const updated = { ...artifact, original: { ...artifact.original, lines,
    ...(artifact.original.interludes && { interludes: interludes ?? [] }) }, offsetMs: 0,
    provenance: { ...artifact.provenance, evaluation: 'manual' }, updatedAt: new Date().toISOString() };
  const { artifact: saved, ...next } = await publishLyric(context, record, updated);
  return workspace ? workspaceData(record, saved, next, await canTranslate(context), record.targetLanguage)
    : projectLyrics(saved, next, { timeline: true, playback: record, targetLanguage: record.targetLanguage });
}

async function checkedBackup(record, value) {
  const checked = validateLyricArtifact(value, { expectedSongId: record.id });
  if (!checked.valid || checked.artifact.status !== 'ready') throw invalid();
  const artifact = { ...standardizeStoredYoutube(checked.artifact), aiCompletion: null, updatedAt: new Date().toISOString() };
  delete artifact.translationDecision;
  artifact.textHash = await computeHash(lyricTextForHash(artifact.original.lines));
  if (artifact.translation) artifact.translation = { ...artifact.translation, originalTextHash: artifact.textHash };
  return artifact;
}

export async function previewTrackLyrics(context, trackId, body) {
  const record = await readLyricTrack(context, trackId, { requireMetadata: true });
  assertAudio(record);
  const version = lyricRevision(record);
  if (Object.keys(body).length !== 1) throw invalid();
  let artifact;
  let policy;
  if (Object.hasOwn(body, 'asset')) artifact = await checkedBackup(record, body.asset);
  else if (typeof body.lrc === 'string') {
    try {
      const document = parseLrcDocument(body.lrc, { source: 'manual', format: 'lrc' });
      if (!document.lines.length) throw invalid();
      policy = await readLyricPolicy(context.db);
      ({ artifact } = await buildReadyLyricArtifact(record, document, { targetLanguage: policy.targetLanguage }));
    } catch (error) {
      if (!(error instanceof RangeError || error instanceof TypeError)) throw error;
      throw invalid();
    }
  } else throw invalid();
  return workspaceData(record, artifact, version, await canTranslate(context, policy));
}

function isUnchangedBackup(backup, lines) {
  const original = backup.original.lines;
  return original.length === lines.length && original.every((line, index) => {
    const next = lines[index];
    return line.text.trim() === next.text.trim() && line.time === next.time
      && (!line.words?.length || line.endTime === next.endTime && JSON.stringify(line.words) === JSON.stringify(next.words))
      && (backup.translation?.lines[index] || '').trim() === (next.tlyric || '').trim();
  });
}

function enrichRecordFromProvenance(record, artifact) {
  const provenance = artifact?.provenance;
  if (!provenance || (record.title && record.artist)) return record;
  return {
    ...record,
    title: record.title || provenance.matchedTitle || '',
    artist: record.artist || provenance.matchedArtist || '',
    duration: record.duration ?? (Number.isFinite(provenance.matchedDuration) ? provenance.matchedDuration : null),
  };
}

export async function saveTrackLyrics(context, trackId, body, { workspace = false } = {}) {
  const needsMetadata = body.reset !== true && !Object.hasOwn(body, 'deltaMs');
  const record = await readLyricTrack(context, trackId, { includeScript: true, requireMetadata: needsMetadata });
  assertAudio(record);
  if (Object.hasOwn(body, 'deltaMs')) return saveTimeline(context, record, body, workspace);
  assertExpected(record, body);
  let artifact = null;
  let policy;
  if (body.reset !== true) {
    assertEditorLines(body.lines);
    if (body.offsetMs !== undefined && !validOffset(body.offsetMs)) throw invalid();
    if (body.restoreAsset !== undefined) {
      const backup = await checkedBackup(record, body.restoreAsset);
      const requestedOffset = body.offsetMs ?? backup.offsetMs;
      if (requestedOffset === backup.offsetMs && isUnchangedBackup(backup, body.lines)) artifact = backup;
    }
    if (!artifact) {
      policy = await readLyricPolicy(context.db);
      try {
        const existing = lyricRevision(record).etag
          ? standardizeStoredYoutube(await readPublishedLyric(context.env, record)) : null;
        let interludes = body.interludes;
        if (interludes === undefined && existing?.original?.interludes?.length) {
          const existingTextHash = existing.textHash || await computeHash(lyricTextForHash(existing.original.lines));
          const nextTextHash = await computeHash(lyricTextForHash(body.lines));
          if (existingTextHash === nextTextHash) interludes = existing.original.interludes;
        }
        const metaRecord = enrichRecordFromProvenance(record, existing);
        artifact = await buildEditedLyricArtifact(metaRecord, body.lines, { targetLanguage: policy.targetLanguage,
          translationLanguage: body.translationLanguage, interludes });
      } catch (error) {
        if (!(error instanceof TypeError || error instanceof RangeError)) throw error;
        throw invalid();
      }
      artifact.offsetMs = body.offsetMs ?? 0;
      artifact.provenance = { evaluation: 'manual' };
    }
  }
  const { artifact: saved, ...version } = await publishLyric(context, record, artifact);
  const targetLanguage = policy?.targetLanguage ?? record.targetLanguage;
  return workspace ? workspaceData(record, saved, version, await canTranslate(context, policy), targetLanguage)
    : saved ? projectLyrics(saved, version, { playback: record, targetLanguage }) : { ...emptyLyrics(false), ...version };
}

export async function translateTrackLyrics(context, trackId, body, { signal, complete, onModelStart } = {}) {
  const record = await readLyricTrack(context, trackId, { signal, requireMetadata: true });
  assertAudio(record);
  const policy = await readLyricPolicy(context.db);
  if (!policy.completionEnabled) throw new InstanceRequestError('LYRIC_AI_DISABLED', 409, 'Lyrics translation is disabled');
  const version = lyricRevision(record);
  if (Object.hasOwn(body, 'lines')) {
    assertEditorLines(body.lines);
    if (!Object.hasOwn(body, 'etag') || (body.cleanDirtyLyrics !== undefined && typeof body.cleanDirtyLyrics !== 'boolean')) throw invalid();
    if (body.expectedRevision !== undefined || body.recordingVersion !== undefined) assertExpected(record, body);
    else if (body.etag !== version.etag) throw conflict();
    const existing = version.etag ? await readPublishedLyric(context.env, record).catch(() => null) : null;
    const metaRecord = enrichRecordFromProvenance(record, existing);
    const { decision, ...draft } = await completeLyricLines(context, metaRecord, body.lines,
      policy.targetLanguage, { signal, complete, aiProfileId: policy.aiProfileId, thinkingEnabled: policy.thinkingEnabled,
        onModelStart, cleanDirtyLyrics: body.cleanDirtyLyrics });
    await assertLyricDraftCurrent(context, record);
    signal?.throwIfAborted();
    return draft;
  }
  if (typeof body.resultRef !== 'string' || !body.resultRef) throw invalid();
  if (!version.etag || body.resultRef !== `${version.revision}.${version.etag}`) throw conflict();
  const published = await readPublishedLyric(context.env, record);
  if (!published) throw conflict();
  if (isFreshLyricAiPending(published.aiCompletion)) return projectLyrics(published, version, { playback: record, mode: policy.chineseScript, targetLanguage: policy.targetLanguage });
  const artifact = await standardizeYoutubeForWrite(published);
  const metaRecord = enrichRecordFromProvenance(record, artifact);
  const translated = await completePublishedLyric(context, metaRecord, artifact, policy.targetLanguage,
    { signal, complete, aiProfileId: policy.aiProfileId, thinkingEnabled: policy.thinkingEnabled, onModelStart });
  const { artifact: saved, ...updated } = await publishLyric(context, record, translated);
  return projectLyrics(saved, updated, { playback: record, mode: policy.chineseScript, targetLanguage: policy.targetLanguage });
}
