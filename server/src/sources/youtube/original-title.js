import { TRACK_ID_PREFIX, YOUTUBE_SOURCE_ID } from './core.js';

// Smart content locale enriches display titles through youtube.com/oembed.
const completedTitles = new Map();
let nextGeneration = 0;
const MAX_BYTES = 64 * 1024;
const MAX_ENTRIES = 500;
const MAX_REQUESTS = 20;
const CONCURRENCY = 4;

const abortReason = () => new DOMException('Original-title enrichment ended', 'AbortError');
const cancel = body => {
  try {
    void body?.cancel().catch(() => {});
  } catch {
    // Already released.
  }
};

function extractTrackVideoId(track) {
  if (!track || track.source !== YOUTUBE_SOURCE_ID) return null;
  if (typeof track.sourceId === 'string' && /^[A-Za-z0-9_-]{11}$/u.test(track.sourceId)) {
    return track.sourceId;
  }
  if (typeof track.id === 'string' && track.id.startsWith(TRACK_ID_PREFIX)) {
    const raw = track.id.slice(TRACK_ID_PREFIX.length);
    return /^[A-Za-z0-9_-]{11}$/u.test(raw) ? raw : null;
  }
  return null;
}

function requestSlots() {
  let active = 0;
  const waiting = [];
  const pump = () => {
    while (active < CONCURRENCY && waiting.length) {
      const ticket = waiting.shift();
      ticket.signal.removeEventListener('abort', ticket.abort);
      active++;
      let released = false;
      ticket.resolve(() => {
        if (released) return;
        released = true;
        active--;
        pump();
      });
    }
  };
  return signal => new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortReason());
      return;
    }
    const ticket = {
      signal,
      resolve,
      abort: () => {
        const index = waiting.indexOf(ticket);
        if (index >= 0) waiting.splice(index, 1);
        reject(abortReason());
      },
    };
    waiting.push(ticket);
    signal.addEventListener('abort', ticket.abort, { once: true });
    pump();
  });
}

function cacheResult(cache, id, generation, publisher, now) {
  if ((cache.get(id)?.generation || 0) > generation) return;
  if (!cache.has(id) && cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value);
  cache.set(id, { publisher, generation, expiresAt: now + (publisher ? 600000 : 30000) });
}

const creditKey = value => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
const versionLabel = /\b(?:live|remix|version|acoustic|instrumental|remaster(?:ed)?|edit|cover|feat)\b|カバー|现场|現場/iu;
const eastAsian = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const videoSuffix = /(?:\s*[(【\[]\s*(?:official\s+)?(?:hd\s+|4k\s+)?(?:music video|video|mv|official audio|official visualizer|lyric video)\s*[)】\]]|\s+official (?:music video|video|mv|audio|lyric video))$/iu;

// A video title is evidence for this recording, but its channel and video
// packaging are not part of the song name. Never infer a name from language.
function songTitle(track, publisher) {
  const { title, author } = publisher;
  const stripped = title.replace(videoSuffix, '').trim();
  const credits = [track.artist, ...(track.artists || []).map(artist => artist.name),
    author.replace(/(?:VEVO| - Topic)$/iu, '')].filter(Boolean).map(creditKey);
  // Topic uploads sometimes expose only the romanized suffix via oEmbed.
  // Keep the catalog's own prefix (including any English subtitle). A bare
  // Latin publisher title must not erase an existing Japanese title.
  const musicTitle = track.title?.trim() || '';
  const suffix = ' - ' + stripped;
  if (author.endsWith(' - Topic') && musicTitle.endsWith(suffix) && !versionLabel.test(stripped)
    && /\p{Script=Latin}/u.test(stripped) && !eastAsian.test(stripped)) {
    const prefix = musicTitle.slice(0, -suffix.length).trim();
    if (eastAsian.test(prefix) && !credits.includes(creditKey(prefix))) return prefix;
  }
  const quoted = /^(.+?)「([^「」]+)」$/u.exec(stripped);
  const split = quoted || /^(.+?)\s+[-–—]\s+(.+)$/u.exec(stripped);
  let candidate = stripped;
  if (split && credits.includes(creditKey(split[1]))) {
    candidate = split[2].trim();
  } else if (split) {
    // Could be an uncredited uploader, collaboration or a reversed title.
    return null;
  }
  if (!candidate || /(?:\s[|｜]\s|\b(?:official (?:music )?video|lyrics? video|full album)\b|[[(]reaction[)\]])/iu.test(candidate)) return null;
  if ((track.language === 'ja' || /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(musicTitle))
    && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(musicTitle)
    && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(candidate)) return null;
  // Keep the music catalog's version when a video would lose that distinction.
  const version = musicTitle.match(/[（(\[【]([^）)\]】]+)[）)\]】]$/u)?.[1]
    ?? musicTitle.match(/\s+[-–—]\s+(.+)$/u)?.[1];
  if (version && versionLabel.test(version)
    && !creditKey(candidate).includes(creditKey(version))) return null;
  return candidate;
}

async function publisherTitle(id, signal, fetchImpl) {
  const url = new URL('https://www.youtube.com/oembed');
  url.searchParams.set('url', 'https://www.youtube.com/watch?v=' + id);
  url.searchParams.set('format', 'json');
  let reader;
  const stopBody = () => cancel(reader);
  signal.addEventListener('abort', stopBody, { once: true });
  try {
    const response = await fetchImpl(url, {
      redirect: 'manual',
      credentials: 'omit',
      headers: { Accept: 'application/json' },
      signal,
    });
    if (signal.aborted) {
      cancel(response.body);
      throw abortReason();
    }
    const declaredLength = Number(response.headers.get('Content-Length'));
    const contentType = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
    if (
      !response.ok
      || contentType !== 'application/json'
      || (Number.isFinite(declaredLength) && declaredLength > MAX_BYTES)
      || !response.body
    ) {
      cancel(response.body);
      return null;
    }
    reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) {
        cancel(reader);
        return null;
      }
      chunks.push(value);
    }
    if (signal.aborted) throw abortReason();
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    const embeddedId = typeof data?.html === 'string'
      ? /\/embed\/([\w-]{11})(?![\w-])/u.exec(data.html)?.[1] : null;
    if (embeddedId && embeddedId !== id) return null;
    return data?.provider_name === 'YouTube'
      && data.type === 'video'
      && typeof data.title === 'string'
      && data.title.trim()
      && data.title.length <= 1000
      && !/[\u0000-\u001f\u007f]/u.test(data.title)
      ? { title: data.title.trim(), author: typeof data.author_name === 'string' ? data.author_name.trim() : '' }
      : null;
  } finally {
    signal.removeEventListener('abort', stopBody);
    try {
      reader?.releaseLock();
    } catch {
      // A canceled read may still be settling.
    }
  }
}

function titleWork(id, fetchImpl, cache, now, pending, acquire) {
  const controller = new AbortController();
  const generation = ++nextGeneration;
  const entry = { controller, users: 0, promise: null };
  let abort;
  let release;
  const interrupted = new Promise((_, reject) => {
    abort = () => reject(abortReason());
    controller.signal.addEventListener('abort', abort, { once: true });
  });
  const load = async () => {
    release = await acquire(controller.signal);
    if (controller.signal.aborted) throw abortReason();
    return publisherTitle(id, controller.signal, fetchImpl);
  };
  entry.promise = Promise.race([load(), interrupted])
    .catch(() => null)
    .then(publisher => {
      if (!controller.signal.aborted) cacheResult(cache, id, generation, publisher, now());
      return publisher;
    })
    .finally(() => {
      controller.signal.removeEventListener('abort', abort);
      release?.();
      if (pending.get(id) === entry) pending.delete(id);
    });
  pending.set(id, entry);
  return entry;
}

function subscribe(entry, signal) {
  if (signal.aborted) {
    if (!entry.users) entry.controller.abort();
    return Promise.resolve(null);
  }
  entry.users++;
  return new Promise(resolve => {
    let ended = false;
    const finish = title => {
      if (ended) return;
      ended = true;
      signal.removeEventListener('abort', onAbort);
      entry.users--;
      resolve(title);
    };
    const onAbort = () => {
      finish(null);
      if (!entry.users) entry.controller.abort();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    entry.promise.then(finish);
  });
}

export function createOriginalTitleResolver({
  fetchImpl = fetch,
  now = Date.now,
  timeoutMs = 1200,
  cache = completedTitles,
} = {}) {
  const pending = new Map();
  const acquire = requestSlots();
  const budgetMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, 1500) : 1200;

  return async function enrichDisplayTitles(tracks, { signal } = {}) {
    const results = [...tracks];
    if (!tracks.length || signal?.aborted) return results;
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(onAbort, budgetMs);
    let cursor = 0;
    let requests = 0;

    try {
      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, tracks.length) }, async () => {
          while (!controller.signal.aborted && cursor < tracks.length) {
            const index = cursor++;
            const track = tracks[index];
            const id = extractTrackVideoId(track);
            if (!id) continue;

            const cached = cache.get(id);
            let publisher;
            if (cached && cached.expiresAt > now()) {
              publisher = cached.publisher;
            } else {
              if (cached) cache.delete(id);
              let entry = pending.get(id);
              if (entry?.controller.signal.aborted) {
                pending.delete(id);
                entry = null;
              }
              if (!entry) {
                if (requests >= MAX_REQUESTS) continue;
                requests++;
                entry = titleWork(id, fetchImpl, cache, now, pending, acquire);
              }
              publisher = await subscribe(entry, controller.signal);
            }
            const title = publisher && songTitle(track, publisher);
            if (!controller.signal.aborted && title) {
              results[index] = { ...track, title, displayTitle: title };
            }
          }
        }),
      );
      return results;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  };
}
