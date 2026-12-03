import { readAccountLibraryColumns } from '../instance/accountLibrarySchema.js';
import { readBoundedJson, RequestBodyError } from '../instance/httpSecurity.js';
import { externalMusicCover } from '../services/externalMusicReferences.js';
import { readLocalLibraryEntity } from './localAlbumRead.js';

const MAX_SAVED_ITEMS = 100;
const MAX_ORDER_ITEMS = MAX_SAVED_ITEMS + 51;
const YOUTUBE_IDS = { album: /^yt:album:MPREb_[A-Za-z0-9_-]{1,122}$/u,
  artist: /^yt:artist:UC[A-Za-z0-9_-]{1,126}$/u };
const CONTROL = /[\u0000-\u001f\u007f]/u;

export class LibraryError extends Error {
  constructor(code, status, message, data) {
    super(message);
    this.code = code;
    this.status = status;
    this.data = data;
  }
}

const invalid = () => new LibraryError('INVALID_BODY', 400, '资料库项目或请求格式无效。');
const changed = result => Number(result?.meta?.changes ?? result?.changes ?? 0);
const reference = ({ kind, source, id }) => ({ kind, source, id });
const key = ({ kind, source, id }) => JSON.stringify([kind, source,
  kind === 'artist' && source === 'local' ? id.toLowerCase() : id]);
const conflict = data => new LibraryError('REVISION_CONFLICT', 409, '资料库已在其他页面更新。', data);

function parseReference(value, allowPlaylist = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 3) throw invalid();
  const { kind, source, id } = value;
  if (typeof id !== 'string' || !id || id !== id.trim() || CONTROL.test(id)) throw invalid();
  if (kind === 'playlist') {
    if (!allowPlaylist || source !== 'local' || id.length > 240) throw invalid();
  } else if (kind === 'album' || kind === 'artist') {
    if (source === 'youtube') {
      if (!YOUTUBE_IDS[kind].test(id)) throw invalid();
    } else if (source !== 'local' || (kind === 'album' && !/^[A-Za-z0-9_-]{1,3200}$/u.test(id))
      || (kind === 'artist' && (id.length > 300 || id.startsWith('yt:') || id === '.' || id === '..'))) throw invalid();
  } else throw invalid();
  return reference(value);
}

function cleanText(value) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim().slice(0, 500) : '';
}

function localCover(value) {
  if (typeof value !== 'string' || value.length > 1500 || value.includes('\\') || CONTROL.test(value)) return null;
  if (value.startsWith('/') && !value.startsWith('//')) return value;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port && url.href.length <= 1500) return url.href;
  } catch { /* A missing cover leaves the default card artwork. */ }
  return null;
}

async function externalSnapshot(ref, deps) {
  const unavailable = () => new LibraryError('EXTERNAL_SOURCE_UNAVAILABLE', 409, '外部音源暂时不可用。');
  if (!deps.resolveExternalLibraryItem || !deps.assertExternalCurrent) throw unavailable();
  let response;
  try { response = await deps.resolveExternalLibraryItem(ref); }
  catch (error) {
    if (error?.status === 404) return null;
    throw unavailable();
  }
  if (response?.status === 404) return null;
  if (!response?.ok) throw unavailable();
  let data;
  try { ({ data } = await response.json()); }
  catch { throw unavailable(); }
  if (data?.id !== ref.id || data?.source !== 'youtube') throw unavailable();
  const cover = externalMusicCover(data.photoUrl || data.coverUrl || data.cover_url);
  return { title: ref.kind === 'album' ? data.title : data.name, subtitle: ref.kind === 'album' ? data.artist : null,
    coverUrl: cover?.length <= 1500 ? cover : null };
}

async function snapshotOf(db, ref, now, deps) {
  const data = ref.source === 'youtube' ? await externalSnapshot(ref, deps) : await readLocalLibraryEntity(db, ref.kind, ref.id);
  if (!data) throw new LibraryError('LIBRARY_ITEM_NOT_FOUND', 404, '专辑或歌手不存在。');
  const title = cleanText(data.title);
  if (!title) throw new LibraryError('LIBRARY_ITEM_UNAVAILABLE', 503, '资料库项目暂时不可用。');
  const subtitle = cleanText(data.subtitle);
  const coverUrl = ref.source === 'youtube' ? data.coverUrl : localCover(data.coverUrl);
  return { ...ref, title, ...(subtitle ? { subtitle } : {}), ...(coverUrl ? { coverUrl } : {}), addedAt: now };
}

const playlistRef = id => ({ kind: 'playlist', source: 'local', id });
const projectPlaylists = items => items.filter(item => item.kind === 'playlist').map(({ id }) => ({ kind: 'member', id }));

export const shelfMembershipMatches = `
  (SELECT COUNT(*) FROM Member_Playlists WHERE account_id = ? AND kind IN ('favorite', 'regular')) = ?
  AND NOT EXISTS (SELECT id FROM Member_Playlists WHERE account_id = ? AND kind IN ('favorite', 'regular')
    EXCEPT SELECT json_extract(value, '$.id') FROM json_each(?))`;

// The legacy order remains the source for the playlist subsequence. Old writes
// can reorder that subsequence without moving the other kinds out of their slots.
function projectLibrary(stored, playlists) {
  const playlistSlots = new Set(playlists.map(playlist => playlist.id));
  const items = [];
  let playlistIndex = 0;
  for (const item of stored) {
    if (item.kind !== 'playlist') items.push(item);
    else if (playlistSlots.delete(item.id)) items.push(playlists[playlistIndex++]);
  }
  items.push(...playlists.slice(playlistIndex));
  return items;
}

function playlistItem(playlist) {
  const coverUrl = localCover(playlist.customCoverUrl || playlist.previewCovers[0]);
  return { ...playlistRef(playlist.id), title: playlist.name, addedAt: playlist.createdAt, ...(coverUrl ? { coverUrl } : {}) };
}

async function readLibrary(db, accountId, now, { getShelf, listPlaylists }, deps) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const legacy = await getShelf(db, accountId, now);
    const row = await db.prepare(`SELECT library_items_json, library_revision FROM Member_Playlist_Shelf
      WHERE account_id = ? AND revision = ?`).bind(accountId, legacy.revision).first();
    if (!row) continue;
    const { playlists } = await listPlaylists(db, accountId, now, deps);
    const byId = new Map(playlists.map(playlist => [playlist.id, playlist]));
    if (byId.size !== legacy.items.length || legacy.items.some(item => !byId.has(item.id))) continue;
    const items = projectLibrary(JSON.parse(row.library_items_json), legacy.items.map(item => playlistItem(byId.get(item.id))));
    const libraryRevision = Number(row.library_revision);
    const data = { revision: legacy.revision + libraryRevision, items };
    return { legacy, libraryRevision, data };
  }
  throw conflict();
}

async function saveLibrary(db, accountId, current, items, now) {
  const playlists = projectPlaylists(items);
  const playlistOrder = JSON.stringify(playlists);
  const playlistChanged = playlistOrder !== JSON.stringify(current.legacy.items);
  const stored = items.map(item => item.kind === 'playlist' ? reference(item) : item);
  // One compare-and-swap updates the two projections together. Check current
  // membership too, since a create/delete may precede the legacy shelf refresh.
  const result = await db.prepare(`UPDATE Member_Playlist_Shelf SET
    library_items_json = ?, library_revision = library_revision + 1,
    items_json = ?, revision = revision + ?, updated_at = CASE WHEN ? THEN ? ELSE updated_at END
    WHERE account_id = ? AND revision = ? AND library_revision = ?
      AND ${shelfMembershipMatches}`)
    .bind(JSON.stringify(stored), playlistOrder, Number(playlistChanged), Number(playlistChanged), now,
      accountId, current.legacy.revision, current.libraryRevision, accountId, playlists.length, accountId, playlistOrder).run();
  return changed(result) === 1 ? { revision: current.data.revision + 1 + Number(playlistChanged), items } : null;
}

export async function saveLegacyLibraryOrder(db, accountId, legacy, newOrder, now) {
  const columns = await readAccountLibraryColumns(db);
  if (!columns.items || !columns.revision) return null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await db.prepare(`SELECT library_items_json, library_revision FROM Member_Playlist_Shelf
      WHERE account_id = ? AND revision = ?`).bind(accountId, legacy.revision).first();
    if (!row) return false;
    const libraryRevision = Number(row.library_revision);
    const projected = projectLibrary(JSON.parse(row.library_items_json), legacy.items.map(item => playlistRef(item.id)));
    const next = projectLibrary(projected, newOrder.map(item => playlistRef(item.id)));
    const current = { legacy, libraryRevision, data: { revision: legacy.revision + libraryRevision } };
    if (await saveLibrary(db, accountId, current, next, now)) return true;
  }
  return false;
}

export async function handleAccountLibrary(request, url, db, accountId, now, operations, deps) {
  const read = () => readLibrary(db, accountId, now, operations, deps);
  const { method } = request;
  const allowed = { '/api/account/library': ['GET'], '/api/account/library/order': ['PUT'], '/api/account/library/items': ['POST', 'DELETE'] };
  const methods = allowed[url.pathname];
  if (!methods) throw new LibraryError('LIBRARY_ROUTE_NOT_FOUND', 404, '资料库接口不存在。');
  if (!methods.includes(method)) throw new LibraryError('METHOD_NOT_ALLOWED', 405, '不支持的请求方法。');
  if (url.search) throw new LibraryError('INVALID_QUERY', 400, '资料库接口不接受查询参数。');
  const columns = await readAccountLibraryColumns(db);
  if (!columns.items || !columns.revision) {
    throw new LibraryError('LIBRARY_MIGRATION_REQUIRED', 503, '请完成数据库升级后使用混合资料库。');
  }
  if (method === 'GET') return (await read()).data;

  let body;
  try { body = await readBoundedJson(request, method === 'PUT' ? 512 * 1024 : 8192); }
  catch (error) { if (error instanceof RequestBodyError) throw invalid(); throw error; }
  if (method === 'PUT') {
    if (Object.keys(body).length !== 2 || !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0
      || !Array.isArray(body.items) || body.items.length > MAX_ORDER_ITEMS) throw invalid();
    const wanted = body.items.map(item => key(parseReference(item, true)));
    const current = await read();
    if (current.data.revision !== body.expectedRevision) throw conflict(current.data);
    const byKey = new Map(current.data.items.map(item => [key(item), item]));
    if (wanted.length !== byKey.size || new Set(wanted).size !== wanted.length || wanted.some(id => !byKey.has(id))) throw invalid();
    if (wanted.every((id, index) => id === key(current.data.items[index]))) return current.data;
    const result = await saveLibrary(db, accountId, current, wanted.map(id => byKey.get(id)), now);
    if (!result) throw conflict((await read()).data);
    return result;
  }

  const ref = parseReference(body);
  const id = key(ref);
  let savedItem;
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await read();
    const present = current.data.items.some(item => key(item) === id);
    if (method === 'POST' ? present : !present) return current.data;
    if (method === 'POST' && current.data.items.filter(item => item.kind !== 'playlist').length >= MAX_SAVED_ITEMS) {
      throw new LibraryError('LIBRARY_LIMIT_REACHED', 409, '每个账号最多保存 100 个专辑和歌手。');
    }
    if (method === 'POST') {
      savedItem ??= await snapshotOf(db, ref, now, deps);
      if (ref.source === 'youtube') {
        try { await deps.assertExternalCurrent(); }
        catch { throw new LibraryError('EXTERNAL_SOURCE_UNAVAILABLE', 409, '外部音源暂时不可用。'); }
      }
    }
    const items = method === 'POST' ? [...current.data.items, savedItem] : current.data.items.filter(item => key(item) !== id);
    const result = await saveLibrary(db, accountId, current, items, now);
    if (result) return result;
  }
  throw conflict((await read()).data);
}
