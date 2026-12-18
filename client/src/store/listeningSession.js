// Runtime-only provenance. Queue snapshots and restored songs have no evidence
// that a particular artist, playlist or album was deliberately opened.
export function createListeningSession() {
  let queue = null;
  let current = null;
  const idOf = song => String(song?.id || '');

  function begin(song, { list, origin, direct = false, repeat = false } = {}) {
    const id = idOf(song);
    if (list) {
      queue = { ids: new Set(list.map(idOf)), origin, pending: true };
    }
    const fromQueue = !direct && queue?.ids.has(id);
    const repeating = repeat && current?.id === id;
    current = {
      id,
      mode: repeating ? 'repeat' : direct || (fromQueue && queue.pending) ? 'manual' : 'auto',
      origin: repeating ? current.origin : fromQueue ? queue.origin : undefined,
      fromQueue: repeating ? current.fromQueue : Boolean(fromQueue),
    };
    return current;
  }

  return {
    begin,
    current(song) { return current?.id === idOf(song) ? current : begin(song); },
    qualified(session) {
      if (session === current && session.fromQueue && queue) queue.pending = false;
    },
    detach(song) { queue?.ids.delete(idOf(song)); },
    clearQueue() { queue = null; },
    reset() { queue = null; current = null; },
  };
}

export function listeningEventFields({ mode, originKind, originId } = {}) {
  if (!['manual', 'auto', 'repeat'].includes(mode)) return {};
  // An invalid origin rejects the whole server batch. Preserve the actual
  // play and mode if an old link supplies only a display name or source id.
  if (!['artist', 'album', 'playlist'].includes(originKind)
    || typeof originId !== 'string' || !/^[a-zA-Z0-9_-]{1,256}$/u.test(originId)
    || (originKind === 'artist' && !originId.startsWith('art_'))
    || (originKind === 'album' && !originId.startsWith('alb_'))) {
    return { mode };
  }
  return { mode, originKind, originId };
}

// Seek boundaries and pauses move the clock anchor without erasing earned
// seconds. Only a new play occurrence can produce a second receipt.
export function createListeningClock(now = () => performance.now()) {
  let session;
  let subject;
  let position = 0;
  let sampledAt = now();
  let listened = 0;
  let recorded = false;

  function anchor(play, account, time) {
    if (play !== session || account !== subject) {
      session = play;
      subject = account;
      listened = 0;
      recorded = false;
    }
    position = time;
    sampledAt = now();
  }

  return {
    anchor,
    sample(play, account, audio, fallbackDuration) {
      const time = audio.currentTime;
      const changed = play !== session || account !== subject;
      const delta = time - position;
      const elapsed = Math.max(0, now() - sampledAt) / 1000;
      anchor(play, account, time);
      if (changed || recorded || !account || !play?.id || audio.paused || audio.seeking) return false;
      // Background tabs can receive timeupdate less frequently. Reject a
      // position jump that the elapsed time and playback rate cannot explain.
      if (!(delta > 0 && delta <= Math.max(1.5, elapsed * (audio.playbackRate || 1) + 0.35))) return false;
      listened += delta;
      const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : fallbackDuration;
      const threshold = duration > 0 && duration < 60 ? duration / 2 : 30;
      if (listened + 1e-6 < threshold) return false;
      recorded = true;
      return true;
    },
  };
}
