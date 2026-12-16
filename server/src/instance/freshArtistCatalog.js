import { decodeCursor, encodeCursor } from '../sources/cursor.js';
import { formatUnifiedArtist } from '../sources/registry.js';
import { InstanceRequestError } from './freshAuth.js';
import { readArtistLinks } from './freshArtistLinks.js';

async function storedArtists(db, ids) {
  if (!ids.length) return [];
  const { results } = await db.prepare(`SELECT * FROM artists WHERE id IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(ids)).all();
  return results.map(formatUnifiedArtist);
}

export async function withLinkedArtistCards(context, data, sourceFilter, knownLinks, knownArtists) {
  if (!data.artists?.length) return data;
  const { links } = knownLinks ? { links: knownLinks } : await readArtistLinks(context);
  const primaryIds = new Set(Object.values(links));
  const visiblePrimary = data.artists.map(artist => links[artist.id] ?? artist.id).filter(id => primaryIds.has(id));
  if (!visiblePrimary.length) return data;
  const primary = knownArtists ?? new Map();
  const missing = [...new Set(visiblePrimary)].filter(id => !primary.has(id));
  for (const artist of await storedArtists(context.db, missing)) primary.set(artist.id, artist);
  const artists = new Map();
  for (const artist of data.artists) {
    const owner = links[artist.id] ?? artist.id;
    const group = primaryIds.has(owner) ? primary.get(owner) : undefined;
    const id = group?.id ?? artist.id;
    if (!artists.has(id)) {
      const display = sourceFilter ? artist : group ?? artist;
      artists.set(id, group ? { ...display, coverUrl: display.coverUrl || artist.coverUrl, canonicalArtistId: group.id, canonicalSource: group.source, merged: true } : artist);
    } else if (!artists.get(id).coverUrl && artist.coverUrl) {
      artists.set(id, { ...artists.get(id), coverUrl: artist.coverUrl });
    }
  }
  return { ...data, artists: [...artists.values()] };
}

const distinctArtistsCatalogItems = items => [...new Map(items.map(item => [item.id, item])).values()];

const remotePageSize = 3;

// Local credits are loaded together. Visit only a bounded set of provider
// channels per request and resume their cursors before opening new channels.
function memberPage(cursor, remote, requested, revision) {
  let start = 0;
  const active = new Map();
  if (cursor && /^\d{1,9}$/u.test(cursor)) {
    const member = requested.source === 'local' ? remote[0] : requested;
    if (member) active.set(member.id, cursor);
    start = remote.length;
  } else if (cursor) {
    const bad = () => new InstanceRequestError('INVALID_REQUEST', 400, 'Invalid artist cursor');
    if (!/^group_[\w-]{1,4096}$/u.test(cursor)) throw bad();
    const state = decodeCursor(cursor.slice(6));
    const legacy = Array.isArray(state);
    if (!legacy && state?.revision !== revision) {
      if (!Number.isSafeInteger(state?.revision)) throw bad();
      throw new InstanceRequestError('REVISION_CONFLICT', 409, 'Artist links changed');
    }
    const entries = legacy ? state : state.pages;
    start = legacy ? remote.length : state.start;
    if (!Number.isSafeInteger(start) || start < 0 || start > remote.length
      || !Array.isArray(entries) || entries.length > remotePageSize) throw bad();
    for (const entry of entries) {
      if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[1] !== 'string'
        || !/^[\x21-\x7e]{1,512}$/u.test(entry[1])) throw bad();
      const id = entry[0];
      if (active.has(id) || !remote.slice(0, start).some(member => member.id === id)) throw bad();
      active.set(id, entry[1]);
    }
  }
  while (active.size < remotePageSize && start < remote.length) active.set(remote[start++].id, null);
  const next = profiles => {
    const pages = profiles.filter(profile => profile.source !== 'local' && profile.nextCursor)
      .map(profile => [profile.id, String(profile.nextCursor)]);
    return pages.length || start < remote.length ? 'group_' + encodeCursor({ revision, start, pages }) : null;
  };
  return { active, next, pending: start < remote.length };
}

export async function readArtistCatalog(context, id, options, { registry, visit, loadRequested }) {
  const { links, revision } = await readArtistLinks(context);
  const canonicalId = links[id] ?? id;
  const siblings = Object.keys(links).filter(key => links[key] === canonicalId);
  if (!siblings.length || (!visit && options.limit === '1')) return loadRequested(options);

  const groupOrder = [canonicalId, ...siblings];
  const order = new Map(groupOrder.map((key, index) => [key, index]));
  const members = (await storedArtists(context.db, groupOrder)).sort((a, b) => order.get(a.id) - order.get(b.id));
  const primary = members.find(artist => artist.id === canonicalId);
  const requested = members.find(artist => artist.id === id);
  if (!primary || !requested || members.length < 2) return loadRequested(options);

  const localIds = members.filter(member => member.source === 'local').map(m => m.id);
  const localId = requested.source === 'local' ? id : localIds[0];
  const group = memberPage(options.cursor, members.filter(m => m.source !== 'local'), requested, revision);
  const current = members.filter(m => m.source === 'local' ? !options.cursor && m.id === localId : group.active.has(m.id));
  const pages = await Promise.allSettled(current.map(async member => {
    const deadline = member.source === 'local' ? null : AbortSignal.timeout(5500);
    const signal = deadline && options.signal ? AbortSignal.any([options.signal, deadline]) : deadline ?? options.signal;
    const page = { ...options, signal, cursor: group.active.get(member.id) ?? null,
      ...(member.source === 'local' && localIds.length > 1 && { localArtistIds: localIds }) };
    const read = member.id === id ? loadRequested : readOptions => {
      const provider = registry.get(member.source);
      if (!provider?.getArtist) return null;
      return provider.getArtist(context, member.id, readOptions);
    };
    const profile = await read(page);
    return profile?.id === member.id ? profile : null;
  }));
  const profiles = pages.flatMap(page => page.status === 'fulfilled' && page.value ? [page.value] : []);
  if (!profiles.length && !group.pending) {
    const error = pages.find(page => page.status === 'rejected');
    if (error) throw error.reason;
    return null;
  }
  const display = profiles.find(profile => profile.id === canonicalId);
  const primaryCover = primary.source === 'local' ? display?.coverUrl || primary.coverUrl : primary.coverUrl || display?.coverUrl;
  // A requested offline member may have returned its stored identity rather
  // than throwing. Preserve that warning whichever group link was opened.
  const warnings = pages.flatMap((page, index) => page.status === 'rejected'
    ? [{ source: current[index].source, code: page.reason?.code || 'SOURCE_UNAVAILABLE' }]
    : page.value?.sourceWarnings ?? []);
  const sourceWarnings = [...new Map(warnings.map(w => [w.source + '/' + w.code, w])).values()];
  const tracks = distinctArtistsCatalogItems(profiles.flatMap(profile => profile.tracks ?? []));
  const nextCursor = group.next(profiles);
  return { ...requested, name: primary.name,
    coverUrl: primaryCover || members.find(member => member.coverUrl)?.coverUrl || profiles.find(profile => profile.coverUrl)?.coverUrl || null,
    canonicalArtistId: primary.id, canonicalSource: primary.source,
    artistAliases: members,
    tracks,
    albums: distinctArtistsCatalogItems(profiles.flatMap(profile => profile.albums ?? [])),
    total: profiles.reduce((total, profile) => total + (profile.total ?? profile.tracks?.length ?? 0), 0),
    nextCursor, hasMore: Boolean(nextCursor), sourceWarnings };
}
