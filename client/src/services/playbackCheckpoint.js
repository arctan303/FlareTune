import { getApiBaseUrl } from './apiBase.js';
import { authenticatedFetch } from './authenticatedFetch.js';
import { isPlayableSong, trackToSong } from '../utils.js';
import { stripAudioQuality } from '../../../shared/audioQuality.js';

export const MAX_CHECKPOINT_QUEUE_TRACKS = 50;
export const MAX_CHECKPOINT_POSITION_SEC = 86_400;
const DEVICE_ID_STORAGE_KEY = 'flaretune:playback-device-id:v1';
const TRACK_ID_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;

let fallbackDeviceId = null;

function generateRandomDeviceId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `web-${globalThis.crypto.randomUUID()}`;
  }
  return `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function getOrCreatePlaybackDeviceId(storage = globalThis.localStorage) {
  try {
    const existing = storage?.getItem?.(DEVICE_ID_STORAGE_KEY);
    if (typeof existing === 'string' && existing.trim().length > 0 && existing.length <= 128) {
      return existing.trim();
    }
    const created = generateRandomDeviceId();
    storage?.setItem?.(DEVICE_ID_STORAGE_KEY, created);
    return created;
  } catch {
    if (!fallbackDeviceId) fallbackDeviceId = generateRandomDeviceId();
    return fallbackDeviceId;
  }
}

export function detectPlaybackDeviceLabel() {
  return 'Web';
}

export function isValidCheckpointTrackId(id) {
  return typeof id === 'string' && TRACK_ID_PATTERN.test(id);
}

export function clampCheckpointPosition(positionSec) {
  const value = Number(positionSec);
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.round(Math.min(MAX_CHECKPOINT_POSITION_SEC, value) * 1000) / 1000;
}

export function buildPlaybackCheckpointPayload({
  currentSong,
  playlist = [],
  progress = 0,
  deviceId = '',
  deviceLabel = '',
} = {}) {
  const trackId = typeof currentSong?.id === 'string' ? currentSong.id.trim() : '';
  if (!isValidCheckpointTrackId(trackId)) return null;

  const deduped = [];
  const seen = new Set();
  for (const item of Array.isArray(playlist) ? playlist : []) {
    const id = typeof item?.id === 'string' ? item.id.trim() : '';
    if (!isValidCheckpointTrackId(id) || seen.has(id)) continue;
    seen.add(id);
    deduped.push(id);
    if (deduped.length >= MAX_CHECKPOINT_QUEUE_TRACKS) break;
  }
  if (!seen.has(trackId)) {
    if (deduped.length >= MAX_CHECKPOINT_QUEUE_TRACKS) deduped.pop();
    deduped.unshift(trackId);
  }
  const queueIndex = Math.max(0, deduped.indexOf(trackId));

  return {
    trackId,
    positionSec: clampCheckpointPosition(progress),
    queueTrackIds: deduped,
    queueIndex,
    deviceId: String(deviceId || '').slice(0, 128),
    deviceLabel: String(deviceLabel || '').slice(0, 120),
  };
}

export function checkpointFingerprint(payload) {
  if (!payload || !payload.trackId) return '';
  return [
    payload.trackId,
    payload.queueIndex ?? 0,
    Array.isArray(payload.queueTrackIds) ? payload.queueTrackIds.join(',') : '',
  ].join('|');
}

export function formatCheckpointTime(seconds) {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export async function putPlaybackCheckpoint(
  payload,
  {
    base = getApiBaseUrl(),
    fetchImpl,
    keepalive = false,
    authSession,
  } = {},
) {
  const accountId = authSession?.user?.accountId || '';
  const csrfToken = authSession?.csrfToken || '';
  if (!authSession?.authenticated || !accountId || !csrfToken) return null;

  const response = await authenticatedFetch(
    `${base}/api/account/playback-checkpoint`,
    {
      method: 'PUT',
      credentials: 'include',
      cache: 'no-store',
      keepalive: Boolean(keepalive),
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Requested-With': 'FlareTune',
        'X-CSRF-Token': csrfToken,
        'X-FlareTune-Expected-Account': accountId,
      },
      body: JSON.stringify(payload),
    },
    fetchImpl,
  );
  const body = await response.json().catch(() => null);
  if (!response.ok || body?.ok !== true) return null;
  return body.data?.checkpoint ?? null;
}

export async function fetchPlaybackCheckpoint({
  base = getApiBaseUrl(),
  fetchImpl,
  authSession,
  summaryOnly = false,
} = {}) {
  const accountId = authSession?.user?.accountId || '';
  if (!authSession?.authenticated || !accountId) return null;

  const response = await authenticatedFetch(
    `${base}/api/account/playback-checkpoint${summaryOnly ? '?summary=1' : ''}`,
    {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      signal: AbortSignal.timeout(8_000),
      headers: {
        Accept: 'application/json',
        'X-FlareTune-Expected-Account': accountId,
      },
    },
    fetchImpl,
  );
  if (summaryOnly && !response.ok && response.status !== 404) {
    throw new Error('Playback checkpoint summary is unavailable');
  }
  const body = await response.json().catch(() => null);
  if (!response.ok || body?.ok !== true) return null;
  return body.data?.checkpoint ?? null;
}

function playableCheckpointSong(track, unavailableSet) {
  if (typeof track?.id !== 'string' || unavailableSet.has(track.id) || track.capabilities?.stream === false) return null;
  if (track.availability && track.availability.status && track.availability.status !== 'available') {
    return null;
  }
  const unified = Object.hasOwn(track, 'mediaUrl');
  if (unified && (typeof track.mediaUrl !== 'string' || !track.mediaUrl.trim())) return null;
  const rawSong = unified ? trackToSong(track) : track;
  const audioUrl = typeof rawSong?.audio_url === 'string' ? stripAudioQuality(rawSong.audio_url) : rawSong?.audio_url;
  const song = audioUrl !== rawSong?.audio_url ? { ...rawSong, audio_url: audioUrl } : rawSong;
  return isPlayableSong(song) ? song : null;
}

export function planCheckpointRestore(checkpoint) {
  if (!checkpoint || typeof checkpoint !== 'object') {
    return {
      playableQueue: [],
      targetSong: null,
      positionSec: 0,
      skippedCount: 0,
      originalTrackSkipped: false,
    };
  }
  const unavailableSet = new Set(
    Array.isArray(checkpoint.unavailableTrackIds) ? checkpoint.unavailableTrackIds : [],
  );
  const rawQueue = Array.isArray(checkpoint.queueTracks) ? checkpoint.queueTracks : [];
  const playableQueue = [];
  const seen = new Set();
  for (const track of rawQueue) {
    const song = playableCheckpointSong(track, unavailableSet);
    if (!song || seen.has(song.id)) continue;
    seen.add(song.id);
    playableQueue.push(song);
  }

  let targetSong = null;
  const savedSong = playableCheckpointSong(checkpoint.track, unavailableSet);
  if (savedSong) {
    targetSong = playableQueue.find((item) => item.id === savedSong.id) || savedSong;
    if (!seen.has(targetSong.id)) {
      playableQueue.unshift(targetSong);
      seen.add(targetSong.id);
    }
  } else if (playableQueue.length > 0) {
    const orderedIds = Array.isArray(checkpoint.queueTrackIds) && checkpoint.queueTrackIds.length > 0
      ? checkpoint.queueTrackIds : rawQueue.map((track) => track?.id);
    const queueIndex = Number.isInteger(checkpoint.queueIndex) ? checkpoint.queueIndex : 0;
    const fallbackIndex = Math.min(Math.max(0, queueIndex), orderedIds.length);
    const byId = new Map(playableQueue.map((track) => [track.id, track]));
    const fallbackId = orderedIds.slice(fallbackIndex).find((id) => byId.has(id))
      ?? orderedIds.slice(0, fallbackIndex).reverse().find((id) => byId.has(id));
    targetSong = byId.get(fallbackId) ?? playableQueue[0];
  }

  const originalTrackSkipped = Boolean(checkpoint.trackId && (!targetSong || targetSong.id !== checkpoint.trackId));
  const positionSec = originalTrackSkipped ? 0 : clampCheckpointPosition(checkpoint.positionSec);

  return {
    playableQueue,
    targetSong,
    positionSec,
    skippedCount: unavailableSet.size,
    originalTrackSkipped,
  };
}
