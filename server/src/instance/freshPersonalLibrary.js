import { formatUnifiedAlbum, formatUnifiedArtist } from '../sources/registry.js';
import { readBoundedJson } from './httpSecurity.js';
import { InstanceRequestError } from './freshAuth.js';
import { accountPlaylistIndexStatement, playlistSummary } from './freshLibrary.js';
import { registerVisitedExternalArtist } from './freshVisitedArtists.js';
import { GROUP_REVISION_KEY, isGroupArtistId, readArtistGroup, readArtistLinksState } from './artistGroups.js';
import { projectCatalog } from './catalogProjection.js';
import { resolveRegistry } from './sourceContext.js';

const libraryPath = '/api/account/library';
const shelfPath = '/api/account/playlist-shelf';
const maxPins = 100;
const maxItems = maxPins + 51;
const layout = "ref_type = 'layout' AND ref_id = 'personal'";
const invalid = () => new InstanceRequestError('INVALID_REQUEST', 400, 'Invalid personal library request');
const conflict = () => new InstanceRequestError('REVISION_CONFLICT', 409, 'Personal library changed');
const unavailable = () => new InstanceRequestError('EXTERNAL_SOURCE_UNAVAILABLE', 409, 'External source changed or is unavailable');

const key = ({ kind, id }) => `${kind}:${id}`;
const playlistRef = id => ({ kind: 'playlist', source: 'local', id });
const isPlaylist = item => item.kind === 'playlist';
const libraryCoverUrl = cover => typeof cover === 'string' && cover.startsWith('/media/') && cover.length <= 1500 ? cover : null;

function readReference(value, allowPlaylist, registry) {
  if (!value || Object.keys(value).some(field => !['kind', 'id', 'source'].includes(field))) throw invalid();
  const { kind, id } = value;
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/u.test(id)) throw invalid();
  if (kind === 'playlist' && allowPlaylist && (value.source === undefined || value.source === 'local')) return playlistRef(id);
  if (kind !== 'album' && kind !== 'artist') throw invalid();
  if (kind === 'artist' && isGroupArtistId(id)) {
    if (value.source !== undefined && value.source !== null) throw invalid();
    return { kind, id, source: null };
  }
  const resolved = registry.resolveById(id, kind);
  if (!resolved) {
    const matchingExternalPrefix = registry.externalProviders().some(
      provider => provider.idPrefixes?.[kind] && id.startsWith(provider.idPrefixes[kind]),
    );
    if (matchingExternalPrefix) throw invalid();
  }
  const source = resolved?.provider?.isExternal ? resolved.provider.id : 'local';
  if (value.source !== undefined && value.source !== source) throw invalid();
  return { kind, id, source };
}

function projectLayout(stored, playlists) {
  const current = new Map(playlists.map(row => {
    const { id, name, coverUrl, previewCovers, kind, songCount, createdAt } = playlistSummary(row);
    return [id, { ...playlistRef(id), title: name, coverUrl, previewCovers, playlistKind: kind, songCount, addedAt: createdAt }];
  }));
  const items = [];
  for (const item of stored) {
    if (!isPlaylist(item)) items.push(item);
    else if (current.has(item.id)) {
      items.push(current.get(item.id));
      current.delete(item.id);
    }
  }
  return [...items, ...current.values()];
}

async function readLayout({ db, accountId }, state) {
  const [{ results }, { results: playlists }] = await db.batch([
    db.prepare(`SELECT sort_order, metadata_json, created_at FROM member_library_refs
      WHERE account_id = ? AND ${layout}`).bind(accountId),
    accountPlaylistIndexStatement(db, accountId),
  ]);
  const row = results[0];
  const items = projectLayout(row ? JSON.parse(row.metadata_json) : [], playlists);
  return { revision: row?.sort_order ?? 0, updatedAt: row ? Date.parse(row.created_at) : 0,
    items: state ? items.filter(item => !(item.kind === 'artist' && isGroupArtistId(item.id)
      && !state.groups[item.id])) : items };
}

// Pins are stored by their exact reference: a group pin (art_grp_*) opens the
// all-source group page, while a member pin opens the group filtered to that
// member's source. Members therefore stay independently reorderable, unpinnable
// and survive a later split.
async function visibleLibrary(db, data, state) {
  const { links, groups } = state;
  const visible = data.items.map(item => {
    if (item.kind !== 'artist') return item;
    const groupId = links[item.id] ?? (isGroupArtistId(item.id) ? item.id : null);
    if (!groupId || !groups[groupId]) return item;
    return { ...item, canonicalArtistId: groupId, merged: true };
  });
  const { albums, artists } = await projectCatalog(db, {
    albums: visible.filter(item => item.kind === 'album'),
    artists: visible.filter(item => item.kind === 'artist'),
  }, { links, groups, pins: true });
  const entities = new Map([...artists, ...albums].map(item => [key(item), item]));
  const items = visible.map(item => {
    const row = entities.get(key(item));
    if (!row) return item;
    return { ...item, source: row.source, title: row.name ?? row.title,
      subtitle: row.artist ?? item.subtitle, coverUrl: libraryCoverUrl(row.coverUrl),
      ...(row.canonicalArtistId && row.canonicalArtistId !== item.id && { canonicalArtistId: row.canonicalArtistId }),
      ...(row.merged && { merged: true }) };
  });
  return { ...data, items };
}

async function resolvePin(context, ref, registry, signal) {
  if (ref.kind === 'artist' && isGroupArtistId(ref.id)) {
    const group = await readArtistGroup(context.db, ref.id);
    if (!group) throw new InstanceRequestError('LIBRARY_ITEM_NOT_FOUND', 404, 'Album or artist not found');
    return { item: { ...ref, title: group.name.slice(0, 500), subtitle: null,
      coverUrl: libraryCoverUrl(group.coverUrl), addedAt: Date.now() }, epoch: null, sourceVersion: null, sourceId: null, localTable: null };
  }
  const album = ref.kind === 'album';
  let entity;
  let epoch = null;
  let sourceVersion = null;
  let sourceId = null;
  if (ref.source !== 'local') {
    const provider = registry.get(ref.source);
    if (!provider?.isExternal) throw unavailable();
    const state = await provider.getStatus(context);
    if (!state.enabled || state.status !== 'ready' || !state.epoch) throw unavailable();
    epoch = state.epoch;
    sourceVersion = state.revision;
    sourceId = provider.id;
    const reader = album ? provider.getAlbum : provider.getArtist;
    if (typeof reader === 'function') {
      entity = await reader.call(provider, context, ref.id, album ? { signal } : { signal, limit: 1 });
    } else {
      const table = album ? 'albums' : 'artists';
      const row = await context.db.prepare(`SELECT * FROM ${table} WHERE id = ? AND source = ?`).bind(ref.id, provider.id).first();
      if (row) entity = album ? formatUnifiedAlbum(row) : formatUnifiedArtist(row);
    }
    if (entity?.source !== provider.id) entity = null;
  } else {
    const table = album ? 'albums' : 'artists';
    const row = await context.db.prepare(`SELECT * FROM ${table} WHERE id = ? AND source = 'local'`).bind(ref.id).first();
    if (row) entity = album ? formatUnifiedAlbum(row) : formatUnifiedArtist(row);
  }
  if (entity?.id !== ref.id) throw new InstanceRequestError('LIBRARY_ITEM_NOT_FOUND', 404, 'Album or artist not found');
  if (epoch && !album) await registerVisitedExternalArtist({ ...context, registry }, { ...entity, coverUrl: null }, epoch);
  const title = album ? entity.title : entity.name;
  if (typeof title !== 'string' || !title.trim()) {
    throw new InstanceRequestError('LIBRARY_ITEM_UNAVAILABLE', 503, 'Album or artist metadata is unavailable');
  }
  return { item: { ...ref, title: title.slice(0, 500),
    subtitle: album && typeof entity.artist === 'string' ? entity.artist.slice(0, 500) : null,
    coverUrl: libraryCoverUrl(entity.coverUrl), addedAt: Date.now() }, epoch, sourceVersion, sourceId,
    localTable: ref.source === 'local' ? (album ? 'albums' : 'artists') : null };
}

async function storeLayout({ db, accountId, session }, current, items, pin, linkRevision) {
  const now = new Date().toISOString();
  const stored = items.map(item => isPlaylist(item) ? playlistRef(item.id) : item);
  const playlistIds = items.filter(isPlaylist).map(item => item.id);
  const localPinCheck = pin?.localTable ? `AND EXISTS (SELECT 1 FROM ${pin.localTable} WHERE id = ? AND source = 'local')` : '';
  // One CAS protects the complete order and pin set, including concurrent playlist creation/deletion.
  const result = await db.prepare(`INSERT INTO member_library_refs
      (account_id, ref_type, ref_id, sort_order, metadata_json, created_at)
    SELECT ?, 'layout', 'personal', ?, ?, ?
    WHERE COALESCE((SELECT sort_order FROM member_library_refs WHERE account_id = ? AND ${layout}), 0) = ?
      AND COALESCE((SELECT revision FROM instance_settings WHERE key = '${GROUP_REVISION_KEY}'), 0) = ?
      AND EXISTS (SELECT 1 FROM account_sessions s JOIN accounts a USING (account_id)
        JOIN account_credentials c USING (account_id) WHERE s.token_hash = ? AND s.account_id = ?
          AND s.revoked_at IS NULL AND s.expires_at > ? AND s.mode = 'normal'
          AND a.status = 'active' AND c.must_change_password = 0)
      AND (SELECT COUNT(*) FROM member_playlists WHERE account_id = ?) = ?
      AND NOT EXISTS (SELECT id FROM member_playlists WHERE account_id = ? EXCEPT SELECT value FROM json_each(?))
      AND (? IS NULL OR EXISTS (SELECT 1 FROM extensions WHERE id = ? AND kind = 'source'
        AND enabled = 1 AND status = 'ready' AND epoch = ? AND revision = ?))
      ${localPinCheck}
    ON CONFLICT(account_id, ref_type, ref_id) DO UPDATE SET
      sort_order = excluded.sort_order, metadata_json = excluded.metadata_json, created_at = excluded.created_at
    RETURNING sort_order`)
    .bind(accountId, current.revision + 1, JSON.stringify(stored), now, accountId, current.revision, linkRevision,
      session.tokenHash, accountId, now, accountId, playlistIds.length, accountId, JSON.stringify(playlistIds),
      pin?.epoch ?? null, pin?.sourceId ?? null, pin?.epoch ?? null, pin?.sourceVersion ?? null,
      ...(pin?.localTable ? [pin.item.id] : [])).first();
  return result ? { items, revision: result.sort_order, updatedAt: Date.parse(now) } : null;
}

function reorder(received, current, shelfOnly) {
  const previous = shelfOnly ? current.filter(isPlaylist) : current;
  const byKey = new Map(previous.map(item => [key(item), item]));
  const wanted = received.map(key);
  if (new Set(wanted).size !== wanted.length) throw invalid();
  if (wanted.length !== byKey.size || wanted.some(ref => !byKey.has(ref))) throw conflict();
  const ordered = wanted.map(ref => byKey.get(ref));
  if (!shelfOnly) return ordered;
  let index = 0;
  return current.map(item => isPlaylist(item) ? ordered[index++] : item);
}

const shelfProjection = ({ revision, updatedAt, items }) => ({
  shelf: { revision, updatedAt, items: items.filter(isPlaylist).map(({ id }) => ({ kind: 'member', id })) },
});

export async function handleFreshPersonalLibrary(request, url, context, registryOrYoutube, success) {
  const shelfOnly = url.pathname === shelfPath;
  if (!shelfOnly && url.pathname !== libraryPath) return null;
  if (url.search) throw invalid();
  const registry = typeof registryOrYoutube?.resolveById === 'function'
    ? registryOrYoutube
    : resolveRegistry(registryOrYoutube ? { ...context, youtube: registryOrYoutube } : context);
  const state = await readArtistLinksState(context.db);
  const { links, revision: linkRevision } = state;
  const respond = async data => success(shelfOnly ? shelfProjection(data) : await visibleLibrary(context.db, data, state));
  if (request.method === 'GET') return respond(await readLayout(context, state));
  if (request.method !== 'GET' && request.method !== 'PUT') throw new InstanceRequestError('METHOD_NOT_ALLOWED', 405, 'Use GET or PUT');
  const body = await readBoundedJson(request, 64 * 1024);
  if (Object.keys(body).length !== 2) throw invalid();
  if (!shelfOnly && Object.hasOwn(body, 'action')) {
    if (!['add', 'remove'].includes(body.action)) throw invalid();
    const ref = readReference(body.item, false, registry);
    const add = body.action === 'add';
    let pin;
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await readLayout(context, state);
      const present = current.items.some(item => key(item) === key(ref));
      if (present === add) return respond(current);
      if (add && current.items.filter(item => !isPlaylist(item)).length >= maxPins) {
        throw new InstanceRequestError('LIBRARY_LIMIT_REACHED', 409, 'Personal library pin limit reached');
      }
      if (add) pin ??= await resolvePin(context, ref, registry, request.signal);
      const items = add ? [...current.items, pin.item] : current.items.filter(item => key(item) !== key(ref));
      const saved = await storeLayout(context, current, items, pin, linkRevision);
      if (saved) return respond(saved);
      if (pin?.epoch && pin?.sourceId) {
        const provider = registry.get(pin.sourceId);
        const latest = provider ? await provider.getStatus(context) : null;
        if (!latest?.enabled || latest.epoch !== pin.epoch || latest.revision !== pin.sourceVersion) throw unavailable();
      }
    }
    throw conflict();
  }
  if (!Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0
    || !Array.isArray(body.items) || body.items.length > (shelfOnly ? 51 : maxItems)) throw invalid();
  const requested = body.items.map(item => {
    if (!shelfOnly) return readReference(item, true, registry);
    if (item?.kind !== 'member' || Object.keys(item).length !== 2) throw invalid();
    return readReference(playlistRef(item.id), true, registry);
  });
  const current = await readLayout(context, state);
  if (current.revision !== body.expectedRevision) throw conflict();
  let items;
  if (shelfOnly) items = reorder(requested, current.items, true);
  else {
    const byKey = new Map(current.items.map(item => [key(item), item]));
    const wanted = requested.map(key);
    if (new Set(wanted).size !== wanted.length) throw invalid();
    if (wanted.length !== byKey.size || wanted.some(id => !byKey.has(id))) throw conflict();
    if (wanted.every((id, i) => id === key(current.items[i]))) return respond(current);
    items = wanted.map(id => byKey.get(id));
  }
  if (items.every((item, index) => item === current.items[index])) return respond(current);
  const saved = await storeLayout(context, current, items, null, linkRevision);
  if (!saved) throw conflict();
  return respond(saved);
}
