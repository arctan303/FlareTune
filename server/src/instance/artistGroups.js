import { buildSearchGrams, normalizeSearchText, romanizeKana } from '../sources/normalize.js';
import { formatCoverUrl, formatUnifiedArtist } from '../sources/registry.js';
import { artistPhotoPath } from '../utils/artistPhotoPath.js';

export const GROUP_ID_PATTERN = /^art_grp_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
export const GROUP_REVISION_KEY = 'catalog.artistGroups';
export const MAX_GROUP_MEMBERS = 64;

export const isGroupArtistId = value => typeof value === 'string' && GROUP_ID_PATTERN.test(value);
export const newGroupId = () => `art_grp_${crypto.randomUUID()}`;

export function groupSearchFields(name) {
  const trimmed = String(name ?? '').trim();
  return {
    name: trimmed,
    nameNorm: normalizeSearchText(trimmed),
    romanizedNorm: romanizeKana(trimmed),
    searchGrams: buildSearchGrams(trimmed),
  };
}

export function parseGroupMetadata(raw) {
  let metadata = raw;
  if (typeof raw === 'string') {
    try { metadata = JSON.parse(raw); } catch { metadata = {}; }
  }
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) metadata = {};
  const aliases = Array.isArray(metadata.aliases)
    ? metadata.aliases.filter(alias => typeof alias === 'string' && alias.trim()).map(alias => alias.trim()).slice(0, 64)
    : [];
  return { ...metadata, aliases };
}

const groupRowsSql = `SELECT g.id AS group_id, g.name AS group_name, g.name_norm AS group_name_norm,
    g.romanized_norm AS group_romanized_norm, g.search_grams AS group_search_grams,
    g.cover_ref AS group_cover_ref, g.cover_source_artist_id AS group_cover_source_artist_id,
    g.metadata_json AS group_metadata_json, g.created_at AS group_created_at, g.updated_at AS group_updated_at,
    m.artist_id AS member_artist_id, m.position AS member_position,
    a.source AS member_source, a.source_id AS member_source_id, a.name AS member_name,
    a.cover_ref AS member_cover_ref, a.metadata_json AS member_metadata_json
  FROM artist_groups g
  LEFT JOIN artist_group_members m ON m.group_id = g.id
  LEFT JOIN artists a ON a.id = m.artist_id
  ORDER BY g.created_at, g.id, m.position, m.artist_id`;

export const artistGroupRowsStatement = db => db.prepare(groupRowsSql);

export const artistGroupRevisionStatement = db =>
  db.prepare(`SELECT COALESCE((SELECT revision FROM instance_settings WHERE key = ?), 0) AS revision`)
    .bind(GROUP_REVISION_KEY);

export function memberFromStateRow(row) {
  if (!row.member_artist_id) return null;
  const artist = formatUnifiedArtist({
    id: row.member_artist_id,
    source: row.member_source,
    source_id: row.member_source_id,
    name: row.member_name,
    cover_ref: row.member_cover_ref,
    metadata_json: row.member_metadata_json,
  });
  return { ...artist, position: row.member_position ?? 0 };
}

export function groupCoverUrl({ coverRef, coverSourceArtistId }, members = []) {
  if (coverRef) {
    const url = formatCoverUrl(coverRef);
    if (url) return url;
  }
  if (coverSourceArtistId) {
    const selected = members.find(member => member.id === coverSourceArtistId);
    if (selected?.coverUrl) return selected.coverUrl;
  }
  return members.find(member => member.coverUrl)?.coverUrl ?? null;
}

export function buildGroupFromStateRows(rows) {
  const groups = new Map();
  for (const row of rows) {
    let group = groups.get(row.group_id);
    if (!group) {
      group = {
        id: row.group_id,
        name: row.group_name,
        nameNorm: row.group_name_norm,
        romanizedNorm: row.group_romanized_norm,
        searchGrams: row.group_search_grams,
        coverRef: row.group_cover_ref,
        coverSourceArtistId: row.group_cover_source_artist_id,
        metadata: parseGroupMetadata(row.group_metadata_json),
        createdAt: row.group_created_at,
        updatedAt: row.group_updated_at,
        members: [],
      };
      groups.set(group.id, group);
    }
    const member = memberFromStateRow(row);
    if (member) group.members.push(member);
  }
  for (const group of groups.values()) {
    group.members.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
    group.sources = [...new Set(group.members.map(member => member.source).filter(Boolean))];
    group.coverUrl = groupCoverUrl(group, group.members);
  }
  return groups;
}

export function groupProfile(group, { includeMembers = false } = {}) {
  const photoState = group.metadata?.artistPhotos;
  const photo = artistPhotoPath(group.id, photoState?.photo?.ref, photoState?.revision);
  return {
    id: group.id,
    source: null,
    sourceId: group.id,
    name: group.name,
    coverUrl: photo || group.coverUrl || null,
    ...(photo ? { photoUrl: photo } : {}),
    canonicalArtistId: group.id,
    canonicalSource: null,
    merged: true,
    sources: group.sources ?? [],
    metadata: { aliases: group.metadata?.aliases ?? [] },
    ...(includeMembers ? { artistAliases: group.members } : {}),
  };
}

export function buildArtistGroupState(rows, revision = 0) {
  const groups = buildGroupFromStateRows(rows);
  const links = {};
  const list = [...groups.values()];
  for (const group of list) {
    for (const member of group.members) links[member.id] = group.id;
  }
  return { revision, links, groups: Object.fromEntries(groups), list };
}

export async function readArtistLinksState(db) {
  const queries = [artistGroupRowsStatement(db), artistGroupRevisionStatement(db)];
  const pages = typeof db.batch === 'function'
    ? await db.batch(queries)
    : await Promise.all(queries.map(query => query.all()));
  const rows = pages[0]?.results ?? [];
  const revision = pages[1]?.results?.[0]?.revision ?? 0;
  return buildArtistGroupState(rows, revision);
}

export async function readArtistGroup(db, id) {
  if (!isGroupArtistId(id)) return null;
  const groupQuery = db.prepare('SELECT * FROM artist_groups WHERE id = ?').bind(id);
  const memberQuery = db.prepare(`SELECT a.*, m.position AS member_position
    FROM artist_group_members m JOIN artists a ON a.id = m.artist_id
    WHERE m.group_id = ? ORDER BY m.position, m.artist_id`).bind(id);
  const pages = typeof db.batch === 'function'
    ? await db.batch([groupQuery, memberQuery])
    : await Promise.all([groupQuery.all(), memberQuery.all()]);
  const row = pages[0]?.results?.[0];
  if (!row) return null;
  const members = (pages[1]?.results ?? []).map(memberRow => ({
    ...formatUnifiedArtist(memberRow), position: memberRow.member_position ?? 0,
  }));
  const group = {
    id: row.id,
    name: row.name,
    nameNorm: row.name_norm,
    romanizedNorm: row.romanized_norm,
    searchGrams: row.search_grams,
    coverRef: row.cover_ref,
    coverSourceArtistId: row.cover_source_artist_id,
    metadata: parseGroupMetadata(row.metadata_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    members,
  };
  group.sources = [...new Set(members.map(member => member.source).filter(Boolean))];
  group.coverUrl = groupCoverUrl(group, members);
  return group;
}

export function groupRecord(group) {
  return {
    id: group.id,
    name: group.name,
    aliases: group.metadata?.aliases ?? [],
    coverSourceArtistId: group.coverSourceArtistId ?? null,
    coverRef: group.coverRef ?? null,
    coverUrl: group.coverUrl ?? null,
    sources: group.sources ?? [],
    members: group.members.map(member => ({
      id: member.id,
      source: member.source,
      sourceId: member.sourceId,
      name: member.name,
      coverUrl: member.coverUrl ?? null,
      thumbnailUrl: member.thumbnailUrl ?? null,
      position: member.position ?? 0,
    })),
    createdAt: group.createdAt,
    updatedAt: group.updatedAt,
  };
}

export function groupDetail(group, extra = {}) {
  const profile = groupProfile(group, { includeMembers: true });
  return {
    ...profile,
    ...extra,
    group: groupRecord(group),
  };
}
