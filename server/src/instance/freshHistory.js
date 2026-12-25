import { formatCoverUrl, formatUnifiedArtist, formatUnifiedTrack } from '../sources/registry.js';
import { joinedTrackColumns } from '../sources/catalogRows.js';
import { convertChinese } from '../services/chineseScript.js';
import { resolveRegistry, resolveUnavailableStates } from './sourceContext.js';
import { chineseScriptSql } from './lyrics/policy.js';
import { projectCatalog } from './catalogProjection.js';
import { groupProfile, readArtistLinksState } from './artistGroups.js';
import { InstanceRequestError, liveNormalSession } from './freshAuth.js';
import { accountPlaylistIndexStatement, playlistSummary } from './freshLibrary.js';
import { historyRevisionSql } from './freshPlayEvents.js';
import { readBoundedJson } from './httpSecurity.js';

const invalid = () => new InstanceRequestError('INVALID_REQUEST', 400, 'Invalid history selection');
const kinds = ['track', 'artist', 'album', 'playlist'];
const recent = (db, accountId, kind, limit) => db.prepare(`SELECT * FROM member_history
  WHERE account_id = ? AND kind = ? ORDER BY played_at DESC, item_id LIMIT ?`).bind(accountId, kind, limit);
const compare = (left, right) => right.playedAt - left.playedAt || left.id.localeCompare(right.id);
const facts = row => ({
  playedAt: Date.parse(row.played_at), playCount: row.play_count, manualCount: row.manual_count,
  lastManualAt: row.last_manual_at ? Date.parse(row.last_manual_at) : null, lastEventId: row.event_id,
});

function groupedArtists(rows, links) {
  const groups = new Map();
  for (const row of rows) {
    const id = links[row.item_id] ?? row.item_id;
    const current = groups.get(id);
    if (!current) groups.set(id, { id, ...facts(row) });
    else {
      current.playCount += row.play_count;
      current.manualCount += row.manual_count;
      if (row.last_manual_at) current.lastManualAt = Math.max(current.lastManualAt ?? 0, Date.parse(row.last_manual_at));
    }
  }
  return [...groups.values()].slice(0, 40);
}

export async function readListeningHistory(context) {
  const { db, accountId } = context;
  const linkState = await readArtistLinksState(db);
  // Read the revision and all four projections together. Limits apply to
  // distinct objects (not individual plays), independently of listening time.
  const [state, songs, artists, albums, playlists] = await db.batch([
    db.prepare(`SELECT ${historyRevisionSql} AS revision, ${chineseScriptSql} AS chineseScript`).bind(accountId, accountId),
    db.prepare(`SELECT ${joinedTrackColumns}, h.played_at, h.event_id, h.play_count, h.manual_count, h.last_manual_at,
        t.source_verified_at, t.cataloged_at,
        COALESCE(json_extract(t.metadata_json, '$.providerAlbumId'), json_extract(t.metadata_json, '$.youtubeAlbumId')) AS remote_album_id,
        json_extract(t.metadata_json, '$.languageSource') AS language_source,
        COALESCE(json_extract(t.metadata_json, '$.providerArtistLine'), json_extract(t.metadata_json, '$.youtubeArtistLine')) AS original_credits,
        e.enabled AS extension_enabled, e.status AS extension_status
      FROM member_history h JOIN tracks t ON t.id = h.item_id
      LEFT JOIN extensions e ON e.id = t.source AND e.kind = 'source'
      WHERE h.account_id = ? AND h.kind = 'track' AND t.availability <> 'deleted'
      ORDER BY h.played_at DESC, h.item_id LIMIT 100`).bind(accountId),
    db.prepare(`SELECT * FROM member_history WHERE account_id = ? AND kind = 'artist'
      ORDER BY played_at DESC, item_id LIMIT 40 + ?`).bind(accountId, Object.keys(linkState.links).length),
    recent(db, accountId, 'album', 40),
    recent(db, accountId, 'playlist', 40),
  ]);
  const links = linkState.links;
  const chineseScript = state.results[0].chineseScript ?? 'original';
  const grouped = groupedArtists(artists.results, links);
  const externalSources = [...new Set(songs.results.filter(t => t.source !== 'local').map(t => t.source))];
  const [unavailableMap, people, lists] = await Promise.all([
    externalSources.length ? resolveUnavailableStates(context, externalSources) : Promise.resolve(new Map()),
    grouped.length ? db.prepare('SELECT * FROM artists WHERE id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(grouped.map(a => a.id))).all() : { results: [] },
    playlists.results.length ? accountPlaylistIndexStatement(db, accountId).all() : { results: [] },
  ]);
  const registry = resolveRegistry(context);
  const known = new Map(people.results.map(row => [row.id, formatUnifiedArtist(row)]));
  for (const entry of grouped) {
    if (!known.has(entry.id) && linkState.groups[entry.id]) {
      known.set(entry.id, groupProfile(linkState.groups[entry.id]));
    }
  }
  const playlistMap = new Map(lists.results.map(row => [row.id, playlistSummary(row, formatCoverUrl(row.preview_cover_ref))]));
  const visible = await projectCatalog(db, {
    tracks: songs.results.map(row => ({
      ...formatUnifiedTrack(row, row.source === 'local' ? undefined : unavailableMap.get(row.source) || {
        enabled: row.extension_enabled === 1, status: row.extension_status,
      }), ...facts(row),
    })),
    albums: albums.results.map(row => ({ kind: 'album', id: row.item_id,
      source: registry.resolveById(row.item_id, 'album')?.provider.id ?? 'local', ...facts(row) })),
  }, { links, groups: linkState.groups, pins: true, chineseScript, archivedTracks: songs.results
    .filter(t => t.source !== 'local' && t.source_verified_at != null)
    .map(t => ({ id: t.id, cataloged_at: t.cataloged_at, artist_id: t.artist_id, album_id: t.album_id ?? t.remote_album_id, language: t.language,
      language_source: t.language_source, original_credits: t.original_credits })) });
  const collections = playlists.results.flatMap(row => {
    const list = playlistMap.get(row.item_id);
    return list ? [{ id: list.id, kind: 'playlist', title: list.name, source: 'local', playlistKind: list.kind,
      coverUrl: list.coverUrl || list.previewCovers[0] || null, ...facts(row) }] : [];
  });
  return {
    revision: state.results[0].revision, tracks: visible.tracks,
    artists: grouped.filter(a => known.has(a.id)).map(a => {
      const artist = known.get(a.id);
      return { ...artist, ...a, name: convertChinese(artist.name, chineseScript) };
    }),
    collections: [...collections, ...visible.albums.filter(a => a.title)].sort(compare).slice(0, 40),
  };
}

async function clearHistory(context, body) {
  const { db, accountId, session } = context;
  const { expectedRevision, kind, ids } = body ?? {};
  const scope = kind === 'collection' ? ['album', 'playlist'] : kind === 'all' ? kinds : [kind];
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || !scope.every(k => kinds.includes(k))
    || Object.keys(body).some(k => !['kind', 'ids', 'expectedRevision'].includes(k))
    || ids !== undefined && (scope.length > 1 || !Array.isArray(ids) || !ids.length || ids.length > 100
      || ids.some(id => typeof id !== 'string' || !/^[\w-]{1,256}$/u.test(id)))) throw invalid();
  const selected = new Set(ids ?? ['']);
  const linkState = kind === 'artist' && ids ? await readArtistLinksState(db) : null;
  if (linkState) {
    for (const id of ids) selected.add(linkState.links[id] ?? id);
    for (const [id, target] of Object.entries(linkState.links)) if (selected.has(target)) selected.add(id);
  }
  const now = new Date().toISOString();
  const operation = crypto.randomUUID();
  const guard = 'EXISTS (SELECT 1 FROM member_history_state WHERE account_id = ? AND operation_id = ?)';
  const scopeJson = JSON.stringify(scope);
  const selectedJson = JSON.stringify([...selected]);
  const [claim] = await db.batch([
    db.prepare(`INSERT INTO member_history_state(account_id, clears, operation_id)
      SELECT ?, 1, ? WHERE ${liveNormalSession} AND (${historyRevisionSql}) = ?
        ${linkState ? "AND COALESCE((SELECT revision FROM instance_settings WHERE key = 'catalog.artistGroups'),0) = ?" : ''}
      ON CONFLICT(account_id) DO UPDATE SET clears = clears + 1, operation_id = excluded.operation_id
      RETURNING clears`).bind(accountId, operation, session.tokenHash, accountId, now, accountId, accountId,
        expectedRevision, ...(linkState ? [linkState.revision] : [])),
    db.prepare(`INSERT INTO member_history_clears(account_id,kind,item_id,cleared_at)
      SELECT ?, k.value, i.value, ? FROM json_each(?) k CROSS JOIN json_each(?) i WHERE ${guard}
      ON CONFLICT(account_id,kind,item_id) DO UPDATE SET cleared_at = max(cleared_at, excluded.cleared_at)`)
      .bind(accountId, now, scopeJson, selectedJson, accountId, operation),
    db.prepare(`DELETE FROM member_history WHERE account_id = ? AND kind IN (SELECT value FROM json_each(?))
      ${ids ? 'AND item_id IN (SELECT value FROM json_each(?))' : ''} AND ${guard}`)
      .bind(accountId, scopeJson, ...(ids ? [selectedJson] : []), accountId, operation),
  ]);
  if (!claim.results?.length) throw new InstanceRequestError('REVISION_CONFLICT', 409, 'Listening history changed');
}

export async function handleListeningHistory(request, context, success) {
  if (request.method === 'DELETE') await clearHistory(context, await readBoundedJson(request, 32 * 1024));
  else if (request.method !== 'GET') throw new InstanceRequestError('METHOD_NOT_ALLOWED', 405, 'Use GET or DELETE');
  return success(await readListeningHistory(context));
}
