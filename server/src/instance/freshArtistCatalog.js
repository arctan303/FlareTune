import { decodeCursor, encodeCursor } from '../sources/cursor.js';
import { InstanceRequestError } from './freshAuth.js';
import {
  groupDetail, groupProfile, isGroupArtistId, readArtistLinksState,
} from './artistGroups.js';

const distinctArtistsCatalogItems = items => [...new Map(items.map(item => [item.id, item])).values()];

const remotePageSize = 3;
const badCursor = () => new InstanceRequestError('INVALID_REQUEST', 400, 'Invalid artist cursor');

function groupProfileFromState(artist, group, sourceFilter) {
  if (!group) return artist;
  if (sourceFilter) {
    return {
      ...artist,
      canonicalArtistId: group.id,
      canonicalSource: null,
      merged: true,
      sources: group.sources,
    };
  }
  return {
    ...artist,
    ...groupProfile(group),
    coverUrl: group.coverUrl || artist.coverUrl || null,
  };
}

export async function withLinkedArtistCards(context, data, sourceFilter, knownState, knownArtists) {
  if (!data.artists?.length) return data;
  const state = knownState?.links ? knownState : await readArtistLinksState(context.db);
  const { links, groups } = state;
  if (!Object.keys(links).length) return data;
  const artists = new Map();
  for (const artist of data.artists) {
    const owner = links[artist.id] ?? artist.id;
    const group = groups[owner];
    if (!group) {
      if (!artists.has(artist.id)) artists.set(artist.id, artist);
      else if (!artists.get(artist.id).coverUrl && artist.coverUrl) {
        artists.set(artist.id, { ...artists.get(artist.id), coverUrl: artist.coverUrl });
      }
      continue;
    }
    const id = group.id;
    if (!artists.has(id)) {
      artists.set(id, groupProfileFromState(artist, group, sourceFilter));
    } else {
      const current = artists.get(id);
      const cover = current.coverUrl || artist.coverUrl;
      if (cover && cover !== current.coverUrl) artists.set(id, { ...current, coverUrl: cover });
    }
  }
  return { ...data, artists: [...artists.values()] };
}

// Local credits are loaded together. Visit only a bounded set of provider
// channels per request and resume their cursors before opening new channels.
function memberPage(cursor, remote, revision, source) {
  let start = 0;
  const active = new Map();
  if (cursor) {
    if (!/^group_[\w-]{1,4096}$/u.test(cursor)) throw badCursor();
    const state = decodeCursor(cursor.slice(6));
    if (!state || typeof state !== 'object' || Array.isArray(state)) throw badCursor();
    if (state.revision !== revision) {
      if (!Number.isSafeInteger(state.revision)) throw badCursor();
      throw new InstanceRequestError('REVISION_CONFLICT', 409, 'Artist groups changed');
    }
    if ((state.source ?? null) !== (source ?? null)) throw badCursor();
    start = state.start;
    if (!Number.isSafeInteger(start) || start < 0 || start > remote.length
      || !Array.isArray(state.pages) || state.pages.length > remotePageSize) throw badCursor();
    for (const entry of state.pages) {
      if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[1] !== 'string'
        || !/^[\x21-\x7e]{1,512}$/u.test(entry[1])) throw badCursor();
      const id = entry[0];
      if (active.has(id) || !remote.slice(0, start).some(member => member.id === id)) throw badCursor();
      active.set(id, entry[1]);
    }
  }
  while (active.size < remotePageSize && start < remote.length) active.set(remote[start++].id, null);
  const next = profiles => {
    const pages = profiles.filter(profile => profile.source !== 'local' && profile.nextCursor)
      .map(profile => [profile.id, String(profile.nextCursor)]);
    return pages.length || start < remote.length
      ? 'group_' + encodeCursor({ revision, source: source ?? null, start, pages }) : null;
  };
  return { active, next, pending: start < remote.length };
}

async function loadGroupMembers(context, group, activeMembers, options, { registry, state, requestedId, loadRequested }) {
  const localMembers = activeMembers.filter(member => member.source === 'local');
  const externalMembers = activeMembers.filter(member => member.source !== 'local');
  const localIds = localMembers.map(member => member.id);
  const firstPage = !options.cursor;
  const page = memberPage(options.cursor, externalMembers, state.revision, options.source ?? null);
  const order = new Map(activeMembers.map((member, index) => [member.id, index]));
  // The local provider accepts the whole set of local member IDs and returns
  // their combined credits, so one call covers every local member.
  const localTarget = localMembers.find(member => member.id === requestedId) ?? localMembers[0];
  const current = [
    ...(firstPage && localTarget ? [localTarget] : []),
    ...externalMembers.filter(member => page.active.has(member.id)),
  ].sort((left, right) => order.get(left.id) - order.get(right.id));
  const pages = await Promise.allSettled(current.map(async member => {
    const deadline = member.source === 'local' ? null : AbortSignal.timeout(5500);
    const signal = deadline && options.signal ? AbortSignal.any([options.signal, deadline]) : deadline ?? options.signal;
    const memberOptions = {
      ...options, signal,
      cursor: member.source === 'local' ? null : page.active.get(member.id) ?? null,
      ...(member.source === 'local' && localIds.length > 1 && { localArtistIds: localIds }),
    };
    const read = requestedId && member.id === requestedId && loadRequested ? loadRequested
      : readOptions => {
        const provider = registry.get(member.source);
        if (!provider?.getArtist) return null;
        return provider.getArtist(context, member.id, readOptions);
      };
    const profile = await read(memberOptions);
    return profile?.id === member.id ? profile : null;
  }));
  const profiles = pages.flatMap(entry => entry.status === 'fulfilled' && entry.value ? [entry.value] : []);
  const warnings = pages.flatMap((entry, index) => entry.status === 'rejected'
    ? [{ source: current[index].source, code: entry.reason?.code || 'SOURCE_UNAVAILABLE' }]
    : entry.value?.sourceWarnings ?? []);
  const sourceWarnings = [...new Map(warnings.map(item => [item.source + '/' + item.code, item])).values()];
  if (!profiles.length) {
    const error = pages.find(entry => entry.status === 'rejected');
    if (error && firstPage) {
      return { tracks: [], albums: [], nextCursor: null, sourceWarnings, total: 0, profileCover: null };
    }
    if (!page.pending) {
      if (error) throw error.reason;
      return { tracks: [], albums: [], nextCursor: null, sourceWarnings, total: 0, profileCover: null };
    }
  }
  const tracks = distinctArtistsCatalogItems(profiles.flatMap(profile => profile.tracks ?? []));
  const albums = distinctArtistsCatalogItems(profiles.flatMap(profile => profile.albums ?? []));
  const nextCursor = page.next(profiles);
  return {
    tracks, albums, nextCursor, sourceWarnings,
    total: profiles.reduce((total, profile) => total + (profile.total ?? profile.tracks?.length ?? 0), 0),
    profileCover: profiles.find(profile => profile.coverUrl)?.coverUrl ?? null,
  };
}

export async function readArtistCatalog(context, id, options, { registry, visit, loadRequested }) {
  const state = await readArtistLinksState(context.db);
  const { links, groups } = state;
  const groupId = isGroupArtistId(id) ? id : links[id];
  const group = groupId ? groups[groupId] : null;

  if (isGroupArtistId(id)) {
    if (!group) return null;
    const members = group.members;
    const activeMembers = options.source
      ? members.filter(member => member.source === options.source) : members;
    const loaded = await loadGroupMembers(context, group, activeMembers, options, {
      registry, state, requestedId: null, loadRequested,
    });
    const coverUrl = groupProfile(group).coverUrl || members.find(member => member.coverUrl)?.coverUrl || loaded.profileCover || null;
    return {
      ...groupProfile(group),
      ...groupDetail(group),
      id: group.id,
      name: group.name,
      coverUrl,
      canonicalArtistId: group.id,
      canonicalSource: null,
      merged: true,
      artistAliases: members,
      tracks: loaded.tracks,
      albums: loaded.albums,
      total: loaded.total,
      nextCursor: loaded.nextCursor,
      hasMore: Boolean(loaded.nextCursor),
      sourceWarnings: loaded.sourceWarnings,
    };
  }

  if (!group) return loadRequested(options);
  if (!visit && options.limit === '1') return loadRequested(options);

  const requestedMember = group.members.find(member => member.id === id) ?? { id, source: null };
  const activeMembers = options.source
    ? group.members.filter(member => member.source === options.source) : group.members;
  const loaded = await loadGroupMembers(context, group, activeMembers, options, {
    registry, state, requestedId: id, loadRequested,
  });
  const coverUrl = groupProfile(group).coverUrl || group.members.find(member => member.coverUrl)?.coverUrl
    || loaded.profileCover || null;
  return {
    ...requestedMember,
    ...groupProfile(group),
    id,
    source: requestedMember.source ?? null,
    sourceId: requestedMember.sourceId ?? id,
    name: group.name,
    coverUrl,
    canonicalArtistId: group.id,
    canonicalSource: null,
    merged: true,
    sources: group.sources,
    artistAliases: group.members,
    group: groupDetail(group).group,
    tracks: loaded.tracks,
    albums: loaded.albums,
    total: loaded.total,
    nextCursor: loaded.nextCursor,
    hasMore: Boolean(loaded.nextCursor),
    sourceWarnings: loaded.sourceWarnings,
  };
}
