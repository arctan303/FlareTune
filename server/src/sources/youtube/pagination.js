import { YouTubeError } from './core.js';
import { artistResult, item, searchResult, withCleanAlbumFields, withCleanArtistFields, withCleanTrackFields } from './normalize.js';

const searches = new Map();
const artists = new Map();
let nextGeneration = 0;
const MAX_ITEMS = 1000;

export class SearchContinuationError extends Error {
  constructor(cause) {
    super('YOUTUBE_SEARCH_CONTINUATION_UNAVAILABLE', { cause });
  }
}

export function pageOptions(offset = 0, limit = 20, { allowShortLastPage = false } = {}) {
  if (
    !Number.isSafeInteger(offset)
    || offset < 0
    || !Number.isSafeInteger(limit)
    || limit < 1
    || limit > 100
    || offset >= MAX_ITEMS
    || (!allowShortLastPage && offset + limit > MAX_ITEMS)
  ) {
    throw new YouTubeError('INVALID_REQUEST', 400, 'Invalid YouTube pagination parameters');
  }
  return { offset, limit, end: Math.min(offset + limit, MAX_ITEMS) };
}

async function cached(map, key, create) {
  const prior = map.get(key);
  if (prior && prior.at > Date.now() - 300000) return snapshot(prior.value);
  const generation = ++nextGeneration;
  const value = { ...await create(), generation, completedPages: 1, cachedAt: Date.now() };
  remember(map, key, value);
  return snapshot(value);
}

function snapshot(entry) {
  return {
    ...entry,
    ...(entry.items ? { items: [...entry.items] } : { tracks: [...entry.tracks] }),
    work: null,
  };
}

function remember(map, key, value) {
  const prior = map.get(key);
  const count = entry => entry.items?.length ?? entry.tracks.length;
  if (value.cachedAt <= Date.now() - 300000) return;
  if (
    prior
    && (
      prior.value.generation > value.generation
      || (prior.value.generation === value.generation
        && (prior.value.completedPages > value.completedPages
          || (prior.value.completedPages === value.completedPages && count(prior.value) > count(value))))
    )
  ) {
    return;
  }
  if (!map.has(key) && map.size >= 12) map.delete(map.keys().next().value);
  map.set(key, { at: value.cachedAt, value: snapshot(value) });
}

async function extend(entry, end, count, advance) {
  while (entry.work) await entry.work;
  if (count(entry) >= end || !entry.hasMore) return;
  entry.work = (async () => {
    for (let step = 0; step < 3 && count(entry) < end && entry.hasMore; step++) {
      await advance(entry);
      entry.completedPages++;
    }
  })();
  try {
    await entry.work;
  } finally {
    entry.work = null;
  }
}

export async function pagedSearch(yt, query, { filter, hl, offset = 0, limit = 20, cacheNamespace = '' }) {
  const options = pageOptions(offset, limit, { allowShortLastPage: filter === 'song' });
  const key = JSON.stringify([cacheNamespace, hl, filter, query]);
  const entry = await cached(searches, key, async () => {
    const page = await yt.music.search(query, { type: filter });
    const value = searchResult(page, { filter });
    return { page, sections: value.sections, items: value.items, hasMore: value.hasMore, work: null };
  }).catch(error => {
    if (filter === 'song' && offset > 0) throw new SearchContinuationError(error);
    throw error;
  });

  let continuationError;
  try {
    await extend(entry, options.end, value => value.items.length, async value => {
      const page = await value.page.getContinuation();
      const next = searchResult(page, { filter });
      value.items.push(...next.items.slice(0, MAX_ITEMS - value.items.length));
      value.hasMore = next.hasMore && value.items.length < MAX_ITEMS;
      value.page = page;
    });
  } catch (error) {
    if (filter !== 'song') throw error;
    continuationError = new SearchContinuationError(error);
    if (offset >= entry.items.length) throw continuationError;
  } finally {
    remember(searches, key, entry);
  }

  if (offset >= entry.items.length && entry.hasMore) {
    throw new YouTubeError('CONFLICT', 409, 'YouTube search pagination requires restart');
  }
  const items = [...entry.items];
  return {
    sections: entry.sections,
    items,
    tracks: items.filter(n => n.kind === 'song').map(withCleanTrackFields),
    artists: items.filter(n => n.kind === 'artist').map(withCleanArtistFields),
    albums: items.filter(n => n.kind === 'album').map(withCleanAlbumFields),
    hasMore: entry.hasMore || items.length > options.end,
    ...(continuationError ? { continuationError } : {}),
  };
}

function continuationOf(shelf) {
  return shelf?.continuation || Array.from(shelf?.contents || []).find(n => n.type === 'ContinuationItem')?.endpoint || null;
}

async function nextArtistShelf(yt, cursor) {
  const page = typeof cursor === 'string'
    ? await yt.actions.execute('/browse', { continuation: cursor, client: 'YTMUSIC', parse: true })
    : await cursor.call(yt.actions, { client: 'YTMUSIC', parse: true });
  if (page.continuation_contents) return page.continuation_contents;
  const appended = Array.from(page.on_response_received_actions || []).find(n => n.type === 'AppendContinuationItemsAction');
  if (appended) return appended;
  throw new YouTubeError('SOURCE_UNAVAILABLE', 502, 'YouTube artist continuation unavailable');
}

export async function pagedArtist(yt, id, { hl, offset = 0, limit = 20, cacheNamespace = '' }) {
  const options = pageOptions(offset, limit);
  const key = JSON.stringify([cacheNamespace, hl, id]);
  const entry = await cached(artists, key, async () => {
    const raw = await yt.music.getArtist(id);
    let first;
    try {
      first = await raw.getAllSongs?.();
    } catch {
      // Keep the visible artist sections.
    }
    const data = artistResult(raw, id, first);
    const cursor = continuationOf(first);
    return { data, tracks: data.tracks, cursor, hasMore: Boolean(cursor), work: null };
  });

  await extend(entry, options.end, value => value.tracks.length, async value => {
    const shelf = await nextArtistShelf(yt, value.cursor);
    const songs = Array.from(shelf.contents || [])
      .map(node => item(node))
      .filter(n => n?.kind === 'song')
      .map(withCleanTrackFields);
    value.tracks.push(...songs.slice(0, MAX_ITEMS - value.tracks.length));
    value.cursor = continuationOf(shelf);
    value.hasMore = Boolean(value.cursor) && value.tracks.length < MAX_ITEMS;
  });

  remember(artists, key, entry);
  if (offset >= entry.tracks.length && entry.hasMore) {
    throw new YouTubeError('CONFLICT', 409, 'YouTube artist pagination requires restart');
  }
  return {
    ...entry.data,
    tracks: [...entry.tracks],
    total: entry.tracks.length,
    hasMore: entry.hasMore || entry.tracks.length > options.end,
  };
}
