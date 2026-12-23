import { normalizeSearchText, romanizeKana } from '../sources/normalize.js';
import { formatUnifiedArtist } from '../sources/registry.js';
import { InstanceRequestError } from './freshAuth.js';
import { registerVisitedExternalArtist } from './freshVisitedArtists.js';
import { resolveRegistry } from './sourceContext.js';

const key = 'catalog.artistLinks';
const maxLinks = 2_048;
const candidateLimit = 30;
const artistIdPattern = /^art_[A-Za-z0-9_-]{1,252}$/u;
const isArtistId = value => typeof value === 'string' && artistIdPattern.test(value);
const invalid = () => new InstanceRequestError('INVALID_REQUEST', 400, 'Invalid artist link request');
const conflict = () => new InstanceRequestError('REVISION_CONFLICT', 409, 'Artist links changed');
const missing = () => new InstanceRequestError('ARTIST_NOT_FOUND', 404, 'Registered artist not found');
const unauthorized = () => new InstanceRequestError('UNAUTHORIZED', 401, 'Session is no longer active');
const activeSession = `EXISTS (SELECT 1 FROM account_sessions s JOIN accounts a USING (account_id)
  JOIN account_credentials c USING (account_id) WHERE s.token_hash = ? AND s.account_id = ?
    AND s.revoked_at IS NULL AND s.expires_at > ? AND s.mode = 'normal'
    AND a.status = 'active' AND c.must_change_password = 0)`;

export const artistLinksStatement = db =>
  db.prepare('SELECT value_json, revision FROM instance_settings WHERE key = ?').bind(key);

export function decodeArtistLinks(row) {
  return { revision: row?.revision ?? 0, links: row ? JSON.parse(row.value_json) : {} };
}

export async function readArtistLinks({ db }) {
  return decodeArtistLinks(await artistLinksStatement(db).first());
}

export async function findArtistLinkCandidates(context, query) {
  const raw = query.get('q');
  if (query.size > (raw === null ? 0 : 1) || (raw?.length ?? 0) > 256 || /[\u0000-\u001f\u007f]/u.test(raw ?? '')) {
    throw invalid();
  }
  const name = normalizeSearchText(raw);
  const romanized = romanizeKana(raw);
  const candidates = name ? context.db.prepare(`SELECT * FROM artists
    WHERE id = ? OR instr(name_norm, ?) > 0 OR (? <> '' AND instr(romanized_norm, ?) > 0)
      OR id IN (SELECT entity_id FROM catalog_aliases WHERE kind = 'artist' AND instr(normalized, ?) > 0)
    ORDER BY (id = ?) DESC, (name_norm = ?) DESC, name_norm, id LIMIT ?`)
    .bind(raw.trim(), name, romanized, romanized, name, raw.trim(), name, candidateLimit)
    : context.db.prepare('SELECT * FROM artists ORDER BY created_at DESC, id LIMIT ?').bind(candidateLimit);
  const [state, { results }] = await Promise.all([readArtistLinks(context), candidates.all()]);
  return { ...state, artists: results.map(row => {
    const { id, source, name: displayName, coverUrl } = formatUnifiedArtist(row);
    return { id, source, name: displayName, coverUrl, canonicalArtistId: state.links[id] ?? id };
  }) };
}

// Merging an unadmitted external artist could not work when browse pages are
// read-only. Materialize only that one artist row when the user explicitly
// links it; no songs or albums are imported.
async function ensureLinkArtist(context, artistId) {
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

async function nextArtistLinks(db, links, artistId, canonicalArtistId) {
  const next = { ...links };
  if (canonicalArtistId === null) {
    delete next[artistId];
    return { next, required: [] };
  }

  const primary = links[canonicalArtistId] ?? canonicalArtistId;
  if (artistId === primary) throw invalid();
  if (links[artistId] && links[artistId] !== primary) {
    throw new InstanceRequestError('ARTIST_ALREADY_LINKED', 409, 'Remove the current link before moving an artist');
  }
  // When a primary is merged, flatten both groups in this revision. A source
  // can have more than one channel. Each original artist ID remains removable.
  const children = Object.keys(links).filter(id => links[id] === artistId);
  const ids = [artistId, primary, ...children];
  const { results } = await db.prepare(`SELECT id, source FROM artists
    WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all();
  if (results.length !== ids.length) throw missing();
  for (const child of children) next[child] = primary;
  if (!links[artistId] && Object.keys(links).length >= maxLinks) {
    throw new InstanceRequestError('ARTIST_LINK_LIMIT_REACHED', 409, 'Artist link limit reached');
  }
  next[artistId] = primary;
  return { next, required: results };
}

export async function updateArtistLink(context, body) {
  const { db, session } = context;
  const { artistId, canonicalArtistId, expectedRevision } = body ?? {};
  if (Object.keys(body ?? {}).length !== 3 || !isArtistId(artistId)
    || (canonicalArtistId !== null && !isArtistId(canonicalArtistId))
    || artistId === canonicalArtistId || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw invalid();
  const accountId = session?.account?.accountId;
  const tokenHash = session?.tokenHash;
  if (!accountId || !tokenHash) throw unauthorized();
  const current = await readArtistLinks(context);
  if (expectedRevision !== current.revision) throw conflict();
  if (canonicalArtistId !== null) {
    const primary = current.links[canonicalArtistId] ?? canonicalArtistId;
    if (artistId === primary) throw invalid();
    if (current.links[artistId] && current.links[artistId] !== primary) {
      throw new InstanceRequestError('ARTIST_ALREADY_LINKED', 409, 'Remove the current link before moving an artist');
    }
  }
  if (canonicalArtistId !== null) await ensureLinkArtist(context, canonicalArtistId);
  await ensureLinkArtist(context, artistId);
  const { next, required } = await nextArtistLinks(db, current.links, artistId, canonicalArtistId);
  const now = new Date().toISOString();
  const active = [tokenHash, accountId, now];
  if (current.links[artistId] === next[artistId]) {
    const check = await db.prepare(`SELECT ${activeSession} AS active,
      COALESCE((SELECT revision FROM instance_settings WHERE key = ?), 0) AS revision`).bind(...active, key).first();
    if (check?.active !== 1) throw unauthorized();
    if (check.revision !== expectedRevision) throw conflict();
    return current;
  }
  const result = await db.prepare(`INSERT INTO instance_settings (key, value_json, revision, updated_at, updated_by)
    SELECT ?, ?, 1, ?, ?
    WHERE COALESCE((SELECT revision FROM instance_settings WHERE key = ?), 0) = ? AND ${activeSession}
      AND NOT EXISTS (SELECT 1 FROM json_each(?) expected WHERE NOT EXISTS (
        SELECT 1 FROM artists WHERE id = json_extract(expected.value, '$.id') AND source = json_extract(expected.value, '$.source')))
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, revision = instance_settings.revision + 1,
      updated_at = excluded.updated_at, updated_by = excluded.updated_by
    RETURNING revision`).bind(key, JSON.stringify(next), now, accountId, key, expectedRevision,
    ...active, JSON.stringify(required)).first();
  if (!result) {
    const check = await db.prepare(`SELECT ${activeSession} AS active`).bind(...active).first();
    if (check?.active !== 1) throw unauthorized();
    throw conflict();
  }
  return { revision: result.revision, links: next };
}
