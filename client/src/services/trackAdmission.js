import { instanceRequest } from '../instance/api.js';
import { useUIStore } from '../store/useUIStore.js';
import { isExternalEntity } from '../utils/musicSource.js';

const ADMIT_THRESHOLD_SECONDS = 10;
const pendingByTrack = new Map();
const monotonicNow = () => (typeof performance !== 'undefined' && typeof performance.now === 'function'
  ? performance.now() : Date.now());

export function resetTrackAdmissionSession() {
  pendingByTrack.clear();
}

// A removed catalog recording must drop its in-flight admission promise so the
// same recording can be readmitted after a re-add within the same session.
if (typeof window !== 'undefined') {
  window.addEventListener('flaretune:catalog-song-updated', event => {
    const removedId = event.detail?.removedId;
    if (typeof removedId !== 'string' || !removedId) return;
    for (const key of [...pendingByTrack.keys()]) {
      if (key.endsWith(`:${removedId}`)) pendingByTrack.delete(key);
    }
  });
}

export function createTrackAdmissionClock(now = monotonicNow) {
  let play = null;
  let subject = null;
  let position = 0;
  let sampledAt = now();
  let listened = 0;
  let fired = false;

  function anchor(nextPlay, nextSubject, time) {
    if (nextPlay !== play || nextSubject !== subject) {
      play = nextPlay;
      subject = nextSubject;
      listened = 0;
      fired = false;
    }
    position = time;
    sampledAt = now();
  }

  function trigger() {
    if (fired) return false;
    fired = true;
    return true;
  }

  return {
    reset() {
      play = null; subject = null; position = 0; listened = 0; fired = false; sampledAt = now();
    },
    anchor(nextPlay, nextSubject, time) {
      anchor(nextPlay, nextSubject, time);
    },
    sample(nextPlay, nextSubject, audio, fallbackDuration) {
      const time = audio.currentTime;
      const changed = nextPlay !== play || nextSubject !== subject;
      const previous = position;
      const delta = time - position;
      const elapsed = Math.max(0, now() - sampledAt) / 1000;
      anchor(nextPlay, nextSubject, time);
      if (changed || fired || !nextPlay?.id || !nextSubject || audio.paused || audio.seeking) return false;
      if (!(delta > 0 && delta <= Math.max(1.5, elapsed * (audio.playbackRate || 1) + 0.35))) return false;
      listened += delta;
      // Cumulative listening admits; so does real playback crossing the mark
      // after a mid-track seek (e.g. dragging to 8s and listening to 10s).
      const crossedWhilePlaying = previous + 1e-6 < ADMIT_THRESHOLD_SECONDS
        && time + 1e-6 >= ADMIT_THRESHOLD_SECONDS;
      if (listened + 1e-6 < ADMIT_THRESHOLD_SECONDS && !crossedWhilePlaying) return false;
      if (Number.isFinite(audio.duration) && audio.duration > 0 && audio.duration < ADMIT_THRESHOLD_SECONDS) return false;
      const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : Number(fallbackDuration);
      if (Number.isFinite(duration) && duration > 0 && duration < ADMIT_THRESHOLD_SECONDS) return false;
      return trigger();
    },
    seek(nextPlay, nextSubject, audio) {
      anchor(nextPlay, nextSubject, audio.currentTime);
      if (!nextPlay?.id || !nextSubject || audio.paused || audio.seeking) return false;
      return audio.currentTime >= ADMIT_THRESHOLD_SECONDS && trigger();
    },
    ended(nextPlay, nextSubject, audio, fallbackDuration) {
      anchor(nextPlay, nextSubject, audio?.currentTime ?? 0);
      const duration = Number.isFinite(audio?.duration) && audio.duration > 0
        ? audio.duration : Number(fallbackDuration);
      if (!nextPlay?.id || !nextSubject || !(duration > 0 && duration < ADMIT_THRESHOLD_SECONDS)) return false;
      return trigger();
    },
  };
}

export function requestTrackAdmission(song, { request = instanceRequest } = {}) {
  const session = useUIStore.getState().authSession;
  if (!session?.authenticated || !session.user?.accountId || !session.csrfToken) return null;
  if (!song || typeof song.id !== 'string' || !/^trk_[A-Za-z0-9_-]{1,256}$/u.test(song.id)) return null;
  if (!isExternalEntity(song)) return null;
  const key = `${session.user.accountId}:${song.id}`;
  if (pendingByTrack.has(key)) return pendingByTrack.get(key);
  let task;
  task = Promise.resolve().then(() => request('tracks/admit', {
    method: 'POST', body: { trackId: song.id },
    csrfToken: session.csrfToken, expectedAccountId: session.user.accountId,
  })).catch(() => {
    if (pendingByTrack.get(key) === task) pendingByTrack.delete(key);
    return null;
  });
  pendingByTrack.set(key, task);
  return task;
}
