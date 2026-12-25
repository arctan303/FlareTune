import { buildTrackSearchFields, normalizeSearchText } from '../sources/normalize.js';
import { formatUnifiedAlbum, formatUnifiedArtist } from '../sources/registry.js';
import { InstanceRequestError, liveAdmin as live } from './freshAuth.js';
import { readArtistLinksState } from './artistGroups.js';
import { readBoundedJson } from './httpSecurity.js';
import { resolveRegistry } from './sourceContext.js';

const reject = message => new InstanceRequestError('INVALID_REQUEST', 400, message);
const conflict = () => new InstanceRequestError('REVISION_CONFLICT', 409, 'Catalog entry changed');
const missing = () => new InstanceRequestError('NOT_FOUND', 404, 'Catalog entry not found');
const denied = () => new InstanceRequestError('FORBIDDEN', 403, 'Active administrator required');
const authority = session => [session.tokenHash, session.account.accountId, new Date().toISOString()];
const entities = {
  artists: { kind: 'artist', field: 'name', norm: 'name_norm', prefix: 'art_loc_', format: formatUnifiedArtist },
  albums: { kind: 'album', field: 'title', norm: 'title_norm', prefix: 'alb_loc_', format: formatUnifiedAlbum },
};

function label(value, required = true) {
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > 256 || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw reject('Invalid name');
  }
  return value.trim();
}

function present(row, spec, links) {
  const item = spec.format(row);
  const { displayName = '', aliases = [] } = item.metadata;
  return { ...item, originalName: row[spec.field], displayName, aliases,
    updatedAt: row.updated_at,
    ...(spec.kind === 'artist' ? { canonicalArtistId: links[row.id] ?? row.id, defaultForName: Boolean(row.is_default) }
      : { artistSource: row.artist_source ?? null }) };
}

async function list(context, table, spec, url, id) {
  const { db } = context;
  const q = normalizeSearchText(label(url.searchParams.get('q') ?? '', false));
  const offset = Number(url.searchParams.get('offset') ?? 0);
  const size = Number(url.searchParams.get('limit') ?? 40);
  if (![size, offset].every(Number.isSafeInteger) || size < 1 || size > 100 || offset < 0 || offset > 1000000) throw reject('Invalid page');
  const source = url.searchParams.get('source') ?? 'all';
  const validSources = new Set(['all', ...resolveRegistry(context).validSourceIds()]);
  if (!validSources.has(source)) throw reject('Invalid source');
  const filter = [];
  const args = [];
  if (id) { filter.push('e.id = ?'); args.push(id); }
  if (source !== 'all') { filter.push('e.source = ?'); args.push(source); }
  if (q) {
    filter.push(`(instr(e.${spec.norm}, ?) > 0 OR lower(e.id) = ? OR e.id IN
      (SELECT entity_id FROM catalog_aliases WHERE kind = ? AND instr(normalized, ?) > 0))`);
    args.push(q, url.searchParams.get('q').trim().toLowerCase(), spec.kind, q);
  }
  const artistId = table === 'albums' ? (url.searchParams.get('artistId') ?? '') : '';
  if (artistId && !/^art_[\w-]{1,252}$/u.test(artistId)) throw reject('Invalid album artist');
  if (artistId) {
    filter.push('e.artist_id = ?');
    args.push(artistId);
  }
  const identityField = table === 'artists'
    ? ', EXISTS (SELECT 1 FROM local_artist_defaults d WHERE d.name_norm = e.name_norm AND d.artist_id = e.id) AS is_default'
    : ', (SELECT source FROM artists WHERE id = e.artist_id) AS artist_source';
  const [{ results }, { links }] = await Promise.all([
    db.prepare(`SELECT e.*${identityField} FROM ${table} e
      ${filter.length ? 'WHERE ' + filter.join(' AND ') : ''}
      ORDER BY e.${spec.norm}, e.source, e.id LIMIT ? OFFSET ?`).bind(...args, size + 1, offset).all(),
    table === 'artists' ? readArtistLinksState(db) : { links: {} },
  ]);
  const entries = results.slice(0, size).map(row => present(row, spec, links));
  if (id && !entries.length) throw missing();
  return id ? entries[0] : { [table]: entries, nextOffset: results.length > size ? offset + size : null };
}

async function update(context, table, spec, id, input) {
  const { db, session } = context;
  const create = !id;
  const fields = new Set(['displayName', 'aliases', ...(create ? [spec.field] : ['expectedUpdatedAt']),
    ...(table === 'artists' ? ['defaultForName'] : ['artistId', 'year'])]);
  if (!input || Object.keys(input).some(k => !fields.has(k))) throw reject('Unexpected catalog field');
  const existing = create ? null : await db.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(id).first();
  if (!create) {
    if (!existing) throw missing();
    if (typeof input.expectedUpdatedAt !== 'string') throw reject('A catalog revision is required');
    if (input.expectedUpdatedAt !== existing.updated_at) throw conflict();
  }
  const original = existing ? existing[spec.field] : label(input[spec.field]);
  const norm = normalizeSearchText(original);
  const saved = existing ? JSON.parse(existing.metadata_json) : {};
  const displayName = input.displayName === undefined ? saved.displayName ?? '' : label(input.displayName, false);
  const aliases = input.aliases ?? saved.aliases ?? [];
  if (!Array.isArray(aliases) || aliases.length > 64) throw reject('Invalid aliases');
  const names = new Set(aliases.map(name => label(name)));
  if (saved.displayName && saved.displayName !== displayName) names.add(saved.displayName);
  names.delete(original);
  names.delete(displayName);
  if (names.size > 64) throw reject('Too many aliases');
  const defaultForName = input.defaultForName;
  if (defaultForName !== undefined && (typeof defaultForName !== 'boolean' || existing && existing.source !== 'local')) {
    throw reject('Only a local artist can be the default');
  }
  const year = input.year === undefined ? existing?.year ?? null : input.year;
  if (year !== null && (!Number.isInteger(year) || year < 1000 || year > 9999)) throw reject('Invalid release year');
  const artistId = input.artistId === undefined ? existing?.artist_id ?? null : input.artistId;
  let albumArtist = existing?.artist_display ?? '';
  if (table === 'albums' && input.artistId !== undefined) {
    if (artistId !== null && !/^art_[\w-]{1,252}$/u.test(artistId)) throw reject('Invalid album artist');
    const person = artistId && await db.prepare('SELECT name FROM artists WHERE id = ?').bind(artistId).first();
    if (artistId && !person) throw missing();
    albumArtist = person?.name ?? '';
  }
  id ??= spec.prefix + crypto.randomUUID().replaceAll('-', '');
  const now = new Date(Math.max(Date.now(), (Date.parse(existing?.updated_at) || 0) + 1)).toISOString();
  const identityVersion = crypto.randomUUID();
  const album = table === 'albums';
  // A null from the provider means unknown. A null submitted by an
  // administrator explicitly clears that field, including on live pages.
  const edits = album && { ...(input.artistId !== undefined && { artist: true }), ...(input.year !== undefined && { year: true }) };
  const metadata = JSON.stringify({ identityVersion, displayName: displayName || null, aliases: [...names],
    ...(edits && Object.keys(edits).length && { catalogEdits: edits }) });
  const auth = authority(session);
  let mutation;
  if (create) {
    const index = buildTrackSearchFields({ title: original });
    mutation = db.prepare(`INSERT INTO ${table} (id, source, source_id, ${spec.field}, ${spec.norm}, romanized_norm, search_grams,
      metadata_json, created_at, updated_at${album ? ', year, artist_id, artist_display' : ''})
      SELECT ?, 'local', ?, ?, ?, ?, ?, json_patch('{}', ?), ?, ?${album ? ', ?, ?, ?' : ''} WHERE ${live} RETURNING id`)
      .bind(id, 'manual:' + id, original, norm, index.romanized_norm, index.search_grams,
        metadata, now, now, ...(album ? [year, artistId, albumArtist] : []), ...auth);
  } else {
    mutation = db.prepare(`UPDATE ${table} SET metadata_json = json_patch(metadata_json, ?),
      updated_at = ?${album ? ', year = ?, artist_id = ?, artist_display = ?' : ''}
      WHERE id = ? AND updated_at = ? AND ${live} RETURNING id`)
      .bind(metadata, now, ...(album ? [year, artistId, albumArtist] : []), id, existing.updated_at, ...auth);
  }
  // A failed CAS cannot change aliases or matching preferences, even if two
  // writers picked the same millisecond for updated_at.
  const won = `EXISTS (SELECT 1 FROM ${table} WHERE id = ? AND json_extract(metadata_json, '$.identityVersion') = ?)`;
  const allNames = [...new Set([...names, displayName].filter(Boolean))].map(name => [name, normalizeSearchText(name)]);
  const queries = [
    mutation,
    db.prepare(`DELETE FROM catalog_aliases WHERE kind = ? AND entity_id = ? AND ${won}`).bind(spec.kind, id, id, identityVersion),
  ];
  if (allNames.length) queries.push(db.prepare(`INSERT INTO catalog_aliases(kind, entity_id, name, normalized)
    SELECT ?, ?, json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?) WHERE ${won}`)
    .bind(spec.kind, id, JSON.stringify(allNames), id, identityVersion));
  if (defaultForName === true) queries.push(db.prepare(`INSERT INTO local_artist_defaults(name_norm, artist_id)
    SELECT ?, ? WHERE ${won} ON CONFLICT(name_norm) DO UPDATE SET artist_id = excluded.artist_id`)
    .bind(norm, id, id, identityVersion));
  if (defaultForName === false) queries.push(db.prepare(`DELETE FROM local_artist_defaults
    WHERE name_norm = ? AND artist_id = ? AND ${won}`).bind(norm, id, id, identityVersion));
  const [write] = await db.batch(queries);
  if (!write.results?.[0]) {
    if (!(await db.prepare(`SELECT ${live} AS active`).bind(...auth).first())?.active) throw denied();
    throw conflict();
  }
  return list(context, table, spec, new URL('https://catalog.invalid/'), id);
}

export async function handleCatalogIdentity(request, url, context, success) {
  const match = /^\/api\/admin\/catalog\/(artists|albums)(?:\/([\w-]{1,256}))?$/u.exec(url.pathname);
  if (!match) return null;
  if (context.session?.account?.role !== 'admin') throw denied();
  const [, table, id] = match;
  const spec = entities[table];
  if (request.method === 'GET') return success(await list(context, table, spec, url, id));
  if (request.method === (id ? 'PATCH' : 'POST')) {
    return success(await update(context, table, spec, id, await readBoundedJson(request, 24 * 1024)), id ? 200 : 201);
  }
  throw new InstanceRequestError('METHOD_NOT_ALLOWED', 405, 'Unexpected catalog method');
}
