import { lyricTranslationLanguageMatches, storedLyricTranslationLanguage } from '../../../../shared/lyricSources.js';
import { buildReadyLyricArtifact } from '../../services/lyricAssetWorkflow.js';
import { completeTargetTranslation } from '../../services/lyricAutomaticSelection.js';
import { resolveLyricTranslationNeed } from '../../services/lyricTranslationPolicy.js';
import { createRequestSingleFlight } from '../../utils/sharedRequestTask.js';
import { prepareLyricsAi } from '../freshAi.js';
import { findTrackLyricDocument } from './candidates.js';
import { readLyricPolicy } from './policy.js';
import { claimAutomaticLyrics, lyricRevision, publishLyric, readLyricTrack,
  readPublishedLyric, releaseAutomaticLyricsClaim } from './storage.js';
import { completePublishedLyric } from './translation.js';

const byDatabase = new WeakMap();
const backgroundCompletionMs = 27_000;

function databaseFlight(db) {
  let request = byDatabase.get(db);
  if (!request) {
    request = createRequestSingleFlight();
    byDatabase.set(db, request);
  }
  return request;
}

async function automaticCompletion(context, { aiProfileId, thinkingEnabled }) {
  if (aiProfileId === null) return null;
  if (context.services?.completeLyricsAi) {
    return (await context.services.hasLyricsAi?.(context)) ? context.services.completeLyricsAi : null;
  }
  return prepareLyricsAi(context, aiProfileId, { thinkingEnabled }).catch(() => null);
}

function shouldReleaseAutomaticClaim(error) {
  if (!error) return false;
  if (error.code === 'LYRIC_RESULT_CHANGED' || error.name === 'AbortError' || error.code === 'ABORT_ERR') return true;
  if (error.code === 'LYRIC_SOURCE_UNAVAILABLE' || error.code === 'LYRICS_UNAVAILABLE') return true;
  if (error.status === 502 || error.status === 503 || error.status === 504 || error.status === 429) return true;
  return error.name === 'TimeoutError' || /timeout|timed out|network|fetch failed/iu.test(String(error.message || ''));
}

function queueTranslation(context, claimed, published, policy, complete, fallbackTranslation = null) {
  const record = { ...claimed, status: 'ready', revision: published.revision, r2_etag: published.etag };
  const work = async () => {
    let result;
    try {
      result = await completePublishedLyric(context, record, published.artifact, policy.targetLanguage,
        { complete, timeoutMs: backgroundCompletionMs });
      if (!result.translation && fallbackTranslation) {
        result = { ...result, translation: fallbackTranslation };
      }
    } catch (error) {
      if (error?.code === 'LYRIC_RESULT_CHANGED') return;
      result = { ...published.artifact,
        ...(fallbackTranslation ? { translation: fallbackTranslation } : {}),
        aiCompletion: { status: 'failed', errorCode: 'translation_failed', updatedAt: new Date().toISOString() } };
    }
    // A shared save or re-recording can happen during the model request.
    await publishLyric(context, record, result, { automatic: true });
  };
  context.executionContext.waitUntil(work().catch(() => {}));
}

export async function publishAcquiredLyrics(context, record, document, policy, options = {}) {
  const { artifact } = await buildReadyLyricArtifact(record, document, { targetLanguage: policy.targetLanguage });
  if (options.manualSelection) artifact.provenance.evaluation = 'manual';
  const hasTargetTranslation = artifact.translation && completeTargetTranslation(document, record, policy.targetLanguage)
    && lyricTranslationLanguageMatches(storedLyricTranslationLanguage(artifact.translation), policy.targetLanguage);
  const needsTranslation = resolveLyricTranslationNeed(artifact.original, record, policy).state !== 'not_needed';
  const complete = policy.completionEnabled && policy.automaticCompletionEnabled && !hasTargetTranslation && needsTranslation
    && typeof context.executionContext?.waitUntil === 'function' && await automaticCompletion(context, policy).catch(() => null);
  const fallbackTranslation = complete ? artifact.translation : null;
  if (complete) {
    // An incomplete new source layer must not hide the pending completion; it is restored if AI fails.
    artifact.translation = null;
    artifact.aiCompletion = { status: 'pending', updatedAt: artifact.updatedAt };
  }
  options.signal?.throwIfAborted();
  const { artifact: saved, ...version } = await publishLyric(context, record, artifact, options);
  if (complete) queueTranslation(context, record, { artifact: saved, ...version }, policy, complete, fallbackTranslation);
  return { artifact: saved, version };
}

export async function acquireTrackLyrics(context, record, { signal } = {}) {
  const policy = await readLyricPolicy(context.db);
  if (!policy.onlineEnabled || !context.session && !context.subsonicLyrics) return null;
  const lookup = { automatic: true, lookupLease: true };
  const key = `${record.id}\u0000${record.current_recording_version}\u0000${policy.revision}`;
  return databaseFlight(context.db)(key, async ({ signal: sharedSignal }) => {
    const claimed = await claimAutomaticLyrics(context, record);
    if (!claimed) {
      if (record.recording_version === record.current_recording_version && Date.parse(record.retry_after) > Date.now()) return null;
      const winner = await readLyricTrack(context, record.id, { resolveExternal: false });
      return { artifact: await readPublishedLyric(context.env, winner), version: lyricRevision(winner) };
    }
    try {
      sharedSignal.throwIfAborted();
      const find = context.services?.lookupLyrics ?? findTrackLyricDocument;
      const document = await find(context, claimed, { signal: sharedSignal, targetLanguage: policy.targetLanguage });
      if (!document) return { artifact: null, version: lyricRevision(claimed) };
      return await publishAcquiredLyrics(context, claimed, document, policy, { ...lookup, signal: sharedSignal });
    } catch (error) {
      if (error?.code === 'LYRIC_RESULT_CHANGED') {
        // Only release the lease this request obtained. A newer publication is independent.
        await releaseAutomaticLyricsClaim(context, claimed);
        const winner = await readLyricTrack(context, record.id, { resolveExternal: false });
        return { artifact: await readPublishedLyric(context.env, winner), version: lyricRevision(winner) };
      }
      if (shouldReleaseAutomaticClaim(error)) {
        await releaseAutomaticLyricsClaim(context, claimed).catch(() => {});
      }
      throw error;
    }
  }, { signal, executionContext: context.executionContext });
}
