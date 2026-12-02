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

async function automaticCompletion(context, profileId) {
  if (profileId === null) return null;
  if (context.services?.completeLyricsAi) {
    return (await context.services.hasLyricsAi?.(context)) ? context.services.completeLyricsAi : null;
  }
  return prepareLyricsAi(context, profileId).catch(() => null);
}

function queueTranslation(context, claimed, published, policy, complete) {
  const record = { ...claimed, status: 'ready', revision: published.revision, r2_etag: published.etag };
  const work = async () => {
    let result;
    try {
      result = await completePublishedLyric(context, record, published.artifact, policy.targetLanguage,
        { complete, timeoutMs: backgroundCompletionMs });
    } catch (error) {
      if (error?.code === 'LYRIC_RESULT_CHANGED') return;
      result = { ...published.artifact,
        aiCompletion: { status: 'failed', errorCode: 'translation_failed', updatedAt: new Date().toISOString() } };
    }
    // A shared save or re-recording can happen during the model request.
    await publishLyric(context, record, result, { automatic: true });
  };
  context.executionContext.waitUntil(work().catch(() => {}));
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
      const winner = await readLyricTrack(context, record.id);
      return { artifact: await readPublishedLyric(context.env, winner), version: lyricRevision(winner) };
    }
    try {
      sharedSignal.throwIfAborted();
      const find = context.services?.lookupLyrics ?? findTrackLyricDocument;
      const document = await find(context, claimed, { signal: sharedSignal, targetLanguage: policy.targetLanguage });
      if (!document) return { artifact: null, version: lyricRevision(claimed) };
      sharedSignal.throwIfAborted();
      const { artifact } = await buildReadyLyricArtifact(claimed, document, { targetLanguage: policy.targetLanguage });
      const hasTargetTranslation = artifact.translation && completeTargetTranslation(document, claimed, policy.targetLanguage) && lyricTranslationLanguageMatches(
        storedLyricTranslationLanguage(artifact.translation), policy.targetLanguage);
      const needsTranslation = resolveLyricTranslationNeed(artifact.original, claimed, policy).state !== 'not_needed';
      const complete = policy.completionEnabled && policy.automaticCompletionEnabled && !hasTargetTranslation && needsTranslation
        && typeof context.executionContext?.waitUntil === 'function' && await automaticCompletion(context, policy.aiProfileId).catch(() => null);
      if (complete) {
        // An incomplete new source layer must not hide the pending completion.
        artifact.translation = null;
        artifact.aiCompletion = { status: 'pending', updatedAt: artifact.updatedAt };
      }
      const { artifact: saved, ...version } = await publishLyric(context, claimed, artifact, lookup);
      if (complete) queueTranslation(context, claimed, { artifact: saved, ...version }, policy, complete);
      return { artifact: saved, version };
    } catch (error) {
      if (error?.code !== 'LYRIC_RESULT_CHANGED') throw error;
      // Only release the lease this request obtained. A newer publication is independent.
      await releaseAutomaticLyricsClaim(context, claimed);
      const winner = await readLyricTrack(context, record.id);
      return { artifact: await readPublishedLyric(context.env, winner), version: lyricRevision(winner) };
    }
  }, { signal, executionContext: context.executionContext });
}
