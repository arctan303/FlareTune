import { normalizeSearchText, romanizeKana } from '../sources/normalize.js';
import { formatUnifiedArtist } from '../sources/registry.js';
import { createValidatedMediaStream } from '../routes/localCatalogMedia.js';
import { resolveLocalMediaKey } from '../sources/local/mediaStream.js';
import { artistPhotoDimensions } from '../utils/artistPhotoDimensions.js';
import { InstanceRequestError } from './freshAuth.js';
import { deleteStoredArtistPhoto } from './freshArtistPhotos.js';
import { registerVisitedExternalArtist } from './freshVisitedArtists.js';
import { resolveRegistry } from './sourceContext.js';
import {
  GROUP_REVISION_KEY, MAX_GROUP_MEMBERS, groupRecord, groupSearchFields,
  isGroupArtistId, newGroupId, parseGroupMetadata, readArtistGroup, readArtistLinksState,
} from './artistGroups.js';

const candidateLimit = 30;
const artistIdPattern = /^art_[A-Za-z0-9_-]{1,252}$/u;
const isArtistId = value => typeof value === 'string' && artistIdPattern.test(value) && !isGroupArtistId(value);
const invalid = () => new InstanceRequestError('INVALID_REQUEST', 400, 'Invalid artist group request');
const conflict = () => new InstanceRequestError('REVISION_CONFLICT', 409, 'Artist groups changed');
const missing = () => new InstanceRequestError('ARTIST_NOT_FOUND', 404, 'Registered artist not found');
const groupMissing = () => new InstanceRequestError('ARTIST_GROUP_NOT_FOUND', 404, 'Artist group not found');
const alreadyLinked = () => new InstanceRequestError('ARTIST_ALREADY_LINKED', 409, 'Artist already belongs to another group');
const unauthorized = () => new InstanceRequestError('UNAUTHORIZED', 401, 'Session is no longer active');
const activeSession = `EXISTS (SELECT 1 FROM account_sessions s JOIN accounts a USING (account_id)
  JOIN account_credentials c USING (account_id) WHERE s.token_hash = ? AND s.account_id = ?
    AND s.revoked_at IS NULL AND s.expires_at > ? AND s.mode = 'normal'
    AND a.status = 'active' AND c.must_change_password = 0)`;

export { readArtistLinksState };

function label(value, required = true) {
  if (typeof value !== 'string' || value.length > 256 || /[\u0000-\u001f\u007f]/u.test(value)
    || (required && !value.trim())) throw invalid();
  return value.trim();
}

function validateAliases(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 64) throw invalid();
  const seen = new Set();
  const aliases = [];
  for (const alias of value) {
    const name = label(alias);
    const normalized = normalizeSearchText(name);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    aliases.push(name);
  }
  return aliases;
}

function revisionOf(body) {
  const expectedRevision = body?.expectedRevision;
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw invalid();
  return expectedRevision;
}

function mutationContext(context) {
  const accountId = context.session?.account?.accountId;
  const tokenHash = context.session?.tokenHash;
  if (!accountId || !tokenHash) throw unauthorized();
  return { accountId, tokenHash };
}

async function verifyActiveSession(context, expectedRevision) {
  const { accountId, tokenHash } = mutationContext(context);
  const now = new Date().toISOString();
  const check = await context.db.prepare(`SELECT ${activeSession} AS active,
    COALESCE((SELECT revision FROM instance_settings WHERE key = ?), 0) AS revision`)
    .bind(tokenHash, accountId, now, GROUP_REVISION_KEY).first();
  if (check?.active !== 1) throw unauthorized();
  if (check.revision !== expectedRevision) throw conflict();
  return { revision: check.revision, now };
}

function claimStatement(db, { accountId, tokenHash }, expectedRevision, now, claim) {
  return db.prepare(`INSERT INTO instance_settings (key, value_json, revision, updated_at, updated_by)
    SELECT ?, ?, 1, ?, ?
    WHERE COALESCE((SELECT revision FROM instance_settings WHERE key = ?), 0) = ? AND ${activeSession}
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, revision = instance_settings.revision + 1,
      updated_at = excluded.updated_at, updated_by = excluded.updated_by
    RETURNING revision`)
    .bind(GROUP_REVISION_KEY, claim, now, accountId, GROUP_REVISION_KEY, expectedRevision, tokenHash, accountId, now);
}

async function runStatements(db, statements) {
  if (typeof db.batch === 'function') return db.batch(statements);
  const results = [];
  for (const statement of statements) results.push(await statement.all());
  return results;
}

const guarded = "EXISTS (SELECT 1 FROM instance_settings WHERE key = ? AND revision = ? AND value_json = ?)";

function insertGroupStatement(db, id, fields, metadata, nextRevision, now, claim) {
  return db.prepare(`INSERT INTO artist_groups (id, name, name_norm, romanized_norm, search_grams,
      cover_ref, cover_source_artist_id, metadata_json, created_at, updated_at)
    SELECT ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ? WHERE ${guarded}`)
    .bind(id, fields.name, fields.nameNorm, fields.romanizedNorm, fields.searchGrams,
      JSON.stringify(metadata), now, now, GROUP_REVISION_KEY, nextRevision, claim);
}

function insertMembersStatement(db, groupId, memberIds, offset, nextRevision, now, claim) {
  return db.prepare(`INSERT INTO artist_group_members (group_id, artist_id, position, added_at)
    SELECT ?, j.value, CAST(j.key AS INTEGER) + ?, ? FROM json_each(?) j WHERE ${guarded}`)
    .bind(groupId, offset, now, JSON.stringify(memberIds), GROUP_REVISION_KEY, nextRevision, claim);
}

function addMemberStatement(db, groupId, artistId, nextRevision, now, claim) {
  return db.prepare(`INSERT INTO artist_group_members (group_id, artist_id, position, added_at)
    SELECT ?, ?, COALESCE((SELECT MAX(position) FROM artist_group_members WHERE group_id = ?), -1) + 1, ? WHERE ${guarded}`)
    .bind(groupId, artistId, groupId, now, GROUP_REVISION_KEY, nextRevision, claim);
}

function replaceAliasesStatements(db, groupId, aliases, nextRevision, claim) {
  const rows = aliases.map(alias => ({ name: alias, normalized: normalizeSearchText(alias) }));
  return [
    db.prepare(`DELETE FROM catalog_aliases WHERE kind = 'artist' AND entity_id = ? AND ${guarded}`)
      .bind(groupId, GROUP_REVISION_KEY, nextRevision, claim),
    db.prepare(`INSERT INTO catalog_aliases (kind, entity_id, name, normalized)
      SELECT 'artist', ?, json_extract(value, '$.name'), json_extract(value, '$.normalized')
      FROM json_each(?) WHERE ${guarded}`)
      .bind(groupId, JSON.stringify(rows), GROUP_REVISION_KEY, nextRevision, claim),
  ];
}

function deleteGroupStatements(db, groupId, nextRevision, claim) {
  return [
    db.prepare(`DELETE FROM artist_group_members WHERE group_id = ? AND ${guarded}`)
      .bind(groupId, GROUP_REVISION_KEY, nextRevision, claim),
    db.prepare(`DELETE FROM artist_groups WHERE id = ? AND ${guarded}`)
      .bind(groupId, GROUP_REVISION_KEY, nextRevision, claim),
    db.prepare(`DELETE FROM catalog_aliases WHERE kind = 'artist' AND entity_id = ? AND ${guarded}`)
      .bind(groupId, GROUP_REVISION_KEY, nextRevision, claim),
  ];
}

async function commitGroupMutation(context, expectedRevision, build) {
  const { db } = context;
  const identity = mutationContext(context);
  const now = new Date().toISOString();
  const nextRevision = expectedRevision + 1;
  // The claim token makes guarded follow-up statements exclusive to the
  // request that actually won the revision compare-and-swap.
  const claim = JSON.stringify({ claim: crypto.randomUUID() });
  const statements = [claimStatement(db, identity, expectedRevision, now, claim),
    ...build({ db, now, nextRevision, identity, claim })];
  const results = await runStatements(db, statements);
  const claimed = results[0]?.results?.[0]?.revision;
  if (claimed !== nextRevision) {
    const check = await db.prepare(`SELECT ${activeSession} AS active,
      COALESCE((SELECT revision FROM instance_settings WHERE key = ?), 0) AS revision`)
      .bind(identity.tokenHash, identity.accountId, now, GROUP_REVISION_KEY).first();
    if (check?.active !== 1) throw unauthorized();
    throw conflict();
  }
  return { revision: claimed, now };
}

async function mutationResult(context, groupId, revision) {
  if (!groupId) return { revision, group: null };
  const group = await readArtistGroup(context.db, groupId);
  return { revision, group: group ? groupRecord(group) : null };
}

// ---------------------------------------------------------------------------
// Artist materialization (explicit merge / pin of unadmitted external artists)
// ---------------------------------------------------------------------------
export async function ensureGroupArtist(context, artistId) {
  const { db } = context;
  const found = await db.prepare('SELECT 1 AS found FROM artists WHERE id = ?').bind(artistId).first();
  if (found?.found) return;
  const match = resolveRegistry(context).resolveById(artistId, 'artist');
  const provider = match?.provider;
  if (!provider?.isExternal) throw missing();
  let state;
  try { state = await provider.getStatus(context); } catch { throw missing(); }
  if (!state?.enabled || state.status !== 'ready' || !state.epoch || state.connected === false) throw missing();
  const signal = context.signal
    ? AbortSignal.any([context.signal, AbortSignal.timeout(6000)]) : AbortSignal.timeout(6000);
  let profile;
  try {
    profile = await provider.getArtist(context, artistId, { limit: 1, signal });
  } catch (error) {
    if (error?.status >= 500 || error?.status === 401 || error?.status === 403) {
      throw new InstanceRequestError('SOURCE_UNAVAILABLE', 503, 'Artist source is unavailable');
    }
    throw missing();
  }
  if (!profile || profile.id !== artistId || (profile.source && profile.source !== provider.id)) throw missing();
  await registerVisitedExternalArtist(context, {
    ...profile, id: artistId, source: provider.id,
    sourceId: profile.sourceId ?? match.sourceId, coverUrl: profile.coverUrl ?? null,
  }, state.epoch);
  const saved = await db.prepare('SELECT 1 AS found FROM artists WHERE id = ?').bind(artistId).first();
  if (!saved?.found) throw missing();
}

async function artistRows(db, ids) {
  if (!ids.length) return new Map();
  const { results = [] } = await db.prepare(`SELECT * FROM artists
    WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all();
  return new Map(results.map(row => [row.id, row]));
}

// ---------------------------------------------------------------------------
// Candidate search
// ---------------------------------------------------------------------------
export async function findArtistLinkCandidates(context, query) {
  for (const key of query.keys()) if (!['q', 'online'].includes(key)) throw invalid();
  if (query.getAll('q').length > 1 || query.getAll('online').length > 1) throw invalid();
  const raw = query.get('q');
  if ((raw?.length ?? 0) > 256 || /[\u0000-\u001f\u007f]/u.test(raw ?? '')) throw invalid();
  const online = query.get('online') === '1';
  const name = normalizeSearchText(raw);
  const romanized = romanizeKana(raw);
  const candidates = name ? context.db.prepare(`SELECT * FROM artists
    WHERE id = ? OR instr(name_norm, ?) > 0 OR (? <> '' AND instr(romanized_norm, ?) > 0)
      OR id IN (SELECT entity_id FROM catalog_aliases WHERE kind = 'artist' AND instr(normalized, ?) > 0)
    ORDER BY (id = ?) DESC, (name_norm = ?) DESC, name_norm, id LIMIT ?`)
    .bind(raw.trim(), name, romanized, romanized, name, raw.trim(), name, candidateLimit)
    : context.db.prepare('SELECT * FROM artists ORDER BY created_at DESC, id LIMIT ?').bind(candidateLimit);
  const [state, { results = [] }] = await Promise.all([readArtistLinksState(context.db), candidates.all()]);
  const artists = results.map(row => {
    const { id, source, name: displayName, coverUrl } = formatUnifiedArtist(row);
    return { id, source, name: displayName, coverUrl, canonicalArtistId: state.links[id] ?? id, registered: true };
  });
  if (online && raw?.trim()) {
    const known = new Set(artists.map(artist => artist.id));
    const registry = resolveRegistry(context);
    try {
      const signal = context.signal
        ? AbortSignal.any([context.signal, AbortSignal.timeout(4500)]) : AbortSignal.timeout(4500);
      const found = await registry.searchAll({ ...context, registry },
        { query: raw.trim(), type: 'artists', limit: 12, signal });
      for (const item of found?.artists ?? []) {
        if (!item?.id || !item.source || item.source === 'local' || !isArtistId(item.id) || known.has(item.id)) continue;
        known.add(item.id);
        artists.push({ id: item.id, source: item.source, name: item.name, coverUrl: item.coverUrl ?? null,
          canonicalArtistId: state.links[item.id] ?? item.id, registered: false });
      }
    } catch { /* Online candidates are optional; stored matches remain usable. */ }
  }
  return { revision: state.revision, links: state.links, groups: state.groups, artists };
}

// ---------------------------------------------------------------------------
// Group CRUD
// ---------------------------------------------------------------------------
export async function createArtistGroup(context, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid();
  if (Object.keys(body).some(key => !['memberIds', 'name', 'aliases', 'expectedRevision'].includes(key))) throw invalid();
  const expectedRevision = revisionOf(body);
  const { memberIds } = body;
  if (!Array.isArray(memberIds) || !memberIds.length || memberIds.length > MAX_GROUP_MEMBERS
    || memberIds.some(id => !isArtistId(id)) || new Set(memberIds).size !== memberIds.length) throw invalid();
  const aliases = validateAliases(body.aliases);
  const requestedName = body.name === undefined ? null : label(body.name);
  const { db } = context;
  const before = await artistRows(db, memberIds);
  for (const id of memberIds) if (!before.has(id)) await ensureGroupArtist(context, id);
  const rows = before.size === memberIds.length ? before : await artistRows(db, memberIds);
  if (rows.size !== memberIds.length) throw missing();
  const state = await readArtistLinksState(db);
  if (memberIds.some(id => state.links[id])) throw alreadyLinked();
  const first = rows.get(memberIds[0]);
  const metadata = parseGroupMetadata(first?.metadata_json);
  const fallbackName = metadata.displayName || first?.name || '';
  const fields = groupSearchFields(requestedName ?? fallbackName);
  if (!fields.name) throw invalid();
  const id = newGroupId();
  const meta = { aliases, anchorArtistId: memberIds[0] };
  const result = await commitGroupMutation(context, expectedRevision, ({ now, nextRevision, claim }) => [
    insertGroupStatement(db, id, fields, meta, nextRevision, now, claim),
    insertMembersStatement(db, id, memberIds, 0, nextRevision, now, claim),
    ...replaceAliasesStatements(db, id, aliases, nextRevision, claim),
  ]);
  return mutationResult(context, id, result.revision);
}

export async function updateArtistGroup(context, groupId, body) {
  if (!isGroupArtistId(groupId)) throw groupMissing();
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid();
  if (Object.keys(body).some(key => !['expectedRevision', 'name', 'aliases', 'coverSourceArtistId', 'clearCover'].includes(key))) throw invalid();
  const expectedRevision = revisionOf(body);
  const { db } = context;
  const current = await readArtistGroup(db, groupId);
  if (!current) throw groupMissing();
  const changes = {};
  if (body.name !== undefined) changes.fields = groupSearchFields(label(body.name));
  if (body.aliases !== undefined) changes.aliases = validateAliases(body.aliases);
  if (body.coverSourceArtistId !== undefined) {
    if (body.coverSourceArtistId !== null) {
      if (typeof body.coverSourceArtistId !== 'string' || !current.members.some(member => member.id === body.coverSourceArtistId)) throw invalid();
      changes.coverSourceArtistId = body.coverSourceArtistId;
      changes.coverRef = null;
    } else {
      changes.coverSourceArtistId = null;
      changes.coverRef = null;
    }
  } else if (body.clearCover === true) {
    changes.coverSourceArtistId = null;
    changes.coverRef = null;
  } else if (body.clearCover !== undefined && body.clearCover !== false) {
    throw invalid();
  }
  if (!changes.fields && changes.aliases === undefined && !Object.hasOwn(changes, 'coverRef')) {
    await verifyActiveSession(context, expectedRevision);
    return { revision: expectedRevision, group: groupRecord(current) };
  }
  const fields = changes.fields ?? { name: current.name, nameNorm: current.nameNorm,
    romanizedNorm: current.romanizedNorm, searchGrams: current.searchGrams };
  const aliases = changes.aliases ?? current.metadata.aliases;
  const metadata = { ...current.metadata, aliases };
  const coverRef = Object.hasOwn(changes, 'coverRef') ? changes.coverRef : current.coverRef ?? null;
  const coverSource = Object.hasOwn(changes, 'coverSourceArtistId')
    ? changes.coverSourceArtistId : current.coverSourceArtistId ?? null;
  const result = await commitGroupMutation(context, expectedRevision, ({ now, nextRevision, claim }) => {
    const statements = [db.prepare(`UPDATE artist_groups SET name = ?, name_norm = ?, romanized_norm = ?,
      search_grams = ?, cover_ref = ?, cover_source_artist_id = ?, metadata_json = ?, updated_at = ?
      WHERE id = ? AND ${guarded}`)
      .bind(fields.name, fields.nameNorm, fields.romanizedNorm, fields.searchGrams, coverRef,
        coverSource, JSON.stringify(metadata), now, groupId, GROUP_REVISION_KEY, nextRevision, claim)];
    if (changes.aliases !== undefined) statements.push(...replaceAliasesStatements(db, groupId, aliases, nextRevision, claim));
    return statements;
  });
  return mutationResult(context, groupId, result.revision);
}

export async function addArtistGroupMember(context, groupId, body) {
  if (!isGroupArtistId(groupId)) throw groupMissing();
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid();
  if (Object.keys(body).some(key => !['expectedRevision', 'artistId'].includes(key))) throw invalid();
  const expectedRevision = revisionOf(body);
  if (!isArtistId(body.artistId)) throw invalid();
  const { db } = context;
  const current = await readArtistGroup(db, groupId);
  if (!current) throw groupMissing();
  if (current.members.some(member => member.id === body.artistId)) {
    await verifyActiveSession(context, expectedRevision);
    return { revision: expectedRevision, group: groupRecord(current) };
  }
  if (current.members.length >= MAX_GROUP_MEMBERS) {
    throw new InstanceRequestError('GROUP_MEMBER_LIMIT_REACHED', 409, 'Artist group member limit reached');
  }
  await ensureGroupArtist(context, body.artistId);
  const state = await readArtistLinksState(db);
  if (state.links[body.artistId] && state.links[body.artistId] !== groupId) throw alreadyLinked();
  const result = await commitGroupMutation(context, expectedRevision, ({ now, nextRevision, claim }) => [
    addMemberStatement(db, groupId, body.artistId, nextRevision, now, claim),
    db.prepare(`UPDATE artist_groups SET updated_at = ? WHERE id = ? AND ${guarded}`)
      .bind(now, groupId, GROUP_REVISION_KEY, nextRevision, claim),
  ]);
  return mutationResult(context, groupId, result.revision);
}

export async function removeArtistGroupMember(context, groupId, artistId, body) {
  if (!isGroupArtistId(groupId) || !isArtistId(artistId)) throw invalid();
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'expectedRevision')) throw invalid();
  const expectedRevision = revisionOf(body);
  const { db } = context;
  const current = await readArtistGroup(db, groupId);
  if (!current) throw groupMissing();
  if (!current.members.some(member => member.id === artistId)) throw missing();
  const remaining = current.members.filter(member => member.id !== artistId);
  if (!remaining.length) return dissolveArtistGroup(context, groupId, { expectedRevision });
  const metadata = { ...current.metadata, anchorArtistId: remaining[0].id };
  const result = await commitGroupMutation(context, expectedRevision, ({ now, nextRevision, claim }) => [
    db.prepare(`DELETE FROM artist_group_members WHERE group_id = ? AND artist_id = ? AND ${guarded}`)
      .bind(groupId, artistId, GROUP_REVISION_KEY, nextRevision, claim),
    db.prepare(`UPDATE artist_groups SET cover_source_artist_id =
        CASE WHEN cover_source_artist_id = ? THEN NULL ELSE cover_source_artist_id END,
      metadata_json = ?, updated_at = ? WHERE id = ? AND ${guarded}`)
      .bind(artistId, JSON.stringify(metadata), now, groupId, GROUP_REVISION_KEY, nextRevision, claim),
  ]);
  const payload = await mutationResult(context, groupId, result.revision);
  return { ...payload, dissolved: false };
}

export async function dissolveArtistGroup(context, groupId, body) {
  if (!isGroupArtistId(groupId)) throw groupMissing();
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'expectedRevision')) throw invalid();
  const expectedRevision = revisionOf(body);
  const { db } = context;
  const current = await readArtistGroup(db, groupId);
  if (!current) throw groupMissing();
  const result = await commitGroupMutation(context, expectedRevision, ({ nextRevision, claim }) =>
    deleteGroupStatements(db, groupId, nextRevision, claim));
  await deleteStoredArtistPhoto(context, groupId, current.metadata?.artistPhotos?.photo?.ref);
  return { revision: result.revision, dissolved: true, groupId, group: null };
}

// ---------------------------------------------------------------------------
// Legacy compatibility: catalog.artistLinks PUT contract backed by groups
// ---------------------------------------------------------------------------
function appendMembersStatement(db, groupId, memberIds, nextRevision, now, claim) {
  return db.prepare(`INSERT INTO artist_group_members (group_id, artist_id, position, added_at)
    SELECT ?, j.value, COALESCE((SELECT MAX(position) FROM artist_group_members WHERE group_id = ?), -1)
      + CAST(j.key AS INTEGER) + 1, ? FROM json_each(?) j WHERE ${guarded}`)
    .bind(groupId, groupId, now, JSON.stringify(memberIds), GROUP_REVISION_KEY, nextRevision, claim);
}

export async function updateArtistLink(context, body) {
  const { db } = context;
  const { artistId, canonicalArtistId, expectedRevision } = body ?? {};
  if (Object.keys(body ?? {}).length !== 3 || !isArtistId(artistId)
    || (canonicalArtistId !== null && !isArtistId(canonicalArtistId) && !isGroupArtistId(canonicalArtistId))
    || artistId === canonicalArtistId || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw invalid();
  const state = await readArtistLinksState(db);
  if (expectedRevision !== state.revision) throw conflict();
  if (canonicalArtistId === null) {
    const groupId = state.links[artistId];
    if (!groupId) {
      await verifyActiveSession(context, expectedRevision);
      return { revision: state.revision, links: state.links };
    }
    const group = state.groups[groupId];
    const remaining = group.members.filter(member => member.id !== artistId);
    if (!remaining.length) {
      await commitGroupMutation(context, expectedRevision, ({ nextRevision, claim }) =>
        deleteGroupStatements(db, groupId, nextRevision, claim));
      await deleteStoredArtistPhoto(context, groupId, group.metadata?.artistPhotos?.photo?.ref);
    } else {
      const metadata = { ...group.metadata, anchorArtistId: remaining[0].id };
      await commitGroupMutation(context, expectedRevision, ({ now, nextRevision, claim }) => [
        db.prepare(`DELETE FROM artist_group_members WHERE group_id = ? AND artist_id = ? AND ${guarded}`)
          .bind(groupId, artistId, GROUP_REVISION_KEY, nextRevision, claim),
        db.prepare(`UPDATE artist_groups SET cover_source_artist_id =
            CASE WHEN cover_source_artist_id = ? THEN NULL ELSE cover_source_artist_id END,
          metadata_json = ?, updated_at = ? WHERE id = ? AND ${guarded}`)
          .bind(artistId, JSON.stringify(metadata), now, groupId, GROUP_REVISION_KEY, nextRevision, claim),
      ]);
    }
    const next = await readArtistLinksState(db);
    return { revision: next.revision, links: next.links };
  }

  const currentGroupId = state.links[artistId] ?? null;
  const currentGroup = currentGroupId ? state.groups[currentGroupId] : null;
  const anchor = currentGroup?.members[0]?.id ?? null;
  let targetGroup = isGroupArtistId(canonicalArtistId)
    ? state.groups[canonicalArtistId] ?? null
    : state.links[canonicalArtistId] ? state.groups[state.links[canonicalArtistId]] ?? null : null;
  if (isGroupArtistId(canonicalArtistId) && !targetGroup) throw groupMissing();
  if (!isGroupArtistId(canonicalArtistId) && targetGroup) {
    const targetAnchor = targetGroup.members[0]?.id ?? canonicalArtistId;
    if (artistId === targetAnchor) throw invalid();
  }
  if (currentGroup) {
    if (targetGroup?.id === currentGroup.id) {
      await verifyActiveSession(context, expectedRevision);
      return { revision: state.revision, links: state.links };
    }
    if (artistId !== anchor) throw alreadyLinked();
    if (isGroupArtistId(canonicalArtistId)) {
      // Moving a group's anchor into another group merges the whole group.
    }
  }
  await ensureGroupArtist(context, artistId);
  if (!isGroupArtistId(canonicalArtistId)) await ensureGroupArtist(context, canonicalArtistId);
  const fresh = await readArtistLinksState(db);
  if (fresh.revision !== expectedRevision) throw conflict();
  const freshCurrent = currentGroupId ? fresh.groups[currentGroupId] : null;
  targetGroup = isGroupArtistId(canonicalArtistId)
    ? fresh.groups[canonicalArtistId] ?? null
    : fresh.links[canonicalArtistId] ? fresh.groups[fresh.links[canonicalArtistId]] ?? null : null;
  if (isGroupArtistId(canonicalArtistId) && !targetGroup) throw groupMissing();
  if (freshCurrent && targetGroup?.id === freshCurrent.id) {
    await verifyActiveSession(context, expectedRevision);
    return { revision: fresh.revision, links: fresh.links };
  }
  if (fresh.links[artistId] && fresh.links[artistId] !== targetGroup?.id && !freshCurrent) throw alreadyLinked();
  const movedMembers = freshCurrent ? freshCurrent.members.map(member => member.id) : [];
  const targetMembers = targetGroup ? targetGroup.members.map(member => member.id) : [];
  const added = freshCurrent
    ? movedMembers.filter(id => !targetMembers.includes(id))
    : [artistId];
  let createdGroupId = null;
  let targetId = targetGroup?.id ?? null;
  if (!targetId) {
    createdGroupId = newGroupId();
    targetId = createdGroupId;
  }
  const canonicalRow = !isGroupArtistId(canonicalArtistId)
    ? (await artistRows(db, [canonicalArtistId])).get(canonicalArtistId) : null;
  const result = await commitGroupMutation(context, expectedRevision, ({ now, nextRevision, claim }) => {
    const statements = [];
    if (createdGroupId) {
      const metadata = parseGroupMetadata(canonicalRow?.metadata_json);
      const fields = groupSearchFields(metadata.displayName || canonicalRow?.name || canonicalArtistId);
      statements.push(insertGroupStatement(db, createdGroupId, fields,
        { aliases: [], anchorArtistId: canonicalArtistId }, nextRevision, now, claim));
      statements.push(insertMembersStatement(db, createdGroupId, [canonicalArtistId], 0, nextRevision, now, claim));
    }
    if (freshCurrent) statements.push(...deleteGroupStatements(db, freshCurrent.id, nextRevision, claim));
    if (added.length) {
      if (freshCurrent || targetGroup) statements.push(appendMembersStatement(db, targetId, added, nextRevision, now, claim));
      else statements.push(insertMembersStatement(db, targetId, added, 1, nextRevision, now, claim));
    }
    statements.push(db.prepare(`UPDATE artist_groups SET updated_at = ? WHERE id = ? AND ${guarded}`)
      .bind(now, targetId, GROUP_REVISION_KEY, nextRevision, claim));
    return statements;
  });
  if (freshCurrent) await deleteStoredArtistPhoto(context, freshCurrent.id, freshCurrent.metadata?.artistPhotos?.photo?.ref);
  const next = await readArtistLinksState(db);
  return { revision: result.revision, links: next.links };
}

// ---------------------------------------------------------------------------
// Group cover upload (stored in the instance R2 media bucket under cover/)
// ---------------------------------------------------------------------------
const MAX_COVER_BYTES = 8 * 1024 * 1024;
const coverMimeExtensions = Object.freeze({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' });

export async function uploadArtistGroupCover(context, groupId, request, url) {
  if (!isGroupArtistId(groupId)) throw groupMissing();
  const expectedRevision = Number(url.searchParams.get('expectedRevision'));
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw invalid();
  const { db } = context;
  const current = await readArtistGroup(db, groupId);
  if (!current) throw groupMissing();
  await verifyActiveSession(context, expectedRevision);
  const type = request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  const extension = Object.hasOwn(coverMimeExtensions, type) && coverMimeExtensions[type];
  if (!extension || !request.body) {
    throw new InstanceRequestError('INVALID_GROUP_COVER', 415, 'A JPEG, PNG or WebP image is required');
  }
  const declared = request.headers.get('Content-Length');
  if (declared !== null && (!/^\d+$/u.test(declared) || Number(declared) > MAX_COVER_BYTES)) {
    throw new InstanceRequestError('MEDIA_TOO_LARGE', 413, 'Artist group cover exceeds 8 MiB');
  }
  const validated = createValidatedMediaStream(request.body, { extension, maxBytes: MAX_COVER_BYTES });
  let bytes;
  try { bytes = await new Response(validated.stream).arrayBuffer(); }
  catch {
    if (validated.error()?.status === 413) throw new InstanceRequestError('MEDIA_TOO_LARGE', 413, 'Artist group cover exceeds 8 MiB');
    throw new InstanceRequestError('INVALID_GROUP_COVER', 415, 'Invalid artist group cover image');
  }
  const dimensions = artistPhotoDimensions(bytes, type);
  if (!dimensions?.width || !dimensions.height) throw new InstanceRequestError('INVALID_GROUP_COVER', 415, 'Invalid artist group cover image');
  if (dimensions.width > 6000 || dimensions.height > 6000 || dimensions.width * dimensions.height > 20_000_000) {
    throw new InstanceRequestError('GROUP_COVER_DIMENSIONS', 413, 'Artist group covers must be at most 6000 pixels per side and 20 megapixels');
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const sha256 = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  const coverRef = `cover/${sha256.slice(0, 16)}.${extension}`;
  const bucket = context.env?.MEDIA_BUCKET ?? context.bucket;
  const key = resolveLocalMediaKey(coverRef, context);
  if (!bucket?.put || !key) throw new InstanceRequestError('MEDIA_STORAGE_UNAVAILABLE', 503, 'Media storage unavailable');
  await bucket.put(key, bytes, {
    onlyIf: new Headers({ 'If-None-Match': '*' }),
    httpMetadata: { contentType: type },
  });
  const result = await commitGroupMutation(context, expectedRevision, ({ now, nextRevision, claim }) => [
    db.prepare(`UPDATE artist_groups SET cover_ref = ?, cover_source_artist_id = NULL, updated_at = ?
      WHERE id = ? AND ${guarded}`)
      .bind(coverRef, now, groupId, GROUP_REVISION_KEY, nextRevision, claim),
  ]);
  return mutationResult(context, groupId, result.revision);
}
