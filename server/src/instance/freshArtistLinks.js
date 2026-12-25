import { normalizeSearchText, romanizeKana } from '../sources/normalize.js';
import { formatUnifiedArtist } from '../sources/registry.js';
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
      metadata_json, created_at, updated_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guarded}`)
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
    db.prepare(`DELETE FROM member_history WHERE kind = 'artist' AND item_id = ? AND ${guarded}`)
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
  const found = await db.prepare('SELECT cover_ref FROM artists WHERE id = ?').bind(artistId).first();
  if (found?.cover_ref) return;
  const match = resolveRegistry(context).resolveById(artistId, 'artist');
  const provider = match?.provider;
  if (!provider?.isExternal) {
    if (found) return;
    throw missing();
  }
  let state;
  try { state = await provider.getStatus(context); } catch {
    if (found) return;
    throw missing();
  }
  if (!state?.enabled || state.status !== 'ready' || !state.epoch || state.connected === false) {
    if (found) return;
    throw missing();
  }
  const signal = context.signal
    ? AbortSignal.any([context.signal, AbortSignal.timeout(6000)]) : AbortSignal.timeout(6000);
  let profile;
  try {
    profile = await provider.getArtist(context, artistId, { limit: 1, signal });
  } catch (error) {
    if (found) return;
    if (error?.status >= 500 || error?.status === 401 || error?.status === 403) {
      throw new InstanceRequestError('SOURCE_UNAVAILABLE', 503, 'Artist source is unavailable');
    }
    throw missing();
  }
  if (!profile || profile.id !== artistId || (profile.source && profile.source !== provider.id)) {
    if (found) return;
    throw missing();
  }
  await registerVisitedExternalArtist(context, {
    ...profile, id: artistId, source: provider.id,
    sourceId: profile.sourceId ?? match.sourceId, coverUrl: profile.coverUrl ?? null,
  }, state.epoch);
  if (found) return;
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
// Group reads and candidate search
// ---------------------------------------------------------------------------
export async function listArtistGroups(context) {
  const state = await readArtistLinksState(context.db);
  return { revision: state.revision, groups: state.list.map(groupRecord) };
}

export async function findArtistGroupCandidates(context, query) {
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
    return {
      id, source, name: displayName, coverUrl: coverUrl ?? null,
      groupId: state.links[id] ?? null, registered: true,
    };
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
        artists.push({
          id: item.id, source: item.source, name: item.name, coverUrl: item.coverUrl ?? null,
          groupId: state.links[item.id] ?? null, registered: false,
        });
      }
    } catch { /* Online candidates are optional; stored matches remain usable. */ }
  }
  return { revision: state.revision, candidates: artists };
}

// ---------------------------------------------------------------------------
// Group CRUD
// ---------------------------------------------------------------------------
export async function createArtistGroup(context, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid();
  if (Object.keys(body).some(key => !['memberIds', 'name', 'aliases', 'expectedRevision'].includes(key))) throw invalid();
  const expectedRevision = revisionOf(body);
  const { memberIds } = body;
  if (!Array.isArray(memberIds) || memberIds.length < 2 || memberIds.length > MAX_GROUP_MEMBERS
    || memberIds.some(id => !isArtistId(id)) || new Set(memberIds).size !== memberIds.length) {
    throw new InstanceRequestError('INVALID_REQUEST', 400, 'At least 2 members are required to create an artist group');
  }
  const aliases = validateAliases(body.aliases);
  const requestedName = body.name === undefined ? null : label(body.name);
  await verifyActiveSession(context, expectedRevision);
  const { db } = context;
  const state = await readArtistLinksState(db);
  if (memberIds.some(id => state.links[id])) throw alreadyLinked();
  const before = await artistRows(db, memberIds);
  for (const id of memberIds) {
    const existing = before.get(id);
    if (!existing || !existing.cover_ref) await ensureGroupArtist(context, id);
  }
  const rows = before.size === memberIds.length ? before : await artistRows(db, memberIds);
  if (rows.size !== memberIds.length) throw missing();
  const first = rows.get(memberIds[0]);
  const metadata = parseGroupMetadata(first?.metadata_json);
  const fallbackName = metadata.displayName || first?.name || '';
  const fields = groupSearchFields(requestedName ?? fallbackName);
  if (!fields.name) throw invalid();
  const id = newGroupId();
  const meta = { aliases };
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
  if (Object.keys(body).some(key => !['expectedRevision', 'name', 'aliases'].includes(key))) throw invalid();
  const expectedRevision = revisionOf(body);
  const { db } = context;
  const current = await readArtistGroup(db, groupId);
  if (!current) throw groupMissing();
  const changes = {};
  if (body.name !== undefined) changes.fields = groupSearchFields(label(body.name));
  if (body.aliases !== undefined) changes.aliases = validateAliases(body.aliases);
  if (!changes.fields && changes.aliases === undefined) {
    await verifyActiveSession(context, expectedRevision);
    return { revision: expectedRevision, group: groupRecord(current) };
  }
  const fields = changes.fields ?? { name: current.name, nameNorm: current.nameNorm,
    romanizedNorm: current.romanizedNorm, searchGrams: current.searchGrams };
  const aliases = changes.aliases ?? current.metadata.aliases;
  // Patch only aliases so a concurrent photo publish (which writes
  // $.artistPhotos without bumping the group revision) is never overwritten.
  const result = await commitGroupMutation(context, expectedRevision, ({ now, nextRevision, claim }) => {
    const statements = [db.prepare(`UPDATE artist_groups SET name = ?, name_norm = ?, romanized_norm = ?,
      search_grams = ?, metadata_json = json_set(COALESCE(metadata_json, '{}'), '$.aliases', json(?)), updated_at = ?
      WHERE id = ? AND ${guarded}`)
      .bind(fields.name, fields.nameNorm, fields.romanizedNorm, fields.searchGrams,
        JSON.stringify(aliases), now, groupId, GROUP_REVISION_KEY, nextRevision, claim)];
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
  await verifyActiveSession(context, expectedRevision);
  const state = await readArtistLinksState(db);
  if (state.links[body.artistId] && state.links[body.artistId] !== groupId) throw alreadyLinked();
  await ensureGroupArtist(context, body.artistId);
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
  if (!remaining.length) return { ...(await dissolveArtistGroup(context, groupId, { expectedRevision })), dissolved: true };
  const result = await commitGroupMutation(context, expectedRevision, ({ now, nextRevision, claim }) => [
    db.prepare(`DELETE FROM artist_group_members WHERE group_id = ? AND artist_id = ? AND ${guarded}`)
      .bind(groupId, artistId, GROUP_REVISION_KEY, nextRevision, claim),
    db.prepare(`UPDATE artist_groups SET updated_at = ? WHERE id = ? AND ${guarded}`)
      .bind(now, groupId, GROUP_REVISION_KEY, nextRevision, claim),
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
  await deleteStoredArtistPhoto(context, groupId);
  return { revision: result.revision, dissolved: true, groupId, group: null };
}
