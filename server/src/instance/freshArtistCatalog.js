import { formatUnifiedArtist } from '../sources/registry.js';
import { InstanceRequestError } from './freshAuth.js';
import { readArtistLinks } from './freshArtistLinks.js';

async function storedArtists(db, ids) {
  if (!ids.length) return [];
  const { results } = await db.prepare(`SELECT * FROM artists WHERE id IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(ids)).all();
  return results.map(formatUnifiedArtist);
}

export async function withLinkedArtistCards(context, data, sourceFilter) {
  if (!data.artists?.length) return data;
  const { links } = await readArtistLinks(context);
  const primaryIds = new Set(Object.values(links));
  const visiblePrimary = data.artists.map(artist => links[artist.id] ?? artist.id).filter(id => primaryIds.has(id));
  if (!visiblePrimary.length) return data;
  const primary = new Map((await storedArtists(context.db, [...new Set(visiblePrimary)])).map(row => [row.id, row]));
  const artists = new Map();
  for (const artist of data.artists) {
    const group = primary.get(links[artist.id] ?? artist.id);
    const id = sourceFilter ? artist.id : group?.id ?? artist.id;
    if (!artists.has(id)) {
      const display = sourceFilter ? artist : group ?? artist;
      artists.set(id, group ? { ...display, coverUrl: display.coverUrl || artist.coverUrl, canonicalArtistId: group.id } : artist);
    } else if (!artists.get(id).coverUrl && artist.coverUrl) {
      artists.set(id, { ...artists.get(id), coverUrl: artist.coverUrl });
    }
  }
  return { ...data, artists: [...artists.values()] };
}

const distinctArtistsCatalogItems = items => [...new Map(items.map(item => [item.id, item])).values()];

function memberCursors(cursor, members, requested) {
  if (!cursor) return null;
  if (/^\d{1,9}$/u.test(cursor)) {
    const member = requested.source === 'local' ? members.find(item => item.source !== 'local') : requested;
    return new Map(member ? [[member.id, cursor]] : []);
  }
  try {
    if (!/^group_[\w-]{1,4096}$/u.test(cursor)) throw new TypeError();
    const raw = cursor.slice(6).replace(/-/gu, '+').replace(/_/gu, '/');
    const entries = JSON.parse(atob(raw));
    if (!Array.isArray(entries) || entries.length > members.length || entries.some(entry => !Array.isArray(entry)
      || entry.length !== 2 || !members.some(member => member.id === entry[0] && member.source !== 'local')
      || typeof entry[1] !== 'string' || !/^[\x21-\x7e]{1,512}$/u.test(entry[1]))) throw new TypeError();
    if (new Set(entries.map(([id]) => id)).size !== entries.length) throw new TypeError();
    return new Map(entries);
  } catch {
    throw new InstanceRequestError('INVALID_REQUEST', 400, 'Invalid artist cursor');
  }
}

export async function readArtistCatalog(context, id, options, { registry, visit, loadRequested }) {
  const { links } = await readArtistLinks(context);
  const canonicalId = links[id] ?? id;
  const siblings = Object.keys(links).filter(key => links[key] === canonicalId);
  if (!siblings.length || (!visit && options.limit === '1')) return loadRequested(options);

  const groupOrder = [canonicalId, ...siblings];
  const members = (await storedArtists(context.db, groupOrder)).sort((a, b) => groupOrder.indexOf(a.id) - groupOrder.indexOf(b.id));
  const primary = members.find(artist => artist.id === canonicalId);
  const requested = members.find(artist => artist.id === id);
  if (!primary || !requested || members.length < 2) return loadRequested(options);

  const cursors = memberCursors(options.cursor, members, requested);
  const pages = await Promise.allSettled(members.map(async member => {
    if (cursors && !cursors.has(member.id)) return null;
    const deadline = member.source === 'local' ? null : AbortSignal.timeout(5500);
    const signal = deadline && options.signal ? AbortSignal.any([options.signal, deadline]) : deadline ?? options.signal;
    const page = { ...options, signal, cursor: cursors?.get(member.id) ?? null };
    const read = member.id === id ? loadRequested : readOptions => {
      const provider = registry.get(member.source);
      if (!provider?.getArtist) return null;
      return provider.getArtist(context, member.id, readOptions);
    };
    const profile = await read(page);
    return profile?.id === member.id ? profile : null;
  }));
  const profiles = pages.flatMap(page => page.status === 'fulfilled' && page.value ? [page.value] : []);
  if (!profiles.length) {
    const error = pages.find(page => page.status === 'rejected');
    if (error) throw error.reason;
    return null;
  }
  const display = profiles.find(profile => profile.id === canonicalId);
  const primaryCover = primary.source === 'local' ? display?.coverUrl || primary.coverUrl : primary.coverUrl || display?.coverUrl;
  const sourceWarnings = pages.flatMap((page, index) => page.status === 'rejected'
    ? [{ source: members[index].source, code: page.reason?.code || 'SOURCE_UNAVAILABLE' }]
    : []);
  const tracks = distinctArtistsCatalogItems(profiles.flatMap(profile => profile.tracks ?? []));
  const next = profiles.filter(profile => profile.source !== 'local' && profile.nextCursor)
    .map(profile => [profile.id, String(profile.nextCursor)]);
  const nextCursor = next.length ? `group_${btoa(JSON.stringify(next)).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/gu, '')}` : null;
  return { ...requested, name: primary.name,
    coverUrl: primaryCover || members.find(member => member.coverUrl)?.coverUrl || profiles.find(profile => profile.coverUrl)?.coverUrl || null,
    canonicalArtistId: primary.id,
    artistAliases: members,
    tracks,
    albums: distinctArtistsCatalogItems(profiles.flatMap(profile => profile.albums ?? [])),
    total: profiles.reduce((total, profile) => total + (profile.total ?? profile.tracks?.length ?? 0), 0),
    nextCursor, hasMore: Boolean(nextCursor), sourceWarnings };
}
